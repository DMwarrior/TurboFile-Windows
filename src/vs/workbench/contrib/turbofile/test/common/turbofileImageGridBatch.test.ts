/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getTurboFileGridBatchSlots, getTurboFileGridParallelism, orderGridThumbnails, planTurboFileGridBatches, TurboFileGridLoadLimit } from '../../common/turbofileImageGridBatch.js';

suite('TurboFile image grid batch scheduling', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('visible rows precede overscan even when the grid opens mid-directory', () => {
		assert.deepStrictEqual(orderGridThumbnails(12, 23, 3, 100, 510, 160), [15, 16, 17, 18, 19, 20, 21, 22, 12, 13, 14]);
		assert.deepStrictEqual(orderGridThumbnails(0, 5, 3, 100, 0, 160), [0, 1, 2, 3, 4]);
		const items = Array.from({ length: 20 }, (_, index) => ({ index, rawSize: 210 * 1024 }));
		const plan = planTurboFileGridBatches(items, 3);
		assert.strictEqual(plan[0].length, 1);
		assert.deepStrictEqual(plan.flat(), items);
	});

	test('keeps order, bounds the first response and amortizes small file reads', () => {
		const items = Array.from({ length: 84 }, (_, index) => ({ index, rawSize: 60 * 1024 }));
		const plan = planTurboFileGridBatches(items, 4);
		assert.deepStrictEqual(plan.flat(), items);
		assert.strictEqual(plan[0].length, 4);
		assert.strictEqual(plan.length, 6);
		assert.deepStrictEqual(planTurboFileGridBatches([], 2), []);
		assert.ok(planTurboFileGridBatches(items, 2).every(chunk => chunk.length <= 12));
	});

	test('limits unknown and oversized batches without dropping or duplicating items', () => {
		for (const rawSize of [0, NaN, -1, 200 * 1024, 64 * 1024 * 1024]) {
			const items = Array.from({ length: 97 }, (_, index) => ({ index, rawSize }));
			const plan = planTurboFileGridBatches(items, 4);
			assert.deepStrictEqual(plan.flat(), items);
			assert.ok(plan.every(batch => batch.length > 0 && batch.length <= (rawSize === 200 * 1024 ? 10 : 8)));
		}
	});

	test('a slow grid backs off independently and recovers gradually', () => {
		const busy = new TurboFileGridLoadLimit();
		const other = new TurboFileGridLoadLimit();
		assert.strictEqual(busy.parallelism, 4);
		for (let i = 0; i < 5; i++) {
			busy.observe(900);
		}
		assert.strictEqual(busy.parallelism, 2);
		assert.strictEqual(other.parallelism, 4);
		for (const duration of [50, 50, 280, 50, 50, 50]) {
			busy.observe(duration);
		}
		assert.strictEqual(busy.parallelism, 2);
		busy.observe(50);
		assert.strictEqual(busy.parallelism, 3);
	});

	test('respects limited, unknown and high processor counts', () => {
		assert.deepStrictEqual([1, 2, 4, 8, 16].map(n => getTurboFileGridParallelism(n, false)), [2, 4, 8, 16, 16]);
		assert.deepStrictEqual([0, NaN, 2, 4, 8, 16].map(n => getTurboFileGridParallelism(n, true)), [2, 2, 2, 2, 3, 4]);
	});

	test('allows small raw files in parallel and limits costly conversions regardless of host', () => {
		const small = { path: '/a.png', rawSize: 60 * 1024 };
		assert.strictEqual(getTurboFileGridBatchSlots([small], 2), 4);
		assert.strictEqual(getTurboFileGridBatchSlots([small, { ...small, rawSize: 0 }], 2), 2);
		assert.strictEqual(getTurboFileGridBatchSlots([{ ...small, rawSize: 160 * 1024 }], 2), 2);
		assert.strictEqual(getTurboFileGridBatchSlots([small, { ...small, path: '/b.TiFF' }], 16), 2);
		assert.strictEqual(getTurboFileGridBatchSlots([{ ...small, rawSize: 1024 * 1024 }], 16), 2);
	});
});
