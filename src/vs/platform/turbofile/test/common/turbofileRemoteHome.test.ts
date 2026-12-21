/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { getRemoteDirectoryFallbackPaths, getTurboFileConfiguredHomePath, getTurboFilePathProtocol, isTurboFileSftpHome, resolveTurboFileSftpHomeMapper } from '../../common/turbofileRemoteHome.js';
import { resolveTransferPlan } from '../../common/turbofileTransferPlan.js';

suite('TurboFileRemoteHome', () => {
	const home = { username: 'user', defaultPath: '/var/services/homes/user' };

	test('resolves missing NAS roots without rewriting sibling paths, other volumes or parent traversal', async () => {
		const root = '/volume2/homes/user';
		const map = await resolveTurboFileSftpHomeMapper(home, root, async path => path === '/home' ? 'directory' : 'missing');
		assert.ok(map);
		for (const path of [root, home.defaultPath]) {
			assert.strictEqual(map(path + '/中文 空格/1.zip'), '/home/中文 空格/1.zip');
			assert.strictEqual(map(path), '/home');
		}
		for (const path of ['/volume1/homes/user', root + '2', root + '/../other', '/home/user', '/homes/user', '/tmp']) {
			assert.strictEqual(map(path), path);
		}
	});

	test('retains visible roots and fails closed on uncertain identity or access errors', async () => {
		const root = '/volume2/homes/user';
		const map = await resolveTurboFileSftpHomeMapper(home, root, async path => path === root || path === '/homes/user' ? 'directory' : 'missing');
		assert.strictEqual(map?.(root + '/test'), root + '/test');
		assert.strictEqual(map?.(home.defaultPath + '/test'), '/homes/user/test');
		assert.strictEqual(await resolveTurboFileSftpHomeMapper(home, root, async () => 'unknown'), undefined);
		assert.strictEqual(await resolveTurboFileSftpHomeMapper(home, root, async () => 'missing'), undefined);
		for (const [defaultPath, actual] of [['/home', root], ['/volume1/homes/user', root], [home.defaultPath, '/volume2/homes/other']]) {
			assert.strictEqual(await resolveTurboFileSftpHomeMapper({ ...home, defaultPath }, actual, async () => assert.fail('unexpected probe')), undefined);
		}
	});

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
