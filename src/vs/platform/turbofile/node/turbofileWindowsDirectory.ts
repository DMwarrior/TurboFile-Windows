/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile, spawn } from 'child_process';
import { opendir, stat } from 'fs/promises';
import { availableParallelism, freemem } from 'os';
import { promisify } from 'util';
import { isAbsolute, join } from '../../../base/common/path.js';
import type { ITurboFileFileEntry } from '../common/turbofile.js';

const runDirectoryReader = promisify(execFile);

/** Accept only a complete native walk. A junction, timeout or older helper defers to the normal transfer plan. */
export async function fitsTurboFileTarBudget(appRoot: string | undefined, root: string, limit: number, timeout: number, signal: AbortSignal): Promise<boolean> {
	if (process.platform !== 'win32' || process.arch !== 'x64' || !appRoot || !isAbsolute(appRoot) || !/^[a-z]:[\\/]/i.test(root) || signal.aborted || timeout <= 0) {
		return false;
	}
	try {
		const { stdout } = await runDirectoryReader(join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe'), ['--tar-budget', root, String(limit)], {
			windowsHide: true, timeout, signal, maxBuffer: 64
		});
		return stdout === 'small' && !signal.aborted;
	} catch {
		return false;
	}
}

/** Keep the per-entry metadata and path strings out of the main process during progress probes. */
export async function tryMeasureTurboFileWindowsDirectory(appRoot: string | undefined, path: string): Promise<number | undefined> {
	if (process.platform !== 'win32' || process.arch !== 'x64' || !appRoot || !isAbsolute(appRoot) || !/^[a-z]:[\\/]/i.test(path)) {
		return undefined;
	}
	try {
		const executable = join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe');
		const { stdout } = await runDirectoryReader(executable, ['--size', path], {
			encoding: 'buffer', windowsHide: true, timeout: 30000, maxBuffer: 1024
		});
		if (stdout.length === 12 && stdout.toString('ascii', 0, 4) === 'TFSZ') {
			const size = Number(stdout.readBigUInt64LE(4));
			return Number.isSafeInteger(size) ? size : undefined;
		}
	} catch {
		// Older helpers, reparse points and partial walks must never publish partial totals.
	}
	return undefined;
}

/** Older helpers and non-Windows paths use the bounded walker. */
export async function measureTurboFileProgressSize(appRoot: string | undefined, path: string, signal: AbortSignal): Promise<{ size: number; tarBytes: number }> {
	signal.throwIfAborted();
	if (process.platform === 'win32' && process.arch === 'x64' && appRoot && isAbsolute(appRoot) && /^[a-z]:[\\/]/i.test(path)) {
		try {
			const { stdout } = await runDirectoryReader(join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe'), ['--progress-size', path], {
				encoding: 'buffer', windowsHide: true, timeout: 30000, signal, maxBuffer: 64
			});
			if (stdout.length === 20 && stdout.toString('ascii', 0, 4) === 'TFPS') {
				const size = Number(stdout.readBigUInt64LE(4));
				const tarBytes = Number(stdout.readBigUInt64LE(12));
				if (Number.isSafeInteger(size) && Number.isSafeInteger(tarBytes) && tarBytes >= size + 512) {
					return { size, tarBytes };
				}
			}
		} catch {
			signal.throwIfAborted();
		}
	}
	let tarBytes = 512;
	const size = await measureTurboFileDirectory(path, () => signal.throwIfAborted(), bytes => tarBytes += 512 + Math.ceil(bytes / 512) * 512);
	return { size, tarBytes };
}

/** One batch for the entire walk. Nested directories never multiply the number of stat requests. */
export async function measureTurboFileDirectory(path: string, checkCanceled?: () => void, onEntry?: (bytes: number) => void): Promise<number> {
	let total = 0;
	const files: string[] = [];
	const limit = availableParallelism() <= 4 || freemem() < 2 * 1024 ** 3 ? 4 : 16;
	const flush = async () => {
		checkCanceled?.();
		for (const info of await Promise.all(files.map(file => stat(file)))) {
			total += info.size;
			onEntry?.(info.size);
		}
		files.length = 0;
	};
	const walk = async (parent: string): Promise<void> => {
		checkCanceled?.();
		for await (const entry of await opendir(parent)) {
			if (entry.isDirectory()) {
				onEntry?.(0);
				await walk(join(parent, entry.name));
			} else if (entry.isFile()) {
				files.push(join(parent, entry.name));
				if (files.length === limit) {
					await flush();
				}
			}
		}
	};
	await walk(path);
	await flush();
	return total;
}

/** Only run the bundled reader for local Windows paths. Never search PATH or the browsed folder. */
export async function tryReadTurboFileWindowsDirectory(appRoot: string | undefined, path: string, namesOnly: boolean): Promise<ITurboFileFileEntry[] | undefined> {
	if (process.platform !== 'win32' || process.arch !== 'x64' || !appRoot || !isAbsolute(appRoot) || !/^[a-z]:[\\/]/i.test(path)) {
		return undefined;
	}
	try {
		const executable = join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe');
		const { stdout } = await runDirectoryReader(executable, [path], {
			encoding: 'buffer', windowsHide: true, timeout: 10000, maxBuffer: 64 * 1024 * 1024
		});
		return parseTurboFileWindowsDirectory(stdout, path, namesOnly);
	} catch {
		// Missing binary, unsupported reparse point, access failure or incomplete output.
		return undefined;
	}
}

// scripts/turbofile-directory.rs writes TFD1, variable-length records and a final record count.
// Reject the entire response on any error so navigation never displays a partial directory.
export function parseTurboFileWindowsDirectory(data: Buffer, path: string, namesOnly: boolean): ITurboFileFileEntry[] | undefined {
	const end = data.length - 4;
	if (end < 4 || data.toString('latin1', 0, 4) !== 'TFD1') {
		return undefined;
	}
	const entries: ITurboFileFileEntry[] = [];
	for (let offset = 4; offset < end;) {
		if (offset + 19 > end) {
			return undefined;
		}
		const length = data.readUInt16LE(offset);
		const kind = data[offset + 2];
		const size = data.readDoubleLE(offset + 3);
		const modified = data.readDoubleLE(offset + 11);
		offset += 19;
		if (!length || offset + length > end || kind > 1 || !Number.isFinite(size) || size < 0 || !Number.isFinite(modified)) {
			return undefined;
		}
		const name = data.toString('utf8', offset, offset + length);
		// Only round-trip names containing a potential UTF-8 replacement character.
		if (name.includes('\uFFFD') && !Buffer.from(name).equals(data.subarray(offset, offset + length))) {
			return undefined;
		}
		if (name === '.' || name === '..' || /[\\/\0]/.test(name)) {
			return undefined;
		}
		entries.push({ name, path: join(path, name), type: kind ? 'directory' : 'file', size: namesOnly ? 0 : size, modified: namesOnly ? 0 : modified });
		offset += length;
	}
	return data.readUInt32LE(end) === entries.length ? entries : undefined;
}

/** Results are provisional until both the record count and process exit are verified. */
export async function tryScanTurboFileUpload(appRoot: string | undefined, root: string, signal: AbortSignal, accept: (relative: string, type: 'F' | 'D' | 'E', bytes: number) => void): Promise<boolean> {
	if (process.platform !== 'win32' || process.arch !== 'x64' || !appRoot || !isAbsolute(appRoot) || !/^[a-z]:[\\/]/i.test(root) || signal.aborted) {
		return false;
	}
	const child = spawn(join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe'), ['--transfer', root], {
		windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal
	});
	const finished = new Promise<boolean>(resolve => {
		child.once('error', () => resolve(false));
		child.once('close', code => resolve(code === 0));
	});
	let count = 0;
	let header = false;
	let done = false;
	let tail = '';
	try {
		child.stdout.setEncoding('utf8');
		for await (const chunk of child.stdout) {
			const records = (tail + chunk).split('\0');
			tail = records.pop()!;
			if (tail.length > 128 * 1024 || signal.aborted) {
				return false;
			}
			for (const record of records) {
				if (!header) {
					if (record !== 'TFT1') { return false; }
					header = true;
					continue;
				}
				if (done) { return false; }
				const kind = record[0];
				if (kind === '!') {
					if (record !== '!' + count) { return false; }
					done = true;
					continue;
				}
				if (kind !== 'F' && kind !== 'D' && kind !== 'E') { return false; }
				const separator = kind === 'F' ? record.indexOf('\t') : 0;
				const bytes = kind === 'F' ? Number(record.slice(1, separator)) : 0;
				const relative = record.slice(separator + 1).replace(/\\/g, '/');
				if ((kind === 'F' && separator < 2) || !Number.isSafeInteger(bytes) || bytes < 0 || /[:\uFFFD]|(?:^|\/)\.{0,2}(?:\/|$)/.test(relative)) {
					return false;
				}
				accept(relative, kind, bytes);
				count++;
			}
		}
		return done && !tail && await finished && !signal.aborted;
	} catch {
		return false;
	} finally {
		if (child.exitCode === null && !child.killed) { child.kill(); }
	}
}
