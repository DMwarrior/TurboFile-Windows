/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { getRemoteDirectoryFallbackPaths, getTurboFileConfiguredHomePath, getTurboFilePathProtocol, isTurboFileSftpHome } from '../../common/turbofileRemoteHome.js';
import { resolveTransferPlan } from '../../common/turbofileTransferPlan.js';

suite('TurboFileRemoteHome', () => {
	const home = { username: 'user', defaultPath: '/var/services/homes/user' };

	test('matches only the current account and preserves non-ASCII directory names', () => {
		const suffix = '/数据/蓝色背景灯/1024x128';
		for (const root of [home.defaultPath, '/volume1/homes/user', '/volume12/homes/user']) {
			assert.deepStrictEqual(getRemoteDirectoryFallbackPaths(home, root + suffix + '/'), ['/home' + suffix, '/homes/user' + suffix]);
		}
		for (const path of ['/volume1/homes/users', '/volume1/homes/user/../other', '/home/user', '/homes/user']) {
			assert.deepStrictEqual(getRemoteDirectoryFallbackPaths(home, path), []);
		}
	});

	test('copying the SSH spelling uses the configured root, without duplicating its subdirectory', () => {
		assert.strictEqual(getTurboFileConfiguredHomePath(home, '/home/资料'), '/var/services/homes/user/资料');
		assert.strictEqual(getTurboFileConfiguredHomePath({ ...home, defaultPath: '/volume2/homes/user/start/' }, '/homes/user/资料'), '/volume2/homes/user/资料');
		assert.strictEqual(getTurboFileConfiguredHomePath(home, '/home/../other'), undefined);
		assert.strictEqual(getTurboFileConfiguredHomePath(home, '/homes/another'), undefined);
	});

	test('virtual homes use only SFTP for both uploads and downloads, without changing device preferences', () => {
		const local = { kind: 'local', path: 'D:/data' } as const;
		for (const preferredTransferProtocol of ['auto-fast', 'tar', 'rsync', 'scp', 'sftp'] as const) {
			const device = { ...home, preferredTransferProtocol };
			for (const path of ['/home', '/home/数据', '/homes/user', '/homes/user/数据']) {
				const remote = { kind: 'ssh', path, preferredProtocol: getTurboFilePathProtocol(device, path) } as const;
				for (const endpoints of [{ source: local, target: remote }, { source: remote, target: local }]) {
					for (const itemCount of [1, 10]) {
						const plan = resolveTransferPlan({ ...endpoints, sourceType: 'directory', itemCount });
						assert.deepStrictEqual(plan.attempts.map(attempt => attempt.protocol), ['sftp']);
					}
				}
			}
			assert.strictEqual(getTurboFilePathProtocol(device, '/volume1/homes/user/数据'), preferredTransferProtocol);
			assert.strictEqual(device.preferredTransferProtocol, preferredTransferProtocol);
		}
	});

	test('leaves ordinary Linux home paths, other accounts and similarly named shares alone', () => {
		for (const defaultPath of [undefined, '/', '/home/user', '/volume1/homes/another']) {
			assert.strictEqual(isTurboFileSftpHome({ ...home, defaultPath }, '/home/user'), false);
		}
		for (const path of ['/homes/user2', '/homes/user2/example', '/homework', '/var/services/homes/user']) {
			assert.strictEqual(isTurboFileSftpHome(home, path), false);
		}
	});
});
