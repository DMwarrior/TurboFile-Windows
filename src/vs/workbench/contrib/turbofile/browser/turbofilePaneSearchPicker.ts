/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import type { Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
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

type SearchPick<T> = IQuickPickItem & ({ scope: 'pane'; item: T } | { scope: 'recursive'; hit: ITurboFileDeviceSearchHit });

/** The pane snapshot stays local. Only an explicit scope switch starts a recursive search. */
export async function pickTurboFileName<T extends { name: string; directory?: boolean; size: string }>(
	service: IQuickInputService, side: string, items: readonly T[],
	searchRecursive?: (query: string) => Promise<Event<ITurboFileDeviceSearchUpdate>>,
	onCancel?: Event<void>
): Promise<SearchPick<T> | undefined> {
	const store = new DisposableStore();
	const picker = store.add(service.createQuickPick<SearchPick<T>>());
	const subscription = store.add(new MutableDisposable());
	let recursive = false;
	let generation = 0;
	let status = '';
	const hits: ITurboFileDeviceSearchHit[] = [];
	const previous = { iconClass: ThemeIcon.asClassName(Codicon.chevronLeft), tooltip: localize('turbofile.findPrevious', "上一页") };
	const next = { iconClass: ThemeIcon.asClassName(Codicon.chevronRight), tooltip: localize('turbofile.findNext', "下一页") };
	picker.matchOnLabel = false;
	picker.sortByLabel = false;
	picker.customButton = !!searchRecursive;
	picker.customButtonSecondary = true;
	const recursiveLabel = localize('turbofile.findRecursive', "搜索当前目录及子目录");
	picker.customLabel = recursiveLabel;
	picker.placeholder = localize('turbofile.quickFindHint', "输入部分名称，空格分隔多个关键词，按 Enter 定位");
	let search: TurboFilePaneSearch | undefined;
	let matches: number[] | undefined;
	let start = 0;
	const total = () => recursive ? hits.length : matches?.length ?? items.length;
	const render = () => {
		const count = total();
		const end = Math.min(start + pageSize, count);
		const title = recursive ? localize('turbofile.recursiveFindTitle', "{0}当前目录及子目录 · {1} · {2}", side, count > pageSize
			? localize('turbofile.deviceFindPage', "第 {0}–{1} 项，共 {2} 项", start + 1, end, count)
			: localize('turbofile.deviceFindCount', "{0} 项", count), status) : count > pageSize
			? localize('turbofile.quickFindPage', "{0}当前目录 · 第 {1}–{2} 项，共 {3} 项", side, start + 1, end, count)
			: count ? localize('turbofile.quickFindTitle', "在{0}当前目录查找", side)
				: localize('turbofile.quickFindEmpty', "{0}当前目录 · 没有匹配项", side);
		// Each QuickPick setter performs a layout. Keep the header and its actions
		// intact when typing only changes the contents of the current page.
		if (title !== picker.title) {
			picker.title = title;
		}
		const buttons = picker.buttons;
		if (buttons.includes(previous) !== (start > 0) || buttons.includes(next) !== (end < count)) {
			picker.buttons = [...(start ? [previous] : []), ...(end < count ? [next] : [])];
		}
		const picks: SearchPick<T>[] = [];
		for (let i = start; i < end; i++) {
			if (recursive) {
				const hit = hits[i];
				picks.push({ scope: 'recursive', label: hit.name, description: hit.parent, tooltip: hit.parent, hit });
				continue;
			}
			const index = matches ? matches[i] : i;
			const item = items[index];
			picks.push({
				scope: 'pane',
				label: item.name,
				description: item.directory ? localize('turbofile.folderLabel', "文件夹") : item.size,
				highlights: { label: search?.highlights(index, item.name) },
				item
			});
		}
		const active = picker.activeItems[0];
		if (recursive && active?.scope === 'recursive') {
			const selected = picks.find(pick => pick.scope === 'recursive' && pick.hit === active.hit);
			if (selected) {
				if (picker.items.length === picks.length) {
					return;
				}
				picker.keepScrollPosition = true;
				picker.items = picks;
				picker.activeItems = [selected];
				picker.keepScrollPosition = false;
				return;
			}
		}
		picker.items = picks;
	};
	const scheduled = store.add(new RunOnceScheduler(async () => {
		const id = generation;
		const current = () => !store.isDisposed && generation === id;
		const update = (result: ITurboFileDeviceSearchUpdate) => {
			if (!current()) {
				return;
			}
			hits.push(...result.hits);
			if (result.done) {
				picker.busy = false;
				subscription.clear();
				status = result.error || (result.limited ? localize('turbofile.findLimit', "已达显示上限，请细化关键词")
					: result.skipped ? localize('turbofile.findPartial', "已跳过无法读取的目录")
						: hits.length ? localize('turbofile.findDone', "搜索完成") : localize('turbofile.findNone', "没有匹配项"));
			}
			render();
		};
		try {
			const event = await searchRecursive?.(picker.value);
			if (event && current()) {
				subscription.value = event(update);
			}
		} catch (error) {
			update({ hits: [], done: true, error: error instanceof Error ? error.message : String(error) });
		}
	}, 400));
	const refresh = () => {
		generation++;
		scheduled.cancel();
		subscription.clear();
		hits.length = 0;
		start = 0;
		picker.busy = recursive && !!picker.value.trim();
		if (recursive) {
			status = picker.busy ? localize('turbofile.findScanning', "正在搜索…") : localize('turbofile.findEnterQuery', "输入关键词开始搜索");
			if (picker.busy) {
				scheduled.schedule();
			}
		} else {
			search ??= new TurboFilePaneSearch(items);
			matches = search.find(picker.value);
		}
		render();
	};
	try {
		return await new Promise<SearchPick<T> | undefined>(resolve => {
			if (onCancel) {
				store.add(onCancel(() => picker.hide()));
			}
			store.add(picker.onDidChangeValue(refresh));
			store.add(picker.onDidCustom(() => {
				recursive = !recursive;
				picker.customLabel = recursive ? localize('turbofile.findInFolder', "仅搜当前目录") : recursiveLabel;
				refresh();
				service.focus();
			}));
			store.add(picker.onDidTriggerButton(button => {
				if (button === next && start + pageSize < total()) {
					start += pageSize;
				} else if (button === previous && start >= pageSize) {
					start -= pageSize;
				} else {
					return;
				}
				render();
			}));
			store.add(picker.onDidAccept(() => {
				const pick = picker.activeItems[0];
				if (pick && picker.items.includes(pick)) {
					resolve(pick);
					picker.hide();
				}
			}));
			store.add(picker.onDidHide(() => resolve(undefined)));
			render();
			picker.show();
			if (items.length >= 4096) {
				searchModule ??= loadSearchModule();
				void searchModule.then(module => {
					if (module && !store.isDisposed) {
						search ??= new TurboFilePaneSearch(items);
						search.accelerate(module);
					}
				});
			}
		});
	} finally {
		store.dispose();
	}
}
