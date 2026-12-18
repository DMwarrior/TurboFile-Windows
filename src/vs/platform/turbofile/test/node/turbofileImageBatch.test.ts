/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { turboFileReadSmallImages } from '../../node/turbofileImageBatch.js';

suite('TurboFile small image batch reader', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps binary data and filenames intact and never emits a partial batch on fallback', async function () {
		const run = promisify(execFile);
		const options = { encoding: 'buffer', windowsHide: true, timeout: 8000 } as const;
		const python = process.platform === 'win32' ? 'python' : 'python3';
		try {
			await run(python, ['-ISB', '-c', 'import sys; assert sys.version_info.major == 3'], options);
		} catch {
			this.skip();
		}
		const dir = await fs.mkdtemp(join(tmpdir(), 'turbofile-batch-'));
		try {
			const file = join(dir, 'sample \' 1.png');
			const other = join(dir, 'test.bmp');
			const raw = Buffer.from([0, 10, 13, 255, 80]);
			await fs.writeFile(file, raw);
			await fs.writeFile(other, raw);
			const read = () => run(python, ['-ISB', '-c', turboFileReadSmallImages, '5', file, other], options);
			const { stdout } = await read();
			assert.deepStrictEqual(stdout, Buffer.concat([file, other].flatMap(path => [Buffer.from(path + '\n5\n0\n0\n'), raw])));
			await fs.appendFile(other, raw);
			const noOutput = (error: { stdout: Buffer }) => error.stdout.length === 0;
			await assert.rejects(read(), noOutput);
			await fs.unlink(other);
			await assert.rejects(read(), noOutput);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
