/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { readGridSource, TurboFileBmpThumbnails } from '../../node/turbofileBmpThumbnails.js';
import { join } from '../../../../base/common/path.js';

suite('TurboFile Rust grid thumbnails', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function source(topDown: boolean, bpp: number): Buffer {
		const width = 1025, height = 193;
		const stride = (width * bpp + 3) & ~3;
		const bytes = Buffer.alloc(54 + stride * height);
		bytes.write('BM');
		bytes.writeUInt32LE(bytes.length, 2);
		bytes.writeUInt32LE(54, 10);
		bytes.writeUInt32LE(40, 14);
		bytes.writeUInt32LE(width, 18);
		bytes.writeInt32LE(topDown ? -height : height, 22);
		bytes.writeUInt16LE(1, 26);
		bytes.writeUInt16LE(8 * bpp, 28);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const offset = 54 + (topDown ? y : height - y - 1) * stride + x * bpp;
				bytes[offset] = x;
				bytes[offset + 1] = y;
				bytes[offset + 2] = x + y;
			}
		}
		return bytes;
	}

	test('matches the old sampling coordinates, padding and orientation and retains independent buffers', async () => {
		const reader = new TurboFileBmpThumbnails();
		const all = await Promise.all([3, 4].flatMap(bpp => [true, false].map(topDown =>
			reader.scale(process.cwd(), '茶籽.bmp', source(topDown, bpp), 197))));
		for (const packet of all) {
			assert.ok(Array.isArray(packet));
			const [info, value] = packet;
			assert.strictEqual(info.originalWidth, 1025);
			assert.strictEqual(info.originalHeight, 193);
			const w = value.readUInt32LE(18), h = value.readUInt32LE(22);
			assert.strictEqual(w, 197);
			assert.strictEqual(h, 37);
			for (let y = 0; y < h; y++) {
				for (let x = 0; x < w; x++) {
					const offset: number = 54 + (h - 1 - y) * ((w * 3 + 3) & ~3) + x * 3;
					const sx = Math.floor((x + 0.5) * 1025 / w);
					const sy = Math.floor((y + 0.5) * 193 / h);
					assert.strictEqual(value.buffer[offset], sx & 255);
					assert.strictEqual(value.buffer[offset + 1], sy);
					assert.strictEqual(value.buffer[offset + 2], (sx + sy) & 255);
				}
			}
		}
		assert.ok(Array.isArray(all[0]) && Array.isArray(all[1]));
		assert.notStrictEqual(all[0][1].buffer, all[1][1].buffer);
	});

	test('falls back for missing modules, invalid geometry, compressed and truncated input', async () => {
		const data = source(true, 3);
		assert.strictEqual(await new TurboFileBmpThumbnails().scale(join(process.cwd(), 'missing'), 'a.bmp', data, 192), undefined);
		const reader = new TurboFileBmpThumbnails();
		assert.strictEqual(await reader.scale(process.cwd(), 'a.bmp', data.subarray(0, -1), 192), undefined);
		for (const offset of [10, 14, 18, 22, 26, 30]) {
			const broken = Buffer.from(data);
			broken.writeUInt32LE(0x7fffffff, offset);
			assert.strictEqual(await reader.scale(process.cwd(), 'a.bmp', broken, 192), undefined);
		}
	});

	test('delivers initial thumbnails inline, bounds later payloads, and excludes animation', async () => {
		const reader = new TurboFileBmpThumbnails();
		const dir = await fs.mkdtemp(join(tmpdir(), 'turbofile-grid-'));
		try {
			const bmp = join(dir, '图.bmp');
			const data = source(false, 3);
			await fs.writeFile(bmp, data);
			const first = await reader.readLocal(process.cwd(), bmp, 384, 0, true);
			const next = await reader.readLocal(process.cwd(), bmp, 384, data.length, false);
			assert.ok(first && !Array.isArray(first) && first.content);
			assert.ok(Array.isArray(next));
			assert.strictEqual(first.width, next[1].readUInt32LE(18));
			assert.deepStrictEqual(Buffer.from(first.content, 'base64'), next[1].buffer);
			const png = join(dir, '图.png');
			const header = Buffer.alloc(64);
			header.write('89504e470d0a1a0a0000000d4948445200000400000000c00802', 'hex');
			header.write('IDAT', 49);
			for (const type of ['acTL', 'tRNS', 'sRGB']) {
				header.write(type, 37);
				await fs.writeFile(png, header);
				const packet = await reader.readLocal(process.cwd(), png, 192, 0, true);
				assert.strictEqual(!!packet, type === 'sRGB');
			}
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	test('resolves names-only listing sizes within the same input budget', async () => {
		const path = join(process.cwd(), 'resources/turbofile/gridBmp.wasm');
		const data = await readGridSource(path, 0);
		assert.ok(data);
		assert.deepStrictEqual(await readGridSource(path, data.length), data);
		assert.strictEqual(await readGridSource(path, 0, data.length - 1), undefined);
	});

	test('rejects a mismatched listing size before decoding', async () => {
		const path = join(process.cwd(), 'resources/turbofile/gridBmp.wasm');
		assert.strictEqual(await readGridSource(path, 8), undefined);
		assert.strictEqual(await readGridSource(path, 65536), undefined);
	});
});
