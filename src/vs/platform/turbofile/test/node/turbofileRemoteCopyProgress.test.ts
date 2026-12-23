/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import * as ts from 'typescript';
import { ITurboFileTransferRequest, TurboFileFileType } from '../../common/turbofile.js';
import { buildPosixHeartbeatFunction } from '../../common/turbofilePosixHeartbeat.js';

interface IRemoteCopyOptions {
	readonly onStderr: (chunk: string) => void;
}

interface IProgressEvent {
	readonly bytes: number;
	readonly total: number;
}

interface IRemoteCopyHarness {
	execRemoteCopyWithProgress(request: ITurboFileTransferRequest, command: string, bytes: number, sourceType: TurboFileFileType, reportsNativeProgress: boolean): Promise<number>;
	withDirectorySshClient(endpoint: object, run: (client: object) => Promise<void>): Promise<void>;
	withOwnedRemoteProcess(client: object, progressId: string | undefined, run: () => Promise<void>): Promise<void>;
	execRemote(client: object, command: string, options: IRemoteCopyOptions): Promise<void>;
	fireTransferProgress(request: object, bytes: number, total: number): void;
	beginTransferGrowthTiming(id: string | undefined, probe: () => Promise<number>): () => void;
}

interface IProgressImplementation {
	readonly Service: new () => IRemoteCopyHarness;
	readonly parse: (output: string) => number;
	readonly command: (source: string, target: string, reportProgress: boolean) => string;
}

/** Exercise the actual service callback and shell builder without loading Electron. */
function loadProgressImplementation(): IProgressImplementation {
	const servicePath = path.join(process.cwd(), 'src/vs/platform/turbofile/electron-main/turbofileSshMainService.ts');
	const source = ts.createSourceFile(servicePath, fs.readFileSync(servicePath, 'utf8'), ts.ScriptTarget.Latest, true);
	const functions: string[] = [];
	let method = '';
	const visit = (node: ts.Node): void => {
		if (ts.isMethodDeclaration(node) && node.name.getText(source) === 'execRemoteCopyWithProgress') {
			method = node.getText(source);
		}
		if (ts.isFunctionDeclaration(node) && node.name && ['createRemoteCopyProgressReader', 'parseRemoteCopyProgressBytes', 'buildPosixCopyCommand', 'quotePosixShellArg'].includes(node.name.text)) {
			functions.push(node.getText(source));
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	assert.ok(method && functions.length === 4, 'Missing remote-copy implementation');
	const implementation = ts.transpileModule(`${functions.join('\n')}\nclass Service { ${method} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	return new Function('buildPosixHeartbeatFunction', 'localize', 'getRemoteParentPath', 'TRANSFER_PROGRESS_EVENT_INTERVAL_MS', 'REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS', 'REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS', 'looksLikeWindowsPath', `${implementation}\nreturn { Service, parse: parseRemoteCopyProgressBytes, command: buildPosixCopyCommand };`)(
		buildPosixHeartbeatFunction, (_key: string, message: string) => message, (value: string) => path.posix.dirname(value), 250, 120000, 120000, () => false
	) as IProgressImplementation;
}

suite('TurboFileRemoteCopyProgress', () => {
	let implementation: IProgressImplementation;
	const request: ITurboFileTransferRequest = {
		source: { kind: 'ssh', path: '/source/directory' },
		target: { kind: 'ssh', path: '/target/directory' },
		progressId: 'native-copy-progress'
	};

	suiteSetup(() => { implementation = loadProgressImplementation(); });

	function createHarness(chunks: readonly string[], failure?: Error): { service: IRemoteCopyHarness; events: IProgressEvent[] } {
		const events: IProgressEvent[] = [];
		const service = new implementation.Service();
		service.withDirectorySshClient = async (_endpoint, run) => run({});
		service.withOwnedRemoteProcess = async (_client, _progressId, run) => run();
		service.execRemote = async (_client, _command, options) => {
			for (const chunk of chunks) {
				options.onStderr(chunk);
			}
			if (failure) {
				throw failure;
			}
		};
		service.fireTransferProgress = (_request, bytes, total) => events.push({ bytes, total });
		service.beginTransferGrowthTiming = () => () => { };
		return { service, events };
	}

	test('retains exact counters above 2 GiB and across adjacent records', () => {
		assert.strictEqual(implementation.parse('TURBOFILE_COPY_BYTES=2147483648\nTURBOFILE_COPY_BYTES=31000000001\n'), 31000000001);
	});

	test('rejects partial numbers, scientific notation, unsafe integers and diagnostic lookalikes', () => {
		const samples = [
			'TURBOFILE_COPY_BYTES=31000',
			'TURBOFILE_COPY_BYTES=3.1e+10\n',
			'TURBOFILE_COPY_BYTES=9007199254740992\n',
			'cp: TURBOFILE_COPY_BYTES=12345\n',
			'TURBOFILE_COPY_BYTES=12345 invalid\n'
		];
		assert.deepStrictEqual(samples.map(output => implementation.parse(output)), [0, 0, 0, 0, 0]);
	});

	test('reassembles SSH fragments and continues unknown-total progress above 2 GiB', async () => {
		const { service, events } = createHarness([
			'TURBOFILE_COPY_BY', 'TES=214748', '3648\n',
			'TURBOFILE_COPY_BYTES=31000', '000001\r', '\n',
			'TURBOFILE_COPY_BYTES=1\n', 'TURBOFILE_COPY_BYTES=31000000002\n'
		]);
		const copied = await service.execRemoteCopyWithProgress(request, 'native-copy', 0, 'directory', true);
		assert.deepStrictEqual({ copied, events }, {
			copied: 31000000002,
			events: [{ bytes: 2147483648, total: 0 }, { bytes: 31000000001, total: 0 }, { bytes: 31000000002, total: 0 }]
		});
	});

	test('does not report a truncated trailing sample as copied data', async () => {
		const { service, events } = createHarness(['TURBOFILE_COPY_BYTES=1000\nTURBOFILE_COPY_BYTES=31000']);
		const copied = await service.execRemoteCopyWithProgress(request, 'native-copy', 0, 'directory', true);
		assert.deepStrictEqual({ copied, events }, { copied: 1000, events: [{ bytes: 1000, total: 0 }] });
	});

	test('bounds known-total progress without losing the observed counter', async () => {
		const { service, events } = createHarness(['TURBOFILE_COPY_BYTES=31000000001\n']);
		const copied = await service.execRemoteCopyWithProgress(request, 'native-copy', 30000000000, 'directory', true);
		assert.deepStrictEqual({ copied, events }, { copied: 31000000001, events: [{ bytes: 30000000000, total: 30000000000 }] });
	});

	test('propagates native command failure after progress rather than reporting success', async () => {
		const failure = new Error('copy canceled');
		const { service } = createHarness(['TURBOFILE_COPY_BYTES=31000000001\n'], failure);
		await assert.rejects(service.execRemoteCopyWithProgress(request, 'native-copy', 0, 'directory', true), error => error === failure);
	});

	for (const failed of [false, true]) {
		test(`ignores stderr delivered after native command ${failed ? 'failure or cancellation' : 'completion'}`, async () => {
			const { service, events } = createHarness([]);
			let deliverLateStderr = (_chunk: string): void => { throw new Error('Progress handler was not registered.'); };
			service.execRemote = async (_client, _command, options) => {
				deliverLateStderr = options.onStderr;
				options.onStderr('TURBOFILE_COPY_BYTES=2147483648\n');
				if (failed) {
					throw new Error('copy canceled');
				}
			};
			const operation = service.execRemoteCopyWithProgress(request, 'native-copy', 0, 'directory', true);
			if (failed) {
				await assert.rejects(operation, /copy canceled/);
			} else {
				await operation;
			}
			deliverLateStderr('TURBOFILE_COPY_BYTES=31000000001\n');
			assert.deepStrictEqual(events, [{ bytes: 2147483648, total: 0 }]);
		});
	}

	test('keeps native reflink and sparse copy with bounded process-counter sampling', () => {
		const command = implementation.command('/source/directory', '/target/directory', true);
		assert.ok(command.includes('cp -a --reflink=auto --sparse=always'));
		assert.ok(command.includes('TURBOFILE_COPY_BYTES='));
		assert.ok(command.includes('wchar:'));
		assert.ok(!command.includes('du ') && !command.includes('find '));
	});

	test('fresh native counters suppress recursive probes', async () => {
		const { service } = createHarness([]);
		let probe!: () => Promise<number>;
		service.beginTransferGrowthTiming = (_id, sample) => { probe = sample; return () => { }; };
		service.execRemote = async (_client, _command, options) => {
			options.onStderr('TURBOFILE_COPY_BYTES=31000000001\n');
			assert.strictEqual(await probe(), 31000000001);
		};
		await service.execRemoteCopyWithProgress(request, 'native-copy', 0, 'directory', true);
	});

	test('reports exact large write counters without including read-ahead or rounded disk blocks', function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const script = buildPosixHeartbeatFunction('copy').replace('< "/proc/$1/io"', '<&0');
		const result = spawnSync('bash', ['-c', script + '\ntf_last=0; tf_bytes=0; tf_io 1; tf_emit "$tf_bytes"'], {
			input: 'rchar: 31000000001\nwchar: 31000000000\nwrite_bytes: 31000000512\n', encoding: 'utf8'
		});
		assert.strictEqual(result.status, 0);
		assert.strictEqual(implementation.parse(result.stderr), 31000000000);
	});

	test('includes the last short write after the worker exits and propagates failures', function () {
		if (process.platform !== 'linux' || !fs.existsSync('/proc/self/io')) {
			this.skip();
		}
		for (const mode of ['copy', 'move'] as const) {
			const script = buildPosixHeartbeatFunction(mode);
			const result = spawnSync('bash', ['-c', script + '\nwriter() { printf abc >/dev/null; sleep 0.4; printf de >/dev/null; }; run_with_heartbeat writer'], { encoding: 'utf8' });
			assert.strictEqual(result.status, 0, result.stderr);
			if (mode === 'copy') {
				assert.strictEqual(implementation.parse(result.stderr), 5);
			} else {
				const deltas = Array.from(result.stderr.matchAll(/TURBOFILE_MOVE_DELTA=(\d+)/g), match => Number(match[1]));
				assert.strictEqual(deltas.reduce((sum, value) => sum + value, 0), 5);
			}
			assert.strictEqual(spawnSync('bash', ['-c', script + '\nrun_with_heartbeat bash -c "exit 73"']).status, 73);
		}
	});
});
