/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/turbofileReleaseDialog.css';
import { $, getWindow } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ITurboFileRelease, TurboFileChangeKind, turboFileReleaseNotes } from '../common/turbofileReleaseNotes.js';
import { TurboFileReleaseScroll } from '../common/turbofileReleaseScroll.js';

const categories: ReadonlyArray<[TurboFileChangeKind, string]> = [
	['feature', localize('turbofile.notes.features', "功能更新")],
	['fix', localize('turbofile.notes.fixes', "问题修复")],
	['performance', localize('turbofile.notes.performance', "性能优化")],
	['improvement', localize('turbofile.notes.improvement', "改进")]
];

function renderRelease(name: string, version: string, icon: SVGElement, release: ITurboFileRelease | undefined): HTMLElement {
	const article = $('article.tf-notes-version');
	const header = $('header.tf-notes-header');
	const title = localize('turbofile.notes.title', "{0} {1} 的更新内容", name, version);
	const copy = $('div', undefined, $('h1#turbofile-notes-title', undefined, title));
	header.append(icon, copy);
	article.appendChild(header);
	if (!release) {
		article.appendChild($('p.tf-notes-intro', undefined, localize('turbofile.notes.missing', "当前版本暂无更新说明。")));
		return article;
	}
	copy.appendChild($('time', { datetime: release.date }, localize('turbofile.notes.date', "{0} 发布", release.date)));

	for (const paragraph of release.introduction ?? []) {
		article.appendChild($('p.tf-notes-intro', undefined, paragraph));
	}
	for (const [kind, label] of categories) {
		const changes = release.changes.filter(change => change.kind === kind);
		if (!changes.length) {
			continue;
		}
		const section = $('section.tf-notes-group', { 'data-kind': kind });
		const tag = $('h2.tf-notes-tag', undefined, label, $('span', undefined, String(changes.length)));
		const list = $('ul');
		for (const change of changes) {
			const description = $('div', undefined, $('strong', undefined, change.title), ' ', change.text);
			list.appendChild($('li', undefined, description));
		}
		section.append(tag, list);
		article.appendChild(section);
	}
	return article;
}

/** Keep precision touchpad input and direct scrollbar manipulation native. */
function bindReleaseScroll(reader: HTMLElement): IDisposable {
	const win = getWindow(reader);
	const reduce = win.matchMedia('(prefers-reduced-motion: reduce)');
	let glide: TurboFileReleaseScroll | undefined;
	let frame: number | undefined;
	const stop = () => {
		if (frame !== undefined) {
			win.cancelAnimationFrame(frame);
			frame = undefined;
		}
		glide = undefined;
	};
	const tick = (now: number) => {
		frame = undefined;
		if (!glide || !reader.isConnected) {
			return;
		}
		const sample = glide.sample(now);
		reader.scrollTop = sample.position;
		if (sample.done) {
			glide = undefined;
		} else {
			frame = win.requestAnimationFrame(tick);
		}
	};
	const wheel = (event: WheelEvent) => {
		const unit = event.deltaMode;
		// Fractional display scaling can turn a regular wheel notch into e.g. 119.999996 px.
		const pixels = Math.round(event.deltaY);
		const precision = unit === WheelEvent.DOM_DELTA_PIXEL && (Math.abs(pixels) < 40 || Math.abs(pixels - event.deltaY) > 0.01);
		if (reduce.matches || !event.cancelable || event.ctrlKey || event.metaKey || event.shiftKey || !event.deltaY
			|| precision) {
			stop();
			return;
		}
		event.preventDefault();
		const height = reader.clientHeight;
		const distance = unit === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 100 / 3 : unit === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * height : pixels;
		glide ??= new TurboFileReleaseScroll();
		glide.move(reader.scrollTop, distance, reader.scrollHeight - height, win.performance.now());
		frame ??= win.requestAnimationFrame(tick);
	};
	reader.addEventListener('wheel', wheel, { passive: false });
	reader.addEventListener('pointerdown', stop);
	reader.addEventListener('keydown', stop);
	reduce.addEventListener('change', stop);
	return toDisposable(() => {
		stop();
		reader.removeEventListener('wheel', wheel);
		reader.removeEventListener('pointerdown', stop);
		reader.removeEventListener('keydown', stop);
		reduce.removeEventListener('change', stop);
	});
}

/** A top-layer reader survives file-panel refreshes without resetting its scroll position. */
export function showTurboFileReleaseDialog(
	owner: Document, product: IProductService, opener: IOpenerService, icon: SVGElement, onClose: () => void
): IDisposable {
	const dialog = owner.createElement('dialog');
	dialog.className = 'turbofile-release-notes-panel';
	const reader = $('div.tf-notes-reader');
	reader.tabIndex = 0;
	reader.autofocus = true;
	const current = turboFileReleaseNotes.find(item => item.version === product.version);
	reader.appendChild(renderRelease(product.nameShort, product.version, icon, current));
	dialog.setAttribute('aria-labelledby', 'turbofile-notes-title');
	const footer = $('footer.tf-notes-footer');
	const github = $('button.tf-notes-github', { type: 'button' }, renderIcon(Codicon.linkExternal), localize('turbofile.notes.github', "在 GitHub 上查看"));
	github.addEventListener('click', () => {
		void opener.open(`https://github.com/DMwarrior/TurboFile-Windows/releases/tag/v${encodeURIComponent(product.version)}`, { openExternal: true });
	});
	const close = $('button.tf-notes-close', { type: 'button' }, localize('turbofile.notes.close', "关闭"));
	footer.append(github, close);
	dialog.append(reader, footer);
	return showReader(dialog, reader, [close], onClose);
}

function shortcutKeys(chord: string): HTMLElement {
	const keys = $('span.tf-keys');
	for (const key of chord.split('+')) {
		if (keys.childElementCount) {
			keys.append('+');
		}
		keys.appendChild($('kbd', undefined, key));
	}
	return keys;
}

/** Use only commands handled by the focused file list, grid or preview. */
export function showTurboFileShortcutGuide(owner: Document, onClose: () => void): IDisposable {
	const dialog = owner.createElement('dialog');
	dialog.className = 'turbofile-release-notes-panel tf-shortcut-guide';
	dialog.setAttribute('aria-labelledby', 'tf-shortcut-heading');
	const closeLabel = localize('turbofile.notes.close', "关闭");
	const dismiss = $('button.tf-shortcut-dismiss', { type: 'button', 'aria-label': closeLabel }, renderIcon(Codicon.close));
	const header = $('header', undefined,
		$('span.tf-shortcut-badge', undefined, renderIcon(Codicon.keyboard)),
		$('div', undefined,
			$('h1#tf-shortcut-heading', undefined, localize('turbofile.shortcuts', "快捷键说明")),
			$('p', undefined, localize('turbofile.keys.intro', "常用操作、文件浏览与预览快捷键。"))),
		dismiss);
	const reader = $('div.tf-notes-reader', { tabindex: 0, autofocus: true });
	const cards = $('div.tf-shortcut-cards');
	const card = (icon: typeof Codicon.keyboard, title: string, keys: string, description: string) => {
		cards.appendChild($('section', undefined,
			$('h2', undefined, renderIcon(icon), title), shortcutKeys(keys), $('p', undefined, description)));
	};
	card(Codicon.openPreview, localize('turbofile.keys.preview', "快速预览"), localize('turbofile.keys.space', "空格"),
		localize('turbofile.keys.previewHint', "选中项目后按空格预览，再按一次关闭。"));
	card(Codicon.search, localize('turbofile.keys.search', "搜索文件"), 'Ctrl+F',
		localize('turbofile.keys.searchHint', "默认搜索当前目录及子目录，也可选择仅当前目录。点 − 隐藏，重新点击搜索可恢复。点 × 关闭。"));
	card(Codicon.location, localize('turbofile.keys.path', "跳转到目录"), 'Ctrl+L',
		localize('turbofile.keys.pathHint', "在文件列表中按 Ctrl + L 编辑路径。输入或粘贴目标路径后，按 Enter 跳转。"));
	card(Codicon.edit, localize('turbofile.keys.rename', "重命名"), 'F2',
		localize('turbofile.keys.renameHint', "在文件列表中修改所选项目的名称。按 Enter 确认，按 Esc 取消。"));
	card(Codicon.folderOpened, localize('turbofile.keys.open', "打开所选项目"), 'Enter',
		localize('turbofile.keys.openHint', "进入文件夹、打开文件或查看原图。在快速预览中按 Enter 可直接打开当前项目。"));

	const operations = $('section.tf-shortcut-operations', undefined, $('h2', undefined, localize('turbofile.keys.files', "文件操作")));
	const commands = $('div.tf-shortcut-commands');
	const command = (icon: typeof Codicon.keyboard, title: string, keys: string) => {
		commands.appendChild($('div', undefined, renderIcon(icon), title, shortcutKeys(keys)));
	};
	command(Codicon.copy, localize('turbofile.keys.copy', "复制"), 'Ctrl+C');
	command(Codicon.arrowSwap, localize('turbofile.keys.cut', "剪切"), 'Ctrl+X');
	command(Codicon.clippy, localize('turbofile.keys.paste', "粘贴"), 'Ctrl+V');
	command(Codicon.checkAll, localize('turbofile.keys.all', "全选"), 'Ctrl+A');
	command(Codicon.refresh, localize('turbofile.keys.refresh', "刷新"), 'F5');
	command(Codicon.trash, localize('turbofile.keys.delete', "删除"), 'Delete');
	command(Codicon.clearAll, localize('turbofile.keys.clear', "取消选择"), 'Esc');
	command(Codicon.arrowUp, localize('turbofile.keys.parent', "上级目录"), 'Alt+↑');
	operations.append(commands, $('div.tf-shortcut-tip', undefined, shortcutKeys('Backspace'), localize('turbofile.keys.back', "也可以返回上级目录。")));
	reader.append(cards, operations);

	const group = (icon: typeof Codicon.keyboard, label: string, rows: readonly [string, string][]) => {
		const details = $('details', undefined, $('summary', undefined, renderIcon(icon), label, renderIcon(Codicon.chevronDown)));
		for (const [keys, action] of rows) {
			const row = $('div.tf-shortcut-row', undefined, $('span', undefined, action));
			for (const combo of keys.split('/')) {
				row.appendChild(shortcutKeys(combo));
			}
			details.appendChild(row);
		}
		reader.appendChild(details);
	};
	group(Codicon.listSelection, localize('turbofile.keys.list', "文件列表获得焦点时"), [
		['↑/↓', localize('turbofile.keys.move', "选择上一项或下一项")],
		['Home/End', localize('turbofile.keys.ends', "跳到第一项或最后一项")],
		['PageUp/PageDown', localize('turbofile.keys.page', "向上或向下翻页")],
		['Shift+↑/Shift+↓', localize('turbofile.keys.extend', "连续选择多项")],
		[localize('turbofile.keys.ctrlClick', "Ctrl+单击"), localize('turbofile.keys.toggle', "逐个选择或取消选择")]
	]);
	group(Codicon.openPreview, localize('turbofile.keys.look', "快速预览时"), [
		['↑/↓', localize('turbofile.keys.neighbor', "切换到上一个或下一个项目")],
		['←/→', localize('turbofile.keys.browse', "切换项目，查看多页文档时翻页或切换工作表")],
		['PageUp/PageDown', localize('turbofile.keys.turn', "翻阅 PDF、幻灯片或工作表")],
		[localize('turbofile.keys.ctrlWheel', "Ctrl+滚轮"), localize('turbofile.keys.zoom', "缩放图片或文档")],
		[localize('turbofile.keys.closePreview', "空格/Esc"), localize('turbofile.keys.closeLook', "关闭快速预览")]
	]);
	group(Codicon.fileMedia, localize('turbofile.keys.images', "图片网格与原图预览"), [
		[localize('turbofile.keys.ctrlWheel', "Ctrl+滚轮"), localize('turbofile.keys.columns', "在图片网格中调整每行的图片数量")],
		[localize('turbofile.keys.shiftClick', "Shift+单击"), localize('turbofile.keys.range', "在网格中选择一段连续的图片")],
		['←/→', localize('turbofile.keys.imagesMove', "预览原图时切换上一张或下一张")],
		['Ctrl+0', localize('turbofile.keys.fit', "开启或取消原图适应窗口")],
		['Esc', localize('turbofile.keys.exit', "退出原图预览")]
	]);
	reader.appendChild($('div.tf-shortcut-tip', undefined, shortcutKeys('Delete'), localize('turbofile.keys.trashWarning', "在回收站中删除会永久移除所选项目，请先核对文件名。")));
	reader.appendChild($('p.tf-shortcut-note', undefined, localize('turbofile.keys.note', "快捷键作用于当前面板。输入文字时，复制、剪切和粘贴只操作文本。")));
	const close = $('button.tf-notes-close', { type: 'button' }, closeLabel);
	const footer = $('footer.tf-notes-footer', undefined,
		$('span.tf-shortcut-tip', undefined, shortcutKeys('Esc'), localize('turbofile.keys.closeGuide', "关闭说明")), close);
	dialog.append(header, reader, footer);
	return showReader(dialog, reader, [dismiss, close], onClose);
}

function showReader(dialog: HTMLDialogElement, reader: HTMLElement, closeButtons: HTMLElement[], onClose: () => void): IDisposable {
	dialog.ownerDocument.body.appendChild(dialog);
	const scroll = bindReleaseScroll(reader);
	const dismiss = () => {
		if (dialog.classList.contains('is-closing')) {
			return;
		}
		dialog.classList.add('is-closing');
		const animation = dialog.getAnimations().find(item => item instanceof CSSAnimation && item.animationName === 'tf-notes-out');
		if (animation) {
			void animation.finished.then(onClose, onClose);
		} else {
			onClose();
		}
	};
	for (const button of closeButtons) {
		button.addEventListener('click', dismiss);
	}
	dialog.addEventListener('keydown', event => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			dismiss();
		}
	});
	dialog.addEventListener('cancel', event => {
		event.preventDefault();
		dismiss();
	});
	dialog.addEventListener('click', event => {
		if (event.target === dialog) {
			const rect = dialog.getBoundingClientRect();
			if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
				dismiss();
			}
		}
	});
	dialog.showModal();
	return toDisposable(() => {
		scroll.dispose();
		dialog.close();
		dialog.remove();
	});
}
