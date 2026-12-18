/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildTurboFileRemoteExtractCommand, buildTurboFileRemoteZipCommand, getTurboFileArchivePath, isTurboFileTarFamilyArchivePath } from '../../common/turbofileArchiveExtract.js';

suite('TurboFileArchiveExtract', function () {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('defaults to ZIP for files and directories and keeps explicit archive targets', () => {
		assert.strictEqual(getTurboFileArchivePath('/home/ubuntu/茶籽'), '/home/ubuntu/茶籽.zip');
		assert.strictEqual(getTurboFileArchivePath('D:/test/data.bmp'), 'D:/test/data.bmp.zip');
		assert.strictEqual(getTurboFileArchivePath('/src', '/dst/backup.tar.gz'), '/dst/backup.tar.gz');
	});

	test('uses real ZIP writers and publishes a fresh archive only on success', () => {
		const command = buildTurboFileRemoteZipCommand('/tmp/a b', "茶'籽", "/tmp/a b/茶'籽.zip", '/tmp/a b/.tmp.zip');
		assert.ok(command.includes("src='茶'\\''籽'"));
		assert.ok(command.includes('bsdtar --format zip'));
		assert.ok(command.includes('zip -q -r -y'));
		assert.ok(command.includes('zipfile.ZIP_DEFLATED'));
		assert.ok(command.endsWith('fi && mv -f "$tmp" "$out"'));
		assert.ok(!command.includes('tar -czf'));
	});

	test('extracts zip with GBK-aware tools before generic bsdtar fallback', () => {
		const command = buildTurboFileRemoteExtractCommand('/tmp/archive.zip', '\'/tmp/archive.zip\'');

		assert.ok(command.includes('unzip -O GBK'), command);
		assert.ok(command.includes('metadata_encoding="gbk"'), command);
		assert.ok(command.indexOf('unzip -O GBK') < command.indexOf('bsdtar -xf'), command);
		assert.ok(command.indexOf('python3 -c') < command.indexOf('bsdtar -xf'), command);
		assert.ok(!command.includes('then : elif'), command);
		assert.ok(!command.includes('"$out" elif'), command);
	});

	test('keeps tar-family archives on tar first', () => {
		assert.strictEqual(isTurboFileTarFamilyArchivePath('/tmp/data.tar.gz'), true);

		const command = buildTurboFileRemoteExtractCommand('/tmp/data.tar.gz', '\'/tmp/data.tar.gz\'');
		assert.ok(command.startsWith('if command -v tar '), command);
		assert.ok(!command.includes('unzip -O GBK'), command);
	});
});
