/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { open, readFile } from 'fs/promises';
import { VSBuffer } from '../../../base/common/buffer.js';
import { join } from '../../../base/common/path.js';
import type { TurboFileImageBatchPacket } from '../common/turbofile.js';

const outputCapacity = 1024 * 1024;
const maxInput = 8 * 1024 * 1024;

/** Zero denotes a names-only listing. Stat the open handle in that case only.
 * A changed or short file goes through the normal reader instead. */
export async function readGridSource(path: string, size: number, limit = maxInput): Promise<Buffer | undefined> {
	const maxBytes = Math.min(limit, maxInput);
	if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
		return undefined;
	}
	const file = await open(path, 'r');
	try {
		if (size === 0) {
			const info = await file.stat();
			if (!info.isFile() || info.size <= 0 || info.size > maxBytes) {
				return undefined;
			}
			size = info.size;
		}
		const data = Buffer.allocUnsafe(size + 1);
		const { bytesRead } = await file.read(data, 0, data.length, 0);
		return bytesRead === size ? data.subarray(0, size) : undefined;
	} finally {
		await file.close();
	}
}

// Pass small static RGB PNGs to Chromium without a decode/resize/re-encode.
// Keep animated and transparent images on the existing thumbnail path.
function gridPng(path: string, data: Buffer): TurboFileImageBatchPacket | undefined {
	if (data.length < 33 || data.readUInt32BE(0) !== 0x89504e47 || data.readUInt32BE(4) !== 0x0d0a1a0a
		|| data.readUInt32BE(8) !== 13 || data.readUInt32BE(12) !== 0x49484452 || data[24] !== 8 || data[25] !== 2) {
		return undefined;
	}
	const originalWidth = data.readUInt32BE(16);
	const originalHeight = data.readUInt32BE(20);
	if (!originalWidth || !originalHeight || originalWidth * originalHeight > 512 * 1024 || originalWidth > 8192 || originalHeight > 8192) {
		return undefined;
	}
	for (let offset = 33; offset + 12 <= data.length;) {
		const end = offset + 12 + data.readUInt32BE(offset);
		const type = data.readUInt32BE(offset + 4);
		if (end > data.length || type === 0x6163544c /* acTL */ || type === 0x74524e53 /* tRNS */) {
			return undefined;
		}
		if (type === 0x49444154 /* IDAT */) {
			return [{ path, ok: true, mime: 'image/png', originalWidth, originalHeight }, VSBuffer.wrap(data)];
		}
		offset = end;
	}
	return undefined;
}

/** Each call owns its result. The WebAssembly memory is reused synchronously. */
export class TurboFileBmpThumbnails {
	private instance?: Promise<WebAssembly.Instance | undefined>;

	prepare(appRoot: string): Promise<WebAssembly.Instance | undefined> {
		return this.instance ??= readFile(join(appRoot, 'resources', 'turbofile', 'gridBmp.wasm'))
			.then(bytes => WebAssembly.instantiate(bytes))
			.then(result => result.instance, () => undefined);
	}

	async readLocal(appRoot: string, path: string, width: number, size: number, firstBatch: boolean): Promise<TurboFileImageBatchPacket | undefined> {
		const bmp = /\.bmp$/i.test(path);
		if (!bmp && !/\.png$/i.test(path)) {
			return undefined;
		}
		if (bmp) {
			void this.prepare(appRoot);
		}
		const data = await readGridSource(path, size, bmp ? maxInput : 320 * 1024);
		if (!data) {
			return undefined;
		}
		const packet = bmp ? await this.scale(appRoot, path, data, width) : gridPng(path, data);
		if (!Array.isArray(packet)) {
			return packet;
		}
		const [metadata, bytes] = packet;
		// Data URLs avoid a Blob registration round trip. Bound the extra string
		// allocation for large grids after the initial reads have been dispatched.
		if (bytes.byteLength <= (firstBatch ? 320 : 48) * 1024) {
			const view = bytes.buffer;
			return { ...metadata, content: Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64') };
		}
		return packet;
	}

	async scale(appRoot: string, path: string, data: Buffer, width: number): Promise<TurboFileImageBatchPacket | undefined> {
		if (data.length < 54 || data.length > maxInput || !Number.isInteger(width) || width < 64 || width > 640) {
			return undefined;
		}
		const instance = await this.prepare(appRoot);
		if (!instance) {
			return undefined;
		}
		const { memory, __heap_base: base, thumbnail } = instance.exports as {
			memory: WebAssembly.Memory;
			__heap_base: WebAssembly.Global;
			thumbnail(input: number, length: number, width: number, output: number): number;
		};
		const input = Number(base.value);
		const output = input + data.length;
		const missing = output + outputCapacity - memory.buffer.byteLength;
		if (missing > 0) {
			memory.grow(Math.ceil(missing / 65536));
		}
		new Uint8Array(memory.buffer, input, data.length).set(data);
		const length = thumbnail(input, data.length, width, output);
		if (length < 54 || length > outputCapacity) {
			return undefined;
		}
		const bytes = Buffer.from(new Uint8Array(memory.buffer, output, length));
		return [{
			width: bytes.readUInt32LE(18), height: bytes.readUInt32LE(22),
			path, ok: true, mime: 'image/bmp', originalWidth: data.readUInt32LE(18), originalHeight: Math.abs(data.readInt32LE(22))
		}, VSBuffer.wrap(bytes)];
	}
}
