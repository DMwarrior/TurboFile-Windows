/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow } from '../../../../base/browser/dom.js';
import { IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import type { Event } from '../../../../base/common/event.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import type { ITurboFileDeviceSearchHit, ITurboFileDeviceSearchUpdate } from '../../../../platform/turbofile/common/turbofile.js';
import { TurboFilePaneSearch } from '../common/turbofilePaneSearch.js';

const pageSize = 100;
let searchModule: Promise<WebAssembly.Module | undefined> | undefined;

async function loadSearchModule(): Promise<WebAssembly.Module | undefined> {
	try {
		const uri = FileAccess.asBrowserUri('vs/../../resources/turbofile/paneSearch.wasm');
		const response = await fetch(uri.toString(true));
		return response.ok ? await WebAssembly.compile(await response.arrayBuffer()) : undefined;
	} catch {
		// Development builds and installations without the optional accelerator use the same ranking.
		return undefined;
	}
}

export type SearchPick<T> = { scope: 'pane'; item: T } | { scope: 'recursive'; hit: ITurboFileDeviceSearchHit };

export interface ITurboFilePaneSearchPanel extends IDisposable {
	readonly element: HTMLElement;
	focus(): void;
}

function installWindowControls(container: HTMLElement, element: HTMLElement, header: HTMLElement, store: DisposableStore): () => void {
	const raise = () => {
		container.querySelector('.turbofile-pane-search.is-front')?.classList.remove('is-front');
		element.classList.add('is-front');
	};
	store.add(addDisposableListener(element, 'focusin', raise));
	store.add(addDisposableListener(element, 'pointerdown', raise));
	const drag = store.add(new MutableDisposable<DisposableStore>());
	const startDrag = (event: PointerEvent, edge: string) => {
		if (event.button !== 0 || (event.target as HTMLElement).closest('button')) {
			return;
		}
		event.preventDefault();
		const listeners = new DisposableStore();
		drag.value = listeners;
		const owner = getWindow(element);
		const bounds = container.getBoundingClientRect();
		const panel = element.getBoundingClientRect();
		const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
		// Fractions of free space keep every edge inside the workbench when its size changes.
		const axis = (position: number, size: number, space: number, delta: number, min: number, low: string, high: string) => {
			if (edge.includes(low)) {
				const shift = clamp(delta, -position, size - min);
				position += shift;
				size -= shift;
			} else if (edge.includes(high)) {
				size = clamp(size + delta, min, space - position);
			} else if (!edge) {
				position += delta;
			}
			return { size, fraction: clamp(position / Math.max(1, space - size), 0, 1) * 100 + '%' };
		};
		listeners.add(addDisposableListener(owner, 'pointermove', move => {
			if (move.pointerId !== event.pointerId) {
				return;
			}
			const x = axis(panel.left - bounds.left, panel.width, bounds.width, move.clientX - event.clientX, Math.min(420, panel.width), 'w', 'e');
			const y = axis(panel.top - bounds.top, panel.height, bounds.height, move.clientY - event.clientY, Math.min(240, panel.height), 'n', 's');
			if (edge) {
				element.style.width = x.size + 'px';
				element.style.height = y.size + 'px';
			}
			element.style.setProperty('--search-x', x.fraction);
			element.style.setProperty('--search-y', y.fraction);
		}));
		const stop = () => drag.clear();
		listeners.add(addDisposableListener(owner, 'pointerup', stop));
		listeners.add(addDisposableListener(owner, 'pointercancel', stop));
		listeners.add(addDisposableListener(owner, 'blur', stop));
	};
	store.add(addDisposableListener(header, 'pointerdown', event => startDrag(event, '')));
	for (const edge of ['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se']) {
		const handle = append(element, $('.tf-search-resize', { 'data-edge': edge, 'aria-hidden': 'true' }));
		handle.style.cursor = edge + '-resize';
		store.add(addDisposableListener(handle, 'pointerdown', event => startDrag(event, edge)));
	}
	store.add(addDisposableListener(header, 'dblclick', () => {
		element.style.removeProperty('--search-x');
		element.style.removeProperty('--search-y');
		element.style.removeProperty('width');
		element.style.removeProperty('height');
	}));
	return raise;
}

/** Keep the original directory and results available while the user browses individual hits. */
export function showTurboFileSearch<T extends { name: string; directory?: boolean; size: string }>(
	container: HTMLElement, title: string, folder: string, items: readonly T[],
	onPick: (pick: SearchPick<T>) => void, onClose: () => void,
	searchRecursive?: (query: string) => Promise<Event<ITurboFileDeviceSearchUpdate>>
): ITurboFilePaneSearchPanel {
	const store = new DisposableStore();
	const subscription = store.add(new MutableDisposable());
	const element = append(container, $('.turbofile-pane-search', { role: 'dialog', 'aria-label': title }));
	store.add(toDisposable(() => element.remove()));
	const header = append(element, $('.tf-search-header'));
	append(header, $('span')).className = ThemeIcon.asClassName(Codicon.search);
	append(header, $('strong', {}, title));
	append(header, $('span.tf-search-path', { title: folder }, folder));
	const button = (parent: HTMLElement, icon: ThemeIcon, label: string, action: () => void) => {
		const control = append(parent, $<HTMLButtonElement>('button', { type: 'button', title: label, 'aria-label': label }));
		control.className = ThemeIcon.asClassName(icon);
		store.add(addDisposableListener(control, 'click', action));
		return control;
	};
	button(header, Codicon.chromeMinimize, localize('turbofile.searchMinimize', "最小化搜索"), () => {
		element.classList.add('is-minimized');
		container.focus({ preventScroll: true });
	});
	button(header, Codicon.close, localize('turbofile.searchClose', "关闭搜索"), onClose);
	const raise = installWindowControls(container, element, header, store);
	const controls = append(element, $('.tf-search-controls'));
	const input = append(controls, $<HTMLInputElement>('input', { type: 'text', 'aria-label': title, placeholder: localize('turbofile.quickFindHint', "输入部分名称，空格分隔多个关键词，按 Enter 定位") }));
	const scope = append(controls, $<HTMLSelectElement>('select', { 'aria-label': localize('turbofile.searchScope', "搜索范围") }));
	if (searchRecursive) {
		append(scope, $('option', { value: 'recursive' }, localize('turbofile.findRecursive', "当前目录及子目录")));
	}
	append(scope, $('option', { value: 'pane' }, localize('turbofile.findInFolder', "仅当前目录")));
	scope.disabled = !searchRecursive;
	const list = append(element, $('.tf-search-results', { role: 'listbox', 'aria-label': title }));
	const footer = append(element, $('.tf-search-footer'));
	const info = append(footer, $('.tf-search-info'));
	const summary = append(info, $('span', { role: 'status' }));
	const progress = append(info, $('span.tf-search-scanned'));
	const elapsed = append(info, $('span.tf-search-elapsed'));
	const timer = store.add(new IntervalTimer());
	const numberFormat = new Intl.NumberFormat();
	let started = 0;
	const showElapsed = (finished: boolean) => {
		const ms = performance.now() - started;
		const duration = finished && ms < 1000
			? localize('turbofile.searchMillis', "{0} 毫秒", Math.max(1, Math.round(ms)))
			: localize('turbofile.searchSeconds', "{0} 秒", (ms / 1000).toFixed(finished ? 2 : 1));
		elapsed.textContent = localize('turbofile.searchElapsed', "耗时 {0}", duration);
	};
	const showScanned = (count: number) => {
		progress.textContent = localize('turbofile.searchScanned', "已扫描 {0} 项", numberFormat.format(count));
	};
	const setSearching = (busy: boolean) => {
		footer.classList.toggle('is-searching', busy);
		list.setAttribute('aria-busy', String(busy));
		timer.cancel();
		if (busy) {
			started = performance.now();
			showElapsed(false);
			timer.cancelAndSet(() => showElapsed(false), 200);
		}
	};
	const previous = button(footer, Codicon.chevronLeft, localize('turbofile.findPrevious', "上一页"), () => page(-1));
	const next = button(footer, Codicon.chevronRight, localize('turbofile.findNext', "下一页"), () => page(1));
	let search: TurboFilePaneSearch | undefined;
	let matches: number[] | undefined;
	const hits: ITurboFileDeviceSearchHit[] = [];
	let generation = 0;
	let status = '';
	let start = 0;
	let active = 0;
	const recursive = () => scope.value === 'recursive';
	const total = () => recursive() ? hits.length : matches?.length ?? items.length;
	const select = (index: number) => {
		const row = list.children[index - start];
		if (row) {
			list.children[active - start]?.setAttribute('aria-selected', 'false');
			active = index;
			row.setAttribute('aria-selected', 'true');
			row.scrollIntoView({ block: 'nearest' });
		}
	};
	const accept = () => {
		if (active < total()) {
			onPick(recursive() ? { scope: 'recursive', hit: hits[active] } : { scope: 'pane', item: items[matches?.[active] ?? active] });
		}
	};
	const render = () => {
		const count = total();
		const end = Math.min(start + pageSize, count);
		previous.disabled = start === 0;
		next.disabled = end >= count;
		const range = count > pageSize ? localize('turbofile.deviceFindPage', "第 {0}–{1} 项，共 {2} 项", start + 1, end, count) : localize('turbofile.deviceFindCount', "找到 {0} 项", count);
		summary.textContent = !input.value.trim() && recursive() ? status : status ? range + ' · ' + status : range;
		summary.title = summary.textContent;
		// Appending a batch must not replace the hovered row or reset the scroll offset.
		for (let i = start + list.childElementCount; i < end; i++) {
			const index = matches?.[i] ?? i;
			const hit = recursive() ? hits[i] : undefined;
			const item = items[index];
			const name = hit?.name ?? item.name;
			const detail = hit ? hit.parent : item.directory ? localize('turbofile.folderLabel', "文件夹") : item.size;
			const row = append(list, $('.tf-search-row', { role: 'option', 'aria-selected': String(i === active), title: name + '\n' + detail }));
			const label = append(row, $('span'));
			let offset = 0;
			if (!hit) {
				for (const match of search?.highlights(index, name) ?? []) {
					label.append(name.slice(offset, match.start));
					append(label, $('b', {}, name.slice(match.start, match.end)));
					offset = match.end;
				}
			}
			label.append(name.slice(offset));
			append(row, $('span.tf-search-path', {}, detail));
		}
	};
	const resetPage = (offset: number) => {
		start = active = offset;
		list.replaceChildren();
		list.scrollTop = 0;
		render();
	};
	const page = (direction: number) => {
		const offset = start + pageSize * direction;
		if (offset >= 0 && offset < total()) {
			resetPage(offset);
			input.focus();
		}
	};
	const scheduled = store.add(new RunOnceScheduler(async () => {
		const id = generation;
		setSearching(true);
		const current = () => !store.isDisposed && generation === id;
		const update = (result: ITurboFileDeviceSearchUpdate) => {
			if (!current()) {
				return;
			}
			if (result.scanned !== undefined) {
				showScanned(result.scanned);
			} else if (result.hits.length) {
				progress.textContent = '';
			}
			if (!result.hits.length && !result.done) {
				return;
			}
			hits.push(...result.hits);
			if (result.done) {
				setSearching(false);
				showElapsed(true);
				subscription.clear();
				status = result.error || (result.limited ? localize('turbofile.findLimit', "已达显示上限，请细化关键词")
					: result.skipped ? localize('turbofile.findPartial', "已跳过无法读取的目录")
						: hits.length ? localize('turbofile.findDone', "搜索完成") : localize('turbofile.findNone', "没有匹配项"));
			}
			render();
		};
		try {
			const event = await searchRecursive?.(input.value);
			if (event && current()) {
				subscription.value = event(update);
			}
		} catch (error) {
			update({ hits: [], done: true, error: error instanceof Error ? error.message : String(error) });
		}
	}, 180));
	const refresh = () => {
		generation++;
		scheduled.cancel();
		setSearching(false);
		elapsed.textContent = '';
		progress.textContent = '';
		subscription.clear();
		hits.length = 0;
		if (recursive()) {
			status = input.value.trim() ? localize('turbofile.findScanning', "正在搜索…") : localize('turbofile.findEnterQuery', "输入关键词开始搜索");
			if (input.value.trim()) {
				scheduled.schedule();
			}
		} else {
			started = performance.now();
			if (!search) {
				search = new TurboFilePaneSearch(items);
				if (items.length >= 4096) {
					searchModule ??= loadSearchModule();
					void searchModule.then(module => {
						if (module && !store.isDisposed) {
							search?.accelerate(module);
						}
					});
				}
			}
			matches = search.find(input.value);
			status = '';
			if (input.value.trim()) {
				progress.textContent = localize('turbofile.searchFolderSize', "目录共 {0} 项", numberFormat.format(items.length));
				showElapsed(true);
				status = total() ? localize('turbofile.findDone', "搜索完成") : localize('turbofile.findNone', "没有匹配项");
			}
		}
		resetPage(0);
	};
	store.add(addDisposableListener(input, 'input', refresh));
	store.add(addDisposableListener(scope, 'change', () => {
		refresh();
		input.focus();
	}));
	store.add(addDisposableListener(list, 'click', event => {
		const row = (event.target as HTMLElement).closest('.tf-search-row');
		if (row && row.parentElement === list) {
			select(start + Array.prototype.indexOf.call(list.children, row));
			accept();
		}
	}));
	store.add(addDisposableListener(input, 'keydown', event => {
		if (event.isComposing) {
			return;
		}
		switch (event.key) {
			case 'ArrowUp': select(active - 1); break;
			case 'ArrowDown': select(active + 1); break;
			case 'PageUp': page(-1); break;
			case 'PageDown': page(1); break;
			case 'Enter':
				if (scheduled.isScheduled()) {
					scheduled.schedule(0);
				} else {
					accept();
				}
				break;
			default: return;
		}
		event.preventDefault();
		event.stopPropagation();
	}));
	refresh();
	input.focus({ preventScroll: true });
	return {
		element,
		focus: () => {
			element.classList.remove('is-minimized');
			raise();
			input.focus({ preventScroll: true });
		},
		dispose: () => store.dispose()
	};
}
