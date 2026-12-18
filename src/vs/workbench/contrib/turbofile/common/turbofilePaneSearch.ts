/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IMatch } from '../../../../base/common/filters.js';
import { rankTurboFileName as rank, turboFileSearchQuery } from '../../../../platform/turbofile/common/turbofileNameMatch.js';

/** The Rust module is optional. Only folded file names cross the boundary, once per picker. */
function createScanner(module: WebAssembly.Module, names: readonly string[]): (query: string) => Uint8Array | undefined {
	const { memory, __heap_base: base, search } = new WebAssembly.Instance(module).exports as {
		memory: WebAssembly.Memory;
		__heap_base: WebAssembly.Global;
		search(offsets: number, count: number, text: number, masks: number, ranks: number, query: number, length: number): void;
	};
	const count = names.length;
	const offsets = Number(base.value);
	const masks = offsets + (count + 1) * 4;
	const ranks = masks + count * 4;
	const text = ranks + count + count % 2;
	const length = names.reduce((n, name) => n + name.length, 0);
	const input = text + length * 2;
	const capacity = 1024;
	const bytes = input + capacity * 2;
	if (bytes > 64 * 1024 * 1024) {
		throw new RangeError('Search index too large');
	}
	if (bytes > memory.buffer.byteLength) {
		memory.grow(Math.ceil((bytes - memory.buffer.byteLength) / 65536));
	}
	const starts = new Uint32Array(memory.buffer, offsets, count + 1);
	const content = new Uint16Array(memory.buffer, text, length);
	const query = new Uint16Array(memory.buffer, input, capacity);
	const scores = new Uint8Array(memory.buffer, ranks, count);
	let cursor = 0;
	for (let i = 0; i < count; i++) {
		const name = names[i];
		for (let j = 0; j < name.length; j++) {
			content[cursor++] = name.charCodeAt(j);
		}
		starts[i + 1] = cursor;
	}
	search(offsets, count, text, masks, ranks, input, 0);
	return value => {
		if (value.length > capacity) {
			return undefined;
		}
		for (let i = 0; i < value.length; i++) {
			query[i] = value.charCodeAt(i);
		}
		search(offsets, count, text, masks, ranks, input, value.length);
		return scores;
	};
}

/** Exact, prefix, substring, then ordered characters. Preserve pane order within a tier. */
export class TurboFilePaneSearch {
	private readonly names: string[];
	private scan?: ReturnType<typeof createScanner>;
	private words: string[] = [];
	private previousQuery = '';
	private candidates?: Uint32Array;

	constructor(items: readonly { name: string }[]) {
		this.names = items.map(item => item.name.toLowerCase());
	}

	accelerate(module: WebAssembly.Module): boolean {
		try {
			this.scan = createScanner(module, this.names);
			return true;
		} catch {
			return false;
		}
	}

	find(value: string): number[] | undefined {
		const query = turboFileSearchQuery(value);
		this.words = query ? query.split(' ') : [];
		if (!query) {
			this.candidates = undefined;
			return undefined; // Empty input uses the pane directly without allocating an index list.
		}
		// Appending characters or more AND terms can only remove hits. Never narrow
		// from a truncated result or the picker's ranked (and paginated) display order.
		const candidates = query.startsWith(this.previousQuery) ? this.candidates : undefined;
		const tiers: number[][] = [[], [], [], []];
		this.previousQuery = query;
		if (candidates) {
			let hits = 0;
			for (const i of candidates) {
				const score = rank(this.names[i], this.words);
				if (score < tiers.length) {
					tiers[score].push(i);
					candidates[hits++] = i;
				}
			}
			this.candidates = candidates.subarray(0, hits);
			return tiers[0].concat(tiers[1], tiers[2], tiers[3]);
		}
		let scores: Uint8Array | undefined;
		try {
			scores = this.scan?.(query);
		} catch {
			// A stale or incompatible optional binary must not disable search.
			this.scan = undefined;
		}
		for (let i = 0; i < this.names.length; i++) {
			const score = scores ? scores[i] : rank(this.names[i], this.words);
			if (score < tiers.length) {
				tiers[score].push(i);
			}
		}
		const matches = tiers[0].concat(tiers[1], tiers[2], tiers[3]);
		// Cache at most 32 KiB in original pane order. Broad results stay on the full scan.
		this.candidates = matches.length <= Math.min(8192, this.names.length / 8) ? new Uint32Array(matches).sort() : undefined;
		return matches;
	}

	/** Compute display spans only for rows shown by the picker. */
	highlights(index: number, label: string): IMatch[] | undefined {
		if (!this.words.length || label.length !== this.names[index].length) {
			return undefined;
		}
		const spans: IMatch[] = [];
		rank(this.names[index], this.words, spans);
		const result: IMatch[] = [];
		for (const span of spans.sort((a, b) => a.start - b.start)) {
			const last = result[result.length - 1];
			if (last && last.end >= span.start) {
				last.end = Math.max(last.end, span.end);
			} else {
				result.push(span);
			}
		}
		return result;
	}
}
