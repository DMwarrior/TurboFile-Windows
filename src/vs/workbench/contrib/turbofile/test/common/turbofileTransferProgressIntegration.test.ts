/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as sinon from 'sinon';
import * as ts from 'typescript';
import { localize } from '../../../../../nls.js';
import type { ITurboFileTransferProgressDialogData } from '../../browser/turbofileTransferProgressDialog.js';
import { aggregateTurboFileTransferProgress, isTurboFileTransferProgressQuiet } from '../../common/turbofileTransferDisplay.js';
import { getTurboFileTransferProgressView } from '../../common/turbofileTransferProgressView.js';

interface IProgressTask {
	id: number;
	kind: 'transfer';
	status: 'running' | 'success' | 'error' | 'canceled';
	trackTotalBytes: boolean;
	progressSize?: { size: number; tarBytes: number };
	relayWireUpload?: { bytes: number; lastProgressAt: number; speedBytesPerSecond: number };
	relayDownload?: { bytes: number; lastProgressAt: number; speedBytesPerSecond: number };
	transferItems?: object[];
	label: string;
	detail: string;
	strategy?: string;
	transferredBytes?: number;
	transferProgressBytes?: number;
	totalBytes?: number;
	speedBytesPerSecond?: number;
	bytes?: number;
	durationMs?: number;
	averageBytesPerSecond?: number;
	error?: string;
	startedAt: number;
	transferStartedAt?: number;
	lastProgressAt?: number;
	endedAt?: number;
	cancelRequested?: boolean;
	transferSource?: string;
	transferTarget?: string;
}

interface IProgressHarness {
	tasks: IProgressTask[];
	updates: ITurboFileTransferProgressDialogData[];
	transferProgressDialog: { value: { update(data: ITurboFileTransferProgressDialogData): void } | undefined };
	getLiveTransferAggregate(tasks: IProgressTask[]): unknown;
	transferProgressTaskIds: number[];
	transferProgressTasks: IProgressTask[] | undefined;
	isEditorVisible: boolean;
	opened: boolean[];
	setting: boolean | undefined;
	onTransferTaskStarted(): void;
	shouldAutoOpenTransferProgress(): boolean;
	toggleAutoOpenTransferProgress(): void;
	refreshTransferProgressDialog(): void;
	measureTransferSelection(task: IProgressTask, device: object, items: object[]): Promise<void>;
	sshService: { calculatePathSize: () => Promise<object> };
}

/** Execute the editor's actual integration methods with inert presentation and no workbench services. */
function createHarness(tasks: IProgressTask[], selectedIds = tasks.map(task => task.id)): IProgressHarness {
	const editorPath = path.join(process.cwd(), 'src/vs/workbench/contrib/turbofile/browser/turbofileEditor.ts');
	const source = ts.createSourceFile(editorPath, fs.readFileSync(editorPath, 'utf8'), ts.ScriptTarget.Latest, true);
	const names = new Set(['measureTransferSelection', 'refreshTransferProgressDialog', 'getLiveTransferAggregate', 'onTransferTaskStarted', 'shouldAutoOpenTransferProgress', 'toggleAutoOpenTransferProgress']);
	const methods: string[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isMethodDeclaration(node) && names.has(node.name.getText(source))) {
			methods.push(node.getText(source));
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	assert.strictEqual(methods.length, names.size);
	const code = ts.transpileModule(`class Harness {
		sshService = {};
		toTransferEndpoint(device, path) { return { path }; }
		tasks = [];
		updates = [];
		opened = [];
		setting = undefined;
		storageService = { getBoolean: (key, scope, fallback) => this.setting ?? fallback, store: (key, value) => this.setting = value };
		openTransferProgressDialog(focus) { this.opened.push(focus); }
		transferProgressTaskIds = [];
		transferProgressTasks = undefined;
		transferProgressDialog = { value: { update: data => this.updates.push(data) } };
		isEditorVisible = true;
		activePage = 'transfer';
		formatSpeed(value) { return value + ' B/s'; }
		getTransferProtocolLabel(strategy) { return strategy; }
		${methods.join('\n')}
	}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
	const Harness: new () => IProgressHarness = new Function('generateUuid', 'localize', 'formatSize', 'formatDuration', 'aggregateTurboFileTransferProgress', 'isTurboFileTransferProgressQuiet', 'getTurboFileTransferProgressView', 'TURBOFILE_AUTO_OPEN_TRANSFER_PROGRESS_STORAGE_KEY', 'StorageScope', 'StorageTarget', `${code}; return Harness;`)(
		() => 'size-probe', localize, (bytes: number) => `${bytes} B`, (elapsed: number) => `${elapsed} ms`, aggregateTurboFileTransferProgress, isTurboFileTransferProgressQuiet, getTurboFileTransferProgressView, 'turbofile.view.autoOpenTransferProgress', { PROFILE: 0 }, { USER: 0 }
	);
	const harness = new Harness();
	harness.tasks = tasks;
	harness.transferProgressTaskIds = selectedIds;
	return harness;
}

function task(id: number, overrides: Partial<IProgressTask> = {}): IProgressTask {
	return {
		id, kind: 'transfer', status: 'running', trackTotalBytes: true, strategy: 'sftp-upload',
		label: `文件 ${id}`, detail: '传输中', startedAt: 1000, lastProgressAt: 20000,
		transferredBytes: 620, transferProgressBytes: 620, totalBytes: 1000, speedBytesPerSecond: 100,
		...overrides
	};
}

function latest(harness: IProgressHarness): ITurboFileTransferProgressDialogData {
	assert.ok(harness.updates.length > 0, 'The selected transfer view must receive an update');
	return harness.updates[harness.updates.length - 1];
}

suite('TurboFileTransferProgressIntegration', () => {
	test('relay detail displays independent rates and counts tar payload only once', () => {
		const now = Date.now();
		const transfer = task(1, {
			strategy: 'tar-relay', trackTotalBytes: false, progressSize: { size: 1000, tarBytes: 4096 },
			lastProgressAt: now, relayDownload: { bytes: 860, lastProgressAt: now, speedBytesPerSecond: 120 }
		});
		const harness = createHarness([transfer]);
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, 62);
		assert.strictEqual(latest(harness).metrics.remainingMs, 3800);
		assert.match(latest(harness).detail, /86% 120 B\/s.*62% 100 B\/s/);
	});

	test('relay only uses percentages with a matching file size and never divides tunnel traffic by payload size', () => {
		const now = Date.now();
		const transfer = task(1, {
			strategy: 'tar-relay', trackTotalBytes: false, lastProgressAt: now,
			relayDownload: { bytes: 860, lastProgressAt: now, speedBytesPerSecond: 120 }
		});
		const harness = createHarness([transfer]);
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, undefined);
		assert.strictEqual(latest(harness).metrics.remainingMs, undefined);
		assert.match(latest(harness).detail, /860 B 120 B\/s.*620 B 100 B\/s/);
		transfer.trackTotalBytes = true;
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, 62);
		transfer.strategy = 'rsync-relay';
		transfer.relayWireUpload = { bytes: 770, lastProgressAt: now, speedBytesPerSecond: 110 };
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, 62);
		assert.match(latest(harness).detail, /860 B 120 B\/s.*770 B 110 B\/s/);
	});

	test('multi-file selection uses listed sizes without a probe and displays ETA', async () => {
		const transfer = task(1, { trackTotalBytes: false, transferItems: [{}, {}], lastProgressAt: Date.now() });
		const harness = createHarness([transfer]);
		await harness.measureTransferSelection(transfer, {}, [{ rawSize: 400 }, { rawSize: 600 }]);
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, 62);
		assert.strictEqual(latest(harness).metrics.remainingMs, 3800);
	});

	test('mixed selection switches to payload progress only after a complete background scan', async () => {
		const transfer = task(1, { strategy: 'tar-upload', trackTotalBytes: false, transferItems: [{}, {}], lastProgressAt: Date.now(), transferredBytes: 2560, speedBytesPerSecond: 512 });
		const harness = createHarness([transfer]);
		const items = [{ rawSize: 512 }, { directory: true, path: '/source' }];
		harness.sshService.calculatePathSize = async () => ({ ok: true, size: 1536, tarBytes: 3072 });
		const pending = harness.measureTransferSelection(transfer, {}, items);
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.totalBytes, undefined);
		await pending;
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, 50);
		assert.strictEqual(latest(harness).metrics.transferredBytes, 1024);
		assert.strictEqual(latest(harness).metrics.remainingMs, 5000);
		transfer.status = 'success';
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.transferredBytes, 2048);
		assert.strictEqual(latest(harness).metrics.percentage, 100);
	});

	test('failed and canceled scans never publish a partial selection total', async () => {
		const transfer = task(1, { trackTotalBytes: false, transferItems: [{}, {}] });
		const harness = createHarness([transfer]);
		const items = [{ rawSize: 512 }, { directory: true, path: '/source' }];
		harness.sshService.calculatePathSize = async () => ({ ok: false, size: 0 });
		await harness.measureTransferSelection(transfer, {}, items);
		assert.strictEqual(transfer.progressSize, undefined);
		harness.sshService.calculatePathSize = async () => {
			transfer.cancelRequested = true;
			return { ok: true, size: 100, tarBytes: 1536 };
		};
		await harness.measureTransferSelection(transfer, {}, items);
		assert.strictEqual(transfer.progressSize, undefined);
	});

	test('a new task immediately replaces the completed selection and resets the displayed speed', () => {
		const clock = sinon.useFakeTimers({ now: 21000, toFake: ['Date'] });
		try {
			const previous = task(1, { status: 'success', endedAt: 20000 });
			const harness = createHarness([previous]);
			harness.refreshTransferProgressDialog();
			const next = task(2, { label: '新的文件', startedAt: Date.now(), transferredBytes: 0, transferProgressBytes: 0, speedBytesPerSecond: 0 });
			harness.tasks.unshift(next);
			harness.onTransferTaskStarted();
			assert.deepStrictEqual({ ids: harness.transferProgressTaskIds, name: latest(harness).name, bytes: latest(harness).metrics.transferredBytes, status: latest(harness).metrics.status, speed: latest(harness).speed }, {
				ids: [2], name: '新的文件', bytes: 0, status: 'running', speed: '0 B/s'
			});
		} finally {
			clock.restore();
		}
	});

	test('new concurrent transfers join the running selection without retaining completed tasks', () => {
		const harness = createHarness([task(3), task(2), task(1, { status: 'success' })], [1, 2]);
		harness.onTransferTaskStarted();
		assert.deepStrictEqual({ ids: harness.transferProgressTaskIds, name: latest(harness).name }, { ids: [3, 2], name: '2 个传输任务' });
	});

	test('auto-open defaults on, persists the toggle, and opens only on a new task without taking focus', () => {
		const harness = createHarness([task(1)]);
		Object.assign(harness, { transferProgressDialog: { value: undefined } });
		assert.strictEqual(harness.shouldAutoOpenTransferProgress(), true);
		harness.onTransferTaskStarted();
		harness.refreshTransferProgressDialog();
		harness.refreshTransferProgressDialog();
		harness.toggleAutoOpenTransferProgress();
		harness.onTransferTaskStarted();
		assert.deepStrictEqual({ opened: harness.opened, stored: harness.setting, enabled: harness.shouldAutoOpenTransferProgress() }, { opened: [false], stored: false, enabled: false });
		harness.toggleAutoOpenTransferProgress();
		harness.isEditorVisible = false;
		harness.onTransferTaskStarted();
		assert.deepStrictEqual(harness.opened, [false]);
	});

	test('disabling auto-open still immediately updates a panel that is already open', () => {
		const harness = createHarness([task(2), task(1, { status: 'success' })], [1]);
		harness.setting = false;
		harness.onTransferTaskStarted();
		assert.deepStrictEqual(harness.transferProgressTaskIds, [2]);
	});
	test('a failed member retains its bytes and error while a sibling runs, then determines final status', () => {
		const clock = sinon.useFakeTimers({ now: 20000 });
		try {
			const failed = task(1, { status: 'error', transferredBytes: 400, transferProgressBytes: 400, error: '目标磁盘已满', endedAt: 19000, cancelRequested: true });
			const sibling = task(2, { transferredBytes: 300, transferProgressBytes: 300 });
			const unrelated = task(3, { transferredBytes: 9999, transferProgressBytes: 9999, speedBytesPerSecond: 999 });
			const harness = createHarness([failed, sibling, unrelated], [1, 2]);
			harness.refreshTransferProgressDialog();
			const running = latest(harness);
			assert.deepStrictEqual({ bytes: running.metrics.transferredBytes, speed: running.metrics.speedBytesPerSecond, status: running.metrics.status, detail: running.detail, name: running.name, cancelable: running.cancelable, canceling: running.canceling, selection: harness.transferProgressTaskIds }, {
				bytes: 700, speed: 100, status: 'running', detail: '目标磁盘已满', name: '2 个传输任务', cancelable: true, canceling: false, selection: [1, 2]
			});
			sibling.status = 'success';
			sibling.transferredBytes = 1000;
			sibling.transferProgressBytes = 1000;
			sibling.bytes = 1000;
			sibling.endedAt = 22000;
			clock.tick(2000);
			harness.refreshTransferProgressDialog();
			const finished = latest(harness);
			assert.deepStrictEqual({ bytes: finished.metrics.transferredBytes, speed: finished.metrics.speedBytesPerSecond, status: finished.metrics.status, state: finished.state, detail: finished.detail, cancelable: finished.cancelable, unrelatedRunning: unrelated.status }, {
				bytes: 1400, speed: 0, status: 'error', state: '传输失败', detail: '目标磁盘已满', cancelable: false, unrelatedRunning: 'running'
			});
		} finally {
			clock.restore();
		}
	});

	test('an open view retains failed task objects even when bounded history evicts them', () => {
		const clock = sinon.useFakeTimers({ now: 20000 });
		try {
			const failed = task(1, { status: 'error', transferredBytes: 400, transferProgressBytes: 400, error: '目标磁盘已满', endedAt: 19000 });
			const sibling = task(2, { transferredBytes: 300, transferProgressBytes: 300 });
			const harness = createHarness([failed, sibling]);
			harness.transferProgressTasks = [failed, sibling];
			harness.refreshTransferProgressDialog();
			// History cleanup may remove completed or failed tasks while a sibling is still active.
			harness.tasks = [sibling];
			clock.tick(500);
			harness.refreshTransferProgressDialog();
			const running = latest(harness);
			sibling.status = 'success';
			sibling.transferredBytes = 1000;
			sibling.transferProgressBytes = 1000;
			sibling.endedAt = 21000;
			clock.tick(500);
			harness.refreshTransferProgressDialog();
			const finished = latest(harness);
			assert.deepStrictEqual({ evicted: !harness.tasks.includes(failed), running: { bytes: running.metrics.transferredBytes, detail: running.detail, cancelable: running.cancelable }, finished: { bytes: finished.metrics.transferredBytes, status: finished.metrics.status, detail: finished.detail, cancelable: finished.cancelable } }, {
				evicted: true,
				running: { bytes: 700, detail: '目标磁盘已满', cancelable: true },
				finished: { bytes: 1400, status: 'error', detail: '目标磁盘已满', cancelable: false }
			});
		} finally {
			clock.restore();
		}
	});

	test('Tar retains the measured archive count after success instead of substituting raw file bytes', () => {
		const clock = sinon.useFakeTimers({ now: 20000 });
		try {
			for (const strategy of ['tar-upload', 'tar-download']) {
				const transfer = task(1, { strategy, transferredBytes: 123456, transferProgressBytes: 123456, totalBytes: 120000 });
				const harness = createHarness([transfer]);
				harness.refreshTransferProgressDialog();
				const running = latest(harness);
				transfer.status = 'success';
				transfer.bytes = 120000;
				transfer.transferredBytes = 120000;
				transfer.endedAt = 21000;
				clock.tick(1000);
				harness.refreshTransferProgressDialog();
				const finished = latest(harness);
				assert.deepStrictEqual({ strategy, runningBytes: running.metrics.transferredBytes, finalBytes: finished.metrics.transferredBytes, total: finished.metrics.totalBytes, percentage: finished.metrics.percentage, state: finished.state, headlineSpeed: finished.speed, measuredSpeed: finished.metrics.speedBytesPerSecond }, {
					strategy, runningBytes: 123456, finalBytes: 123456, total: undefined, percentage: undefined, state: '已完成', headlineSpeed: '6000 B/s', measuredSpeed: 0
				});
			}
		} finally {
			clock.restore();
		}
	});

	test('success displays payload average speed while preserving the measured archive counter', () => {
		const clock = sinon.useFakeTimers({ now: 20000 });
		try {
			const transfer = task(1, { strategy: 'tar-upload', transferredBytes: 2000, transferProgressBytes: 2000, totalBytes: 1000, speedBytesPerSecond: 100 });
			const harness = createHarness([transfer]);
			harness.refreshTransferProgressDialog();
			const running = latest(harness);
			transfer.status = 'success';
			transfer.bytes = 1000;
			transfer.transferredBytes = 1000;
			transfer.endedAt = 21000;
			clock.tick(1000);
			harness.refreshTransferProgressDialog();
			const finished = latest(harness);
			assert.deepStrictEqual({
				runningHeadline: running.speed,
				finishedHeadline: finished.speed,
				status: finished.metrics.status,
				measuredBytes: finished.metrics.transferredBytes,
				currentRate: finished.metrics.speedBytesPerSecond,
				elapsed: finished.metrics.elapsedMs,
				time: finished.time,
				cancelable: finished.cancelable
			}, {
				runningHeadline: '100 B/s',
				finishedHeadline: '50 B/s',
				status: 'success',
				measuredBytes: 2000,
				currentRate: 0,
				elapsed: 20000,
				time: '总耗时：20000 ms',
				cancelable: false
			});
		} finally {
			clock.restore();
		}
	});

	test('completed headline and total time use the canonical task accounting', () => {
		const clock = sinon.useFakeTimers({ now: 25000 });
		try {
			const transfer = task(1, {
				status: 'success', strategy: 'tar-upload',
				startedAt: 1000, transferStartedAt: 5000, endedAt: 25000,
				durationMs: 25000, averageBytesPerSecond: 80,
				bytes: 1999, transferredBytes: 1999, transferProgressBytes: 3000, speedBytesPerSecond: 999
			});
			const harness = createHarness([transfer]);
			harness.refreshTransferProgressDialog();
			const finished = latest(harness);
			assert.deepStrictEqual({ speed: finished.speed, time: finished.time, elapsed: finished.metrics.elapsedMs, currentRate: finished.metrics.speedBytesPerSecond }, {
				speed: '80 B/s', time: '总耗时：25000 ms', elapsed: 20000, currentRate: 0
			});
		} finally {
			clock.restore();
		}
	});

	test('successful task groups average total payload over the shared elapsed interval rather than summing rates', () => {
		const clock = sinon.useFakeTimers({ now: 21000 });
		try {
			const first = task(1, { status: 'success', strategy: 'tar-upload', bytes: 1000, transferredBytes: 1000, transferProgressBytes: 2000, endedAt: 21000, speedBytesPerSecond: 10 });
			const second = task(2, { status: 'success', bytes: 500, transferredBytes: 500, transferProgressBytes: 500, totalBytes: 500, startedAt: 11000, endedAt: 21000, speedBytesPerSecond: 20 });
			const harness = createHarness([first, second]);
			harness.refreshTransferProgressDialog();
			const finished = latest(harness);
			assert.deepStrictEqual({ speed: finished.speed, currentRate: finished.metrics.speedBytesPerSecond, status: finished.metrics.status, elapsed: finished.metrics.elapsedMs, time: finished.time }, {
				speed: '75 B/s', currentRate: 0, status: 'success', elapsed: 20000, time: '总耗时：20000 ms'
			});
		} finally {
			clock.restore();
		}
	});

	test('a reliable ordinary-file total uses the real counters and keeps source and target identity', () => {
		const clock = sinon.useFakeTimers({ now: 20000 });
		try {
			const harness = createHarness([task(1, { transferSource: 'Windows D:\\Work\\test.tar', transferTarget: '64服务器 /home/ubuntu/test.tar' })]);
			harness.refreshTransferProgressDialog();
			const view = latest(harness);
			assert.deepStrictEqual({ bytes: view.metrics.transferredBytes, total: view.metrics.totalBytes, percent: view.metrics.percentage, remaining: view.metrics.remainingMs, state: view.state, source: view.source, target: view.target }, {
				bytes: 620, total: 1000, percent: 62, remaining: 3800, state: '62%', source: 'Windows D:\\Work\\test.tar', target: '64服务器 /home/ubuntu/test.tar'
			});
		} finally {
			clock.restore();
		}
	});

	test('directory or mixed Tar totals remain unknown even when transport events include a denominator', () => {
		const clock = sinon.useFakeTimers({ now: 20000 });
		try {
			for (const tasks of [
				[task(1, { trackTotalBytes: false, totalBytes: 100000 })],
				[task(1), task(2, { strategy: 'tar-upload', totalBytes: 100000 })]
			]) {
				const harness = createHarness(tasks);
				harness.refreshTransferProgressDialog();
				const view = latest(harness);
				assert.deepStrictEqual({ total: view.metrics.totalBytes, percentage: view.metrics.percentage, remaining: view.metrics.remainingMs, state: view.state, time: view.time, bytes: view.metrics.transferredBytes }, {
					total: undefined, percentage: undefined, remaining: undefined, state: '传输中', time: '已用时间：19000 ms', bytes: 620 * tasks.length
				});
			}
		} finally {
			clock.restore();
		}
	});

	test('hidden and closed panels skip aggregation and resume from current counters when visible', () => {
		const transfer = task(1);
		const harness = createHarness([transfer]);
		const aggregate = sinon.spy(harness, 'getLiveTransferAggregate');
		harness.isEditorVisible = false;
		harness.refreshTransferProgressDialog();
		harness.isEditorVisible = true;
		const dialog = harness.transferProgressDialog.value;
		harness.transferProgressDialog.value = undefined;
		harness.refreshTransferProgressDialog();
		assert.strictEqual(aggregate.callCount, 0);
		assert.strictEqual(harness.updates.length, 0);
		transfer.transferredBytes = transfer.transferProgressBytes = 850;
		harness.transferProgressDialog.value = dialog;
		harness.refreshTransferProgressDialog();
		assert.strictEqual(latest(harness).metrics.percentage, 85);
	});
});
