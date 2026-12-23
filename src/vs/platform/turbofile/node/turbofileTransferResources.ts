/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { open } from 'fs/promises';
import { availableParallelism, freemem } from 'os';

/** Give expensive recursive probes idle time, while keeping the 10 s stall watchdog responsive. */
export function turboFileDirectoryPollDelay(scanMs: number, minimumMs: number, constrained: boolean): number {
	return Math.max(minimumMs, Math.min(2500, Math.ceil(scanMs * (constrained ? 12 : 6))));
}

interface IProgressSize {
	readonly size: number;
	readonly tarBytes: number;
}

/** Keep only totals within one transfer. Never retain a plan's file list or reuse a previous task's size. */
export class TurboFileProgressScans {
	private readonly plans = new Map<string, Map<string, Promise<IProgressSize | undefined>>>();
	private readonly active = new Set<string>();
	private readonly waiting = new Set<() => void>();

	constructor(private readonly capacity = () => availableParallelism() <= 4 || freemem() < 4 * 1024 ** 3 ? 1 : 2) { }

	observe(id: string, path: string, plan: Promise<{ totalBytes: number; tarBytes: number }>): void {
		const paths = this.plans.get(id) ?? new Map<string, Promise<IProgressSize | undefined>>();
		this.plans.set(id, paths);
		paths.set(path, plan.then(({ totalBytes, tarBytes }) => ({ size: totalBytes, tarBytes }), () => undefined));
	}

	finish(id: string): void {
		this.plans.delete(id);
	}

	private async waitForPlan(plan: Promise<IProgressSize | undefined>, signal: AbortSignal): Promise<IProgressSize | undefined> {
		const { promise, reject } = Promise.withResolvers<never>();
		const cancel = () => reject(signal.reason);
		signal.addEventListener('abort', cancel, { once: true });
		try {
			return await Promise.race([plan, promise]);
		} finally {
			signal.removeEventListener('abort', cancel);
		}
	}

	/** Only optional scans queue here. Transfers and their watchdogs never wait for a slot. */
	async measure(id: string | undefined, path: string, device: string, signal: AbortSignal, scan: () => Promise<IProgressSize>): Promise<IProgressSize> {
		signal.throwIfAborted();
		const lookup = () => id ? this.plans.get(id)?.get(path) : undefined;
		const existing = lookup();
		if (existing) {
			const totals = await this.waitForPlan(existing, signal);
			signal.throwIfAborted();
			if (totals) {
				return totals;
			}
		}
		await new Promise<void>((resolve, reject) => {
			const cancel = () => {
				this.waiting.delete(start);
				reject(signal.reason);
			};
			const start = () => {
				if (this.active.has(device) || this.active.size >= this.capacity()) {
					return;
				}
				this.waiting.delete(start);
				signal.removeEventListener('abort', cancel);
				this.active.add(device);
				resolve();
			};
			this.waiting.add(start);
			signal.addEventListener('abort', cancel, { once: true });
			start();
		});
		try {
			signal.throwIfAborted();
			const queuedPlan = lookup();
			if (queuedPlan && queuedPlan !== existing) {
				const totals = await this.waitForPlan(queuedPlan, signal);
				signal.throwIfAborted();
				if (totals) {
					return totals;
				}
			}
			return await scan();
		} finally {
			this.active.delete(device);
			for (const start of this.waiting) {
				start();
			}
		}
	}
}

/** Count regular file data in the uncompressed tar relay. Never buffer a file or
 * modify the stream. PAX, GNU long names, block padding and directories are metadata. */
export class TurboFileTarPayloadCounter {
	private readonly header = Buffer.alloc(512);
	private filled = 0;
	private remaining = 0;
	private padding = 0;
	private file = false;
	private ended = false;
	bytes = 0;

	accept(chunk: Buffer): void {
		let offset = 0;
		while (!this.ended && offset < chunk.length) {
			if (this.remaining > 0) {
				const length = Math.min(this.remaining, chunk.length - offset);
				if (this.file) {
					this.bytes += length;
				}
				this.remaining -= length;
				offset += length;
				continue;
			}
			if (this.padding > 0) {
				const length = Math.min(this.padding, chunk.length - offset);
				this.padding -= length;
				offset += length;
				continue;
			}
			const count = Math.min(512 - this.filled, chunk.length - offset);
			chunk.copy(this.header, this.filled, offset, offset + count);
			offset += count;
			this.filled += count;
			if (this.filled < 512) {
				continue;
			}
			this.filled = 0;
			if (!this.header.some(byte => byte !== 0)) {
				this.ended = true;
				break;
			}
			const kind = this.header[156];
			this.file = kind === 0 || kind === 48 || kind === 55;
			// GNU tar encodes large sizes as positive base-256 instead of ASCII octal.
			const binary = this.header[124] === 0x80;
			let size = 0;
			for (let i = binary ? 125 : 124; i < 136; i++) {
				const byte = this.header[i];
				if (binary) {
					size = size * 256 + byte;
				} else if (byte >= 48 && byte <= 55) {
					size = size * 8 + byte - 48;
				} else if (byte !== 0 && byte !== 32) {
					this.ended = true;
					return;
				}
			}
			if (!Number.isSafeInteger(size)) {
				this.ended = true;
				return;
			}
			this.remaining = size;
			this.padding = (512 - size % 512) % 512;
		}
	}
}

/** Keep at most one read and one write in flight. Size is only a buffer hint,
 * never a limit on the bytes copied. Both handles close before cancellation returns. */
export async function copyTurboFileLocalFile(sourcePath: string, targetPath: string, size: number, checkCanceled: () => void, onDelta?: (bytes: number) => void): Promise<void> {
	checkCanceled();
	const source = await open(sourcePath, 'r');
	try {
		checkCanceled();
		const target = await open(targetPath, 'w');
		try {
			const capacity = Math.max(4096, Math.min(size, 1024 * 1024));
			let current = Buffer.allocUnsafe(capacity);
			let spare = size > capacity ? Buffer.allocUnsafe(capacity) : undefined;
			const write = async (buffer: Buffer, length: number) => {
				let offset = 0;
				while (offset < length) {
					checkCanceled();
					const { bytesWritten } = await target.write(buffer, offset, length - offset, null);
					if (!bytesWritten) {
						throw new Error('Local file write made no progress.');
					}
					offset += bytesWritten;
				}
				onDelta?.(length);
			};
			let { bytesRead } = await source.read(current);
			while (bytesRead > 0) {
				checkCanceled();
				if (!spare) {
					await write(current, bytesRead);
					bytesRead = (await source.read(current)).bytesRead;
					continue;
				}
				const [written, next] = await Promise.allSettled([write(current, bytesRead), source.read(spare)]);
				if (written.status === 'rejected') {
					throw written.reason;
				}
				if (next.status === 'rejected') {
					throw next.reason;
				}
				bytesRead = next.value.bytesRead;
				[current, spare] = [spare, current];
			}
		} finally {
			await target.close();
		}
	} finally {
		await source.close();
	}
}

/** Keep round-robin assignment without copying the complete list into per-worker
 * arrays. The file writer requests the next block after consuming the current one. */
export async function* turboFileTarListBlocks(
	entries: readonly string[], start: number, stride: number,
	encode: (names: readonly string[]) => Promise<Uint8Array>,
	normalize?: (name: string) => string
): AsyncGenerator<Uint8Array> {
	let block: string[] = [];
	let units = 0;
	for (let index = start; index < entries.length; index += stride) {
		const name = normalize ? normalize(entries[index]) : entries[index];
		block.push(name);
		units += name.length + 1;
		if (units >= 64 * 1024 || block.length >= 2048) {
			yield await encode(block);
			block = [];
			units = 0;
		}
	}
	if (block.length) {
		yield await encode(block);
	}
}

/** Bound outstanding requests per file. Sample at file start, never in the packet loop. */
export function turboFileSftpWindow(requested: number, cores = availableParallelism(), freeBytes = freemem()): number {
	const gib = 1024 ** 3;
	const memoryLimit = freeBytes < gib ? 2 : freeBytes < 2 * gib ? 4 : freeBytes < 4 * gib ? 8 : freeBytes < 8 * gib ? 16 : requested;
	return Math.max(1, Math.min(requested, cores * 8, memoryLimit));
}

/** The first read already overlapped the destination open. Reuse each buffer only
 * after the preceding write was acknowledged. Drain all workers before closing handles. */
export async function relayTurboFileChunks(
	bytes: number, first: Buffer, concurrency: number,
	read: (buffer: Buffer, length: number, position: number) => Promise<void>,
	write: (buffer: Buffer, length: number, position: number) => Promise<void>
): Promise<void> {
	const chunkSize = first.length;
	const workers = Math.min(concurrency, Math.ceil(bytes / chunkSize));
	let next = 0;
	let failed = false;
	let failure: unknown;
	await Promise.all(Array.from({ length: workers }, async (_, slot) => {
		try {
			const buffer = slot === 0 ? first : Buffer.allocUnsafe(Math.min(chunkSize, bytes - next));
			while (!failed && next < bytes) {
				const position = next;
				const length = Math.min(chunkSize, bytes - position);
				next += length;
				if (position > 0) {
					await read(buffer, length, position);
					if (failed) {
						return;
					}
				}
				await write(buffer, length, position);
			}
		} catch (error) {
			if (!failed) {
				failed = true;
				failure = error;
			}
		}
	}));
	if (failed) {
		throw failure;
	}
}
