/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { TurboFilePaneSearch } from '../../common/turbofilePaneSearch.js';

suite('TurboFilePaneSearch', () => {
	const module = new WebAssembly.Module(new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'resources/turbofile/paneSearch.wasm'))));
	const names = ['t_o_o_l_s', 'myTOOLS', 'Tools.bak', 'tools', 'toolset', 'yolov5-InstanceAug-reg', 'qingwei_docker.sh', '油茶籽_2026.png', '茶油籽🌾.PNG', 'YoloV5n.pt'];
	test('an unavailable or incompatible accelerator preserves fallback search', () => {
		const search = new TurboFilePaneSearch(names.map(name => ({ name })));
		const empty = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
		assert.strictEqual(search.accelerate(empty), false);
		assert.deepStrictEqual(search.find('qw dk'), [6]);
	});

	for (const rust of [false, true]) {
		const mode = rust ? 'Rust' : 'TypeScript';
		const search = new TurboFilePaneSearch(names.map(name => ({ name })));
		if (rust) {
			assert.ok(search.accelerate(module));
		}
		test(mode + ' orders exact, prefix, substring and skipped characters stably', () => {
			assert.deepStrictEqual(search.find(' TOOLS '), [3, 2, 4, 1, 0]);
			assert.deepStrictEqual(search.find('qw_dk'), [6]);
			assert.deepStrictEqual(search.find('DOCKER'), [6]);
			assert.deepStrictEqual(search.find('pt yolo'), [9]);
			assert.deepStrictEqual(search.find('yolo   rEg'), [5]);
			assert.deepStrictEqual(search.find('油籽 png'), [8, 7]);
			assert.deepStrictEqual(search.find('🌾'), [8]);
			assert.deepStrictEqual(search.find('*.exe'), []);
			assert.deepStrictEqual(search.find(''), undefined);
		});
		test(mode + ' highlights matches in label order and merges overlap', () => {
			search.find('reg yolo olo');
			assert.deepStrictEqual(search.highlights(5, names[5]), [{ start: 0, end: 4 }, { start: names[5].length - 3, end: names[5].length }]);
		});
		test(mode + ' narrows all pages in pane order and rescans on edits or overflow', () => {
			const items = Array.from({ length: 4096 }, (_, i) => ({ name: i < 300 ? 'xaz' + i : 'other' + i }));
			items[300].name = 'az';
			items[301].name = 'xaz茶籽.png';
			const picker = new TurboFilePaneSearch(items);
			if (rust) {
				assert.ok(picker.accelerate(module));
			}
			assert.strictEqual(picker.find('a')?.[0], 300);
			assert.deepStrictEqual(picker.find(' A   z '), Array.from({ length: 302 }, (_, i) => i));
			assert.deepStrictEqual(picker.find('a z 茶籽'), [301]);
			assert.deepStrictEqual(picker.find('a z 茶籽 xxxxx'), []);
			assert.deepStrictEqual(picker.find('a z 茶籽 xxxxxx'), []);
			assert.deepStrictEqual(picker.find('a z 茶'), [301]);
			assert.deepStrictEqual(picker.find('other4095'), [4095]);
			assert.strictEqual(picker.find(''), undefined);
			assert.strictEqual(picker.find('other')?.length, 3794);
			assert.deepStrictEqual(picker.find('other4095'), [4095]);
		});
	}

	test('Rust prefers a later contiguous hit and accepts a full 1024-unit multi-term query', () => {
		const search = new TurboFilePaneSearch(['a-b-c', 'a-b-abc', 'abc.zip', 'abc'].map(name => ({ name })));
		assert.ok(search.accelerate(module));
		assert.deepStrictEqual(search.find('abc'), [3, 2, 1, 0]);
		assert.deepStrictEqual(search.find('a '.repeat(511) + 'ab'), [2, 3, 1, 0]);
	});

	test('multi-page results agree across engines including Unicode, long queries and memory growth', () => {
		const items = Array.from({ length: 25001 }, (_, i) => ({ name: names[i % names.length] + i }));
		const baseline = new TurboFilePaneSearch(items);
		const fast = new TurboFilePaneSearch(items);
		assert.ok(fast.accelerate(module));
		for (const query of ['2', '2026', '籽 png', 'qw_dk', 'pt yolo', '🌾', 'x'.repeat(2048), 'yolo', '']) {
			assert.deepStrictEqual(fast.find(query), baseline.find(query));
		}
	});
});
