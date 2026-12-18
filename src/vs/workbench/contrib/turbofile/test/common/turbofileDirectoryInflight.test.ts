/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { TurboFileDirectoryInflightTracker } from '../../common/turbofileDirectoryInflight.js';

suite('TurboFileDirectoryInflightTracker', () => {
	test('foreground directory loads reuse background prefetch requests', () => {
		const tracker = new TurboFileDirectoryInflightTracker<string>();
		const prefetch = new Promise<string>(() => undefined);

		tracker.set('device:/path', false, prefetch);

		assert.strictEqual(tracker.getReusable('device:/path', false), prefetch);
		assert.strictEqual(tracker.getReusable('device:/path', true), undefined);
	});

	test('foreground directory loads reuse foreground requests', () => {
		const tracker = new TurboFileDirectoryInflightTracker<string>();
		const foreground = Promise.resolve('ok');

		tracker.set('device:/path', true, foreground);

		assert.strictEqual(tracker.getReusable('device:/path', true), foreground);
		assert.strictEqual(tracker.getReusable('device:/path', false), foreground);
	});

	test('settled stale prefetch requests do not remove newer foreground requests', async () => {
		const tracker = new TurboFileDirectoryInflightTracker<string>();
		let resolvePrefetch!: (value: string) => void;
		const prefetch = new Promise<string>(resolve => {
			resolvePrefetch = resolve;
		});
		const foreground = new Promise<string>(() => undefined);

		tracker.set('device:/path', false, prefetch);
		tracker.set('device:/path', true, foreground);
		resolvePrefetch('old');
		await prefetch;

		assert.strictEqual(tracker.getReusable('device:/path', true), foreground);
	});

	test('reports whether a promise is still the current request for a key', () => {
		const tracker = new TurboFileDirectoryInflightTracker<string>();
		const stale = new Promise<string>(() => undefined);
		const current = new Promise<string>(() => undefined);

		tracker.set('device:/path', false, stale);
		tracker.set('device:/path', true, current);

		assert.strictEqual(tracker.isCurrent('device:/path', stale), false);
		assert.strictEqual(tracker.isCurrent('device:/path', current), true);
		tracker.delete('device:/path');
		assert.strictEqual(tracker.isCurrent('device:/path', current), false);
	});
});
