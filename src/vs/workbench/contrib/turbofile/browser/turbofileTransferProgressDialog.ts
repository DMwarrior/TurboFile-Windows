/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ITurboFileTransferProgressView } from '../common/turbofileTransferProgressView.js';
import { ITurboFileProgressMotion, TurboFileProgressMotion } from '../common/turbofileProgressMotion.js';

export interface ITurboFileTransferProgressDialogData {
	readonly metrics: ITurboFileTransferProgressView;
	readonly speed: string;
	readonly size: string;
	readonly time: string;
	readonly state: string;
	readonly name: string;
	readonly source: string;
	readonly target: string;
	readonly detail: string;
	readonly cancelable: boolean;
	readonly canceling: boolean;
}

/** A passive renderer: no transport calls, timers, or directory reads. */
export class TurboFileTransferProgressDialog extends Disposable {
	readonly element = $('.turbofile-transfer-progress-overlay');
	private readonly panel = $('.turbofile-transfer-progress-panel');
	private readonly speedLabel = $('.turbofile-transfer-progress-speed-label');
	private readonly speed = $('.turbofile-transfer-progress-speed');
	private readonly status = $('.turbofile-transfer-progress-status');
	private readonly track = $('.turbofile-transfer-progress-track');
	private readonly fill = $('.turbofile-transfer-progress-fill');
	private readonly percentage = $('span.turbofile-transfer-progress-percentage');
	private readonly size = $('span');
	private readonly time = $('span');
	private readonly name = $('.turbofile-transfer-progress-detail-value');
	private readonly source = $('.turbofile-transfer-progress-detail-value');
	private readonly target = $('.turbofile-transfer-progress-detail-value');
	private readonly detail = $('.turbofile-transfer-progress-detail-value');
	private readonly cancel = document.createElement('button');
	private readonly closeButton: HTMLButtonElement;
	private data: ITurboFileTransferProgressDialogData | undefined;
	private readonly progressMotion = new TurboFileProgressMotion();
	private motionPlan: ITurboFileProgressMotion | undefined;
	private progressAnimation: Animation | undefined;
	private readonly reducedMotion = getWindow(this.element).matchMedia('(prefers-reduced-motion: reduce)');

	constructor(close: () => void, cancel: () => void) {
		super();
		this.panel.setAttribute('role', 'dialog');
		this.panel.setAttribute('aria-label', localize('turbofile.progress.title', "传输进度"));
		const header = $('.turbofile-transfer-progress-header');
		const title = $('h2.turbofile-transfer-progress-title');
		title.textContent = localize('turbofile.progress.title', "传输进度");
		const actions = $('.turbofile-transfer-progress-actions');
		for (const [icon, label] of [
			[Codicon.chromeMinimize, localize('turbofile.progress.minimize', "收起传输进度")],
			[Codicon.close, localize('turbofile.progress.close', "关闭传输进度")]
		] as const) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'turbofile-toolbar-button';
			button.title = label;
			button.setAttribute('aria-label', label);
			button.appendChild(renderIcon(icon));
			this._register(addDisposableListener(button, 'click', close));
			actions.appendChild(button);
		}
		// The loop always creates both controls.
		this.closeButton = actions.lastElementChild as HTMLButtonElement;
		header.append(title, actions);
		const body = $('.turbofile-transfer-progress-body');
		const hero = $('.turbofile-transfer-progress-hero');
		hero.append(this.speedLabel, this.speed, this.status);
		this.track.setAttribute('role', 'progressbar');
		this.track.setAttribute('aria-label', localize('turbofile.progress.title', "传输进度"));
		this.track.appendChild(this.fill);
		this.percentage.setAttribute('aria-hidden', 'true');
		this.fill.appendChild(this.percentage);
		this._register(addDisposableListener(this.element.ownerDocument, 'visibilitychange', () => this.updateAnimationState()));
		const motionPreferenceChanged = () => this.updateAnimationState();
		this.reducedMotion.addEventListener('change', motionPreferenceChanged);
		this._register({ dispose: () => this.reducedMotion.removeEventListener('change', motionPreferenceChanged) });
		const stats = $('.turbofile-transfer-progress-stats');
		stats.append(this.size, this.time);
		const details = $('.turbofile-transfer-progress-details');
		for (const [label, value] of [
			[localize('turbofile.progress.task', "任务："), this.name],
			[localize('turbofile.progress.source', "来源："), this.source],
			[localize('turbofile.progress.target', "目标："), this.target],
			[localize('turbofile.progress.state', "状态："), this.detail]
		] as const) {
			const caption = $('.turbofile-transfer-progress-detail-label');
			caption.textContent = label;
			details.append(caption, value);
		}
		const detailRow = $('.turbofile-transfer-progress-detail-row');
		this.cancel.type = 'button';
		this.cancel.className = 'turbofile-transfer-progress-cancel';
		this.cancel.textContent = localize('turbofile.progress.cancel', "取消传输");
		this._register(addDisposableListener(this.cancel, 'click', cancel));
		detailRow.append(details, this.cancel);
		body.append(hero, this.track, stats, detailRow);
		this.panel.append(header, body);
		this.element.appendChild(this.panel);
		this._register(addDisposableListener(this.element, 'click', event => {
			if (event.target === this.element) {
				close();
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				close();
			}
		}));
		for (const type of ['dragover', 'drop']) {
			this._register(addDisposableListener(this.element, type, event => {
				event.preventDefault();
				event.stopPropagation();
			}));
		}
	}

	focus(): void {
		this.closeButton.focus();
	}

	update(data: ITurboFileTransferProgressDialogData): void {
		if (this.data && (data.name !== this.data.name || data.source !== this.data.source || data.target !== this.data.target
			|| data.metrics.totalBytes !== this.data.metrics.totalBytes || data.metrics.elapsedMs < this.data.metrics.elapsedMs)) {
			this.stopProgressAnimation();
			this.progressMotion.reset(undefined, getWindow(this.element).performance.now());
		}
		this.data = data;
		const metrics = data.metrics;
		this.setText(this.speedLabel, metrics.status === 'success' ? localize('turbofile.progress.averageSpeed', "平均速度") : localize('turbofile.progress.currentSpeed', "当前速度"));
		this.setText(this.speed, data.speed);
		this.setText(this.status, data.state);
		this.status.hidden = metrics.status === 'running' && metrics.percentage !== undefined && !data.canceling;
		this.percentage.hidden = metrics.percentage === undefined;
		this.setText(this.percentage, metrics.percentage === undefined ? '' : `${metrics.percentage}%`);
		this.status.classList.toggle('is-error', metrics.status === 'error');
		this.setText(this.size, data.size);
		this.setText(this.time, data.time);
		for (const [element, value] of [[this.name, data.name], [this.source, data.source], [this.target, data.target], [this.detail, data.detail]] as const) {
			this.setText(element, value);
			element.title = value;
		}
		const active = metrics.status === 'running' || metrics.status === 'waiting';
		const indeterminate = active && metrics.fraction === undefined;
		this.track.classList.toggle('is-indeterminate', indeterminate);
		this.track.classList.toggle('is-settling', metrics.status === 'finishing');
		this.track.classList.toggle('is-complete', metrics.status === 'success');
		this.track.classList.toggle('is-empty', metrics.status !== 'success' && !indeterminate && (metrics.fraction === undefined || metrics.fraction <= 0));
		this.fill.style.width = metrics.status === 'success' ? '100%'
			: metrics.fraction === undefined ? active ? '' : '0%' : `${metrics.fraction * 100}%`;
		this.updateAnimationState();
		this.track.setAttribute('aria-valuetext', data.state);
		if (metrics.percentage === undefined) {
			this.track.removeAttribute('aria-valuenow');
		} else {
			this.track.setAttribute('aria-valuemin', '0');
			this.track.setAttribute('aria-valuemax', '100');
			this.track.setAttribute('aria-valuenow', String(metrics.percentage));
		}
		this.cancel.hidden = !data.cancelable;
		this.cancel.disabled = data.canceling;
		this.setText(this.cancel, data.canceling ? localize('turbofile.progress.canceling', "正在取消…") : localize('turbofile.progress.cancel', "取消传输"));
	}

	private updateAnimationState(): void {
		const animated = this.data?.metrics.status === 'running' && !this.data.canceling
			&& !this.element.ownerDocument.hidden && !this.element.hidden && this.element.isConnected;
		this.track.classList.toggle('is-animated', animated);
		const now = getWindow(this.element).performance.now();
		const fraction = this.data?.metrics.fraction;
		if (!animated || this.reducedMotion.matches || fraction === undefined) {
			this.stopProgressAnimation();
			this.progressMotion.reset(fraction, now);
			return;
		}
		const plan = this.progressMotion.update(fraction, now);
		if (plan !== this.motionPlan) {
			this.stopProgressAnimation();
			this.motionPlan = plan;
			if (plan) {
				this.progressAnimation = this.fill.animate(plan.fractions.map(value => ({ width: `${value * 100}%` })), {
					duration: plan.duration, easing: 'linear'
				});
			}
		}
	}

	private stopProgressAnimation(): void {
		this.progressAnimation?.cancel();
		this.progressAnimation = undefined;
		this.motionPlan = undefined;
	}

	private setText(element: HTMLElement, text: string): void {
		if (element.textContent !== text) {
			element.textContent = text;
		}
	}

	override dispose(): void {
		this.stopProgressAnimation();
		this.element.remove();
		super.dispose();
	}
}
