/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseTurboFileWindowsDirectory, tryReadTurboFileWindowsDirectory } from '../../node/turbofileWindowsDirectory.js';

suite('TurboFile Windows directory reader', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function record(name: string): Buffer {
		const length = Buffer.byteLength(name);
		const data = Buffer.alloc(4 + 19 + length + 4);
		data.write('TFD1');
		data.writeUInt16LE(length, 4);
		data.writeDoubleLE(4294967297, 7);
		data.writeDoubleLE(1720540712345.25, 15);
		data.write(name, 23);
		data.writeUInt32LE(1, data.length - 4);
		return data;
	}

	test('keeps large sizes, sub-millisecond timestamps and Unicode paths, with a names-only mode', () => {
		const name = '测试 22🌳.png';
		const item = { name, path: join('images', name), type: 'file' };
		assert.deepStrictEqual(parseTurboFileWindowsDirectory(record(name), 'images', false), [{ ...item, size: 4294967297, modified: 1720540712345.25 }]);
		assert.deepStrictEqual(parseTurboFileWindowsDirectory(record(name), 'images', true), [{ ...item, size: 0, modified: 0 }]);
		assert.deepStrictEqual(parseTurboFileWindowsDirectory(Buffer.from('TFD1\0\0\0\0'), 'images', true), []);
	});

	test('rejects truncated output, invalid flags, unsafe names and inconsistent counts', () => {
		const valid = record('1.jpg');
		for (let i = 0; i < valid.length; i++) {
			assert.strictEqual(parseTurboFileWindowsDirectory(valid.subarray(0, i), 'images', false), undefined);
		}
		for (const offset of [0, 4, 6, 23, valid.length - 4]) {
			const corrupt = Buffer.from(valid);
			corrupt[offset] = 255;
			assert.strictEqual(parseTurboFileWindowsDirectory(corrupt, 'images', true), undefined);
		}
		for (const name of ['', '.', '..', 'x/y', 'x\\y', 'x\0y']) {
			assert.strictEqual(parseTurboFileWindowsDirectory(record(name), 'images', false), undefined);
		}
	});

	test('unavailable reader, relative paths and UNC paths defer to the existing reader', async () => {
		assert.strictEqual(await tryReadTurboFileWindowsDirectory(undefined, process.cwd(), false), undefined);
		assert.strictEqual(await tryReadTurboFileWindowsDirectory(process.cwd(), '.', false), undefined);
		assert.strictEqual(await tryReadTurboFileWindowsDirectory(process.cwd(), '\\\\host\\share', true), undefined);
	});

	if (process.platform === 'win32' && process.arch === 'x64') {
		test('bundled reader agrees with Node for visible files and directories and falls back on junctions', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'turbofile 目录 & '));
			try {
				const names = ['📁 文件夹', '2 图片.png', '.dotfile'];
				await fs.mkdir(join(dir, names[0]));
				await fs.writeFile(join(dir, names[1]), '123');
				await fs.writeFile(join(dir, names[2]), '');
				const hidden = join(dir, 'hidden.jpg');
				await fs.writeFile(hidden, 'hidden');
				await promisify(execFile)('attrib.exe', ['+h', hidden], { windowsHide: true });
				for (const namesOnly of [false, true]) {
					const actual = await tryReadTurboFileWindowsDirectory(process.cwd(), dir, namesOnly);
					assert.ok(actual);
					assert.strictEqual(actual.length, names.length);
					for (const name of names) {
						const path = join(dir, name);
						const stats = await fs.lstat(path);
						assert.deepStrictEqual(actual.find(entry => entry.name === name), {
							name, path, type: stats.isDirectory() ? 'directory' : 'file',
							size: namesOnly ? 0 : stats.size, modified: namesOnly ? 0 : stats.mtimeMs
						});
					}
				}
				await fs.symlink(join(dir, names[0]), join(dir, 'link'), 'junction');
				assert.strictEqual(await tryReadTurboFileWindowsDirectory(process.cwd(), dir, false), undefined);
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});
	}
});
