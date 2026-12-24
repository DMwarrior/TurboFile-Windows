/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ITurboFileDeviceSearchUpdate } from '../../../../../platform/turbofile/common/turbofile.js';
import { showTurboFileSearch } from '../../browser/turbofilePaneSearchPicker.js';
import '../../browser/media/turbofile.css';

suite('TurboFile pane search', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let container: HTMLElement;

	setup(() => {
		container = document.createElement('div');
		container.className = 'turbofile-workbench';
		container.style.width = '1200px';
		container.style.height = '800px';
		document.body.appendChild(container);
	});
	teardown(() => container.remove());

	test('centers on the file surface, drags by its header and stays inside a resized window', () => {
		container.style.setProperty('--tf-file-surface', '#282828');
		const { element } = disposables.add(showTurboFileSearch(container, 'Search', '/test', [], () => {}, () => {}));
		const header = element.querySelector<HTMLElement>('.tf-search-header')!;
		const rect = () => element.getBoundingClientRect();
		const bounds = () => container.getBoundingClientRect();
		const centered = () => {
			assert.ok(Math.abs(rect().left + rect().right - bounds().left - bounds().right) < 1);
			assert.ok(Math.abs(rect().top + rect().bottom - bounds().top - bounds().bottom) < 1);
		};
		centered();
		for (const part of [element, element.querySelector('input')!, element.querySelector('select')!, element.querySelector('.tf-search-results')!]) {
			assert.strictEqual(getComputedStyle(part).backgroundColor, 'rgb(40, 40, 40)');
		}
		const start = rect();
		header.dispatchEvent(new PointerEvent('pointerdown', { clientX: 400, clientY: 150 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 455, clientY: 130 }));
		assert.ok(Math.abs(rect().left - start.left - 55) < 1 && Math.abs(rect().top - start.top + 20) < 1);
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 2000, clientY: 2200 }));
		window.dispatchEvent(new PointerEvent('pointerup'));
		container.style.width = '600px';
		container.style.height = '400px';
		assert.ok(rect().right <= bounds().right + 1 && rect().bottom <= bounds().bottom + 1);
		header.dispatchEvent(new MouseEvent('dblclick'));
		centered();
	});

	test('resizes independently, raises the active panel and restores minimized windows', () => {
		const left = disposables.add(showTurboFileSearch(container, 'Left', '/left', [], () => {}, () => {}));
		const right = disposables.add(showTurboFileSearch(container, 'Right', '/right', [], () => {}, () => {}));
		const initial = left.element.getBoundingClientRect();
		const handle = left.element.querySelector('[data-edge="se"]')!;
		handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 800, clientY: 600 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 910, clientY: 500 }));
		window.dispatchEvent(new PointerEvent('pointerup'));
		assert.ok(left.element.classList.contains('is-front'));
		assert.ok(!right.element.classList.contains('is-front'));
		assert.strictEqual(left.element.offsetWidth, initial.width + 110);
		assert.strictEqual(left.element.offsetHeight, initial.height - 100);
		assert.strictEqual(right.element.offsetWidth, initial.width);
		right.element.querySelector<HTMLButtonElement>('.codicon-chrome-minimize')!.click();
		assert.strictEqual(right.element.offsetWidth, 0);
		assert.ok(left.element.offsetWidth);
		right.focus();
		assert.strictEqual(right.element.offsetWidth, initial.width);
		assert.ok(right.element.classList.contains('is-front'));
	});

	test('keeps time and scan progress without matches, freezes on completion and resets on clearing', async () => {
		const stream = disposables.add(new Emitter<ITurboFileDeviceSearchUpdate>());
		const { element } = disposables.add(showTurboFileSearch(container, 'Search', '/test', [], () => {}, () => {}, async () => stream.event));
		const input = element.querySelector('input')!;
		const elapsed = element.querySelector('.tf-search-elapsed')!;
		const progress = element.querySelector('.tf-search-scanned')!;
		const list = element.querySelector('[role=listbox]')!;
		input.value = 'missing';
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await timeout(20);
		assert.strictEqual(list.getAttribute('aria-busy'), 'true');
		const initial = elapsed.textContent;
		stream.fire({ hits: [], scanned: 123, done: false });
		assert.ok(progress.textContent?.includes('123'));
		await timeout(230);
		assert.notStrictEqual(elapsed.textContent, initial);
		stream.fire({ hits: [], scanned: 456, done: true });
		assert.ok(progress.textContent?.includes('456'));
		assert.strictEqual(list.getAttribute('aria-busy'), 'false');
		const final = elapsed.textContent;
		assert.ok(final);
		await timeout(230);
		assert.strictEqual(elapsed.textContent, final);
		input.value = '';
		input.dispatchEvent(new Event('input'));
		assert.strictEqual(elapsed.textContent, '');
		assert.strictEqual(progress.textContent, '');
	});

	test('defaults to recursive, keeps results through blur and repeated navigation, closes only on X', async () => {
		const stream = disposables.add(new Emitter<ITurboFileDeviceSearchUpdate>());
		const picks: string[] = [];
		const panel = disposables.add(showTurboFileSearch(container, 'Search', '/test', [],
			pick => picks.push(pick.scope === 'recursive' ? pick.hit.name : ''), () => panel.dispose(), async () => stream.event));
		const el = panel.element;
		assert.ok(el.offsetWidth >= 700 && el.offsetHeight >= 600);
		assert.strictEqual(el.querySelector('select')!.value, 'recursive');
		const input = el.querySelector('input')!;
		input.value = 'png';
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await timeout(20);
		stream.fire({ hits: [{ parent: '/test', name: '1.png' }], done: false });
		const first = el.querySelector<HTMLElement>('[role=option]')!;
		input.blur();
		container.click();
		container.dispatchEvent(new MouseEvent('mousemove'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		stream.fire({ hits: [{ parent: '/test/sub', name: '2.png' }], done: true });
		first.click();
		el.querySelectorAll<HTMLElement>('[role=option]')[1].click();
		assert.deepStrictEqual(picks, ['1.png', '2.png']);
		assert.ok(first.isConnected);
		el.querySelector<HTMLButtonElement>('.codicon-chrome-minimize')!.click();
		assert.strictEqual(el.offsetHeight, 0);
		panel.focus();
		assert.ok(el.offsetHeight > 0 && first.isConnected);
		assert.strictEqual(input.value, 'png');
		el.querySelector<HTMLButtonElement>('.codicon-close')!.click();
		assert.ok(!el.isConnected);
	});

	test('changing the displayed scope cancels stale results, filters local items and pages', async () => {
		const stream = disposables.add(new Emitter<ITurboFileDeviceSearchUpdate>());
		const items = Array.from({ length: 101 }, (_, i) => ({ name: 'abc' + i, size: '1' }));
		const panel = disposables.add(showTurboFileSearch(container, 'Search', '/test', items, () => {}, () => {}, async () => stream.event));
		const el = panel.element;
		const input = el.querySelector('input')!;
		input.value = 'abc';
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await timeout(20);
		const select = el.querySelector('select')!;
		select.value = 'pane';
		select.dispatchEvent(new Event('change'));
		stream.fire({ hits: [{ parent: '/test/sub', name: 'abc-late' }], done: true });
		assert.ok(!el.textContent?.includes('abc-late'));
		assert.strictEqual(el.querySelectorAll('[role=option]').length, 100);
		assert.ok(el.querySelector('.tf-search-scanned')?.textContent?.includes('101'));
		assert.ok(el.querySelector('.tf-search-elapsed')?.textContent);
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
		assert.strictEqual(el.querySelectorAll('[role=option]').length, 1);
		assert.ok(el.textContent?.includes('abc100'));
		select.value = 'recursive';
		select.dispatchEvent(new Event('change'));
		assert.strictEqual(el.querySelectorAll('[role=option]').length, 0);
	});
});
