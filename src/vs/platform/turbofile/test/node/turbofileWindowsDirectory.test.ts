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
import { fitsTurboFileTarBudget, measureTurboFileDirectory, measureTurboFileProgressSize, parseTurboFileWindowsDirectory, tryMeasureTurboFileWindowsDirectory, tryReadTurboFileWindowsDirectory, tryScanTurboFileUpload } from '../../node/turbofileWindowsDirectory.js';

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
		test('upload plans restore each parent prefix and decline oversized entry counts', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'turbofile-plan-'));
			try {
				await fs.mkdir(join(dir, '子目录', 'nested'), { recursive: true });
				await fs.mkdir(join(dir, 'empty'));
				await fs.writeFile(join(dir, '子目录', 'nested', 'first'), '1');
				await fs.writeFile(join(dir, '子目录', 'second'), '22');
				await fs.writeFile(join(dir, 'third'), '333');
				const plan: string[] = [];
				const signal = new AbortController().signal;
				assert.ok(await tryScanTurboFileUpload(process.cwd(), dir, signal, (name, type, size) => plan.push(type + size + name)));
				assert.deepStrictEqual(plan.sort(), ['D0子目录', 'D0子目录/nested', 'E0empty', 'F1子目录/nested/first', 'F2子目录/second', 'F3third'].sort());
				for (let i = 0; i < 506; i += 32) {
					await Promise.all(Array.from({ length: Math.min(32, 506 - i) }, (_, offset) => fs.writeFile(join(dir, String(i + offset)), '')));
				}
				assert.ok(await fitsTurboFileTarBudget(process.cwd(), dir, 7, 5000, signal));
				await fs.writeFile(join(dir, 'extra'), '');
				assert.strictEqual(await fitsTurboFileTarBudget(process.cwd(), dir, 7, 5000, signal), false);
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});

		test('progress totals include nested and hidden files and reject partial native scans', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'turbofile-size-'));
			try {
				const nested = join(dir, '目录', 'nested');
				await fs.mkdir(nested, { recursive: true });
				await fs.writeFile(join(dir, '.dot'), 'abc');
				await Promise.all(Array.from({ length: 53 }, (_, i) => fs.writeFile(join(nested, String(i)), '1234')));
				assert.strictEqual(await tryMeasureTurboFileWindowsDirectory(process.cwd(), dir), 215);
				const signal = new AbortController().signal;
				const records = 3 * 512 + 54 * 1024;
				assert.deepStrictEqual(await measureTurboFileProgressSize(process.cwd(), dir, signal), { size: 215, tarBytes: records + 55 * 1024 });
				assert.deepStrictEqual(await measureTurboFileProgressSize(undefined, dir, signal), { size: 215, tarBytes: records });
				await assert.rejects(measureTurboFileProgressSize(process.cwd(), dir, AbortSignal.abort()), { name: 'AbortError' });
				assert.strictEqual(await measureTurboFileDirectory(dir), 215);
				const fits = (limit: number, signal = new AbortController().signal) => fitsTurboFileTarBudget(process.cwd(), dir, limit, 5000, signal);
				assert.strictEqual(await fits(216), true);
				assert.strictEqual(await fits(215), false);
				assert.strictEqual(await fits(216, AbortSignal.abort()), false);
				await assert.rejects(measureTurboFileDirectory(dir, () => { throw new Error('canceled'); }), /canceled/);
				await fs.symlink(nested, join(dir, 'link'), 'junction');
				assert.strictEqual(await fits(216), false);
				assert.strictEqual(await tryMeasureTurboFileWindowsDirectory(process.cwd(), dir), undefined);
				assert.strictEqual(await measureTurboFileDirectory(dir), 215);
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});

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
				const plan: string[] = [];
				assert.strictEqual(await tryMeasureTurboFileWindowsDirectory(process.cwd(), dir), 9);
				const controller = new AbortController();
				assert.strictEqual(await tryScanTurboFileUpload(process.cwd(), dir, controller.signal, (name, type, size) => plan.push(type + size + name)), true);
				assert.deepStrictEqual(plan.sort(), ['E0📁 文件夹', 'F32 图片.png', 'F0.dotfile', 'F6hidden.jpg'].sort());
				controller.abort();
				assert.strictEqual(await tryScanTurboFileUpload(process.cwd(), dir, controller.signal, () => assert.fail()), false);
				await fs.symlink(join(dir, names[0]), join(dir, 'link'), 'junction');
				assert.strictEqual(await tryReadTurboFileWindowsDirectory(process.cwd(), dir, false), undefined);
				assert.strictEqual(await tryScanTurboFileUpload(process.cwd(), dir, new AbortController().signal, () => {}), false);
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});
	}
});
