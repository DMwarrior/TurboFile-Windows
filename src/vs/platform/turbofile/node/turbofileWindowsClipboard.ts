/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindowsTransferPathKey } from '../common/turbofileWindowsPath.js';

export interface IWindowsClipboardSelection {
	readonly paths: string[];
	readonly operation: 'copy' | 'move';
}

export function isWindowsClipboardPath(path: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]+\\[^\\]+/.test(path);
}

function uniquePaths(candidates: readonly string[]): string[] {
	const paths = new Map<string, string>();
	for (const path of candidates) {
		const key = getWindowsTransferPathKey(path);
		if (isWindowsClipboardPath(path) && !paths.has(key)) {
			paths.set(key, path);
		}
	}
	return [...paths.values()];
}

/** The shell can publish the same choice as a full list, a single name and an ANSI 8.3 alias. */
export function readWindowsClipboardSelection(dropList: Buffer, readUnicodeName: () => Buffer, readText: () => string): IWindowsClipboardSelection {
	const [effect, ...encoded] = dropList.toString('utf8').trim().split(/\r?\n/);
	const paths = uniquePaths(encoded.map(line => Buffer.from(line, 'base64').toString('utf8')));
	if (paths.length) {
		return { paths, operation: effect === 'move' ? 'move' : 'copy' };
	}

	// Never decode FileName (the system ANSI code page) as UTF-8. A fallback must not
	// inherit a cut flag from a different clipboard read or from a text representation.
	const names = uniquePaths(readUnicodeName().toString('utf16le').split('\0'));
	if (names.length) {
		return { paths: names, operation: 'copy' };
	}
	const textPaths = readText().split(/\r?\n/).map(line => line.trim().replace(/^"|"$/g, '').replace(/^file:\/\/\/?/i, ''));
	return { paths: uniquePaths(textPaths), operation: 'copy' };
}
