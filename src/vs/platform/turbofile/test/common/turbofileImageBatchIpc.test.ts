/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { BufferReader, BufferWriter, deserialize, serialize } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TurboFileImageBatchPacket, unpackTurboFileImageBatchPacket } from '../../common/turbofile.js';

suite('TurboFile image batch IPC', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves byte ranges, original dimensions, small images and errors in the same batch', () => {
		const large = VSBuffer.alloc(160 * 1024);
		large.buffer.fill(0xff);
		const bytes = large.slice(3, large.byteLength - 1);
		bytes.buffer[0] = 0;
		bytes.buffer[bytes.byteLength - 1] = 42;
		const metadata = { path: '/图片/1.png', ok: true, mime: 'image/png', originalWidth: 1024, originalHeight: 192 };
		const small = { path: '/2.png', ok: true, content: 'AQID' };
		const error = { path: '/3.tiff', ok: false, oversized: true };
		const packets: TurboFileImageBatchPacket[] = [[metadata, bytes], small, error];
		const writer = new BufferWriter();
		serialize(writer, packets);
		const data = writer.buffer;
		assert.ok(data.byteLength < bytes.byteLength + 512);
		const result: TurboFileImageBatchPacket[] = deserialize(new BufferReader(data));
		const [first, second, third] = result.map(unpackTurboFileImageBatchPacket);
		assert.deepStrictEqual(first, { ...metadata, buffer: bytes });
		assert.deepStrictEqual(second, small);
		assert.deepStrictEqual(third, error);
	});
});
