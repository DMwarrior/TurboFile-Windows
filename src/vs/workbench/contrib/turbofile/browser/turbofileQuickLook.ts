/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, getWindow, isHTMLButtonElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { ITurboFileSshService, ITurboFileTransferEndpoint, TurboFileQuickLookKind } from '../../../../platform/turbofile/common/turbofile.js';

interface IQuickLookItem {
	readonly name: string;
	readonly path?: string;
	readonly directory?: boolean;
	readonly size: string;
	readonly modified: string;
}

export function quickLookKind(item: Pick<IQuickLookItem, 'name' | 'directory'>): TurboFileQuickLookKind {
	if (item.directory) {
		return 'folder';
	}
	const name = item.name.toLowerCase();
	const ext = name.slice(name.lastIndexOf('.') + 1);
	switch (ext) {
		case 'pdf': case 'docx': case 'xlsx': case 'pptx': case 'zip': return ext;
		case 'docm': case 'dotx': return 'docx';
		case 'xlsm': case 'xltx': return 'xlsx';
		case 'pptm': case 'ppsx': return 'pptx';
	}
	if (/\.(png|jpe?g|bmp|avif|gif|ico|svg|webp|jfif|apng)$/.test(name)) { return 'image'; }
	if (/\.(heic|heif|tiff?|raw|dng|arw|cr[23]|nef|raf|orf|psd|ai|indd|sketch|epub)$/.test(name)) { return 'thumbnail'; }
	if (/\.(mp4|m4v|webm|mov|ogv|mkv|avi|wmv)$/.test(name)) { return 'video'; }
	if (/\.(mp3|aac|m4a|flac|ogg|wav|opus|wma)$/.test(name)) { return 'audio'; }
	if (/\.(tar|tgz|gz|bz2|xz|zst|rar|7z|tbz2|txz|tzst)$/.test(name)) { return 'archive'; }
	if (/\.(doc|ppt|xls|exe|msi|dll|obj|lib|iso|bin|class|pdb|dat|db|sqlite|onnx|pt|pth|npy|npz|safetensors|pkl|pyc|ttf|otf|woff2?)$/.test(name)) { return 'info'; }
	// Probe unfamiliar files as text, but never interpret their contents as markup or executable code.
	return 'text';
}

function textDecoder(bytes: Uint8Array): TextDecoder | undefined {
	if (bytes[0] === 255 && bytes[1] === 254) { return new TextDecoder('utf-16le'); }
	if (bytes[0] === 254 && bytes[1] === 255) { return new TextDecoder('utf-16be'); }
	if (bytes.includes(0)) { return undefined; }
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
		return new TextDecoder();
	} catch {
		return new TextDecoder('gb18030');
	}
}

interface IQuickLookDocument {
	lines?: string[];
	sheets?: string[];
	rows?: string[][];
	numbers?: number[];
	truncated?: boolean;
}

export function showQuickLook(
	host: HTMLElement, service: ITurboFileSshService, first: IQuickLookItem, showHidden: boolean,
	endpoint: (path: string) => Promise<ITurboFileTransferEndpoint>,
	move: (step: number) => IQuickLookItem | undefined, open: () => void, onClose: () => void
): IDisposable {
	const win = getWindow(host);
	const dialog = host.ownerDocument.createElement('dialog');
	dialog.className = 'turbofile-quick-look';
	dialog.setAttribute('aria-label', '快速预览');
	const header = $('header');
	const title = $('strong');
	const details = $('span');
	const tools = $('.tf-look-tools');
	const stage = $('.tf-look-stage');
	stage.setAttribute('aria-label', '文件内容');
	stage.tabIndex = 0;
	const footer = $('footer');
	const hint = $('span');
	const pagination = $('.tf-look-pages');
	header.append(title, details, tools);
	footer.append(hint, pagination);
	dialog.append(header, stage, footer);
	const store = new DisposableStore();
	const file = store.add(new DisposableStore());
	const view = store.add(new MutableDisposable<IDisposable>());
	let generation = 0;
	let id = '';
	let page = 0;
	let count = 1;
	let zoom = 1;
	let kind: TurboFileQuickLookKind;
	let decoder: TextDecoder | undefined;
	let text = '';
	let loading = false;
	const button = (parent: HTMLElement, icon: typeof Codicon.close, label: string, action: () => void) => {
		const b = $('button') as HTMLButtonElement;
		b.type = 'button';
		b.title = label;
		b.setAttribute('aria-label', label);
		b.append(renderIcon(icon));
		b.onclick = action;
		parent.append(b);
		return b;
	};
	const close = () => {
		store.dispose();
		onClose();
	};
	const setZoom = (value: number) => {
		zoom = Math.max(0.25, Math.min(6, value));
		stage.style.setProperty('--look-zoom', String(zoom));
		stage.classList.toggle('is-zoomed', zoom > 1);
		reset.textContent = Math.round(zoom * 100) + '%';
	};
	button(tools, Codicon.zoomOut, '缩小', () => setZoom(zoom / 1.2));
	const reset = button(tools, Codicon.screenNormal, '恢复缩放', () => setZoom(1));
	button(tools, Codicon.zoomIn, '放大', () => setZoom(zoom * 1.2));
	button(tools, Codicon.goToFile, '打开文件 (Enter)', () => { close(); open(); });
	button(tools, Codicon.close, '关闭 (Esc)', close);

	const message = (value: string) => {
		const label = $('.tf-look-message');
		label.textContent = value;
		stage.replaceChildren(label);
	};
	const info = (item: IQuickLookItem) => {
		const box = $('.tf-look-info');
		const label = $('strong');
		label.textContent = item.name;
		const path = $('span');
		path.textContent = item.path ?? '';
		box.append(renderIcon(Codicon.file), label, path);
		stage.replaceChildren(box);
	};
	const turn = (to: number) => {
		if (to < 0 || to >= count || to === page || (kind === 'text' && (loading || to !== page + 1))) {
			return;
		}
		page = to;
		loading = true;
		const current = id;
		void service.turnQuickLookPage(id, page).catch(() => {
			if (!store.isDisposed && id === current) {
				loading = false;
				message('无法加载此页');
			}
		});
	};
	const pages = (sheets?: string[]) => {
		if (pagination.contains(dialog.ownerDocument.activeElement)) {
			stage.focus({ preventScroll: true });
		}
		pagination.replaceChildren();
		if (count <= 1 && !sheets) { return; }
		if (kind !== 'text') {
			hint.textContent = '↑ ↓ 切换文件　 ← → 翻页　 空格关闭';
		}
		if (kind === 'text') {
			if (page + 1 < count) {
				const more = button(pagination, Codicon.chevronDown, '继续读取', () => turn(page + 1));
				more.append('加载更多');
			}
			return;
		}
		button(pagination, Codicon.chevronLeft, '上一页 (PageUp)', () => turn(page - 1)).disabled = page === 0;
		if (sheets) {
			const list = $('select') as HTMLSelectElement;
			list.setAttribute('aria-label', '工作表');
			sheets.forEach((name, i) => list.add(new Option(name, String(i), false, i === page)));
			list.onchange = () => turn(list.selectedIndex);
			pagination.append(list);
		}
		pagination.append((page + 1) + ' / ' + count);
		button(pagination, Codicon.chevronRight, '下一页 (PageDown)', () => turn(page + 1)).disabled = page + 1 === count;
	};
	const display = (item: IQuickLookItem, bytes: Uint8Array) => {
		view.clear();
		const previousScroll = stage.scrollTop;
		stage.scrollTo(0, 0);
		pages();
		if (kind === 'pdf' || kind === 'image' || kind === 'thumbnail' || kind === 'audio' || kind === 'video') {
			const media = kind === 'audio' || kind === 'video' ? host.ownerDocument.createElement(kind) : undefined;
			const type = kind === 'pdf' ? 'image/jpeg' : kind === 'thumbnail' ? 'image/png'
				: /\.svg$/i.test(item.name) ? 'image/svg+xml' : '';
			const data = bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) : new Uint8Array(bytes);
			const url = URL.createObjectURL(new Blob([data], { type }));
			let element: HTMLMediaElement | HTMLImageElement;
			if (media) {
				element = media;
				element.controls = true;
				element.preload = 'metadata';
			} else {
				element = host.ownerDocument.createElement('img');
				element.alt = item.name;
				element.decoding = 'async';
				element.draggable = false;
				element.ondblclick = () => setZoom(zoom === 1 ? 2 : 1);
			}
			element.onerror = () => info(item);
			element.src = url;
			view.value = { dispose: () => {
				element.onerror = null;
				if (media) {
					media.pause();
					media.removeAttribute('src');
					media.load();
				}
				URL.revokeObjectURL(url);
			} };
			stage.replaceChildren(element);
			return;
		}
		if (kind === 'text') {
			if (!page) { decoder = textDecoder(bytes); }
			if (!decoder) {
				info(item);
				pagination.replaceChildren();
				return;
			}
			text += decoder.decode(bytes, { stream: page + 1 < count });
			if (!text) { message('空文件'); return; }
			if (/\.(md|markdown)$/i.test(item.name)) {
				const rendered = renderMarkdown({ value: text, isTrusted: false, supportHtml: false }, {
					sanitizerConfig: { remoteImageIsAllowed: () => false }
				});
				view.value = rendered;
				rendered.element.classList.add('tf-look-paper', 'markdown-rendered');
				stage.replaceChildren(rendered.element);
			} else {
				const pre = $('pre');
				pre.textContent = text;
				stage.replaceChildren(pre);
			}
			stage.scrollTop = previousScroll;
			return;
		}
		const doc: IQuickLookDocument = JSON.parse(new TextDecoder().decode(bytes));
		pages(doc.sheets);
		if (doc.rows) {
			const table = document.createElement('table');
			const head = table.createTHead().insertRow();
			head.insertCell();
			const width = Math.max(0, ...doc.rows.map(row => row.length));
			for (let i = 0; i < width; i++) {
				head.insertCell().textContent = (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26);
			}
			const body = table.createTBody();
			doc.rows.forEach((cells, i) => {
				const row = body.insertRow();
				row.insertCell().textContent = String(doc.numbers?.[i] ?? i + 1);
				for (const cell of cells) { row.insertCell().textContent = cell; }
			});
			stage.replaceChildren(table);
		} else {
			const box = kind === 'docx' || kind === 'pptx' ? $('.tf-look-paper') : $('pre');
			box.textContent = doc.lines?.join(kind === 'docx' ? '\n\n' : '\n') || (kind === 'folder' ? '空文件夹' : '没有可显示的文本');
			stage.replaceChildren(box);
		}
		if (doc.truncated) { pagination.append('仅显示部分内容'); }
	};
	const show = (item: IQuickLookItem, delayed: boolean) => {
		const token = ++generation;
		file.clear();
		view.clear();
		kind = quickLookKind(item);
		page = 0;
		count = 1;
		id = generateUuid();
		text = '';
		decoder = undefined;
		setZoom(1);
		title.textContent = item.name;
		title.title = item.path ?? item.name;
		details.textContent = [item.size, item.modified].filter(Boolean).join('  ·  ');
		hint.textContent = '↑ ↓ 切换文件　 空格关闭　 Enter 打开';
		stage.focus({ preventScroll: true });
		pagination.replaceChildren();
		stage.replaceChildren();
		if (!item.path || kind === 'info') { info(item); return; }
		loading = true;
		const waiting = win.setTimeout(() => { if (loading) { message('正在加载…'); } }, 250);
		const current = () => token === generation && !store.isDisposed;
		const start = async () => {
			try {
				const source = await endpoint(item.path!);
				if (!current()) { return; }
				if (kind === 'thumbnail' && source.kind !== 'local') { loading = false; info(item); return; }
				file.add(service.onDynamicQuickLook({ id, endpoint: source, kind, showHidden })(packet => {
					const [meta, payload] = packet;
					if (!current() || page !== meta.page) { return; }
					loading = false;
					count = meta.count;
					if (meta.error) {
						if (kind === 'thumbnail') { info(item); } else { message(meta.error); }
						pages();
						return;
					}
					try { display(item, payload.buffer); } catch { message('无法显示该文件的预览'); }
				}));
			} catch (error) {
				if (current()) { loading = false; message(error instanceof Error ? error.message : String(error)); }
			}
		};
		const timer = win.setTimeout(() => void start(), delayed ? 80 : 0);
		file.add({ dispose: () => { win.clearTimeout(timer); win.clearTimeout(waiting); } });
	};
	dialog.oncancel = e => { e.preventDefault(); close(); };
	dialog.onclick = e => {
		if (e.target === dialog) {
			const r = dialog.getBoundingClientRect();
			if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) { close(); }
		}
	};
	dialog.onkeydown = e => {
		e.stopPropagation();
		if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) { return; }
		if (isHTMLElement(e.target) && e.target.tagName === 'SELECT' && e.key !== 'Escape' && e.key !== ' ') { return; }
		if (e.key === ' ' || e.key === 'Escape') {
			e.preventDefault();
			if (!e.repeat) { close(); }
		} else if (e.key === 'Enter' && !isHTMLButtonElement(e.target)) {
			e.preventDefault();
			if (!e.repeat) { close(); open(); }
		} else if (e.key === 'PageUp' || e.key === 'PageDown') {
			if (count > 1 && kind !== 'text') {
				e.preventDefault();
				turn(page + (e.key === 'PageUp' ? -1 : 1));
			}
		} else if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
			e.preventDefault();
			const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
			if (count > 1 && kind !== 'text' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
				turn(page + step);
			} else {
				const next = move(step);
				if (next) { show(next, true); }
			}
		}
	};
	stage.onscroll = () => {
		if (kind === 'text' && decoder && !loading && stage.scrollTop > 0 && stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 80) {
			turn(page + 1);
		}
	};
	stage.onpointerdown = e => {
		if (e.button === 0 && zoom > 1 && (kind === 'image' || kind === 'pdf' || kind === 'thumbnail')) {
			stage.setPointerCapture(e.pointerId);
		}
	};
	stage.onpointermove = e => {
		if (stage.hasPointerCapture(e.pointerId)) {
			stage.scrollBy(-e.movementX, -e.movementY);
		}
	};
	stage.onwheel = e => {
		if (e.ctrlKey || kind === 'image' || kind === 'thumbnail') {
			e.preventDefault();
			setZoom(zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
		}
	};
	// A sibling survives list re-renders and keeps editor-level shortcuts out of the modal.
	host.parentElement!.append(dialog);
	store.add({ dispose: () => { dialog.close(); dialog.remove(); } });
	dialog.showModal();
	stage.focus();
	show(first, false);
	return store;
}
