/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { TurboFileTransferProtocol } from './turbofile.js';

interface RemoteHome {
	readonly username: string;
	readonly defaultPath?: string;
}

/** Only recognize the signed-in user's own NAS home, on any numbered volume. */
function getHomeSuffix(username: string, path: string): string | undefined {
	const match = /^\/(?:var\/services|volume\d+)\/homes\/([^/]+)(\/.*)?$/.exec(path);
	if (!match || match[1] !== username || !username || username === '.' || username === '..' || path.split('/').includes('..')) {
		return undefined;
	}
	return match[2] ?? '';
}

/** SFTP aliases must never be guessed for ordinary Linux /home directories. */
export function isTurboFileSftpHome(device: RemoteHome, path: string): boolean {
	if (!device.defaultPath || getHomeSuffix(device.username, device.defaultPath) === undefined) {
		return false;
	}
	const userHome = `/homes/${device.username}`;
	return path === '/home' || path.startsWith('/home/') || path === userHome || path.startsWith(`${userHome}/`);
}

/** For an explicit copy action only. Never substitute this inferred spelling for a transfer path. */
export function getTurboFileConfiguredHomePath(device: RemoteHome, path: string): string | undefined {
	if (!device.defaultPath || !isTurboFileSftpHome(device, path) || path.split('/').includes('..')) {
		return undefined;
	}
	const suffix = getHomeSuffix(device.username, device.defaultPath);
	if (suffix === undefined) {
		return undefined;
	}
	const root = device.defaultPath.slice(0, device.defaultPath.length - suffix.length);
	const alias = path === '/home' || path.startsWith('/home/') ? '/home' : `/homes/${device.username}`;
	return root + path.slice(alias.length);
}

export function getRemoteDirectoryFallbackPaths(device: RemoteHome, path: string): string[] {
	const suffix = getHomeSuffix(device.username, path.replace(/\\/g, '/').replace(/\/+$/, ''));
	return suffix === undefined ? [] : [`/home${suffix}`, `/homes/${device.username}${suffix}`];
}

export function getTurboFilePathProtocol(device: RemoteHome & { readonly preferredTransferProtocol?: TurboFileTransferProtocol }, path: string): TurboFileTransferProtocol | undefined {
	return isTurboFileSftpHome(device, path) ? 'sftp' : device.preferredTransferProtocol;
}

/** Translate only missing SFTP roots of the account confirmed by the SSH login shell. */
export async function resolveTurboFileSftpHomeMapper(device: RemoteHome, physicalHome: string, probe: (path: string) => Promise<'directory' | 'missing' | 'unknown'>): Promise<((path: string) => string) | undefined> {
	if (!isTurboFileSftpHome(device, '/home') || getHomeSuffix(device.username, physicalHome) !== '') {
		return undefined;
	}
	const configured = device.defaultPath!;
	if (configured.startsWith('/volume') && configured !== physicalHome && !configured.startsWith(physicalHome + '/')) {
		return undefined;
	}
	const roots = [...new Set([physicalHome, '/var/services/homes/' + device.username])];
	const states = await Promise.all(roots.map(probe));
	const missing = roots.filter((_, i) => states[i] === 'missing');
	if (missing.length === 0) {
		return undefined;
	}
	for (const alias of ['/home', '/homes/' + device.username]) {
		if (await probe(alias) === 'directory') {
			return path => {
				const root = missing.find(prefix => path === prefix || path.startsWith(prefix + '/'));
				return root && !path.split('/').includes('..') ? alias + path.slice(root.length) : path;
			};
		}
	}
	return undefined;
}
