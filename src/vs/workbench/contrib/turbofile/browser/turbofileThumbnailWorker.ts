/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { createBlobWorker } from '../../../../platform/webWorker/browser/webWorkerServiceImpl.js';

// Only static code is loaded. Image bytes and MIME types are data, never part of the script.
const workerSource = `
self.onmessage = ({ data }) => {
	self.postMessage(data.map(({ id, bytes, mime }) => {
		let url;
		try { url = URL.createObjectURL(new Blob([bytes], { type: mime })); } catch {}
		return { id, url };
	}));
};`;

/** Keep Blob creation off the UI thread. The grid owns the returned URLs and revokes them on
 * eviction. Its worker is disposed with the grid since its URLs share its lifetime. */
export class TurboFileThumbnailWorker implements IDisposable {
	private worker?: Worker;
	private disabled = false;
	private nextId = 0;
	private readonly queue: { id: number; bytes: Uint8Array<ArrayBuffer>; mime: string }[] = [];
	private readonly pending = new Map<number, (url: string | undefined) => void>();

	createUrl(bytes: Uint8Array, mime: string): Promise<string | undefined> | undefined {
		if (this.disabled) {
			return undefined;
		}
		try {
			this.worker ??= this.start();
			const id = ++this.nextId;
			// IPC views can share the entire reply buffer with other images. Transfer only this file.
			this.queue.push({ id, bytes: new Uint8Array(bytes), mime });
			if (this.queue.length === 1) {
				queueMicrotask(() => this.flush());
			}
			return new Promise(resolve => {
				const timer = setTimeout(() => this.disable(), 3000);
				this.pending.set(id, url => {
					clearTimeout(timer);
					resolve(url);
				});
			});
		} catch {
			this.disable();
			return undefined;
		}
	}

	private flush(): void {
		if (this.disabled || !this.worker) {
			return;
		}
		try {
			const requests = this.queue.splice(0);
			this.worker.postMessage(requests, requests.map(request => request.bytes.buffer));
		} catch {
			this.disable();
		}
	}

	private start(): Worker {
		const scriptUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
		try {
			const worker = createBlobWorker(scriptUrl, { name: 'TurboFile thumbnails' });
			worker.onmessage = ({ data }: MessageEvent<{ id: number; url?: string }[]>) => {
				for (const { id, url } of data) {
					const resolve = this.pending.get(id);
					this.pending.delete(id);
					if (resolve) {
						resolve(url);
					} else if (url) {
						URL.revokeObjectURL(url);
					}
				}
			};
			worker.onerror = worker.onmessageerror = () => this.disable();
			return worker;
		} finally {
			URL.revokeObjectURL(scriptUrl);
		}
	}

	private disable(): void {
		this.disabled = true;
		this.queue.length = 0;
		for (const resolve of this.pending.values()) {
			resolve(undefined);
		}
		this.pending.clear();
	}

	dispose(): void {
		this.disable();
		this.worker?.terminate();
	}
}
