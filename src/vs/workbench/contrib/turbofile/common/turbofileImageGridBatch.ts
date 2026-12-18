/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Keep the overscan rows, but do not make the first visible row wait behind them. */
export function orderGridThumbnails(start: number, end: number, columns: number, rowStep: number, scrollTop: number, height: number): number[] {
	const top = Math.max(start, Math.min(end, Math.floor(scrollTop / rowStep) * columns));
	const bottom = Math.max(top, Math.min(end, Math.ceil((scrollTop + height) / rowStep) * columns));
	const order: number[] = [];
	for (let i = top; i < bottom; i++) { order.push(i); }
	for (let i = bottom; i < end; i++) { order.push(i); }
	for (let i = start; i < top; i++) { order.push(i); }
	return order;
}

/** Limit simultaneous work on smaller clients, even with a very fast server. */
export function getTurboFileGridParallelism(cores: number, remote: boolean): number {
	const count = Number.isFinite(cores) && cores > 0 ? Math.floor(cores) : 4;
	return remote ? (count <= 4 ? 2 : count <= 8 ? 3 : 4) : Math.max(2, Math.min(count * 2, 16));
}

/** A full batch of small raw images fits in 1.5 MiB. Keep the connection busy even on a
 * dual-core client. Large files and TIFF conversions can occupy the server CPU by themselves. */
export function getTurboFileGridBatchSlots(items: readonly { path: string; rawSize: number }[], cores: number): number {
	if (items.some(item => item.rawSize > 512 * 1024 || /\.tiff?$/i.test(item.path))) {
		return 2;
	}
	if (items.length && items.every(item => item.rawSize > 0 && item.rawSize <= 96 * 1024)) {
		return 4;
	}
	return getTurboFileGridParallelism(cores, true);
}

/** Back off on a slow device or link. Recover one slot at a time after several quick responses.
 * Each open grid owns its own measurements. No CPU probe or extra request to the host is needed. */
export class TurboFileGridLoadLimit {
	private quickResponses = 0;
	private current = 4;

	get parallelism(): number {
		return this.current;
	}

	observe(durationMs: number): void {
		if (durationMs >= 600) {
			this.current = Math.max(2, this.current - 1);
			this.quickResponses = 0;
		} else if (durationMs < 200) {
			if (++this.quickResponses >= 4) {
				this.current = Math.min(4, this.current + 1);
				this.quickResponses = 0;
			}
		} else {
			this.quickResponses = 0;
		}
	}
}

/** Small early response, then amortize SSH startup across more small files. Treat sizes as
 * estimates only: the remote reader always checks the real file before returning its bytes. */
export function planTurboFileGridBatches<T extends { readonly rawSize: number }>(items: readonly T[], slots: number): T[][] {
	const result: T[][] = [];
	const maxBytes = 2 * 1024 * 1024;
	let chunk: T[] = [];
	let bytes = 0;
	for (const item of items) {
		const estimate = item.rawSize > 0 ? Math.min(item.rawSize, maxBytes / 4) : maxBytes / 8;
		// A large first image can be painted without waiting for several more
		// transfers. Keep the four-file fast path for small images.
		const maxCount = !result.length ? (items[0].rawSize >= 128 * 1024 ? 1 : 4) : slots <= 2 ? 12 : 16;
		if (chunk.length >= maxCount || bytes + estimate > maxBytes) {
			result.push(chunk);
			chunk = [];
			bytes = 0;
		}
		chunk.push(item);
		bytes += estimate;
	}
	if (chunk.length) {
		result.push(chunk);
	}
	return result;
}
