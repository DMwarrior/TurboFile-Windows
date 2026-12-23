/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { getTurboFileTransferProgressView } from '../../common/turbofileTransferProgressView.js';

suite('TurboFileTransferProgressView', () => {
	test('unknown totals preserve measured bytes, speed and elapsed time without a percentage or ETA', () => {
		assert.deepStrictEqual(getTurboFileTransferProgressView({ status: 'running', transferredBytes: 1610, elapsedMs: 19000, speedBytesPerSecond: 86 }), {
			status: 'running', transferredBytes: 1610, totalBytes: undefined, elapsedMs: 19000, speedBytesPerSecond: 86,
			fraction: undefined, percentage: undefined, remainingMs: undefined
		});
	});

	test('known totals calculate progress and a rate-based estimate from the same snapshot', () => {
		assert.deepStrictEqual(getTurboFileTransferProgressView({ status: 'running', transferredBytes: 620, totalBytes: 1000, elapsedMs: 19000, speedBytesPerSecond: 100 }), {
			status: 'running', transferredBytes: 620, totalBytes: 1000, elapsedMs: 19000, speedBytesPerSecond: 100,
			fraction: 0.62, percentage: 62, remainingMs: 3800
		});
	});

	test('reaching or exceeding the counter total waits for backend success before showing 100 percent', () => {
		const base = { transferredBytes: 1000, totalBytes: 1000, elapsedMs: 19000, speedBytesPerSecond: 100 };
		assert.deepStrictEqual([
			getTurboFileTransferProgressView({ ...base, status: 'running' }),
			getTurboFileTransferProgressView({ ...base, transferredBytes: 1100, status: 'running' }),
			getTurboFileTransferProgressView({ ...base, status: 'success' })
		].map(view => ({ status: view.status, fraction: view.fraction, percentage: view.percentage, remainingMs: view.remainingMs })), [
			{ status: 'finishing', fraction: 0.99, percentage: 99, remainingMs: undefined },
			{ status: 'finishing', fraction: 0.99, percentage: 99, remainingMs: undefined },
			{ status: 'success', fraction: 1, percentage: 100, remainingMs: undefined }
		]);
	});

	test('an empty file cannot divide by zero or complete before its backend confirms success', () => {
		const base = { transferredBytes: 0, totalBytes: 0, elapsedMs: 0, speedBytesPerSecond: 0 };
		assert.deepStrictEqual(['waiting', 'running', 'success'].map(status => getTurboFileTransferProgressView({ ...base, status: status as 'waiting' | 'running' | 'success' })), [
			{ ...base, status: 'waiting', fraction: 0, percentage: 0, remainingMs: undefined },
			{ ...base, status: 'finishing', fraction: 0, percentage: 0, remainingMs: undefined },
			{ ...base, status: 'success', fraction: 1, percentage: 100, remainingMs: undefined }
		]);
	});

	test('unknown total success is reported without inventing a denominator', () => {
		assert.deepStrictEqual(getTurboFileTransferProgressView({ status: 'success', transferredBytes: 1610, elapsedMs: 19000, speedBytesPerSecond: 0 }), {
			status: 'success', transferredBytes: 1610, totalBytes: undefined, elapsedMs: 19000, speedBytesPerSecond: 0,
			fraction: undefined, percentage: undefined, remainingMs: undefined
		});
	});

	test('quiet, waiting, failed and canceled transfers never display a stale completion estimate', () => {
		assert.deepStrictEqual([
			getTurboFileTransferProgressView({ status: 'running', transferredBytes: 500, totalBytes: 1000, elapsedMs: 5000, speedBytesPerSecond: 0 }),
			...(['waiting', 'error', 'canceled'] as const).map(status => getTurboFileTransferProgressView({ status, transferredBytes: 500, totalBytes: 1000, elapsedMs: 5000, speedBytesPerSecond: 100 }))
		].map(view => view.remainingMs), [undefined, undefined, undefined, undefined]);
	});

	test('malformed metrics clear invalid counters and omit unreliable totals and estimates', () => {
		assert.deepStrictEqual([NaN, Infinity, -1].map(totalBytes => getTurboFileTransferProgressView({ status: 'running', transferredBytes: NaN, totalBytes, elapsedMs: -1, speedBytesPerSecond: Infinity })), Array.from({ length: 3 }, () => ({
			status: 'running', transferredBytes: 0, totalBytes: undefined, elapsedMs: 0, speedBytesPerSecond: 0,
			fraction: undefined, percentage: undefined, remainingMs: undefined
		})));
	});

	test('a mathematically overflowing estimate is omitted', () => {
		assert.strictEqual(getTurboFileTransferProgressView({ status: 'running', transferredBytes: 0, totalBytes: Number.MAX_VALUE, elapsedMs: 0, speedBytesPerSecond: Number.MIN_VALUE }).remainingMs, undefined);
	});
});
