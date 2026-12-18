/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promisify } from 'util';
import { isAbsolute, join } from '../../../base/common/path.js';
import type { ITurboFileFileEntry } from '../common/turbofile.js';

const runDirectoryReader = promisify(execFile);

/** Only run the bundled reader for local Windows paths. Never search PATH or the browsed folder. */
export async function tryReadTurboFileWindowsDirectory(appRoot: string | undefined, path: string, namesOnly: boolean): Promise<ITurboFileFileEntry[] | undefined> {
	if (process.platform !== 'win32' || process.arch !== 'x64' || !appRoot || !isAbsolute(appRoot) || !/^[a-z]:[\\/]/i.test(path)) {
		return undefined;
	}
	try {
		const executable = join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe');
		const { stdout } = await runDirectoryReader(executable, [path], {
			encoding: 'buffer', windowsHide: true, timeout: 10000, maxBuffer: 64 * 1024 * 1024
		});
		return parseTurboFileWindowsDirectory(stdout, path, namesOnly);
	} catch {
		// Missing binary, unsupported reparse point, access failure or incomplete output.
		return undefined;
	}
}

// scripts/turbofile-directory.rs writes TFD1, variable-length records and a final record count.
// Reject the entire response on any error so navigation never displays a partial directory.
export function parseTurboFileWindowsDirectory(data: Buffer, path: string, namesOnly: boolean): ITurboFileFileEntry[] | undefined {
	const end = data.length - 4;
	if (end < 4 || data.toString('latin1', 0, 4) !== 'TFD1') {
		return undefined;
	}
	const entries: ITurboFileFileEntry[] = [];
	for (let offset = 4; offset < end;) {
		if (offset + 19 > end) {
			return undefined;
		}
		const length = data.readUInt16LE(offset);
		const kind = data[offset + 2];
		const size = data.readDoubleLE(offset + 3);
		const modified = data.readDoubleLE(offset + 11);
		offset += 19;
		if (!length || offset + length > end || kind > 1 || !Number.isFinite(size) || size < 0 || !Number.isFinite(modified)) {
			return undefined;
		}
		const name = data.toString('utf8', offset, offset + length);
		// Only round-trip names containing a potential UTF-8 replacement character.
		if (name.includes('\uFFFD') && !Buffer.from(name).equals(data.subarray(offset, offset + length))) {
			return undefined;
		}
		if (name === '.' || name === '..' || /[\\/\0]/.test(name)) {
			return undefined;
		}
		entries.push({ name, path: join(path, name), type: kind ? 'directory' : 'file', size: namesOnly ? 0 : size, modified: namesOnly ? 0 : modified });
		offset += length;
	}
	return data.readUInt32LE(end) === entries.length ? entries : undefined;
}
