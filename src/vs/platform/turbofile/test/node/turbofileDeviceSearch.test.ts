/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { ITurboFileDeviceSearchUpdate } from '../../common/turbofile.js';
import { TurboFileDeviceSearch } from '../../node/turbofileDeviceSearch.js';

suite('TurboFile recursive folder search', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const entry = (name: string, directory = false, link = false) => ({ name, isDirectory: () => directory, isSymbolicLink: () => link });
	const setupSearch = (query: string, hidden = false) => {
		const controller = new AbortController();
		const updates: ITurboFileDeviceSearchUpdate[] = [];
		const search = new TurboFileDeviceSearch(query, hidden, controller.signal, update => updates.push(update));
		return { controller, updates, search };
	};

	test('Linux reader keeps all user input off the shell and accepts split frames inside the root only', async () => {
		const { search, updates } = setupSearch('中文 INDEX', true);
		const root = "/tmp/$(echo 'hello')/data";
		assert.ok(await search.tryLinux(process.cwd(), root, async (command, input, output) => {
			assert.ok(!command.includes(root) && !command.includes('index'));
			const binary = await fs.readFile(join(process.cwd(), 'resources/turbofile/search-linux-x64.gz'));
			assert.ok(input.subarray(0, binary.length).equals(binary));
			assert.deepStrictEqual(input.subarray(binary.length).toString().split('\0'), [root, '1000', '1', '中文 index']);
			output(JSON.stringify(root + '/index中文.txt').slice(0, -2));
			output('t"\n"/tmp/index中文"\nfalse\n');
		}));
		search.flush(true);
		assert.strictEqual(updates[0].scanned, undefined);
		assert.deepStrictEqual(updates.flatMap(u => u.hits), [{ name: 'index中文.txt', parent: root }]);
	});

	test('Linux reader can fall back before the first result and avoids launching after cancellation', async () => {
		const { search, controller } = setupSearch('abc');
		assert.strictEqual(await search.tryLinux(process.cwd(), '/home', async () => { throw new Error('noexec'); }), false);
		assert.strictEqual(await search.tryLinux(process.cwd(), 'relative', async () => assert.fail()), false);
		controller.abort();
		assert.strictEqual(await search.tryLinux(process.cwd(), '/home', async () => assert.fail()), true);
	});

	test('starts at the current folder, retains duplicate names and skips junctions and hidden subtrees', async () => {
		const { search, updates } = setupSearch('茶籽 PNG');
		const visited: string[] = [];
		await search.walk('D:/images', true, async parent => {
			visited.push(parent);
			return parent === 'D:\\images' ? [entry('茶油籽.png'), entry('sub', true), entry('loop', true, true), entry('.hidden', true), entry('$Recycle.Bin', true)]
				: [entry('茶油籽.png'), entry('茶籽.jpg')];
		}, 4);
		search.flush(true);
		assert.deepStrictEqual(visited, ['D:\\images', 'D:\\images\\sub']);
		assert.deepStrictEqual(updates.flatMap(update => update.hits.map(hit => hit.parent)), visited);
		assert.ok(updates.at(-1)?.done);
		assert.strictEqual(updates.at(-1)?.scanned, 5);
	});

	test('SFTP fallback stays below the current directory even when the root is unreadable', async () => {
		const { search, updates } = setupSearch('test');
		const visited: string[] = [];
		const root = '/home/项目 a';
		assert.strictEqual(await search.tryPosix(root, async () => { throw new Error('no python'); }), false);
		await search.walk(root, false, async directory => {
			visited.push(directory);
			return directory === root ? [entry('sub', true), entry('..', true), entry('link', true, true)] : [entry('test.jpg')];
		}, 3);
		search.flush(true);
		assert.deepStrictEqual(visited, [root, root + '/sub']);
		assert.deepStrictEqual(updates.flatMap(update => update.hits), [{ parent: root + '/sub', name: 'test.jpg' }]);
		await assert.rejects(search.walk(root, false, async directory => {
			visited.push(directory);
			throw new Error('permission denied');
		}, 3), /permission denied/);
		assert.deepStrictEqual(visited, [root, root + '/sub', root]);
	});

	test('skips protected roots, malformed names and unreadable folders while finding directories', async () => {
		const { search, updates } = setupSearch('tool', true);
		const visited: string[] = [];
		await search.walk('/', false, async parent => {
			visited.push(parent);
			if (parent === '/') {
				return ['dev', 'proc', 'sys', 'run', 'forbidden', '.tools', '..', 'bad/path'].map(name => entry(name, true));
			}
			if (parent === '/forbidden') {
				throw new Error('permission denied');
			}
			return [entry('t_o_o_l.sh')];
		}, 3);
		search.flush(true);
		assert.deepStrictEqual(visited.sort(), ['/', '/.tools', '/forbidden']);
		assert.deepStrictEqual(updates.flatMap(update => update.hits.map(hit => hit.name)), ['.tools', 't_o_o_l.sh']);
		assert.ok(updates.at(-1)?.skipped);
	});

	test('blank input and cancelled scans do no more work, including late replies', async () => {
		for (const text of [' ', 'test']) {
			const { controller, search, updates } = setupSearch(text);
			let calls = 0;
			await search.walk('/', false, async () => {
				calls++;
				controller.abort();
				return [entry('test', true)];
			}, 3);
			assert.strictEqual(calls, text.trim() ? 1 : 0);
			assert.deepStrictEqual(updates, []);
		}
	});

	test('caps broad results and stops descending', async () => {
		const { search, updates } = setupSearch('im');
		let calls = 0;
		await search.walk('/', false, async () => {
			calls++;
			return Array.from({ length: 16000 }, (_, i) => entry('image' + i, true));
		}, 2);
		search.flush(true);
		assert.strictEqual(calls, 1);
		assert.strictEqual(updates.flatMap(update => update.hits).length, 1000);
		assert.ok(updates.at(-1)?.limited);
	});

	test('declines invalid roots and a missing helper without starting a device-wide scan', async () => {
		const { search, updates } = setupSearch('file');
		for (const folder of ['', 'relative']) {
			assert.strictEqual(await search.tryWindows(process.cwd(), folder), false);
			assert.strictEqual(await search.tryPosix(folder, async () => assert.fail()), false);
			await assert.rejects(search.walk(folder, false, async () => assert.fail(), 3), /Invalid search folder/);
		}
		assert.strictEqual(await search.tryWindows(join(process.cwd(), 'missing-app'), process.cwd()), false);
		assert.deepStrictEqual(updates, []);
	});

	if (process.platform === 'win32' && process.arch === 'x64') {
		test('Rust publishes the first result immediately and flushes incomplete batches in sibling directories', async () => {
			const root = await fs.mkdtemp(join(tmpdir(), 'turbofile-batches-'));
			try {
				const expected: string[] = [];
				for (const folder of ['one', 'two']) {
					const dir = join(root, folder);
					await fs.mkdir(dir);
					for (let i = 0; i < 37; i++) {
						const file = join(dir, `样本-${i}.png`);
						await fs.writeFile(file, '');
						expected.push(file);
					}
				}
				const { search, updates } = setupSearch('png');
				assert.ok(await search.tryWindows(process.cwd(), root));
				assert.strictEqual(updates[0].hits.length, 1);
				search.flush(true);
				assert.strictEqual(updates.at(-1)?.scanned, expected.length + 2);
				assert.deepStrictEqual(updates.flatMap(update => update.hits.map(hit => join(hit.parent, hit.name))).sort(), expected.sort());
			} finally {
				await fs.rm(root, { recursive: true, force: true });
			}
		});

		test('Rust searches only the selected tree, preserving Unicode and skipping adjacent folders and junctions', async () => {
			const temp = await fs.mkdtemp(join(tmpdir(), 'turbofile 搜索 & '));
			const root = join(temp, 'one');
			const folders = [root, join(root, 'two')];
			try {
				const file = '茶油籽 & 图🌾.PNG';
				for (const folder of [...folders, join(temp, 'outside')]) {
					await fs.mkdir(folder);
					await fs.writeFile(join(folder, file), '');
					await fs.writeFile(join(folder, '.' + file), '');
				}
				await fs.symlink(join(temp, 'outside'), join(root, 'link'), 'junction');
				for (const hidden of [false, true]) {
					const { search, updates } = setupSearch('茶籽 & 🌾 png', hidden);
					assert.ok(await search.tryWindows(process.cwd(), root));
					search.flush(true);
					const paths = updates.flatMap(update => update.hits.map(hit => join(hit.parent, hit.name)));
					assert.deepStrictEqual(paths.sort(), folders.flatMap(folder => (hidden ? [file, '.' + file] : [file]).map(name => join(folder, name))).sort());
				}
			} finally {
				await fs.rm(temp, { recursive: true, force: true });
			}
		});

		test('aborting after the first streamed hit suppresses all later results', async () => {
			const controller = new AbortController();
			const updates: ITurboFileDeviceSearchUpdate[] = [];
			const search = new TurboFileDeviceSearch('ts', false, controller.signal, event => {
				updates.push(event);
				controller.abort();
			});
			const root = join(process.cwd(), 'src', 'vs');
			assert.ok(await search.tryWindows(process.cwd(), root));
			search.flush(true);
			assert.strictEqual(updates.length, 1);
			assert.strictEqual(updates[0].hits.length, 1);
		});
	}

	test('publishes scan progress without hits and ignores duplicate, decreasing and malformed counters', async () => {
		const { search, updates } = setupSearch('missing');
		assert.ok(await search.tryPosix('/test', async (_, output) => {
			output('!sca');
			output('n:3200\n');
			search.flush();
			output('!scan:3200\n!scan:5\n!scan:-2\n!scan:invalid\n');
			search.flush();
			output('!scan:7654\nfalse\n');
		}));
		search.flush(true);
		assert.deepStrictEqual(updates.map(update => [update.hits.length, update.scanned, update.done]), [[0, 3200, false], [0, 7654, true]]);
	});

	test('SSH results span chunks, validate absolute paths and fall back only before hits', async () => {
		const { search, updates } = setupSearch('籽 png');
		assert.strictEqual(await search.tryPosix('/', async () => { throw new Error('no python'); }), false);
		assert.strictEqual(await search.tryPosix('/home/data', async (input, output) => {
			assert.deepStrictEqual(JSON.parse(input.toString())[0], ['籽', 'png']);
			assert.strictEqual(JSON.parse(input.toString())[3], '/home/data');
			output('banner\n"/home/data/../籽.png"\n"/home/database/籽.png"\n"/home/data/sub/\\u7');
			output('c7d.png"\ntrue\n');
		}), true);
		search.flush(true);
		assert.deepStrictEqual(updates.flatMap(update => update.hits), [{ parent: '/home/data/sub', name: '籽.png' }]);
		assert.ok(updates.at(-1)?.skipped);
	});
});
