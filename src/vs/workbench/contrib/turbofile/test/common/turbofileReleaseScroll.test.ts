/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { TurboFileReleaseScroll } from '../../common/turbofileReleaseScroll.js';

suite('TurboFileReleaseScroll', () => {
	test('a single wheel step eases in and settles exactly at the target', () => {
		const scroll = new TurboFileReleaseScroll();
		scroll.move(0, 120, 1000, 0);
		assert.strictEqual(scroll.sample(0).position, 0);
		assert.strictEqual(scroll.sample(0).velocity, 0);
		assert.strictEqual(scroll.sample(100).position, 60);
		assert.deepStrictEqual(scroll.sample(200), { position: 120, velocity: 0, done: true });
	});

	test('successive steps carry speed without overshooting the bottom', () => {
		const scroll = new TurboFileReleaseScroll();
		scroll.move(0, 120, 300, 0);
		const previous = scroll.sample(70);
		scroll.move(previous.position, 120, 300, 70);
		assert.ok(Math.abs(scroll.sample(70).velocity - previous.velocity) < 1e-6);
		assert.strictEqual(scroll.sample(300).position, 240);
		scroll.move(240, 120, 300, 310);
		let top = 240;
		for (let now = 310; now <= 510; now += 5) {
			const { position } = scroll.sample(now);
			assert.ok(position >= top && position <= 300);
			top = position;
		}
		assert.strictEqual(top, 300);
	});

	test('reversing direction discards pending distance and clamps at the top', () => {
		const scroll = new TurboFileReleaseScroll();
		scroll.move(10, 400, 1000, 0);
		const { position } = scroll.sample(20);
		scroll.move(position, -120, 1000, 20);
		assert.ok(scroll.sample(20).velocity === 0);
		assert.ok(scroll.sample(50).position < position);
		assert.strictEqual(scroll.sample(240).position, 0);
		scroll.move(0, -120, 1000, 245);
		assert.strictEqual(scroll.sample(245).done, true);
	});
});
