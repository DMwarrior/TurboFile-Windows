/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { readWindowsClipboardSelection } from '../../node/turbofileWindowsClipboard.js';

suite('TurboFileWindowsClipboard', () => {
	const dropList = (effect: string, ...paths: string[]) => Buffer.from([effect, ...paths.map(path => Buffer.from(path).toString('base64')), ''].join('\r\n'));
	const unexpected = (): never => assert.fail('a lower-priority clipboard representation was read');

	test('the complete shell selection wins over short aliases, duplicate names and text', () => {
		const paths = ['C:\\外部 测试.txt', 'D:\\测试 目录', '\\\\nas\\share\\图像'];
		const selection = readWindowsClipboardSelection(dropList('copy', ...paths, 'd:/测试 目录/'), unexpected, unexpected);
		assert.deepStrictEqual(selection, { paths, operation: 'copy' });
	});

	test('only an explicit cut in the same file list can move files', () => {
		const path = 'C:\\Folder';
		assert.deepStrictEqual(readWindowsClipboardSelection(dropList('move', path), unexpected, unexpected), { paths: [path], operation: 'move' });
		assert.strictEqual(readWindowsClipboardSelection(dropList('unknown', path), unexpected, unexpected).operation, 'copy');
		const fallback = readWindowsClipboardSelection(dropList('move'), () => Buffer.from('C:\\测试\0', 'utf16le'), unexpected);
		assert.deepStrictEqual(fallback, { paths: ['C:\\测试'], operation: 'copy' });
	});

	test('a text fallback accepts quoted Windows paths and ignores non-path text', () => {
		const selection = readWindowsClipboardSelection(Buffer.alloc(0), () => Buffer.alloc(0), () => 'hello\r\n"C:\\文件 1.txt"\r\nfile:///D:/Folder');
		assert.deepStrictEqual(selection, { paths: ['C:\\文件 1.txt', 'D:/Folder'], operation: 'copy' });
	});
});
