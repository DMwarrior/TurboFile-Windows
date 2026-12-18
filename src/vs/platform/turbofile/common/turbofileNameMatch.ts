/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IMatch } from '../../../base/common/filters.js';

const miss = 255;

export function turboFileSearchQuery(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Rank a lower-case name against normalized, space-separated AND terms. */
export function rankTurboFileName(name: string, words: readonly string[], highlights?: IMatch[]): number {
	let best = 0;
	for (const word of words) {
		const start = name.indexOf(word);
		if (start >= 0) {
			highlights?.push({ start, end: start + word.length });
			best = Math.max(best, start > 0 ? 2 : word.length === name.length ? 0 : 1);
			continue;
		}
		let offset = 0;
		for (let i = 0; i < word.length; i++) {
			const pos = name.indexOf(word[i], offset);
			if (pos < 0) {
				return miss;
			}
			offset = pos + 1;
			highlights?.push({ start: pos, end: offset });
		}
		best = 3;
	}
	return best;
}
