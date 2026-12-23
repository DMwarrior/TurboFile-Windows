/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITurboFileTransferProgressDialogData, TurboFileTransferProgressDialog } from '../../browser/turbofileTransferProgressDialog.js';
import { getTurboFileTransferProgressView } from '../../common/turbofileTransferProgressView.js';
import '../../browser/media/turbofile.css';

suite('TurboFileTransferProgressDialog', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let container: HTMLElement;

	setup(() => {
		container = document.createElement('div');
		container.className = 'turbofile-workbench is-turbofile-light';
		container.style.width = '900px';
		container.style.height = '700px';
		container.style.setProperty('--vscode-editor-background', '#252526');
		container.style.setProperty('--vscode-foreground', '#cccccc');
		container.style.setProperty('--vscode-descriptionForeground', '#aaaaaa');
		document.body.appendChild(container);
	});

	teardown(() => container.remove());

	function createDialog() {
		const calls = { close: 0, cancel: 0 };
		const dialog = disposables.add(new TurboFileTransferProgressDialog(
			() => calls.close++,
			() => calls.cancel++
		));
		container.appendChild(dialog.element);
		return { dialog, calls };
	}

	function button(dialog: TurboFileTransferProgressDialog, label: string): HTMLButtonElement {
		const control = dialog.element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
		assert.ok(control, `Missing ${label} control`);
		return control;
	}

	function data(overrides: Partial<ITurboFileTransferProgressDialogData> = {}): ITurboFileTransferProgressDialogData {
		return {
			metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: 620, totalBytes: 1000, elapsedMs: 19000, speedBytesPerSecond: 100 }),
			speed: '100 B/s',
			size: '已传输：620 B / 1000 B',
			time: '预计剩余：3.8 秒',
			state: '62%',
			name: '测试文件.tar',
			source: 'Windows D:\\Work\\test\\测试文件.tar',
			target: '64服务器 /home/ubuntu/test',
			detail: 'SFTP',
			cancelable: true,
			canceling: false,
			...overrides
		};
	}

	test('minimize, close and Escape dismiss only the display, never the transfer', () => {
		const { dialog, calls } = createDialog();
		dialog.update(data());
		button(dialog, '收起传输进度').click();
		button(dialog, '关闭传输进度').click();
		const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
		dialog.element.dispatchEvent(escape);
		assert.deepStrictEqual({ ...calls, escapePrevented: escape.defaultPrevented }, { close: 3, cancel: 0, escapePrevented: true });
	});

	test('clicking within the panel never dismisses it and cancel has its own callback', () => {
		const { dialog, calls } = createDialog();
		dialog.update(data());
		dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-speed')!.click();
		dialog.element.querySelector<HTMLButtonElement>('.turbofile-transfer-progress-cancel')!.click();
		assert.deepStrictEqual(calls, { close: 0, cancel: 1 });
	});

	test('known totals expose a percentage and unknown totals clear it without stale total or ETA text', () => {
		const { dialog } = createDialog();
		dialog.update(data());
		const track = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!;
		const fill = track.firstElementChild as HTMLElement;
		const known = { value: track.getAttribute('aria-valuenow'), width: fill.style.width, indeterminate: track.classList.contains('is-indeterminate') };
		dialog.update(data({
			metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: 620, elapsedMs: 19000, speedBytesPerSecond: 100 }),
			state: '传输中', size: '已传输：620 B', time: '已用时间：19 秒'
		}));
		assert.deepStrictEqual({ known, unknown: { value: track.getAttribute('aria-valuenow'), width: fill.style.width, indeterminate: track.classList.contains('is-indeterminate'), state: track.getAttribute('aria-valuetext') }, obsoleteText: /1000 B|预计剩余|62%/.test(dialog.element.textContent ?? '') }, {
			known: { value: '62', width: '62%', indeterminate: false },
			unknown: { value: null, width: '', indeterminate: true, state: '传输中' },
			obsoleteText: false
		});
	});

	test('measured progress keeps moving across delayed updates and owns only one browser animation', () => {
		const { dialog } = createDialog();
		const update = (bytes: number, status: 'running' | 'success' = 'running') => dialog.update(data({
			metrics: getTurboFileTransferProgressView({ status, transferredBytes: bytes, totalBytes: 1000, elapsedMs: 19000 + bytes, speedBytesPerSecond: 100 })
		}));
		update(100);
		update(500);
		const fill = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-fill')!;
		const animations = fill.getAnimations();
		assert.strictEqual(animations.length, 1);
		const animation = animations[0];
		const trackWidth = fill.parentElement!.getBoundingClientRect().width;
		let previous = 0;
		for (const time of [300, 550, 750, 1000, 1500]) {
			animation.currentTime = time;
			const width = fill.getBoundingClientRect().width;
			assert.ok(width > previous && width <= trackWidth * 0.5, `${time}ms must keep advancing within measured bytes`);
			previous = width;
		}
		update(500);
		assert.strictEqual(fill.getAnimations()[0], animation, 'Repeated counters must not restart playback');
		update(700);
		assert.strictEqual(fill.getAnimations().length, 1, 'Updates must replace, never accumulate, animations');
		update(1000, 'success');
		assert.strictEqual(fill.getAnimations().length, 0);
		assert.strictEqual(fill.style.width, '100%');
	});

	test('real browser playback continues between 700ms and 1400ms without a new transport event', async () => {
		const { dialog } = createDialog();
		const update = (bytes: number) => dialog.update(data({
			metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: bytes, totalBytes: 1000, elapsedMs: 19000, speedBytesPerSecond: 100 })
		}));
		update(100);
		update(600);
		const fill = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-fill')!;
		const started = performance.now();
		let previous: number | undefined;
		let movingFrames = 0;
		await new Promise<void>(resolve => {
			const sample = () => {
				const elapsed = performance.now() - started;
				const width = fill.getBoundingClientRect().width;
				if (elapsed >= 700 && previous !== undefined && width > previous) {
					movingFrames++;
				}
				previous = width;
				if (elapsed >= 1400) {
					resolve();
				} else {
					requestAnimationFrame(sample);
				}
			};
			requestAnimationFrame(sample);
		});
		assert.ok(movingFrames >= 10, `Expected continuous native playback, got ${movingFrames} moving frames`);
	});

	test('canceling and closing release the native animation immediately', () => {
		const { dialog } = createDialog();
		dialog.update(data());
		const advance = (bytes: number, canceling = false) => dialog.update(data({ canceling,
			metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: bytes, totalBytes: 1000, elapsedMs: 20000, speedBytesPerSecond: 100 })
		}));
		const fill = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-fill')!;
		advance(800);
		assert.strictEqual(fill.getAnimations().length, 1);
		advance(800, true);
		assert.strictEqual(fill.getAnimations().length, 0);
		advance(900);
		assert.strictEqual(fill.getAnimations().length, 1);
		dialog.dispose();
		assert.strictEqual(fill.getAnimations().length, 0);
	});

	test('running-at-total stays in finishing state and only backend success is exposed as complete', () => {
		const { dialog } = createDialog();
		const metrics = { transferredBytes: 1000, totalBytes: 1000, elapsedMs: 20000, speedBytesPerSecond: 100 };
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ ...metrics, status: 'running' }), state: '正在完成', time: '已用时间：20 秒' }));
		const track = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!;
		const speedLabel = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-speed-label')!;
		const finishing = { value: track.getAttribute('aria-valuenow'), settling: track.classList.contains('is-settling'), complete: track.classList.contains('is-complete'), speedLabel: speedLabel.textContent };
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ ...metrics, status: 'success' }), state: '已完成', cancelable: false }));
		assert.deepStrictEqual({ finishing, success: { value: track.getAttribute('aria-valuenow'), settling: track.classList.contains('is-settling'), complete: track.classList.contains('is-complete'), speedLabel: speedLabel.textContent }, cancelHidden: dialog.element.querySelector<HTMLButtonElement>('.turbofile-transfer-progress-cancel')!.hidden }, {
			finishing: { value: '99', settling: true, complete: false, speedLabel: '当前速度' },
			success: { value: '100', settling: false, complete: true, speedLabel: '平均速度' },
			cancelHidden: true
		});
	});

	test('the wide dock stays above the status bar on a 1536 by 1024 surface without jumping after completion', () => {
		container.style.width = '1536px';
		// The workbench allocates a 1002px editor above its separate native 22px status-bar slot.
		container.style.height = '1002px';
		container.style.position = 'absolute';
		container.style.top = '0';
		container.style.left = '0';
		const statusbar = document.createElement('div');
		statusbar.style.cssText = 'position:absolute;left:0;top:1002px;width:1536px;height:22px';
		document.body.appendChild(statusbar);
		disposables.add({ dispose: () => statusbar.remove() });
		const { dialog } = createDialog();
		dialog.update(data());
		const panel = dialog.element.querySelector<HTMLElement>('[role="dialog"]')!;
		const active = panel.getBoundingClientRect();
		const surface = container.getBoundingClientRect();
		const statusbarTop = statusbar.getBoundingClientRect().top;
		const cancel = dialog.element.querySelector<HTMLButtonElement>('.turbofile-transfer-progress-cancel')!;
		const detailRow = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-detail-row')!;
		assert.strictEqual(cancel.parentElement, detailRow);
		assert.strictEqual(dialog.element.querySelector('.turbofile-transfer-progress-footer'), null);
		assert.deepStrictEqual({ fullWidth: Math.abs(active.width - surface.width) <= 1, leftAligned: Math.abs(active.left - surface.left) <= 1, flushAboveStatusbar: Math.abs(active.bottom - statusbarTop) <= 1, compact: active.height <= 360, overlayPassesBackground: getComputedStyle(dialog.element).pointerEvents, panelInteractive: getComputedStyle(panel).pointerEvents, horizontalOverflow: panel.scrollWidth > panel.clientWidth }, {
			fullWidth: true, leftAligned: true, flushAboveStatusbar: true, compact: true, overlayPassesBackground: 'none', panelInteractive: 'auto', horizontalOverflow: false
		});
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ status: 'success', transferredBytes: 1000, totalBytes: 1000, elapsedMs: 20000, speedBytesPerSecond: 50 }), state: '已完成', cancelable: false }));
		const completed = panel.getBoundingClientRect();
		assert.ok(Math.abs(completed.height - active.height) <= 1, 'Hiding cancel must preserve panel height');
		assert.ok(cancel.hidden);
		assert.ok(Math.abs(completed.bottom - statusbarTop) <= 1, 'Completion must retain bottom alignment');
	});

	test('both themes show the speed once and align the wide progress bar with its stats', () => {
		const { dialog } = createDialog();
		dialog.update(data());
		assert.strictEqual(dialog.element.querySelector('canvas'), null);
		assert.strictEqual(dialog.element.querySelectorAll('.turbofile-transfer-progress-speed').length, 1);
		for (const light of [true, false]) {
			container.classList.toggle('is-turbofile-light', light);
			container.classList.toggle('is-turbofile-dark', !light);
			const bar = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!.getBoundingClientRect();
			const fill = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-fill')!.getBoundingClientRect();
			const stats = dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-stats')!.getBoundingClientRect();
			assert.strictEqual(bar.height, 18);
			assert.strictEqual(fill.height, bar.height);
			assert.ok(Math.abs(fill.width - bar.width * 0.62) < 1);
			assert.ok(stats.top > bar.bottom && stats.left === bar.left && stats.right === bar.right);
		}
	});

	test('progress motion stops for terminal, settling and canceling states', () => {
		const { dialog } = createDialog();
		const track = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!;
		const states = (['running', 'waiting', 'success', 'error', 'canceled'] as const).map(status => {
			dialog.update(data({ metrics: getTurboFileTransferProgressView({ status, transferredBytes: 620, totalBytes: 1000, elapsedMs: 19000, speedBytesPerSecond: 100 }) }));
			return { status, animated: track.classList.contains('is-animated') };
		});
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: 1000, totalBytes: 1000, elapsedMs: 20000, speedBytesPerSecond: 100 }) }));
		const settlingAnimated = track.classList.contains('is-animated');
		dialog.update(data({ canceling: true }));
		assert.deepStrictEqual({ states, settlingAnimated, cancelingAnimated: track.classList.contains('is-animated') }, {
			states: [
				{ status: 'running', animated: true }, { status: 'waiting', animated: false },
				{ status: 'success', animated: false }, { status: 'error', animated: false }, { status: 'canceled', animated: false }
			],
			settlingAnimated: false, cancelingAnimated: false
		});
	});

	test('percentage follows the fill head inside track boundaries, without a circular endpoint', () => {
		const { dialog } = createDialog();
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: 0, totalBytes: 1000, elapsedMs: 0, speedBytesPerSecond: 0 }), state: '0%' }));
		const track = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!;
		const fill = track.firstElementChild as HTMLElement;
		assert.deepStrictEqual({ percentage: track.getAttribute('aria-valuenow'), width: getComputedStyle(fill).width, endpointContent: getComputedStyle(fill, '::after').content }, {
			percentage: '0', width: '0px', endpointContent: 'none'
		});
		dialog.update(data());
		assert.strictEqual(getComputedStyle(fill, '::after').content, 'none');
		const percentage = fill.querySelector<HTMLElement>('.turbofile-transfer-progress-percentage')!;
		assert.strictEqual(percentage.textContent, '62%');
		assert.ok(dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-status')!.hidden);
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ status: 'success', transferredBytes: 1000, totalBytes: 1000, elapsedMs: 20000, speedBytesPerSecond: 0 }), cancelable: false }));
		assert.strictEqual(getComputedStyle(fill, '::after').content, 'none');
		for (const bytes of [0, 140, 1000]) {
			dialog.update(data({ metrics: getTurboFileTransferProgressView({ status: bytes === 1000 ? 'success' : 'running', transferredBytes: bytes, totalBytes: 1000, elapsedMs: 0, speedBytesPerSecond: 0 }) }));
			const bounds = percentage.getBoundingClientRect();
			const bar = track.getBoundingClientRect();
			assert.ok(bounds.left >= bar.left - 1 && bounds.right <= bar.right + 1);
			assert.ok(bounds.bottom <= bar.top + 1);
		}
		dialog.update(data({ metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: 140, elapsedMs: 0, speedBytesPerSecond: 0 }), state: '传输中' }));
		assert.deepStrictEqual({ hidden: percentage.hidden, text: percentage.textContent, stateHidden: dialog.element.querySelector<HTMLElement>('.turbofile-transfer-progress-status')!.hidden }, { hidden: true, text: '', stateHidden: false });
	});

	test('background visibility pauses progress motion and disposal removes its document listener', () => {
		const { dialog } = createDialog();
		dialog.update(data());
		const track = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!;
		const previous = Object.getOwnPropertyDescriptor(document, 'hidden');
		let hidden = false;
		try {
			Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
			hidden = true;
			document.dispatchEvent(new Event('visibilitychange'));
			const backgroundAnimated = track.classList.contains('is-animated');
			dialog.update(data());
			hidden = false;
			document.dispatchEvent(new Event('visibilitychange'));
			const foregroundAnimated = track.classList.contains('is-animated');
			dialog.dispose();
			hidden = true;
			document.dispatchEvent(new Event('visibilitychange'));
			assert.deepStrictEqual({ backgroundAnimated, foregroundAnimated, detachedUnchanged: track.classList.contains('is-animated'), connected: dialog.element.isConnected }, {
				backgroundAnimated: false, foregroundAnimated: true, detachedUnchanged: true, connected: false
			});
		} finally {
			if (previous) {
				Object.defineProperty(document, 'hidden', previous);
			} else {
				Reflect.deleteProperty(document, 'hidden');
			}
		}
	});

	for (const status of ['error', 'canceled'] as const) {
		test(`${status} with an unknown total stops activity without displaying a completed bar`, () => {
			const { dialog } = createDialog();
			const metrics = { transferredBytes: 620, elapsedMs: 19000, speedBytesPerSecond: 100 };
			dialog.update(data({ metrics: getTurboFileTransferProgressView({ ...metrics, status: 'running' }), state: '传输中' }));
			dialog.update(data({ metrics: getTurboFileTransferProgressView({ ...metrics, status }), state: status === 'error' ? '传输失败' : '已取消', cancelable: false }));
			const track = dialog.element.querySelector<HTMLElement>('[role="progressbar"]')!;
			const fill = track.firstElementChild as HTMLElement;
			assert.deepStrictEqual({ value: track.getAttribute('aria-valuenow'), active: track.classList.contains('is-indeterminate'), complete: track.classList.contains('is-complete'), width: getComputedStyle(fill).width }, {
				value: null, active: false, complete: false, width: '0px'
			});
		});
	}

	test('half-second updates preserve all DOM nodes, focused control and separate cancellation state', () => {
		const { dialog, calls } = createDialog();
		dialog.update(data());
		dialog.focus();
		const focused = document.activeElement;
		const nodes = [...dialog.element.querySelectorAll('*')];
		for (let index = 1; index <= 120; index++) {
			dialog.update(data({
				metrics: getTurboFileTransferProgressView({ status: 'running', transferredBytes: index, totalBytes: 1000, elapsedMs: index * 500, speedBytesPerSecond: index }),
				speed: `${index} B/s`, state: `${Math.floor(index / 10)}%`
			}));
		}
		const cancel = dialog.element.querySelector<HTMLButtonElement>('.turbofile-transfer-progress-cancel')!;
		dialog.update(data({ canceling: true }));
		cancel.click();
		assert.deepStrictEqual({ sameNodes: nodes.every((node, index) => node === dialog.element.querySelectorAll('*')[index]), sameCount: dialog.element.querySelectorAll('*').length === nodes.length, sameFocus: document.activeElement === focused, focusedClose: focused === button(dialog, '关闭传输进度'), disabled: cancel.disabled, label: cancel.textContent, calls }, {
			sameNodes: true, sameCount: true, sameFocus: true, focusedClose: true, disabled: true, label: '正在取消…', calls: { close: 0, cancel: 0 }
		});
	});

	test('disposing removes the overlay and all close and cancel listeners', () => {
		const { dialog, calls } = createDialog();
		dialog.update(data());
		const close = button(dialog, '关闭传输进度');
		const cancel = dialog.element.querySelector<HTMLButtonElement>('.turbofile-transfer-progress-cancel')!;
		dialog.dispose();
		close.click();
		cancel.click();
		dialog.element.click();
		dialog.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		assert.deepStrictEqual({ connected: dialog.element.isConnected, remaining: container.children.length, calls }, { connected: false, remaining: 0, calls: { close: 0, cancel: 0 } });
	});
});
