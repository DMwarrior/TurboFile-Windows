/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ConnectConfig } from 'ssh2';
import { createReadStream, existsSync, promises as fsp } from 'fs';
import { basename, dirname, join } from 'node:path';
import { availableParallelism, freemem, networkInterfaces, platform, tmpdir, userInfo } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { connect as connectTcp, Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { deflateSync } from 'node:zlib';
import { app, BrowserWindow, clipboard, nativeImage, protocol } from 'electron';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { IDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { IStateService } from '../../state/node/state.js';
import type { ITurboFileQuickLookRequest, TurboFileQuickLookPacket } from '../common/turbofile.js';
import { ITurboFileBatchTransferFailure, ITurboFileBatchTransferItem, ITurboFileBatchTransferRequest, ITurboFileBatchTransferResult, ITurboFileCancelableOperationOptions, ITurboFileDependencyInstallResult, ITurboFileDirectoryListing, ITurboFileEntryStat, ITurboFileFileEntry, ITurboFileFileOperationResult, ITurboFileImageBatchEntry, ITurboFileImageMetadataEntry, ITurboFileImageResourceOptions, ITurboFileImageResourceResult, ITurboFileMoveToTrashRequest, ITurboFilePathSizeResult, ITurboFileReadFileOptions, ITurboFileReadFileResult, ITurboFileReadImageOptions, ITurboFileRemoteCapabilities, ITurboFileRemoteCapabilitiesResult, ITurboFileRenameTrashItemRequest, ITurboFileRestoreTrashPathsRequest, ITurboFileRestoreTrashRequest, ITurboFileSshConnectionOptions, ITurboFileSshConnectionResult, ITurboFileSshService, ITurboFileSshTerminalSession, ITurboFileStartWindowsDragRequest, ITurboFileStartWindowsDragResult, ITurboFileTransferAttempt, ITurboFileTransferEndpoint, ITurboFileTransferProgressEvent, ITurboFileTransferRequest, ITurboFileTransferResult, ITurboFileTrashDevice, ITurboFileTrashItem, ITurboFileTrashItemResult, ITurboFileTrashItemsRequest, ITurboFileTrashListing, ITurboFileTrashOperationResult, ITurboFileTrashSource, ITurboFileTrashState, ITurboFileWindowsClipboardFilesResult, TurboFileContentEncoding, TurboFileImageBatchPacket, TurboFileFileType, TurboFileTransferAttemptProtocol, TurboFileTransferDependency, TurboFileTransferProtocol } from '../common/turbofile.js';
import { resolveTerminalEncoding } from '../../../base/node/terminalEncoding.js';
import { buildTurboFileRemoteExtractCommand, buildTurboFileRemoteZipCommand, getTurboFileArchivePath, isTurboFileTarFamilyArchivePath } from '../common/turbofileArchiveExtract.js';
import { runTurboFileBatchTransferFlow, runTurboFileConcurrentBatchAttempt } from '../common/turbofileBatchTransferFlow.js';
import { createLocalBatchTarPlans, createRemoteBatchTarSourcePlan, createTarNullListBuffer, isTurboFileBatchCommandSafe, requiresLocalTarSafeRootAlias } from '../common/turbofileBatchTarPlan.js';
import { getTurboFileTarParentDirectories, runTurboFileParallelTarTasks } from '../common/turbofileParallelTar.js';
import { isTurboFileSafeDeletePath, runTurboFilePosixBatchDelete, runTurboFileSingleRemoteDelete } from '../common/turbofileDelete.js';
import { TurboFileKeyedGeneration } from '../common/turbofileKeyedGeneration.js';
import { readTurboFileImageDimensions } from '../common/turbofileImageMetadata.js';
import { parseTurboFileImageMetadataFrames } from '../common/turbofileImageMetadataBatch.js';
import { ITurboFilePreparedDirectRouteSnapshot, TurboFilePreparedDirectRouteCache } from '../common/turbofilePreparedDirectRouteCache.js';
import { ITurboFileDeviceMonitorSnapshot } from '../common/turbofileDeviceMonitor.js';
import { TurboFileDeviceMonitor } from '../node/turbofileDeviceMonitor.js';
import { TurboFileSshHandshakeQueue } from '../node/turbofileSshHandshakeQueue.js';
import { copyTurboFileLocalFile, relayTurboFileChunks, turboFileDirectoryPollDelay, TurboFileProgressScans, turboFileSftpWindow, turboFileTarListBlocks, TurboFileTarPayloadCounter } from '../node/turbofileTransferResources.js';
import { fitsTurboFileTarBudget, measureTurboFileDirectory, measureTurboFileProgressSize, tryMeasureTurboFileWindowsDirectory, tryReadTurboFileWindowsDirectory, tryScanTurboFileUpload } from '../node/turbofileWindowsDirectory.js';
import { TurboFileBmpThumbnails } from '../node/turbofileBmpThumbnails.js';
import { readLocalSearchDirectory, TurboFileDeviceSearch, turboFilePosixSearchScript } from '../node/turbofileDeviceSearch.js';
import type { ITurboFileDeviceSearchRequest, ITurboFileDeviceSearchUpdate } from '../common/turbofile.js';
import { turboFileReadSmallImages } from '../node/turbofileImageBatch.js';
import { buildTurboFilePosixMoveCaptureCommand, buildTurboFilePosixMoveCleanupCommand, captureTurboFileLocalMoveSnapshots, captureTurboFileRemoteMoveSnapshots, decodeTurboFileRemoteMoveSnapshots, encodeTurboFileMoveCapturePaths, encodeTurboFileMoveCleanupSnapshot, ITurboFileMoveSnapshot } from '../node/turbofileMoveSafety.js';
import { discoverTurboFileSavedSshDevices } from '../node/turbofileSavedSsh.js';
import { TurboFileDirectDataError, TurboFileDirectSshRoute, TurboFileDirectUnavailableError, TurboFileDirectVerification } from '../common/turbofileDirectRoute.js';
import { coordinateTurboFileDirectRouteProbe } from '../common/turbofileDirectRouteProbe.js';
import { createTurboFileRsyncMappedGroups, createTurboFileRsyncSourceGroups } from '../common/turbofileRsyncBatchPlan.js';
import { getRemoteDirectoryReadRetryDelay, REMOTE_DIRECTORY_READ_MAX_ATTEMPTS, shouldRetryRemoteDirectoryRead } from '../common/turbofileRemoteDirectoryRetry.js';
import { getRemoteDirectoryFallbackPaths, isTurboFileSftpHome, resolveTurboFileSftpHomeMapper } from '../common/turbofileRemoteHome.js';
import { createPosixNativeBatchTransferPlan, createPosixPortableBatchTransferPlan } from '../common/turbofileRemoteNativeBatchPlan.js';
import { buildPosixHeartbeatFunction } from '../common/turbofilePosixHeartbeat.js';
import { buildPosixMoveProgressFunction, TurboFileMoveProgressParser } from '../common/turbofileMoveProgress.js';
import { TurboFileRemoteCancellationError, TurboFileRemoteProcessControl } from '../common/turbofileRemoteProcessControl.js';
import { buildPosixStatEntriesCommand as buildRemotePosixStatEntriesCommand } from '../common/turbofileRemoteStat.js';
import { withTurboFileTimeout } from '../common/turbofileTimeout.js';
import { TurboFileOperationWatchdog } from '../common/turbofileOperationWatchdog.js';
import { createTarRetryProgressReporter, parseDirectTarProgressBytes } from '../common/turbofileTarProgress.js';
import { classifyTurboFileTransferFailure, getTurboFileTransferErrorMessage, getTurboFileTransferProgressState, getTurboFileTransferProtocolName, ITurboFileTransferFailure, shouldContinueTurboFileTransferPlan } from '../common/turbofileTransferFailure.js';
import { resolveTransferPlan } from '../common/turbofileTransferPlan.js';
import { getTurboFileTransferDeviceKey, TurboFileTransferScheduler } from '../common/turbofileTransferScheduler.js';
import { combineTurboFileTrashOperationResults, createTurboFileKeepBothName, createTurboFileTrashItemId, getTurboFileTrashDeviceIdentity, isTurboFileProtectedTrashSource, isTurboFileTrashMetadata, resolveTurboFileTrashChildPaths, runTurboFileTrashFallback, sortTurboFileTrashItems } from '../common/turbofileTrash.js';
import { createWindowsDragFakeDirectoryName, createWindowsShellAssociationChangedScript, isValidWindowsDragToken, normalizeWindowsCopyHookDestination, TURBOFILE_WINDOWS_DRAG_ACTIVE_DIR, TURBOFILE_WINDOWS_DRAG_APP_DIR, TURBOFILE_WINDOWS_DRAG_ROOT_DIR, TURBOFILE_WINDOWS_DRAG_TARGETS_DIR } from '../common/turbofileWindowsDrag.js';
import { normalizeWindowsTransferPaths } from '../common/turbofileWindowsPath.js';
import { IWindowsClipboardSelection, isWindowsClipboardPath, readWindowsClipboardSelection } from '../node/turbofileWindowsClipboard.js';

const DEFAULT_READ_LIMIT = 10 * 1024 * 1024;
const DEFAULT_IMAGE_SOURCE_LIMIT = 128 * 1024 * 1024;
const REMOTE_IMAGE_TOOL_CACHE_TTL_MS = 5 * 60 * 1000;
// Large source images can need 10-20s for ImageMagick to decode and downscale over SSH; a short
// budget aborts them before any bytes flow. The common case still returns in well under a second.
const REMOTE_IMAGE_THUMBNAIL_TIMEOUT_MS = 25000;
// Max concurrent SSH image reads (remote thumbnail transforms + downloads). The image grid renders
// cards as <img src="turbofile-image://">, and Chromium fetches every visible card at once. Dozens
// of simultaneous `client.exec` calls on one SSH connection blow past the server's MaxSessions
// limit and every command fails with "Unable to exec", so the whole grid stays on generic icons.
// A small global cap keeps thumbnail generation under that ceiling (leaving channels free for
// directory/SFTP work) while still loading several images in parallel.
const SSH_IMAGE_READ_MAX_CONCURRENCY = 6;
const TURBOFILE_CLIPBOARD_FORMAT = 'application/x-turbofile-transfer-id';
const REMOTE_DIRECTORY_READ_TIMEOUT_MS = 8000;
// Fast `find`-based listing is bounded by silence (no output) rather than total duration so large
// directories that legitimately take many seconds to enumerate still load instead of being killed.
const REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS = 12000;
const REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS = 120000;
const REMOTE_DIRECT_READ_MAX_BYTES = 2 * 1024 * 1024;
const REMOTE_DIRECT_READ_CHUNK_BYTES = 256 * 1024;
// Per-file cap for the one-shot image batch read. Files above this stream their bytes individually
// (and may be server-downscaled) so a single huge image cannot blow up the batched buffer.
const IMAGE_BATCH_MAX_FILE_BYTES = 24 * 1024 * 1024;
const IMAGE_METADATA_HEADER_BYTES = 64 * 1024;
const IMAGE_METADATA_LOCAL_CONCURRENCY = 16;
const IMAGE_METADATA_REMOTE_CONCURRENCY = 3;
const IMAGE_METADATA_PATHS_PER_CHUNK = 96;
const IMAGE_METADATA_COMMAND_MAX_CHARS = 7000;
const SMALL_IMAGE_DIM_LIMIT = 100;
const WINDOWS_DRAG_ICON_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const RAW_BMP_FAST_PATH_BYTES = 2 * 1024 * 1024;
const IMAGE_THUMBNAIL_CACHE_VERSION = 1;
const IMAGE_THUMBNAIL_CACHE_MAX_BYTES = 512 * 1024 * 1024;
const IMAGE_THUMBNAIL_CACHE_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const TURBOFILE_IMAGE_RESOURCE_SCHEME = 'turbofile-image';
const IMAGE_RESOURCE_TTL_MS = 10 * 60 * 1000;
const IMAGE_RESOURCE_CLEANUP_INTERVAL_MS = 60 * 1000;
const WINDOWS_DRAG_TARGET_SETTLE_MS = 2000;
const WINDOWS_DRAG_COPY_HOOK_POLL_MS = 50;
const TURBOFILE_WINDOWS_DRAG_COPY_HOOK_CLSID = '{D650A1FA-43C6-4B8F-8C83-80B028353F64}';
const TRANSFER_CANCELED_MESSAGE = 'Transfer canceled.';
const REMOTE_DIRECTORY_SFTP_IDLE_MS = 5 * 60 * 1000;
const REMOTE_DIRECTORY_SFTP_OPEN_TIMEOUT_MS = 30 * 1000;
const REMOTE_TASK_SFTP_IDLE_MS = 5 * 60 * 1000;
const REMOTE_TASK_SFTP_RETAINED_IDLE_SESSIONS = 2;
const REMOTE_DIRECTORY_LISTING_CACHE_TTL_MS = 30 * 1000;
const REMOTE_DIRECTORY_LISTING_CACHE_MAX_ENTRIES = 256;
const SFTP_TRANSFER_CONCURRENCY = 32;
const SFTP_TRANSFER_CHUNK_SIZE = 256 * 1024;
const SFTP_LARGE_FILE_THRESHOLD = 512 * 1024 * 1024;
const SFTP_LARGE_TRANSFER_CONCURRENCY = 32;
const SFTP_LARGE_TRANSFER_CHUNK_SIZE = 256 * 1024;
const SFTP_COMPAT_TRANSFER_CONCURRENCY = 32;
const SFTP_COMPAT_TRANSFER_CHUNK_SIZE = 32 * 1024;
const SFTP_RELAY_CHUNK_SIZE = 512 * 1024;
const SFTP_RELAY_CONCURRENCY = 64;
const SFTP_DIRECTORY_ENTRY_CONCURRENCY = 16;
const SFTP_DIRECTORY_DISCOVERY_CONCURRENCY = 64;
const SFTP_DIRECTORY_TRANSFER_CONNECTIONS = 16;
const SFTP_POOL_CONNECTION_STAGGER_MS = 40;
const SFTP_POOL_MAX_PENDING_CONNECTIONS = 2;
const SFTP_DIRECTORY_MKDIR_BATCH_SIZE = 256;
const LOCAL_DIRECTORY_STAT_CONCURRENCY = 64;
const LOCAL_COPY_DIRECTORY_CONCURRENCY = 16;
const BATCH_TRANSFER_WORKERS = 16;
const BATCH_TRANSFER_DIRECTORY_WORKERS = 4;
const RSYNC_RELAY_BIND_HOST = '127.0.0.1';
const SSH_TERMINAL_READY_MARKER = '__TURBOFILE_TERMINAL_READY__';
const DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS = 5 * 1000;
const DIRECT_ROUTE_PROBE_CONNECT_TIMEOUT_SECONDS = 1;
const DIRECT_SCP_PROBE_CLEANUP_DELAY_MS = 1000;
const REMOTE_SCP_CREDENTIAL_TTL_SECONDS = 60;
const REMOTE_SCP_CREDENTIAL_SETUP_TIMEOUT_MS = 10 * 1000;
const DIRECT_SCP_PROBE_PREPARE_ATTEMPTS = 3;
const DIRECT_SCP_PROBE_PREPARE_RETRY_MS = 250;
const DIRECT_ROUTE_BACKGROUND_REFRESH_MS = 30 * 1000;
const DIRECT_ROUTE_PERSISTENCE_KEY = 'turbofile.preparedDirectRoutes.v1';
const DIRECT_ROUTE_PERSISTENCE_TTL_MS = 24 * 60 * 60 * 1000;
const DIRECT_ROUTE_PERSISTENCE_LIMIT = 64;
const DIRECT_SSH_CONTROL_REFRESH_MS = 30 * 1000;
const DIRECT_SSH_CONTROL_FAILURE_RETRY_MS = 200;
const DIRECT_SSH_CONTROL_UNSUPPORTED_REFRESH_MS = 5 * 60 * 1000;
const DIRECT_SSH_CONTROL_PREPARE_TIMEOUT_MS = 800;
const DIRECT_SSH_CONTROL_CACHE_LIMIT = 64;
const DIRECT_TRANSFER_STALL_TIMEOUT_MS = 10 * 1000;
const REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
const REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const SFTP_REQUEST_TIMEOUT_MS = 30 * 1000;
const DIRECT_TAR_STALL_TIMEOUT_MS = 30 * 60 * 1000;
const DIRECT_RSYNC_STALL_TIMEOUT_MS = 10 * 60 * 1000;
const DIRECT_TRANSFER_STALL_CHECK_INTERVAL_MS = 1000;
const REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS = 30 * 1000;
const LOCAL_RSYNC_STALL_TIMEOUT_MS = 10 * 60 * 1000;
const TRANSFER_PROGRESS_EVENT_INTERVAL_MS = 500;
const TRANSFER_INITIAL_GROWTH_POLL_INTERVAL_MS = 50;
const LOCAL_WINDOWS_REVERSE_RSYNC_MIN_SPLIT_ENTRIES = 6;
const TURBOFILE_REVERSE_RSYNC_WORKERS = 4;
// Keep the established high-throughput ceiling. Stability is enforced by the device scheduler,
// bounded manifests, channel timeouts, and per-chunk retries rather than throttling the data path.
const LOCAL_PARALLEL_TAR_CHUNK_COUNT = 12;

// A tar worker starts tar, ssh and sometimes zstd. Leave CPU and memory for the desktop.
// Sample once per pool, never per file or per block.
function localTransferWorkerLimit(requested: number, cores = availableParallelism(), freeBytes = freemem(), ioBound = false): number {
	const memoryLimit = freeBytes < 1024 ** 3 ? 1 : freeBytes < 2 * 1024 ** 3 ? 2 : freeBytes < 4 * 1024 ** 3 ? 4 : requested;
	return Math.max(1, Math.min(requested, ioBound ? cores * 2 : Math.floor(cores / 2), memoryLimit));
}

const LOCAL_PARALLEL_TAR_MIN_ENTRIES = 8;
const LOCAL_PARALLEL_TAR_CHUNK_RETRIES = 2;
const LOCAL_TAR_ZSTD_LEVEL = 3;
// Reuse an idle task channel for medium files too. The SCP reader still pauses at 4 MiB.
const LOCAL_WARM_SCP_MAX_BYTES = 32 * 1024 * 1024;
const LOCAL_WARM_TAR_MAX_BYTES = 16 * 1024 * 1024;
const LOCAL_WARM_TAR_SCAN_BUDGET_MS = 25;
const LOCAL_NATIVE_TAR_SCAN_BUDGET_MS = 75;
const LOCAL_WARM_TAR_MAX_VISITED_DIRECTORIES = 64;
const LOCAL_TAR_CHARSET_DETECTION_TIMEOUT_MS = 1000;
const LOCAL_WARM_TAR_CHARSET_WAIT_MS = 10;
const WARM_TRANSFER_CHANNEL_OPEN_TIMEOUT_MS = 750;
const WARM_TRANSFER_INACTIVITY_TIMEOUT_MS = 10 * 1000;
const WARM_SCP_CONTROL_TIMEOUT_MS = 5 * 1000;
const WARM_SCP_WRITE_INACTIVITY_TIMEOUT_MS = 10 * 1000;
const WARM_SCP_TARGET_DIRECTORY_CONFLICT_MARKER = 'TURBOFILE_SCP_TARGET_DIRECTORY_CONFLICT';
const WARM_SCP_COMMIT_FAILED_MARKER = 'TURBOFILE_SCP_COMMIT_FAILED';
const FILE_ENTRY_NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SCP_EXEC_DIAGNOSTICS = new WeakMap<ISSHExecStream, { stderr: string }>();

class TurboFileTransferCanceledError extends Error {
	constructor() {
		super(TRANSFER_CANCELED_MESSAGE);
		this.name = 'TurboFileTransferCanceledError';
	}
}

class TurboFileRemoteCommandExitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'TurboFileRemoteCommandExitError';
	}
}

interface ISSHClient {
	on(event: 'ready', listener: () => void): ISSHClient;
	on(event: 'error', listener: (err: Error) => void): ISSHClient;
	on(event: 'close', listener: () => void): ISSHClient;
	off(event: 'close', listener: () => void): ISSHClient;
	off(event: 'error', listener: (err: Error) => void): ISSHClient;
	on(event: 'tcp connection', listener: (details: ISSHForwardedTcpDetails, accept: () => NodeJS.ReadWriteStream, reject: () => void) => void): ISSHClient;
	connect(config: ConnectConfig): void;
	sftp(callback: (err: Error | undefined, sftp: ISFTPWrapper) => void): void;
	exec(command: string, callback: (err: Error | undefined, stream: ISSHExecStream) => void): void;
	shell(window: ISSHShellWindow, callback: (err: Error | undefined, stream: ISSHShellStream) => void): void;
	forwardIn(bindAddr: string, bindPort: number, callback: (err: Error | undefined, port: number) => void): void;
	unforwardIn(bindAddr: string, bindPort: number, callback: (err: Error | undefined) => void): void;
	end(): void;
	destroy?(): void;
}

interface ISSHForwardedTcpDetails {
	readonly destIP: string;
	readonly destPort: number;
	readonly srcIP: string;
	readonly srcPort: number;
}

interface ISSHExecStream {
	on(event: 'close', listener: (code: number | null, signal: string | null) => void): ISSHExecStream;
	on(event: 'data', listener: (data: Buffer | string) => void): ISSHExecStream;
	on(event: 'error', listener: (err: Error) => void): ISSHExecStream;
	once(event: 'close', listener: (code: number | null, signal: string | null) => void): ISSHExecStream;
	once(event: 'drain', listener: () => void): ISSHExecStream;
	once(event: 'error', listener: (err: Error) => void): ISSHExecStream;
	off(event: 'close', listener: (code: number | null, signal: string | null) => void): ISSHExecStream;
	off(event: 'drain', listener: () => void): ISSHExecStream;
	off(event: 'error', listener: (err: Error) => void): ISSHExecStream;
	pause(): void;
	resume(): void;
	write(data: Buffer | string): boolean;
	end(data?: Buffer | string, callback?: () => void): void;
	close?(): void;
	destroy?(): void;
	stderr: {
		on(event: 'data', listener: (data: Buffer | string) => void): void;
	};
}

interface ISSHShellWindow {
	readonly term?: string;
	readonly cols?: number;
	readonly rows?: number;
	readonly width?: number;
	readonly height?: number;
	readonly modes?: Record<string, number>;
}

interface ISSHShellStream {
	on(event: 'data', listener: (data: Buffer | string) => void): ISSHShellStream;
	on(event: 'close', listener: (code: number | null | undefined, signal: string | null | undefined) => void): ISSHShellStream;
	on(event: 'error', listener: (err: Error) => void): ISSHShellStream;
	write(data: string): void;
	end(): void;
	setWindow?(rows: number, cols: number, height: number, width: number): void;
}

interface ISFTPWrapper {
	mapHomePath?: (path: string) => string;
	on(event: 'close', listener: () => void): ISFTPWrapper;
	on(event: 'error', listener: (error: Error) => void): ISFTPWrapper;
	readdir(path: string, callback: (err: Error | undefined, list: ISFTPFileEntry[]) => void): void;
	realpath(path: string, callback: (err: Error | undefined, resolvedPath: string) => void): void;
	stat(path: string, callback: (err: Error | undefined, stats: ISFTPStats) => void): void;
	fstat(handle: Buffer, callback: (err: Error | undefined, stats: ISFTPStats) => void): void;
	lstat(path: string, callback: (err: Error | undefined, stats: ISFTPStats) => void): void;
	mkdir(path: string, callback: (err: Error | undefined) => void): void;
	rmdir(path: string, callback: (err: Error | undefined) => void): void;
	unlink(path: string, callback: (err: Error | undefined) => void): void;
	rename(oldPath: string, newPath: string, callback: (err: Error | undefined) => void): void;
	ext_openssh_rename?(oldPath: string, newPath: string, callback: (err: Error | undefined) => void): void;
	fastGet(remotePath: string, localPath: string, options: ISFTPTransferOptions, callback: (err: Error | undefined) => void): void;
	fastGet(remotePath: string, localPath: string, callback: (err: Error | undefined) => void): void;
	fastPut(localPath: string, remotePath: string, options: ISFTPTransferOptions, callback: (err: Error | undefined) => void): void;
	fastPut(localPath: string, remotePath: string, callback: (err: Error | undefined) => void): void;
	createReadStream?(path: string, options?: { readonly highWaterMark?: number }): NodeJS.ReadableStream;
	open(path: string, flags: string, callback: (err: Error | undefined, handle: Buffer) => void): void;
	open(path: string, flags: string, attributes: { mode: number }, callback: (err: Error | undefined, handle: Buffer) => void): void;
	chmod(path: string, mode: number, callback: (err: Error | undefined) => void): void;
	read(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, callback: (err: Error | undefined, bytesRead: number, buffer: Buffer, position: number) => void): void;
	write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, callback: (err: Error | undefined) => void): void;
	close(handle: Buffer, callback: (err: Error | undefined) => void): void;
	end(): void;
}

interface ISFTPTransferOptions {
	readonly step?: (totalTransferred: number, chunk: number, total: number) => void;
	readonly concurrency?: number;
	readonly chunkSize?: number;
}

interface ISFTPStats {
	readonly size: number;
	readonly mtime: number;
	readonly mode?: number;
	isDirectory(): boolean;
	isFile(): boolean;
	isSymbolicLink(): boolean;
}

type ISftpMoveReceipt = ITurboFileMoveSnapshot;

interface ISFTPFileEntry {
	readonly filename: string;
	readonly longname: string;
	readonly attrs: ISFTPStats;
}

interface ITurboFileSshTerminalMainSession {
	client: ISSHClient;
	stream: ISSHShellStream;
	dataEmitter: Emitter<string>;
	exitEmitter: Emitter<number | undefined>;
	dataBuffer: string[];
	bootstrapBuffer: string;
	bootstrapping: boolean;
	hasDataListener: boolean;
	closed: boolean;
}

interface IRemoteDirectorySftpSession {
	key: string;
	generation: number;
	client: ISSHClient;
	sftp: ISFTPWrapper;
	closed: boolean;
}

interface IRemoteDirectorySftpSessionLease {
	readonly session: IRemoteDirectorySftpSession;
	release(): void;
}

interface IRemoteTaskSftpSession extends IRemoteDirectorySftpSession {
	leased: boolean;
	idleTimer?: ReturnType<typeof setTimeout>;
}

interface IDirectSshControlLease {
	readonly controlPath?: string;
	release(): void;
}

interface ISftpWorkerPool {
	readonly primary: ISFTPWrapper;
	readonly additional: readonly Promise<ISFTPWrapper | undefined>[];
}

type IDirectScpProbeOutcome =
	| { readonly kind: 'direct'; readonly route: TurboFileDirectSshRoute; readonly sourceSession: IRemoteDirectorySftpSession; readonly targetSession: IRemoteDirectorySftpSession }
	| { readonly kind: 'relay'; readonly confirmedUnavailable?: true; readonly sourceSession?: IRemoteDirectorySftpSession; readonly targetSession?: IRemoteDirectorySftpSession };

type DirectRouteProbeProtocol = TurboFileTransferAttemptProtocol;

interface IPreparedDirectRoute {
	readonly route: TurboFileDirectSshRoute;
	readonly probeProtocol: DirectRouteProbeProtocol;
	readonly generation: number;
}

interface IPreparedDirectAttempt {
	readonly attempt: ITurboFileTransferAttempt;
	readonly preparedRoute: IPreparedDirectRoute;
}

interface IPersistedDirectRoute {
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly protocol: DirectRouteProbeProtocol;
	readonly route: TurboFileDirectSshRoute;
	readonly preparedAt: number;
}

type PreparedDirectRouteDecision =
	| { readonly kind: 'direct'; readonly route: TurboFileDirectSshRoute; readonly generation: number }
	| { readonly kind: 'relay' }
	| { readonly kind: 'unknown' };

interface IRemoteDirectoryReadResult {
	readonly path: string;
	readonly entries: ISFTPFileEntry[];
}

interface ILocalDirectoryTransferFile {
	readonly localPath: string;
	readonly remotePath: string;
	readonly size: number;
}

interface ILocalDirectoryTransferPlan {
	readonly directories: string[];
	readonly files: ILocalDirectoryTransferFile[];
	readonly totalBytes: number;
	readonly tarBytes: number;
}

interface IRemoteDirectoryTransferFile {
	readonly remotePath: string;
	readonly localPath: string;
	readonly size: number;
}

interface IRemoteDirectoryTransferPlan {
	readonly directories: string[];
	readonly files: IRemoteDirectoryTransferFile[];
	readonly totalBytes: number;
	readonly tarBytes: number;
}

interface ITarBatchPlan {
	readonly parentPath: string;
	readonly names: readonly string[];
	readonly targetNames: readonly string[];
	readonly fileNames?: readonly string[];
	readonly directoryNames?: readonly string[];
	readonly unknownNames?: readonly string[];
	readonly requiresSafeParentPath?: boolean;
	readonly containsDirectories?: boolean;
}

type LocalParallelTarUploadResult = 'transferred' | 'insufficient-entries';

interface ITransferProgressSnapshot {
	complete?: boolean;
	lastAt: number;
	lastBytes: number;
	lastTotal?: number;
	strategy?: ITurboFileTransferResult['strategy'];
	completedItems?: number;
}

interface ITransferProgressPendingEvent {
	request: { readonly progressId?: string; readonly clientStartedAt?: number };
	transferredBytes: number;
	totalBytes: number;
	phase: ITurboFileTransferProgressEvent['phase'];
	detail: string;
	extra: ITransferProgressEventExtra;
}

interface IRsyncTimingState {
	clientStartedAt?: number;
	serviceStartedAt: number;
	lastMarkAt: number;
	firstProgressEventSeen: boolean;
	visibleTransferEventSeen: boolean;
	firstPositiveBytesSeen: boolean;
}

interface IRemoteExecOptions {
	readonly input?: Uint8Array;
	readonly onStdout?: (chunk: string) => void;
	readonly onStderr?: (chunk: string) => void;
	readonly onExit?: () => void;
	readonly beforeAbort?: () => Promise<void>;
	readonly filterStderr?: (output: string) => string;
	readonly timeoutMs?: number;
	readonly inactivityTimeoutMs?: number;
	readonly inactivityMessage?: string;
	readonly getActivityTime?: () => number | undefined;
	readonly token?: CancellationToken;
	/**
	 * Associates transport cleanup with a transfer. Owned native copy/move commands use an
	 * explicit process-group confirmation before closing the channel: non-PTY disconnects
	 * alone do not prove that the remote process stopped.
	 */
	readonly progressId?: string;
}

interface IImageSize {
	readonly width: number;
	readonly height: number;
}

interface IImageBufferResult {
	readonly buffer: Buffer;
	readonly mime: string;
	readonly width?: number;
	readonly height?: number;
	readonly originalWidth?: number;
	readonly originalHeight?: number;
}

interface IImageSourceFingerprint {
	readonly size: number;
	readonly modified: number;
}

interface IImageThumbnailCacheMetadata {
	readonly version: number;
	readonly mime: string;
	readonly size: number;
	readonly width?: number;
	readonly height?: number;
	readonly originalWidth?: number;
	readonly originalHeight?: number;
	readonly createdAt: number;
}

interface IRemoteScpCredential {
	readonly identityPath?: string;
	readonly activePath?: string;
	readonly cleanupCommand?: string;
}

interface ILocalRsyncTool {
	readonly executable: string;
	readonly sshExecutable?: string;
	readonly pathFlavor: 'cygwin' | 'posix';
	readonly env: NodeJS.ProcessEnv;
}

interface IRsyncProgressSnapshot {
	readonly bytes?: number;
	readonly percent?: number;
	readonly speedBytesPerSecond?: number;
	readonly toCheck?: number;
	readonly totalChecks?: number;
	readonly transferIndex?: number;
}

type ITransferProgressEventExtra = Partial<Omit<ITurboFileTransferProgressEvent, 'progressId' | 'transferredBytes' | 'totalBytes' | 'phase' | 'detail'>>;

interface IRsyncProgressReporter {
	readonly handleOutput: (chunk: string) => void;
	readonly reportProgress: (transferredBytes: number, force?: boolean, toCheck?: number, totalChecks?: number, transferIndex?: number, percent?: number, speedBytesPerSecond?: number) => void;
	readonly getLastBytes: () => number;
	readonly getActivityTime: () => number | undefined;
	/**
	 * Publish the known byte total so the UI shows a size (and a real percentage) while rsync is
	 * still building its file list and has not emitted any transferred bytes yet. The total is
	 * computed concurrently on the Node side, mirroring how the tar path fills its denominator.
	 */
	readonly setTotalBytes: (totalBytes: number) => void;
}

interface ILocalSshTool {
	readonly executable: string;
	readonly env: NodeJS.ProcessEnv;
}

interface ILocalZstdTool {
	readonly executable: string;
	readonly env: NodeJS.ProcessEnv;
}

interface ILocalWindowsReverseRsyncItem {
	readonly sourcePath: string;
	readonly targetPath: string;
	readonly directory: boolean;
	readonly name: string;
}

interface ILocalTarChunk {
	readonly listPath: string;
	readonly entryCount: number;
}

interface ITurboFileImageResourceDescriptor {
	readonly endpoint: ITurboFileTransferEndpoint;
	readonly options: ITurboFileImageResourceOptions;
	readonly createdAt: number;
	expiresAt: number;
}

interface IPreparedRemoteTrashItem {
	readonly sourceIndex: number;
	readonly source: ITurboFileTrashSource;
	readonly item: ITurboFileTrashItem;
	readonly pendingPath: string;
	readonly metadataPath: string;
}

interface IRemoteTrashMoveResult {
	readonly id: string;
	readonly ok: boolean;
	readonly message?: string;
}

interface IRemoteTrashMetadataRecord {
	readonly metadataPath: string;
	readonly metadata: string;
}

type RemoteMutationShellCapability = 'move' | 'batch-move' | 'copy' | 'batch-copy' | 'trash-move' | 'trash-list' | 'trash-delete' | 'trash-empty' | 'trash-has-items' | 'compress' | 'extract';

type TurboFileOperationDevice = Pick<ITurboFileTransferEndpoint, 'kind' | 'connection' | 'label'>;

function getFileOperationDeviceKey(device: TurboFileOperationDevice): string {
	if (device.kind === 'local') {
		return 'local';
	}
	const connection = device.connection;
	if (connection) {
		return `ssh:${connection.username.trim()}@${connection.host.trim().toLowerCase()}:${connection.port || 22}`;
	}
	return `ssh:${device.label?.trim().toLowerCase() || 'unknown'}`;
}

function getBatchTransferSchedulingSnapshot(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], scheduler: TurboFileTransferScheduler): { readonly workerLimit: number } {
	const sourceType: TurboFileFileType = items.some(item => item.sourceType === 'directory') ? 'directory' : 'file';
	const sourceCapacity = scheduler.getDeviceCapacity(request.source, sourceType);
	const targetCapacity = scheduler.getDeviceCapacity(request.targetDirectory, sourceType);
	const maximumWorkers = Math.max(1, Math.min(items.length || 1, sourceCapacity, targetCapacity));
	const sameLocal = request.source.kind === 'local' && request.targetDirectory.kind === 'local';
	const sameRemote = request.source.kind === 'ssh'
		&& request.targetDirectory.kind === 'ssh'
		&& !!request.source.connection
		&& !!request.targetDirectory.connection
		&& isSameSshConnection(request.source.connection, request.targetDirectory.connection);
	const initialAttempt = resolveTransferPlan({
		source: request.source,
		target: request.targetDirectory,
		sourceType,
		itemCount: items.length,
		strategyHint: request.strategyHint,
		attemptProtocol: request.attemptProtocol
	}).attempts[0];
	const usesConcurrentWorkers = !sameLocal && !sameRemote && (initialAttempt?.protocol === 'scp' || initialAttempt?.protocol === 'sftp');
	const workerLimit = usesConcurrentWorkers ? maximumWorkers : 1;
	return { workerLimit };
}

export class TurboFileSshMainService implements ITurboFileSshService {
	declare readonly _serviceBrand: undefined;

	private static imageProtocolRegistered = false;
	private static imageProtocolService: TurboFileSshMainService | undefined;

	private nativeRequire: NodeRequire | undefined;
	private terminalSessionSequence = 1;
	private readonly terminalSessions = new Map<string, ITurboFileSshTerminalMainSession>();
	private readonly transferProgressEmitters = new Map<string, Emitter<ITurboFileTransferProgressEvent>>();
	private readonly progressScans = new TurboFileProgressScans();
	private readonly transferProgressSnapshots = new Map<string, ITransferProgressSnapshot>();
	private readonly sftpMoveReceipts = new Map<string, ISftpMoveReceipt>();
	private readonly batchMoveSnapshots = new Map<string, ReadonlyMap<string, ITurboFileMoveSnapshot>>();
	private readonly directScpLegacyOptionSupport = new Map<string, Promise<boolean>>();
	private readonly pendingTransferProgress = new Map<string, ITransferProgressPendingEvent>();
	private readonly pendingTransferProgressTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly transferDataStartTimes = new Map<string, number>();
	private readonly transferFirstPositiveProgressTimes = new Map<string, number>();
	private readonly transferGrowthMonitoredProgressIds = new Set<string>();
	private readonly rsyncTimingStates = new Map<string, IRsyncTimingState>();
	private readonly transferCancellationRequests = new Set<string>();
	private readonly recentlyCanceledTransfers = new Map<string, number>();
	private readonly transferCancelHandlers = new Map<string, Set<() => void | Promise<void>>>();
	private readonly transferScheduler = new TurboFileTransferScheduler();
	private readonly sftpOperationWatchdogs = new WeakMap<ISFTPWrapper, TurboFileOperationWatchdog>();
	private readonly nasHomes = new WeakMap<ConnectConfig, Pick<ITurboFileSshConnectionOptions, 'username' | 'defaultPath'>>();
	private readonly sftpHomeMappers = new WeakMap<ISSHClient, Promise<ISFTPWrapper['mapHomePath']>>();
	private readonly sshConnectionConfigs = new WeakMap<ISSHClient, ConnectConfig>();
	private readonly sshHandshakeQueue = new TurboFileSshHandshakeQueue();
	private readonly sftpConnectionConfigs = new WeakMap<ISFTPWrapper, ConnectConfig>();
	private readonly directorySftpSessions = new Map<string, Promise<IRemoteDirectorySftpSession>>();
	private readonly readyDirectorySftpSessions = new Map<string, IRemoteDirectorySftpSession>();
	private readonly directorySftpSessionGenerations = new TurboFileKeyedGeneration();
	private readonly directorySftpIdleTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly directorySftpSessionLeaseCounts = new Map<string, { generation: number; count: number }>();
	private readonly taskSftpSessions = new Map<string, Set<IRemoteTaskSftpSession>>();
	private readonly taskSftpPrewarmPending = new Map<string, Promise<IRemoteTaskSftpSession>>();
	private taskSftpSessionSequence = 1;
	private readonly remoteDirectoryListingCache = new Map<string, { expiresAt: number; listing: ITurboFileDirectoryListing }>();
	private readonly knownRemoteDirectories = new Map<string, true>();
	private readonly remoteDirectoryListingGenerations = new TurboFileKeyedGeneration();
	private readonly remoteImageToolCache = new Map<string, { checkedAt: number; tool: 'magick' | 'convert' | undefined }>();
	private readonly remoteImageToolPending = new Map<string, Promise<'magick' | 'convert' | undefined>>();
	private readonly directSshRouteCache = new Map<string, TurboFileDirectSshRoute>();
	private readonly preparedDirectRouteCache = new TurboFilePreparedDirectRouteCache();
	private readonly persistedDirectRoutes = new Map<string, IPersistedDirectRoute>();
	private readonly directScpProbePending = new Map<string, Promise<void>>();
	private readonly directSshControlInstanceId = randomUUID().replace(/-/g, '').slice(0, 8);
	private readonly directSshControlConnections = new Map<string, { readonly checkedAt: number; readonly generation: number; readonly controlPath?: string; readonly unsupported?: boolean }>();
	private readonly directSshControlConnectionPending = new Map<string, Promise<string | false | undefined>>();
	private readonly directSshControlRetryPending = new Map<string, Promise<void>>();
	private readonly activeDirectSshControlConnections = new Set<string>();
	private readonly remoteRsyncSshBinaryCache = new Map<string, string>();
	private readonly remoteMutationShellCapabilities = new Map<string, Map<RemoteMutationShellCapability, boolean>>();
	private readonly remotePortableMutationShellCapabilities = new Map<string, Map<RemoteMutationShellCapability, boolean>>();
	private readonly trashRootsByDeviceIdentity = new Map<string, Set<string>>();
	private readonly hiddenLocalTrashContainers = new Set<string>();
	private localWindowsRsyncSourceConnectionPromise: Promise<ITurboFileSshConnectionOptions | undefined> | undefined;
	private imageThumbnailCacheTrimPromise: Promise<void> | undefined;
	private readonly bmpThumbnails = new TurboFileBmpThumbnails();
	private readonly imageResourceDescriptors = new Map<string, ITurboFileImageResourceDescriptor>();
	private imageResourceCleanupTimer: ReturnType<typeof setInterval> | undefined;
	private windowsDragCopyHookRegistrationPromise: Promise<void> | undefined;
	private readonly activeWindowsDragSessions = new Set<string>();
	private pendingWindowsDragSession: { readonly id: string; canceled: boolean } | undefined;
	private windowsOleDragActive = false;
	private readonly completedInternalWindowsDrags = new Set<string>();
	// Caps concurrent SSH image reads. The image grid renders cards as <img src="turbofile-image://">,
	// and Chromium fetches every visible card at once — dozens of simultaneous `client.exec` calls on
	// one SSH connection blow past the server's MaxSessions limit and every command fails with
	// "Unable to exec". A small global limit keeps thumbnail generation under that ceiling (leaving
	// channels free for directory/SFTP work) while still loading several images in parallel.
	private imageReadActiveCount = 0;
	private readonly imageReadWaiters: Array<() => void> = [];

	private readonly deviceMonitor = new TurboFileDeviceMonitor(async (endpoint, created, canceled) => {
		if (!endpoint.connection) { throw new Error('Monitor connection is missing.'); }
		const result = await this.createConnectConfig(endpoint.connection);
		if (!result.ok) { throw new Error(result.message); }
		if (canceled()) { throw new Error('Monitor released.'); }
		return this.connect({ ...result.config, readyTimeout: 3000 }, undefined, created, canceled);
	}, quotePosixShellArg);

	getDeviceMonitorSnapshot(endpoint: ITurboFileTransferEndpoint): Promise<ITurboFileDeviceMonitorSnapshot> {
		const key = endpoint.kind === 'local' ? 'local' : endpoint.connection ? getDirectScpProbeConnectionKey(endpoint.connection) : '';
		return key ? this.deviceMonitor.sample(key, endpoint) : Promise.resolve({ sampledAt: 0, unavailable: true });
	}

	dispose(): void { this.deviceMonitor.dispose(); }

	constructor(@IStateService private readonly stateService: IStateService) {
		this.restorePersistedDirectRoutes();
		this.ensureTurboFileImageProtocolRegistered();
		// Register the CopyHook and notify the shell without interrupting the desktop or open
		// File Explorer windows. A shell that cached its handler list picks it up on its next start.
		if (platform() === 'win32') {
			// Resolve the bundled/system tar dialect while the user opens the panes, so the first
			// Windows-to-SSH archive does not pay a process launch on its critical path.
			void this.getLocalTarCharsetArgs();
			void this.ensureWindowsDragCopyHookRegistered().catch(() => undefined);
		}
	}

	onDynamicSshTerminalData(sessionId: string): Event<string> {
		const session = this.terminalSessions.get(sessionId);
		if (!session) {
			return Event.None;
		}

		return (listener, thisArgs, disposables) => {
			session.hasDataListener = true;
			const disposable = session.dataEmitter.event(listener, thisArgs, disposables);
			const buffered = session.dataBuffer.splice(0);
			for (const chunk of buffered) {
				listener.call(thisArgs, chunk);
			}
			return disposable;
		};
	}

	onDynamicSshTerminalExit(sessionId: string): Event<number | undefined> {
		return this.terminalSessions.get(sessionId)?.exitEmitter.event ?? Event.None;
	}

	private readonly quickLookPages = new Map<string, (page: number) => void>();

	async turnQuickLookPage(id: string, page: number): Promise<void> {
		this.quickLookPages.get(id)?.(page);
	}

	// One subscription owns one file. Cancelling a page never closes a shared SFTP connection.
	onDynamicQuickLook(request: ITurboFileQuickLookRequest): Event<TurboFileQuickLookPacket> {
		let controller: AbortController | undefined;
		let source: Buffer | undefined;
		let pages = 1;
		const cache = new Map<number, TurboFileQuickLookPacket>();
		const load = async (page: number, signal: AbortSignal): Promise<TurboFileQuickLookPacket> => {
			const { endpoint, kind, showHidden } = request;
			if (kind === 'folder') {
				const lines: string[] = [];
				const add = (name: string, folder: boolean) => {
					if (name !== '.' && name !== '..' && (showHidden || !name.startsWith('.'))) {
						lines.push(name + (folder ? '/' : ''));
					}
					return lines.length > 500;
				};
				if (endpoint.kind === 'local') {
					for await (const entry of await fsp.opendir(endpoint.path)) {
						if (signal.aborted || add(entry.name, entry.isDirectory())) {
							break;
						}
					}
				} else {
					const entries = await this.withDirectorySftp(endpoint, sftp => this.readRemoteDirectory(sftp, endpoint.path));
					for (const entry of entries) {
						if (signal.aborted || add(entry.filename, entry.attrs.isDirectory())) {
							break;
						}
					}
				}
				return [{ page, count: 1 }, VSBuffer.fromString(JSON.stringify({ lines: lines.slice(0, 500), truncated: lines.length > 500 }))];
			}
			if (kind === 'thumbnail' && endpoint.kind === 'local') {
				const image = await nativeImage.createThumbnailFromPath(endpoint.path, { width: 1600, height: 1600 });
				return [{ page, count: 1 }, VSBuffer.wrap(image.toPNG())];
			}
			if (kind === 'text') {
				const { bytes, size } = await this.readQuickLookBytes(endpoint, page, signal);
				return [{ page, count: Math.max(1, Math.ceil(size / 65536)) }, VSBuffer.wrap(bytes)];
			}
			source ??= (await this.readQuickLookBytes(endpoint, undefined, signal)).bytes;
			signal.throwIfAborted();
			if (kind === 'image' || kind === 'audio' || kind === 'video') {
				return [{ page, count: 1 }, VSBuffer.wrap(source)];
			}
			const archive = kind === 'archive';
			const command = archive ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : join(app.getAppPath(), 'resources', 'turbofile', 'quickLook-x64.exe');
			const args = archive ? ['-tf', '-'] : [kind, String(page)];
			const resultBuffer = await new Promise<Buffer>((resolve, reject) => {
				const child = execFile(command, args, { encoding: 'buffer', timeout: 12000, windowsHide: true, signal, maxBuffer: 21 * 1024 * 1024 }, (error, stdout) => {
					if (error) {
						reject(new Error('无法读取预览，文件可能已加密、损坏或超出预览限制。'));
					} else {
						resolve(stdout);
					}
				});
				// A decoder may exit before consuming all input. The exit callback reports the error.
				child.stdin?.on('error', () => {}).end(source);
			});
			if (archive) {
				const lines = resultBuffer.toString().trimEnd().split(/\r?\n/, 301);
				return [{ page, count: 1 }, VSBuffer.fromString(JSON.stringify({ lines: lines.slice(0, 300), truncated: lines.length > 300 }))];
			}
			const count = resultBuffer.length > 4 ? resultBuffer.readUInt32LE() : 0;
			if (count <= page) {
				throw new Error('无法读取此页。');
			}
			return [{ page, count }, VSBuffer.wrap(resultBuffer.subarray(4))];
		};
		const turn = (page: number) => {
			if (!Number.isSafeInteger(page) || page < 0 || page >= pages) {
				return;
			}
			controller?.abort();
			const cached = cache.get(page);
			if (cached) {
				emitter.fire(cached);
				return;
			}
			controller = new AbortController();
			const { signal } = controller;
			void load(page, signal).then(packet => {
				if (signal.aborted) {
					return;
				}
				pages = packet[0].count;
				if (pages === 1) {
					source = undefined;
				} else {
					if (cache.size >= 3) {
						cache.delete(cache.keys().next().value!);
					}
					cache.set(page, packet);
				}
				emitter.fire(packet);
			}, error => {
				if (!signal.aborted) {
					emitter.fire([{ page, count: pages, error: error instanceof Error ? error.message : String(error) }, VSBuffer.alloc(0)]);
				}
			});
		};
		const emitter = new Emitter<TurboFileQuickLookPacket>({
			onDidAddFirstListener: () => {
				this.quickLookPages.set(request.id, turn);
				turn(0);
			},
			onDidRemoveLastListener: () => {
				controller?.abort();
				this.quickLookPages.delete(request.id);
				cache.clear();
				source = undefined;
			}
		});
		return emitter.event;
	}

	private async readQuickLookBytes(endpoint: ITurboFileTransferEndpoint, page: number | undefined, signal: AbortSignal): Promise<{ bytes: Buffer; size: number }> {
		const start = (page ?? 0) * 65536;
		const allocate = (size: number) => {
			signal.throwIfAborted();
			if (!Number.isSafeInteger(size) || size < start || (page === undefined && size > 64 * 1024 * 1024)) {
				throw new Error('文件过大或已发生变化，无法快速预览。');
			}
			return Buffer.allocUnsafe(page === undefined ? size : Math.min(65536, size - start));
		};
		if (endpoint.kind === 'local') {
			const file = await fsp.open(endpoint.path, 'r');
			try {
				const stat = await file.stat();
				if (!stat.isFile()) {
					throw new Error('无法预览此文件。');
				}
				const bytes = allocate(stat.size);
				let offset = 0;
				while (offset < bytes.length) {
					signal.throwIfAborted();
					const { bytesRead } = await file.read(bytes, offset, Math.min(1024 * 1024, bytes.length - offset), start + offset);
					if (!bytesRead) {
						throw new Error('文件已发生变化。');
					}
					offset += bytesRead;
				}
				return { bytes, size: stat.size };
			} finally {
				await file.close();
			}
		}
		return this.withDirectorySftp(endpoint, async sftp => {
			signal.throwIfAborted();
			const handle = await this.openRemoteFile(sftp, endpoint.path, 'r');
			try {
				const stat = await this.getSftpOperationWatchdog(sftp).run(() => new Promise<ISFTPStats>((resolve, reject) => {
					sftp.fstat(handle, (error, result) => error ? reject(error) : resolve(result));
				}), SFTP_REQUEST_TIMEOUT_MS, '读取文件属性超时。');
				if (!stat.isFile()) {
					throw new Error('无法预览此文件。');
				}
				const bytes = allocate(stat.size);
				for (let offset = 0; offset < bytes.length; offset += REMOTE_DIRECT_READ_CHUNK_BYTES) {
					signal.throwIfAborted();
					const chunk = bytes.subarray(offset, offset + REMOTE_DIRECT_READ_CHUNK_BYTES);
					await this.readRemoteFileChunkExact(sftp, handle, chunk, chunk.length, start + offset, endpoint.path);
				}
				return { bytes, size: stat.size };
			} finally {
				await this.closeRemoteFile(sftp, handle);
			}
		});
	}

	onDynamicDeviceSearch(request: ITurboFileDeviceSearchRequest): Event<ITurboFileDeviceSearchUpdate> {
		const controller = new AbortController();
		const emitter = new Emitter<ITurboFileDeviceSearchUpdate>({
			onDidAddFirstListener: () => {
				const search = new TurboFileDeviceSearch(request.query, request.showHidden, controller.signal, event => emitter.fire(event));
				const timer = setInterval(() => search.flush(), 200);
				void this.runDeviceSearch(request, search).then(
					() => search.flush(true),
					error => search.flush(true, error instanceof Error ? error.message : String(error))
				).finally(() => clearInterval(timer));
			},
			onDidRemoveLastListener: () => controller.abort()
		});
		return emitter.event;
	}

	private async runDeviceSearch({ endpoint, windows }: ITurboFileDeviceSearchRequest, search: TurboFileDeviceSearch): Promise<void> {
		if (search.stopped) {
			return;
		}
		if (endpoint.kind === 'local') {
			if (windows && await search.tryWindows(app?.getAppPath(), endpoint.path)) {
				return;
			}
			await search.walk(endpoint.path, windows, readLocalSearchDirectory, 4);
			return;
		}
		if (!endpoint.connection) {
			throw new Error('Missing SSH connection');
		}
		const canExec = !windows && endpoint.preferredProtocol !== 'sftp' && !isTurboFileSftpHome(endpoint.connection, '/home');
		// A directory that is already open normally has an authenticated connection.
		// Lease it for one independent exec channel; never close the shared client on cancellation.
		const session = canExec ? this.readyDirectorySftpSessions.get(this.getDirectorySftpSessionKey(endpoint.connection)) : undefined;
		if (session && !session.closed && this.directorySftpSessionGenerations.isCurrent(session.key, session.generation)) {
			const lease = this.leaseDirectorySftpSession(session);
			const source = new CancellationTokenSource();
			const cancel = () => source.cancel();
			search.signal.addEventListener('abort', cancel, { once: true });
			try {
				if (await search.tryLinux(app?.getAppPath(), endpoint.path, (command, input, onStdout) =>
					this.execRemote(session.client, command, { input, onStdout, token: source.token, inactivityTimeoutMs: 15000 }))) {
					return;
				}
			} finally {
				search.signal.removeEventListener('abort', cancel);
				source.dispose();
				lease.release();
			}
		}
		const config = await this.createConnectConfig(endpoint.connection);
		if (!config.ok) {
			throw new Error(config.message);
		}
		// Never abort a file transfer or a pane's directory session when the query changes.
		const client = await this.connect(config.config, undefined, created => {
			search.signal.addEventListener('abort', () => created.end(), { once: true });
		}, () => search.stopped);
		try {
			if (canExec) {
				const execute = (command: string, input: Buffer, onStdout: (chunk: string) => void) =>
					this.execRemote(client, command, { input, onStdout, inactivityTimeoutMs: 15000 });
				if ((!session || session.closed) && await search.tryLinux(app?.getAppPath(), endpoint.path, execute)) {
					return;
				}
				const command = 'python3 -I -B -S -u -c ' + quotePosixShellArg(turboFilePosixSearchScript);
				const complete = await search.tryPosix(endpoint.path, (input, onStdout) => execute(command, input, onStdout));
				if (complete) {
					return;
				}
			}
			if (search.stopped) {
				return;
			}
			const sftp = await this.openSftp(client);
			await search.walk(endpoint.path, windows, async directory => {
				const list = await this.readRemoteDirectory(sftp, windows ? directory.replace(/\\/g, '/') : directory);
				return list.map(({ filename, attrs }) => ({
					name: filename,
					isDirectory: () => attrs.isDirectory(),
					isSymbolicLink: () => attrs.isSymbolicLink()
				}));
			}, 3, () => this.getSftpOperationWatchdog(sftp).throwIfFailed());
		} finally {
			client.end();
		}
	}

	onDynamicTransferProgress(progressId: string): Event<ITurboFileTransferProgressEvent> {
		if (!progressId) {
			return Event.None;
		}
		return this.getTransferProgressEmitter(progressId).event;
	}

	async cancelTransfer(progressId: string): Promise<ITurboFileFileOperationResult> {
		if (!progressId) {
			return { ok: false, message: 'Transfer progress id is required.' };
		}

		this.transferCancellationRequests.add(progressId);
		const now = Date.now();
		for (const [id, expiresAt] of this.recentlyCanceledTransfers) {
			if (expiresAt <= now) {
				this.recentlyCanceledTransfers.delete(id);
			}
		}
		this.recentlyCanceledTransfers.delete(progressId);
		this.recentlyCanceledTransfers.set(progressId, now + 5 * 60 * 1000);
		while (this.recentlyCanceledTransfers.size > 2048) {
			this.recentlyCanceledTransfers.delete(this.recentlyCanceledTransfers.keys().next().value!);
		}
		const handlers = this.transferCancelHandlers.get(progressId);
		if (handlers) {
			// Do not acknowledge cancellation until every transport has confirmed that its process,
			// SSH connection, SFTP subsystem, or stream is closed. Returning earlier makes the UI look
			// canceled while bytes continue moving in the background.
			const results = await Promise.allSettled([...handlers].map(handler => Promise.resolve().then(handler)));
			const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
			if (failed) {
				this.transferCancellationRequests.delete(progressId);
				this.recentlyCanceledTransfers.delete(progressId);
				return { ok: false, message: formatTransferError(failed.reason) };
			}
		}
		return { ok: true, message: 'Task canceled.', canceled: true };
	}

	async testConnection(options: ITurboFileSshConnectionOptions): Promise<ITurboFileSshConnectionResult> {
		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			return configResult;
		}

		return this.doTestConnection(configResult.config);
	}

	async detectCapabilities(options: ITurboFileSshConnectionOptions): Promise<ITurboFileRemoteCapabilitiesResult> {
		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			return { ok: false, message: configResult.message };
		}

		let client: ISSHClient | undefined;
		try {
			client = await this.connect(configResult.config);
			const hasCommand = async (command: string): Promise<boolean> => {
				try {
					await this.execRemote(client!, `command -v ${command} >/dev/null 2>&1`);
					return true;
				} catch {
					return false;
				}
			};
			const sftp = await this.openSftp(client).then(handle => {
				handle.end();
				return true;
			}).catch(() => false);
			const [scp, rsync, sshpass, tar, zip, unzip] = await Promise.all([
				hasCommand('scp'),
				hasCommand('rsync'),
				hasCommand('sshpass'),
				hasCommand('tar'),
				hasCommand('zip'),
				hasCommand('unzip')
			]);
			return {
				ok: true,
				message: 'Capabilities detected.',
				capabilities: {
					ssh: true,
					sftp,
					scp,
					rsync,
					sshpass,
					tar,
					shell: true,
					archive: tar || zip || unzip
				}
			};
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error)
			};
		} finally {
			client?.end();
		}
	}

	async installTransferDependencies(options: ITurboFileSshConnectionOptions, packages: readonly TurboFileTransferDependency[]): Promise<ITurboFileDependencyInstallResult> {
		const requestedPackages = normalizeTransferDependencies(packages);
		if (!requestedPackages.length) {
			return { ok: true, message: 'No dependencies requested.', installedPackages: [], missingPackages: [] };
		}

		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			return { ok: false, message: configResult.message, installedPackages: [], missingPackages: requestedPackages };
		}

		let installError: Error | undefined;
		let client: ISSHClient | undefined;
		try {
			client = await this.connect(configResult.config);
			await this.execRemote(client, buildTransferDependencyInstallCommand(requestedPackages, options));
		} catch (error) {
			installError = error instanceof Error ? error : new Error(String(error));
		} finally {
			client?.end();
		}

		const capabilityResult = await this.detectCapabilities(options);
		const capabilities = capabilityResult.capabilities;
		const missingPackages = capabilities ? getMissingTransferDependencies(requestedPackages, capabilities) : requestedPackages;
		const installedPackages = requestedPackages.filter(pkg => !missingPackages.includes(pkg));
		const ok = capabilityResult.ok && missingPackages.length === 0;
		const missingMessage = missingPackages.length ? `缺少 ${missingPackages.join('、')}` : '依赖已安装';
		return {
			ok,
			message: ok ? 'rsync/sshpass 安装并检测成功。' : `${installError ? `${installError.message}；` : ''}${missingMessage}`,
			installedPackages,
			missingPackages,
			capabilities
		};
	}

	async listRemoteDirectory(options: ITurboFileSshConnectionOptions, path: string, refresh = false): Promise<ITurboFileDirectoryListing> {
		return this.listRemoteDirectoryCore(options, path, refresh, false);
	}

	async listRemoteDirectoryNames(options: ITurboFileSshConnectionOptions, path: string, refresh = false): Promise<ITurboFileDirectoryListing> {
		return this.listRemoteDirectoryCore(options, path, refresh, true);
	}

	private async listRemoteDirectoryCore(options: ITurboFileSshConnectionOptions, path: string, refresh: boolean, namesOnly: boolean): Promise<ITurboFileDirectoryListing> {
		const cacheKey = this.getRemoteDirectoryListingCacheKey(options, path);
		if (!refresh) {
			// A full (size+date) cached listing satisfies a names-only request too, but not vice versa:
			// only reuse a cached entry that has real attributes when the caller asked names-only.
			const cached = this.getRemoteDirectoryListingCache(cacheKey);
			if (cached && (namesOnly || this.remoteListingHasAttributes(cached))) {
				return cached;
			}
		}
		const listingGeneration = this.remoteDirectoryListingGenerations.next(cacheKey);

		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		let lastError: unknown;
		for (let attempt = 0; attempt < REMOTE_DIRECTORY_READ_MAX_ATTEMPTS; attempt++) {
			let session: IRemoteDirectorySftpSession | undefined;
			try {
				session = await this.getDirectorySftpSession(options, configResult.config);
				const listing = await this.readRemoteDirectoryWithFallback(session.sftp, session.client, options, path, namesOnly);
				this.rememberRemoteDirectory(options, path);
				this.rememberRemoteDirectory(options, listing.path);
				this.touchDirectorySftpSession(session.key, session.generation);
				return this.createRemoteDirectoryListingResult(cacheKey, listingGeneration, namesOnly, listing);
			} catch (error) {
				lastError = error;
				if (!this.remoteDirectoryListingGenerations.isCurrent(cacheKey, listingGeneration)) {
					throw error;
				}
				this.remoteDirectoryListingCache.delete(cacheKey);
				// Names-only reads are speculative. Retrying a slow child by closing the shared
				// session also aborts unrelated foreground reads and amplifies the original timeout.
				if (namesOnly) {
					throw error;
				}
				const retryable = shouldRetryRemoteDirectoryRead(error);
				// Path and permission errors must not interrupt other reads on the shared connection.
				if (session && retryable) {
					this.disposeDirectorySftpSession(session.key, session.generation);
				}
				const retryDelayMs = getRemoteDirectoryReadRetryDelay(attempt);
				if (!retryable || retryDelayMs === undefined) {
					throw error;
				}
				await delay(retryDelayMs);
			}
		}
		throw lastError;
	}

	private createRemoteDirectoryListingResult(requestedCacheKey: string, listingGeneration: number, namesOnly: boolean, listing: IRemoteDirectoryReadResult): ITurboFileDirectoryListing {
		const result: ITurboFileDirectoryListing = {
			path: listing.path,
			entries: listing.entries
				.filter(entry => entry.filename !== '.' && entry.filename !== '..')
				.map(entry => this.toRemoteEntry(listing.path, entry))
				.sort(compareFileEntries)
		};
		// Only cache full listings: a names-only listing has zeroed size/date and must not shadow a
		// later full listing (it is cheap to recompute and gets enriched lazily on the client side).
		if (!namesOnly && this.remoteDirectoryListingGenerations.isCurrent(requestedCacheKey, listingGeneration)) {
			this.setRemoteDirectoryListingCache(requestedCacheKey, result);
		}
		return result;
	}

	private remoteListingHasAttributes(listing: ITurboFileDirectoryListing): boolean {
		// A names-only listing zeroes every size and modified time; a real listing almost always has at
		// least one non-zero. Treat an all-zero listing as attribute-less so a names-only result that
		// somehow reached the cache never satisfies a request that needs sizes.
		return listing.entries.some(entry => entry.size > 0 || entry.modified > 0);
	}

	async statRemoteEntries(options: ITurboFileSshConnectionOptions, directoryPath: string, names: readonly string[]): Promise<ITurboFileEntryStat[]> {
		const uniqueNames = [...new Set(names.filter(name => !!name && name !== '.' && name !== '..'))];
		if (!uniqueNames.length) {
			return [];
		}
		if (looksLikeWindowsPath(directoryPath)) {
			return [];
		}

		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		const session = await this.getDirectorySftpSession(options, configResult.config);
		try {
			const output = await this.execRemoteBytes(session.client, buildPosixStatEntriesCommand(directoryPath, uniqueNames), {
				inactivityTimeoutMs: REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS,
				timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS
			});
			this.touchDirectorySftpSession(session.key, session.generation);
			const stats = parseRemoteStatEntries(output.toString('utf8'));
			return stats.length ? stats : await this.statRemoteEntriesWithSftpFallback(session.sftp, directoryPath, uniqueNames);
		} catch {
			return this.statRemoteEntriesWithSftpFallback(session.sftp, directoryPath, uniqueNames);
		}
	}

	private async statRemoteEntriesWithSftpFallback(sftp: ISFTPWrapper, directoryPath: string, names: readonly string[]): Promise<ITurboFileEntryStat[]> {
		const stats = await mapLimit(names, SFTP_DIRECTORY_ENTRY_CONCURRENCY, async name => {
			try {
				const stat = await this.remoteStat(sftp, joinRemotePath(directoryPath, name));
				return {
					name,
					size: stat.size,
					modified: stat.mtime * 1000
				};
			} catch {
				return undefined;
			}
		});
		return stats.filter((stat): stat is ITurboFileEntryStat => !!stat);
	}

	async listLocalDirectory(path: string, _refresh = false): Promise<ITurboFileDirectoryListing> {
		const nativeEntries = await tryReadTurboFileWindowsDirectory(app?.getAppPath(), path, false);
		if (nativeEntries) {
			return { path, entries: nativeEntries.sort(compareFileEntries) };
		}
		const dirents = await fsp.readdir(path, { withFileTypes: true });
		const visibleNames = await getWindowsExplorerVisibleLocalNames(path);
		const entries = (await mapLimit(dirents.filter(dirent => !visibleNames || visibleNames.has(dirent.name)), LOCAL_DIRECTORY_STAT_CONCURRENCY, async dirent => {
			try {
				const fullPath = join(path, dirent.name);
				const stat = await fsp.lstat(fullPath);
				const type: TurboFileFileType = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'symlink' : 'unknown';
				return {
					name: dirent.name,
					path: fullPath,
					type,
					size: stat.size,
					modified: stat.mtimeMs
				};
			} catch {
				return undefined;
			}
		})).filter((entry): entry is ITurboFileFileEntry => !!entry);

		return {
			path,
			entries: entries.sort(compareFileEntries)
		};
	}

	async listLocalDirectoryNames(path: string, _refresh = false): Promise<ITurboFileDirectoryListing> {
		const nativeEntries = await tryReadTurboFileWindowsDirectory(app?.getAppPath(), path, true);
		if (nativeEntries) {
			return { path, entries: nativeEntries.sort(compareFileEntries) };
		}
		const dirents = await fsp.readdir(path, { withFileTypes: true });
		const visibleNames = await getWindowsExplorerVisibleLocalNames(path);
		const entries = dirents
			.filter(dirent => !visibleNames || visibleNames.has(dirent.name))
			.map(dirent => {
				const type: TurboFileFileType = dirent.isDirectory() ? 'directory' : dirent.isFile() ? 'file' : dirent.isSymbolicLink() ? 'symlink' : 'unknown';
				return {
					name: dirent.name,
					path: join(path, dirent.name),
					type,
					size: 0,
					modified: 0
				};
			});

		return {
			path,
			entries: entries.sort(compareFileEntries)
		};
	}

	// Resolve only the link being opened. Listings and file operations must keep the link identity.
	async isDirectoryLinkTarget(endpoint: ITurboFileTransferEndpoint): Promise<boolean> {
		if (endpoint.kind === 'local') {
			return (await fsp.stat(endpoint.path)).isDirectory();
		}
		return this.withDirectorySftp(endpoint, async sftp => (await this.remoteStat(sftp, endpoint.path)).isDirectory());
	}

	async statLocalEntries(directoryPath: string, names: readonly string[]): Promise<ITurboFileEntryStat[]> {
		const uniqueNames = Array.from(new Set(names.filter(name => !!name)));
		const stats = await mapLimit(uniqueNames, LOCAL_DIRECTORY_STAT_CONCURRENCY, async name => {
			try {
				const stat = await fsp.lstat(join(directoryPath, name));
				return {
					name,
					size: stat.size,
					modified: stat.mtimeMs
				};
			} catch {
				return undefined;
			}
		});
		return stats.filter((stat): stat is ITurboFileEntryStat => !!stat);
	}

	async normalizeLocalWindowsPaths(paths: readonly string[]): Promise<string[]> {
		return normalizeWindowsTransferPaths(paths, resolveLocalWindowsRealPath);
	}

	async prepareTransferPair(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint): Promise<void> {
		const sourceConnection = source.kind === 'ssh' ? source.connection : undefined;
		const targetConnection = target.kind === 'ssh' ? target.connection : undefined;
		const [sourceSession, targetSession] = await Promise.all([
			sourceConnection ? this.ensureWarmDirectorySftpSession(sourceConnection) : Promise.resolve(undefined),
			targetConnection ? this.ensureWarmDirectorySftpSession(targetConnection) : Promise.resolve(undefined),
			sourceConnection ? this.ensureWarmTaskSftpSession(sourceConnection) : Promise.resolve(undefined),
			targetConnection ? this.ensureWarmTaskSftpSession(targetConnection) : Promise.resolve(undefined)
		]);
		if (!sourceSession || !targetSession || !sourceConnection || !targetConnection || isSameSshConnection(sourceConnection, targetConnection)) {
			return;
		}

		const protocols = getPreparedDirectRouteProtocols(source, target);
		if (!protocols.length) {
			return;
		}
		// Establish the physical SSH transports while the user is browsing. Start the route proof at
		// the same time: waiting for both control masters first unnecessarily extends the cold window
		// in which an immediate transfer has to wait for a decision. A proof reuses any master that
		// becomes ready in time and otherwise keeps its existing credential-compatible fallback.
		const prepareControlConnections = () => Promise.all([
			this.prepareDirectSshControlConnection(sourceSession, targetConnection),
			this.prepareDirectSshControlConnection(targetSession, sourceConnection)
		]);
		const preparedControlPathsPromise = prepareControlConnections();
		const sourceKey = getDirectScpProbeConnectionKey(sourceConnection);
		const targetKey = getDirectScpProbeConnectionKey(targetConnection);
		const primaryProtocol = protocols[0];
		for (let attempt = 0; attempt < DIRECT_SCP_PROBE_PREPARE_ATTEMPTS; attempt++) {
			if (!this.preparedDirectRouteCache.needsRefresh(
				sourceKey,
				targetKey,
				primaryProtocol,
				DIRECT_ROUTE_BACKGROUND_REFRESH_MS
			)) {
				break;
			}
			// Mark the pair ready as soon as the protocol used by the common foreground plan is proven.
			// The remaining protocols are capability fallbacks and must not serially delay the hot state.
			await this.getOrStartDirectScpProbePair(source, target, primaryProtocol, true);
			if (attempt + 1 < DIRECT_SCP_PROBE_PREPARE_ATTEMPTS) {
				await delay(DIRECT_SCP_PROBE_PREPARE_RETRY_MS);
			}
		}

		const secondaryProtocols = protocols.slice(1).filter(protocol => this.preparedDirectRouteCache.needsRefresh(
			sourceKey,
			targetKey,
			protocol,
			DIRECT_ROUTE_BACKGROUND_REFRESH_MS
		));
		if (secondaryProtocols.length) {
			void Promise.all(secondaryProtocols.map(protocol => this.getOrStartDirectScpProbePair(source, target, protocol, true)));
		}

		if (!this.getCachedDirectScpProbeRoute(sourceConnection, targetConnection, primaryProtocol)
			&& !this.getCachedDirectScpProbeUnavailable(sourceConnection, targetConnection, primaryProtocol)) {
			throw new Error(`Direct route preparation is still pending for ${primaryProtocol}.`);
		}
		const preparedControlPaths = await preparedControlPathsPromise;
		if (preparedControlPaths.some(controlPath => controlPath === undefined)) {
			// Retry only transiently missing directions after protocol proof has released its channels.
			// `false` denotes a deterministic non-OpenSSH client and is intentionally not retried.
			const retryKey = `${this.getDirectSshControlConnectionKey(sourceSession, targetConnection)}@${sourceSession.generation}<=>${this.getDirectSshControlConnectionKey(targetSession, sourceConnection)}@${targetSession.generation}`;
			if (!this.directSshControlRetryPending.has(retryKey)) {
				let retry!: Promise<void>;
				retry = (async () => {
					let controlPaths = preparedControlPaths;
					for (let attempt = 1; attempt < DIRECT_SCP_PROBE_PREPARE_ATTEMPTS && controlPaths.some(controlPath => controlPath === undefined); attempt++) {
						await delay(DIRECT_SCP_PROBE_PREPARE_RETRY_MS);
						controlPaths = await prepareControlConnections();
					}
				})().catch(() => undefined).finally(() => {
					if (this.directSshControlRetryPending.get(retryKey) === retry) {
						this.directSshControlRetryPending.delete(retryKey);
					}
				});
				this.directSshControlRetryPending.set(retryKey, retry);
			}
		}
	}

	async transferFile(request: ITurboFileTransferRequest): Promise<ITurboFileTransferResult> {
		const strategy = getTransferStrategy(request.source, request.target);
		const startedAt = Date.now();
		if (request.progressId) {
			this.transferCancellationRequests.delete(request.progressId);
		}
		try {
			let result = await this.transferFileCore(request);
			if (!result.ok) {
				const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
				result = { ...result, strategy: progress?.strategy ?? result.strategy, bytes: Math.max(result.bytes, progress?.lastBytes ?? 0) };
			}
			this.recordTransferSchedulingResult(request.source, request.target, result);
			if (result.ok && request.progressId && !this.transferProgressSnapshots.get(request.progressId)?.complete) {
				this.fireTransferProgress(request, result.bytes, result.bytes, 'complete', 'Transfer completed.', true, { strategy: result.strategy });
			}
			if (!result.ok) {
				this.fireTransferProgress(request, result.bytes, Math.max(result.bytes, request.expectedBytes ?? 0), 'transfer', result.message, true, {
					strategy: result.strategy,
					state: result.canceled ? 'canceled' : 'failed'
				});
			}
			return result;
		} catch (error) {
			this.recordTransferSchedulingFailure(request.source, request.target, error);
			const canceled = !(error instanceof TurboFileRemoteCancellationError) && (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId));
			const message = canceled ? TRANSFER_CANCELED_MESSAGE : formatTransferError(error);
			const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
			const actualStrategy = progress?.strategy ?? strategy;
			const bytes = progress?.lastBytes ?? 0;
			this.fireTransferProgress(request, bytes, Math.max(bytes, request.expectedBytes ?? 0), 'transfer', message, true, {
				strategy: actualStrategy,
				state: canceled ? 'canceled' : 'failed'
			});
			if (request.progressId) {
				this.transferCancellationRequests.delete(request.progressId);
				this.transferCancelHandlers.delete(request.progressId);
			}
			this.scheduleTransferProgressCleanup(request.progressId);
			const result: ITurboFileTransferResult = {
				ok: false,
				strategy: actualStrategy,
				bytes,
				message,
				canceled,
				durationMs: Date.now() - startedAt
			};
			return result;
		} finally {
			if (request.progressId) {
				this.progressScans.finish(request.progressId);
			}
		}
	}

	private async transferFileCore(request: ITurboFileTransferRequest, preserveDirectErrors = false, preparedDirectRoute?: IPreparedDirectRoute, sizeGroupId = request.progressId): Promise<ITurboFileTransferResult> {
		const strategy = getTransferStrategy(request.source, request.target);
		const startedAt = Date.now();
		try {
			this.throwIfTransferCanceled(request.progressId);
			if (request.source.kind === 'local' && request.target.kind === 'local') {
				const expectedBytes = Math.max(0, request.expectedBytes ?? 0);
				this.fireTransferProgress(request, 0, expectedBytes, 'prepare', 'Preparing local copy.', true, { strategy: 'local-copy' });
				const needsSourceStat = !request.sourceType || (request.sourceType === 'file' && expectedBytes <= 0);
				const sourceStat = needsSourceStat ? await fsp.stat(request.source.path) : undefined;
				const sourceType = request.sourceType ?? (sourceStat?.isDirectory() ? 'directory' : 'file');
				const totalBytes = sourceType === 'directory' ? 0 : Math.max(expectedBytes, sourceStat?.size ?? 0);
				this.fireTransferProgress(request, 0, totalBytes, 'transfer', 'Copying locally.', true, { strategy: 'local-copy' });
				let transferredBytes = 0;
				const onDelta = (delta: number): void => {
					this.throwIfTransferCanceled(request.progressId);
					transferredBytes += delta;
					const progressBytes = totalBytes > 0 ? Math.min(transferredBytes, totalBytes) : transferredBytes;
					this.fireTransferProgress(request, progressBytes, totalBytes, 'transfer', 'Copying locally.', false, { strategy: 'local-copy' });
				};
				await this.copyLocalPath(request.source.path, request.target.path, onDelta, request.progressId);
				this.throwIfTransferCanceled(request.progressId);
				const bytes = Math.max(totalBytes, transferredBytes);
				this.fireTransferProgress(request, bytes, totalBytes, 'complete', 'Local copy completed.', true, { strategy: 'local-copy' });
				return this.createTransferResult(true, strategy, bytes, 'Local copy completed.', startedAt, request.progressId);
			}

			if (request.source.kind === 'local' && request.target.kind === 'ssh') {
				this.throwIfTransferCanceled(request.progressId);
				const stat = await fsp.stat(request.source.path);
				const plan = resolveTransferPlan({ source: request.source, target: request.target, sourceType: stat.isDirectory() ? 'directory' : 'file', itemCount: 1, strategyHint: request.strategyHint, attemptProtocol: request.attemptProtocol });
				let bytes = stat.isDirectory() ? Math.max(0, request.expectedBytes ?? 0) : stat.size;
				if (stat.isDirectory()) {
					if (plan.attempts.some(attempt => attempt.protocol === 'tar')) {
						const tarResult = await this.tryLocalToSshTarTransfer(request, bytes, startedAt);
						if (tarResult?.ok) {
							this.clearRemoteDirectoryListingCache(request.target);
							return tarResult;
						}
					}
					const commandOrder = getLocalCommandProtocolsFromPlan(plan.attempts);
					if (commandOrder.length) {
						const commandResult = await this.tryLocalToSshCommandTransfer(request, bytes, startedAt, commandOrder, false);
						if (commandResult?.ok) {
							this.clearRemoteDirectoryListingCache(request.target);
							return commandResult;
						}
					}
				} else {
					const commandResult = await this.tryLocalToSshCommandTransfer(request, bytes, startedAt, getLocalCommandProtocolsFromPlan(plan.attempts));
					if (commandResult?.ok) {
						this.clearRemoteDirectoryListingCache(request.target);
						return commandResult;
					}
				}
				if (!plan.attempts.some(attempt => attempt.protocol === 'sftp')) {
					throw new Error('Planned local upload transports are unavailable.');
				}
				const sftpIsFallback = plan.attempts[0]?.protocol !== 'sftp' && this.transferProgressSnapshots.get(request.progressId ?? '')?.strategy !== 'sftp-upload';
				this.fireTransferProgress(request, 0, bytes, 'prepare', sftpIsFallback ? 'Falling back to SFTP upload.' : 'Preparing SFTP upload.', true, {
					strategy: 'sftp-upload',
					...(sftpIsFallback ? { state: 'fallback' as const } : {})
				});
				let transferredBytes = 0;
				const onDelta = (delta: number): void => {
					this.throwIfTransferCanceled(request.progressId);
					transferredBytes += delta;
					this.fireTransferProgress(request, transferredBytes, bytes, 'transfer', 'Uploading over SFTP.', false, { strategy: 'sftp-upload' });
				};
				const onTotal = (totalBytes: number): void => {
					bytes = Math.max(bytes, totalBytes);
					this.fireTransferProgress(request, Math.min(transferredBytes, bytes), bytes, 'transfer', 'Uploading over SFTP.', true, { strategy: 'sftp-upload' });
				};
				if (stat.isDirectory()) {
					this.fireTransferProgress(request, 0, bytes, 'transfer', 'Scanning and uploading directory over SFTP.', true, { strategy: 'sftp-upload' });
					await this.uploadDirectoryConcurrent(request.target, request.source.path, request.target.path, onTotal, onDelta, request.progressId, sizeGroupId);
				} else {
					await this.withSftp(request.target, async sftp => {
						this.throwIfTransferCanceled(request.progressId);
						await this.ensureRemoteDirectory(sftp, getRemoteParentPath(request.target.path));
						await this.fastPutWithFallback(sftp, request.source.path, request.target.path, bytes, onDelta, request.progressId);
					}, request.progressId);
				}
				this.throwIfTransferCanceled(request.progressId);
				// Each SFTP temporary file is already size-verified before it replaces its destination.
				this.fireTransferProgress(request, bytes, bytes, 'complete', 'SFTP upload completed.', true, { strategy: 'sftp-upload' });
				this.clearRemoteDirectoryListingCache(request.target);
				return this.createTransferResult(true, 'sftp-upload', bytes, 'SFTP upload completed.', startedAt, request.progressId);
			}

			if (request.source.kind === 'ssh' && request.target.kind === 'local') {
				this.throwIfTransferCanceled(request.progressId);
				await ensureLocalParentDirectory(request.target.path);
				let bytes = 0;
				const sourceType = request.sourceType ?? await this.withSftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
				const plan = resolveTransferPlan({ source: request.source, target: request.target, sourceType, itemCount: 1, strategyHint: request.strategyHint, attemptProtocol: request.attemptProtocol });
				bytes = sourceType === 'directory'
					? Math.max(0, request.expectedBytes ?? 0)
					: Math.max(0, request.expectedBytes ?? 0);
				if (sourceType === 'directory') {
					if (plan.attempts.some(attempt => attempt.protocol === 'tar')) {
						const tarResult = await this.trySshToLocalTarTransfer(request, bytes, startedAt);
						if (tarResult?.ok) {
							return tarResult;
						}
					}
					const commandOrder = getLocalCommandProtocolsFromPlan(plan.attempts);
					if (commandOrder.length) {
						const commandResult = await this.trySshToLocalCommandTransfer(request, bytes, startedAt, commandOrder);
						if (commandResult?.ok) {
							return commandResult;
						}
					}
				} else {
					if (bytes <= 0) {
						bytes = await this.withSftp(request.source, async sftp => (await this.remoteStat(sftp, request.source.path)).size, request.progressId).catch(() => bytes);
					}
					const commandResult = await this.trySshToLocalCommandTransfer(request, bytes, startedAt, getLocalCommandProtocolsFromPlan(plan.attempts));
					if (commandResult?.ok) {
						return commandResult;
					}
				}
				if (!plan.attempts.some(attempt => attempt.protocol === 'sftp')) {
					throw new Error('Planned local download transports are unavailable.');
				}
				const sftpIsFallback = plan.attempts[0]?.protocol !== 'sftp' && this.transferProgressSnapshots.get(request.progressId ?? '')?.strategy !== 'sftp-download';
				this.fireTransferProgress(request, 0, bytes, 'prepare', sftpIsFallback ? 'Falling back to SFTP download.' : 'Preparing SFTP download.', true, {
					strategy: 'sftp-download',
					...(sftpIsFallback ? { state: 'fallback' as const } : {})
				});
				let transferredBytes = 0;
				const onDelta = (delta: number): void => {
					this.throwIfTransferCanceled(request.progressId);
					transferredBytes += delta;
					this.fireTransferProgress(request, transferredBytes, bytes, 'transfer', 'Downloading over SFTP.', false, { strategy: 'sftp-download' });
				};
				const onTotal = (totalBytes: number): void => {
					bytes = Math.max(bytes, totalBytes);
					this.fireTransferProgress(request, Math.min(transferredBytes, bytes), bytes, 'transfer', 'Downloading over SFTP.', true, { strategy: 'sftp-download' });
				};
				if (sourceType === 'directory') {
					this.fireTransferProgress(request, 0, bytes, 'transfer', 'Scanning and downloading directory over SFTP.', true, { strategy: 'sftp-download' });
					await this.downloadDirectoryConcurrent(request.source, request.source.path, request.target.path, onTotal, onDelta, request.progressId, sizeGroupId);
				} else {
					await this.withSftp(request.source, async sftp => {
						this.throwIfTransferCanceled(request.progressId);
						if (bytes <= 0) {
							bytes = (await this.remoteStat(sftp, request.source.path)).size;
						}
						await this.fastGetWithFallback(sftp, request.source.path, request.target.path, bytes, onDelta, request.progressId);
					}, request.progressId);
				}
				this.throwIfTransferCanceled(request.progressId);
				this.fireTransferProgress(request, bytes, bytes, 'complete', 'SFTP download completed.', true, { strategy: 'sftp-download' });
				return this.createTransferResult(true, 'sftp-download', bytes, 'SFTP download completed.', startedAt, request.progressId);
			}

			if (request.source.kind === 'ssh' && request.target.kind === 'ssh') {
				return await this.transferBetweenSshDevices(request, startedAt, preserveDirectErrors, preparedDirectRoute);
			}

			throw new Error('Unsupported transfer endpoint combination.');
		} catch (error) {
			if (preserveDirectErrors && (error instanceof TurboFileDirectUnavailableError || error instanceof TurboFileDirectDataError)) {
				throw error;
			}
			if (error instanceof TurboFileRemoteCancellationError) {
				throw error;
			}
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				return {
					ok: false,
					strategy,
					bytes: 0,
					message: TRANSFER_CANCELED_MESSAGE,
					canceled: true,
					durationMs: Date.now() - startedAt
				};
			}
			return {
				ok: false,
				strategy,
				bytes: 0,
				message: formatTransferError(error),
				durationMs: Date.now() - startedAt
			};
		} finally {
			if (request.progressId) {
				this.transferCancellationRequests.delete(request.progressId);
				this.transferCancelHandlers.delete(request.progressId);
			}
			this.scheduleTransferProgressCleanup(request.progressId);
		}
	}

	private async transferBetweenSshDevices(request: ITurboFileTransferRequest, startedAt: number, preserveDirectErrors = false, preparedDirectRoute?: IPreparedDirectRoute): Promise<ITurboFileTransferResult> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh') {
			throw new Error('SSH-to-SSH transfer requires SSH endpoints.');
		}

		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		let effectiveRequest: ITurboFileTransferRequest = { ...request, sourceType };

		if (request.strategyHint !== 'relay') {
			const sameRemoteResult = await this.trySameRemoteCopy(effectiveRequest, startedAt);
			this.throwIfTransferCanceled(request.progressId);
			if (sameRemoteResult?.ok) {
				this.fireTransferProgress(request, sameRemoteResult.bytes, sameRemoteResult.bytes, 'complete', 'Remote copy completed.', true, { strategy: sameRemoteResult.strategy });
				this.clearRemoteDirectoryListingCache(request.target);
				return sameRemoteResult;
			}
		}

		let plan = resolveTransferPlan({
			source: effectiveRequest.source,
			target: effectiveRequest.target,
			sourceType,
			itemCount: 1,
			strategyHint: effectiveRequest.strategyHint,
			attemptProtocol: effectiveRequest.attemptProtocol
		});
		const preparedDirectRoutes = new Map<ITurboFileTransferAttempt, IPreparedDirectRoute>();
		if (request.strategyHint !== 'relay' && plan.attempts.some(attempt => attempt.route === 'direct')) {
			const selected = await this.resolveOrPrepareDirectAttempts(effectiveRequest.source, effectiveRequest.target, plan.attempts, preparedDirectRoute, request.progressId);
			this.throwIfTransferCanceled(request.progressId);
			if (!selected.length) {
				effectiveRequest = { ...effectiveRequest, strategyHint: 'relay' };
				plan = resolveTransferPlan({
					source: effectiveRequest.source,
					target: effectiveRequest.target,
					sourceType,
					itemCount: 1,
					strategyHint: effectiveRequest.strategyHint,
					attemptProtocol: effectiveRequest.attemptProtocol
				});
			} else {
				for (const prepared of selected) {
					preparedDirectRoutes.set(prepared.attempt, prepared.preparedRoute);
				}
				plan = {
					attempts: [...selected.map(prepared => prepared.attempt), ...plan.attempts.filter(attempt => attempt.route === 'relay')]
				};
			}
		}
		const failedStrategy = transferAttemptToStrategy(plan.attempts[0]);
		const failures: string[] = [];

		for (const [index, attempt] of plan.attempts.entries()) {
			const selectedPreparedRoute = preparedDirectRoutes.get(attempt);
			try {
				this.fireTransferProgress(request, 0, attempt.protocol === 'rsync' ? 0 : Math.max(0, request.expectedBytes ?? 0), attempt.route === 'relay' ? 'relay-upload' : 'transfer', `Starting ${attempt.protocol} ${attempt.route} transfer.`, true, {
					strategy: transferAttemptToStrategy(attempt),
					route: attempt.route === 'relay' ? 'relay' : selectedPreparedRoute?.route
				});
				const directResult = await this.trySshToSshTransferAttempt(attempt, effectiveRequest, startedAt, attempt.route === 'direct' ? selectedPreparedRoute?.route : undefined);
				this.throwIfTransferCanceled(request.progressId);
				if (directResult?.ok) {
					// Progress and completion both use logical file bytes, including cached relays.
					const progressBytes = Math.max(directResult.bytes, this.transferProgressSnapshots.get(request.progressId ?? '')?.lastBytes ?? 0);
					this.fireTransferProgress(request, progressBytes, progressBytes, 'complete', `${formatTransferStrategyName(directResult.strategy)} completed.`, true, { strategy: directResult.strategy });
					this.clearRemoteDirectoryListingCache(request.target);
					return directResult;
				}
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				const classifiedFailure = classifyTurboFileTransferFailure(error);
				if (attempt.route === 'direct' && selectedPreparedRoute && shouldInvalidatePreparedDirectRoute(error)) {
					this.forgetDirectScpProbeRoute(effectiveRequest.source, effectiveRequest.target, selectedPreparedRoute.probeProtocol, selectedPreparedRoute.route, selectedPreparedRoute.generation);
				}
				if (preserveDirectErrors && attempt.route === 'direct' && (error instanceof TurboFileDirectUnavailableError || error instanceof TurboFileDirectDataError)) {
					throw error;
				}
				const nextAttempt = shouldContinueTurboFileTransferPlan(classifiedFailure) ? plan.attempts[index + 1] : undefined;
				const directFallback = attempt.route === 'direct' && nextAttempt?.route === 'relay' ? getDirectFallbackProgress(error) : undefined;
				const failure = `${attempt.protocol} ${attempt.route}: ${formatTransferError(error)}`;
				failures.push(failure);
				if (nextAttempt) {
					const nextPreparedRoute = preparedDirectRoutes.get(nextAttempt);
					this.fireTransferProgress(request, 0, 0, nextAttempt.route === 'relay' ? 'relay-upload' : 'transfer', `${failure}; ${directFallback ? directFallback.detail : `falling back to ${nextAttempt.protocol} ${nextAttempt.route}.`}`, true, {
						strategy: transferAttemptToStrategy(nextAttempt),
						state: 'fallback',
						route: nextAttempt.route === 'relay' ? 'relay' : nextPreparedRoute?.route,
						...(directFallback ? { directFallbackReason: directFallback.directFallbackReason } : {})
					});
				}
				if (!shouldContinueTurboFileTransferPlan(classifiedFailure)) {
					break;
				}
			}
		}

		return {
			ok: false,
			strategy: failedStrategy,
			bytes: 0,
			message: `Transfer unavailable${failures.length ? `: ${failures.join('; ')}` : '.'}`,
			durationMs: Date.now() - startedAt
		};
	}

	private async trySshToSshTransferAttempt(attempt: ITurboFileTransferAttempt, request: ITurboFileTransferRequest, startedAt: number, preverifiedDirectRoute?: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult | undefined> {
		if (attempt.route === 'direct') {
			return this.trySshToSshDirectTransfer(attempt.protocol, request, startedAt, preverifiedDirectRoute);
		}
		if (attempt.route === 'relay') {
			return this.trySshToSshRelayTransfer(attempt.protocol, request, startedAt);
		}
		return undefined;
	}

	private async trySshToSshDirectTransfer(protocol: TurboFileTransferAttemptProtocol, request: ITurboFileTransferRequest, startedAt: number, preverifiedDirectRoute?: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult | undefined> {
		switch (protocol) {
			case 'rsync':
				return this.tryDirectRsyncTransfer(request, startedAt, true, preverifiedDirectRoute);
			case 'tar':
				return this.tryDirectTarTransfer(request, startedAt, true, preverifiedDirectRoute);
			case 'sftp':
				return this.tryDirectSftpTransfer(request, startedAt, true, preverifiedDirectRoute);
			case 'scp':
			default:
				return this.tryDirectScpTransfer(request, startedAt, true, preverifiedDirectRoute);
		}
	}

	private async trySshToSshRelayTransfer(protocol: TurboFileTransferAttemptProtocol, request: ITurboFileTransferRequest, startedAt: number): Promise<ITurboFileTransferResult | undefined> {
		switch (protocol) {
			case 'rsync':
				return this.tryTunneledRsyncRelayTransfer(request, startedAt, true);
			case 'tar':
				return this.tryTarRelayTransfer(request, startedAt, true);
			case 'sftp':
				return await this.tryStreamRelayTransfer(request, startedAt, true) ?? await this.runSftpRelayTransfer(request, startedAt, true);
			case 'scp':
			default:
				return this.tryScpRelayTransfer(request, startedAt, true);
		}
	}

	async tryLocalToSshReverseParallelRsyncUpload(request: ITurboFileTransferRequest, bytes: number, startedAt: number): Promise<ITurboFileTransferResult | undefined> {
		if (platform() !== 'win32' || request.source.kind !== 'local' || request.target.kind !== 'ssh' || !request.target.connection) {
			return undefined;
		}
		if (request.target.supportsRsync !== true || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}

		try {
			const sourceStat = await fsp.stat(request.source.path);
			if (!sourceStat.isDirectory()) {
				return undefined;
			}

			const sourceConnection = await this.resolveLocalWindowsRsyncSourceConnection();
			if (!sourceConnection) {
				return undefined;
			}

			const remoteTargetDirectory = trimTrailingRemoteSlash(request.target.path);
			if (!remoteTargetDirectory || remoteTargetDirectory === '/') {
				return undefined;
			}

			const items = await this.createLocalWindowsReverseRsyncItems(request.source.path, remoteTargetDirectory);
			if (items.length < 2) {
				return undefined;
			}

			this.fireTransferProgress(request, 0, 0, 'transfer', 'Starting parallel rsync target pull.', true, {
				strategy: 'rsync-direct-parallel',
				route: 'target-pull',
				completedItems: 0,
				totalItems: items.length,
				currentName: items[0].name
			});

			const targetConfigResult = await this.createConnectConfig(request.target.connection);
			if (!targetConfigResult.ok) {
				return undefined;
			}

			const client = await this.connect(targetConfigResult.config);
			const unregisterCancel = this.registerTransferCancelHandler(request.progressId, () => abortSshClientAndWait(client));
			let lastActivityAt = Date.now();
			try {
				const progress = this.createParallelRsyncProgressReporter(request, 0, 'rsync-direct', 'Parallel rsync target pull in progress.', {
					strategy: 'rsync-direct-parallel',
					route: 'target-pull',
					completedItems: 0,
					totalItems: items.length
				}, () => {
					lastActivityAt = Date.now();
				});
				const handleProgressOutput = (chunk: string): void => {
					progress.handleOutput(chunk);
					lastActivityAt = progress.getActivityTime() ?? lastActivityAt;
				};

				const sshBinary = await this.resolveRemoteRsyncSshBinary(client, request.target.connection);
				const sshTransport = buildOptimizedRsyncSshCommand(sourceConnection.port || 22, !!sourceConnection.password, sshBinary);
				const command = buildLocalWindowsReverseParallelRsyncCommand(sourceConnection, sshTransport);
				const input = buildLocalWindowsReverseParallelRsyncInput(items, [remoteTargetDirectory]);
				this.throwIfTransferCanceled(request.progressId);
				await this.execRemote(client, command, {
					input,
					onStdout: handleProgressOutput,
					onStderr: handleProgressOutput,
					inactivityTimeoutMs: DIRECT_RSYNC_STALL_TIMEOUT_MS,
					inactivityMessage: `Parallel rsync target pull produced no transfer progress for ${DIRECT_RSYNC_STALL_TIMEOUT_MS} ms.`,
					getActivityTime: () => progress.getActivityTime() ?? lastActivityAt,
					progressId: request.progressId
				});
				this.throwIfTransferCanceled(request.progressId);

				const resultBytes = progress.getLastBytes() || bytes;
				this.fireTransferProgress(request, resultBytes, 0, 'complete', 'Parallel rsync target pull completed.', true, {
					strategy: 'rsync-direct-parallel',
					route: 'target-pull',
					completedItems: items.length,
					totalItems: items.length
				});
				return this.createTransferResult(true, 'rsync-direct-parallel', resultBytes, 'Parallel rsync target pull completed.', startedAt, request.progressId);
			} finally {
				unregisterCancel();
				client.end();
			}
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			return undefined;
		}
	}

	private async createLocalWindowsReverseRsyncItems(localDirectory: string, remoteTargetDirectory: string): Promise<ILocalWindowsReverseRsyncItem[]> {
		const rootSourcePath = trimTrailingRemoteSlash(toRsyncLocalPath(localDirectory));
		const rootEntries = await this.readLocalRsyncSplitEntries(localDirectory);
		if (!rootEntries.length) {
			return [];
		}

		if (rootEntries.length === 1 && rootEntries[0].directory) {
			const childLocalDirectory = join(localDirectory, rootEntries[0].name);
			const childEntries = await this.readLocalRsyncSplitEntries(childLocalDirectory).catch(() => []);
			if (childEntries.length >= LOCAL_WINDOWS_REVERSE_RSYNC_MIN_SPLIT_ENTRIES) {
				return childEntries.map(entry => {
					const relativePath = `${rootEntries[0].name}/${entry.name}`;
					return {
						name: relativePath,
						directory: entry.directory,
						sourcePath: joinRemotePath(rootSourcePath, relativePath),
						targetPath: joinRemotePath(remoteTargetDirectory, relativePath)
					};
				});
			}
		}

		if (rootEntries.length < LOCAL_WINDOWS_REVERSE_RSYNC_MIN_SPLIT_ENTRIES) {
			return [{
				name: getTransferName(localDirectory),
				directory: true,
				sourcePath: rootSourcePath,
				targetPath: remoteTargetDirectory
			}];
		}

		return rootEntries.map(entry => ({
			name: entry.name,
			directory: entry.directory,
			sourcePath: joinRemotePath(rootSourcePath, entry.name),
			targetPath: joinRemotePath(remoteTargetDirectory, entry.name)
		}));
	}

	private async readLocalRsyncSplitEntries(localDirectory: string): Promise<Array<{ readonly name: string; readonly directory: boolean }>> {
		const entries = await fsp.readdir(localDirectory, { withFileTypes: true });
		if (entries.some(entry => !entry.isDirectory() && !entry.isFile() && !entry.isSymbolicLink())) {
			// Keep special/unknown entries on the unsplit rsync path. A split manifest must never
			// silently omit an entry that rsync itself could have preserved.
			return [];
		}
		return entries
			.map(entry => ({ name: entry.name, directory: entry.isDirectory() }))
			.sort((a, b) => FILE_ENTRY_NAME_COLLATOR.compare(a.name, b.name));
	}

	async tryLocalToSshReverseParallelRsyncBatchUpload(request: ITurboFileBatchTransferRequest, batchItems: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', bytes: number, startedAt: number): Promise<ITurboFileBatchTransferResult | undefined> {
		if (platform() !== 'win32' || request.source.kind !== 'local' || request.targetDirectory.kind !== 'ssh' || !request.targetDirectory.connection) {
			return undefined;
		}
		if (request.targetDirectory.supportsRsync !== true || looksLikeWindowsPath(request.targetDirectory.path)) {
			return undefined;
		}
		if (request.targetDirectory.preferredProtocol !== 'rsync') {
			return undefined;
		}
		if (!canBatchRsyncPreserveTargetNames(batchItems)) {
			return undefined;
		}

		try {
			const sourceConnection = await this.resolveLocalWindowsRsyncSourceConnection();
			if (!sourceConnection) {
				return undefined;
			}

			const remoteTargetDirectory = trimTrailingRemoteSlash(request.targetDirectory.path);
			if (!remoteTargetDirectory || remoteTargetDirectory === '/') {
				return undefined;
			}

			const cleanupTargets = new Set<string>();
			const rsyncItems: ILocalWindowsReverseRsyncItem[] = [];
			const itemTypes = await mapLimit(batchItems, LOCAL_DIRECTORY_STAT_CONCURRENCY, async item => {
				if (item.sourceType === 'file' || item.sourceType === 'directory') {
					return item.sourceType;
				}
				const stat = await fsp.stat(item.sourcePath).catch(() => undefined);
				return stat?.isDirectory() ? 'directory' : stat?.isFile() ? 'file' : undefined;
			});
			if (itemTypes.some(type => !type)) {
				return undefined;
			}
			let hasDirectory = false;
			for (const [index, item] of batchItems.entries()) {
				const sourceType = itemTypes[index];
				const targetPath = joinRemotePath(remoteTargetDirectory, item.targetName);
				cleanupTargets.add(targetPath);
				if (sourceType === 'directory') {
					hasDirectory = true;
					const splitItems = await this.createLocalWindowsReverseRsyncItems(item.sourcePath, targetPath);
					if (splitItems.length) {
						rsyncItems.push(...splitItems);
					} else {
						rsyncItems.push({
							name: item.displayName ?? item.targetName,
							directory: true,
							sourcePath: trimTrailingRemoteSlash(toRsyncLocalPath(item.sourcePath)),
							targetPath
						});
					}
				} else if (sourceType === 'file') {
					rsyncItems.push({
						name: item.displayName ?? item.targetName,
						directory: false,
						sourcePath: trimTrailingRemoteSlash(toRsyncLocalPath(item.sourcePath)),
						targetPath
					});
				}
			}
			if (!rsyncItems.length || (!hasDirectory && batchItems.length <= 1)) {
				return undefined;
			}

			this.fireTransferProgress(request, 0, 0, 'transfer', 'Starting parallel rsync target pull.', true, {
				strategy: 'rsync-direct-parallel',
				route: 'target-pull',
				completedItems: 0,
				totalItems: batchItems.length,
				currentName: batchItems[0].displayName ?? batchItems[0].targetName
			});

			const targetConfigResult = await this.createConnectConfig(request.targetDirectory.connection);
			if (!targetConfigResult.ok) {
				return undefined;
			}

			const client = await this.connect(targetConfigResult.config);
			const unregisterCancel = this.registerTransferCancelHandler(request.progressId, () => abortSshClientAndWait(client));
			let lastActivityAt = Date.now();
			try {
				const progress = this.createParallelRsyncProgressReporter(request, 0, 'rsync-direct', 'Parallel rsync target pull in progress.', {
					strategy: 'rsync-direct-parallel',
					route: 'target-pull',
					completedItems: 0,
					totalItems: batchItems.length
				}, () => {
					lastActivityAt = Date.now();
				});
				const handleProgressOutput = (chunk: string): void => {
					progress.handleOutput(chunk);
					lastActivityAt = progress.getActivityTime() ?? lastActivityAt;
				};

				const sshBinary = await this.resolveRemoteRsyncSshBinary(client, request.targetDirectory.connection);
				const sshTransport = buildOptimizedRsyncSshCommand(sourceConnection.port || 22, !!sourceConnection.password, sshBinary);
				const command = buildLocalWindowsReverseParallelRsyncCommand(sourceConnection, sshTransport);
				const input = buildLocalWindowsReverseParallelRsyncInput(rsyncItems, [...cleanupTargets]);
				this.throwIfTransferCanceled(request.progressId);
				await this.execRemote(client, command, {
					input,
					onStdout: handleProgressOutput,
					onStderr: handleProgressOutput,
					inactivityTimeoutMs: DIRECT_RSYNC_STALL_TIMEOUT_MS,
					inactivityMessage: `Parallel rsync target pull produced no transfer progress for ${DIRECT_RSYNC_STALL_TIMEOUT_MS} ms.`,
					getActivityTime: () => progress.getActivityTime() ?? lastActivityAt,
					progressId: request.progressId
				});
				this.throwIfTransferCanceled(request.progressId);

				const cleanupFailures = operation === 'move' ? await this.deleteBatchSources(request.source, batchItems, request.progressId) : [];
				const resultBytes = progress.getLastBytes() || bytes;
				this.fireTransferProgress(request, resultBytes, 0, 'complete', 'Parallel rsync target pull completed.', true, {
					strategy: 'rsync-direct-parallel',
					route: 'target-pull',
					completedItems: batchItems.length,
					totalItems: batchItems.length
				});
				this.clearRemoteDirectoryListingCache(request.targetDirectory);
				return this.createBatchTransferResult(cleanupFailures.length === 0, 'rsync-direct-parallel', resultBytes, cleanupFailures.length ? `Parallel rsync completed, but source cleanup failed for ${cleanupFailures.length} item(s).` : 'Parallel rsync completed.', batchItems.length, cleanupFailures.length, cleanupFailures, startedAt, request.progressId);
			} finally {
				unregisterCancel();
				client.end();
			}
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			return undefined;
		}
	}

	private async resolveLocalWindowsRsyncSourceConnection(): Promise<ITurboFileSshConnectionOptions | undefined> {
		this.localWindowsRsyncSourceConnectionPromise ??= this.doResolveLocalWindowsRsyncSourceConnection();
		return this.localWindowsRsyncSourceConnectionPromise;
	}

	private async doResolveLocalWindowsRsyncSourceConnection(): Promise<ITurboFileSshConnectionOptions | undefined> {
		const localAddresses = getLocalIpv4Addresses();
		if (!localAddresses.size) {
			return undefined;
		}

		for (const configPath of getLocalWindowsRsyncConfigPaths()) {
			try {
				const raw = JSON.parse(await fsp.readFile(configPath, 'utf8')) as unknown;
				const config = asRecord(raw);
				const servers = asRecord(config?.servers);
				if (!servers) {
					continue;
				}
				for (const [id, value] of Object.entries(servers)) {
					const server = asRecord(value);
					if (!server || readStringProperty(server, 'os_type') !== 'windows') {
						continue;
					}
					const host = readStringProperty(server, 'host') || id;
					if (!localAddresses.has(host)) {
						continue;
					}
					const username = readStringProperty(server, 'user');
					const password = readStringProperty(server, 'password');
					if (!username || !password) {
						continue;
					}
					return {
						host,
						port: readNumberProperty(server, 'port') || 22,
						username,
						password
					};
				}
			} catch {
				// Optional compatibility config; absence simply means this fast route is unavailable.
			}
		}

		return undefined;
	}

	private async tryLocalToSshCommandTransfer(request: ITurboFileTransferRequest, bytes: number, startedAt: number, protocolOrder: Array<'scp' | 'rsync'>, verifyUploadSize = true): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'local' || request.target.kind !== 'ssh' || !request.target.connection) {
			return undefined;
		}

		for (const protocol of protocolOrder) {
			this.throwIfTransferCanceled(request.progressId);
			try {
				if (protocol === 'rsync') {
					const initialTotalBytes = Math.max(0, bytes);
					this.fireTransferProgress(request, 0, initialTotalBytes, 'transfer', 'Uploading over local rsync.', true, { strategy: 'rsync-upload' });
					const progress = this.createRsyncProgressReporter(request, initialTotalBytes, 'transfer', 'Uploading over local rsync.', { strategy: 'rsync-upload' });
					await this.runLocalRsyncUpload(request, bytes, progress.handleOutput);
					const resultBytes = progress.getLastBytes() || bytes;
					await this.verifySshUploadSize(request.target, undefined, 'Local rsync upload', request.progressId);
					this.fireTransferProgress(request, resultBytes, 0, 'complete', 'Local rsync upload completed.', true, { strategy: 'rsync-upload' });
					return this.createTransferResult(true, 'rsync-upload', resultBytes, 'Local rsync upload completed.', startedAt, request.progressId);
				}
				this.fireTransferProgress(request, 0, bytes, 'transfer', 'Uploading over local SCP.', true, { strategy: 'scp-upload' });
				let observedBytes = 0;
				await this.runLocalScpUpload(request, bytes, transferredBytes => {
					observedBytes = Math.max(observedBytes, transferredBytes);
					this.fireTransferProgress(request, observedBytes, bytes, 'transfer', 'Uploading over local SCP.', false, { strategy: 'scp-upload' });
				});
				await this.verifySshUploadSize(request.target, verifyUploadSize ? bytes : undefined, 'Local SCP upload', request.progressId);
				const resultBytes = Math.max(bytes, observedBytes);
				this.fireTransferProgress(request, resultBytes, bytes, 'complete', 'Local SCP upload completed.', true, { strategy: 'scp-upload' });
				return this.createTransferResult(true, 'scp-upload', resultBytes, 'Local SCP upload completed.', startedAt, request.progressId);
			} catch (error) {
				if (this.isTransferCanceled(request.progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				this.clearTransferDataTiming(request.progressId);
			}
		}
		return undefined;
	}

	private async trySshToLocalCommandTransfer(request: ITurboFileTransferRequest, bytes: number, startedAt: number, protocolOrder: Array<'scp' | 'rsync'>): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'local' || !request.source.connection) {
			return undefined;
		}

		for (const protocol of protocolOrder) {
			this.throwIfTransferCanceled(request.progressId);
			try {
				if (protocol === 'rsync') {
					const initialTotalBytes = Math.max(0, bytes);
					this.fireTransferProgress(request, 0, initialTotalBytes, 'transfer', 'Downloading over local rsync.', true, { strategy: 'rsync-download' });
					const progress = this.createRsyncProgressReporter(request, initialTotalBytes, 'transfer', 'Downloading over local rsync.', { strategy: 'rsync-download' });
					await this.runLocalRsyncDownload(request, bytes, progress.handleOutput);
					const resultBytes = progress.getLastBytes() || bytes;
					this.fireTransferProgress(request, resultBytes, 0, 'complete', 'Local rsync download completed.', true, { strategy: 'rsync-download' });
					return this.createTransferResult(true, 'rsync-download', resultBytes, 'Local rsync download completed.', startedAt, request.progressId);
				}
				this.fireTransferProgress(request, 0, bytes, 'transfer', 'Downloading over local SCP.', true, { strategy: 'scp-download' });
				let observedBytes = 0;
				await this.runLocalScpDownload(request, bytes, delta => {
					observedBytes = Math.max(observedBytes, delta);
					this.fireTransferProgress(request, observedBytes, bytes, 'transfer', 'Downloading over local SCP.', false, { strategy: 'scp-download' });
				});
				const resultBytes = Math.max(bytes, observedBytes);
				this.fireTransferProgress(request, resultBytes, bytes, 'complete', 'Local SCP download completed.', true, { strategy: 'scp-download' });
				return this.createTransferResult(true, 'scp-download', resultBytes, 'Local SCP download completed.', startedAt, request.progressId);
			} catch (error) {
				if (this.isTransferCanceled(request.progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				this.clearTransferDataTiming(request.progressId);
			}
		}
		return undefined;
	}

	private async verifySshUploadSize(target: ITurboFileTransferEndpoint, expectedBytes: number | undefined, label: string, progressId?: string): Promise<void> {
		if (target.kind !== 'ssh' || expectedBytes === undefined) {
			return;
		}
		let targetStat: ISFTPStats | undefined;
		const actualBytes = await this.withDirectorySftp(target, async sftp => {
			targetStat = await this.remoteStat(sftp, target.path);
			return targetStat.size;
		}, progressId)
			.catch(() => this.getRemotePathSizeByCommand(target, progressId, true));
		this.throwIfTransferCanceled(progressId);
		if (targetStat?.isDirectory()) {
			throw new Error(localize('turbofile.uploadTargetDirectoryConflict', 'Cannot verify file upload: target is a directory: {0}', target.path));
		}
		if (actualBytes === expectedBytes) {
			return;
		}
		// A failed verification does not establish ownership of the target. SCP can place
		// a file inside an existing directory; never recursively delete that directory.
		throw new Error(`${label} size mismatch: expected ${expectedBytes}, got ${actualBytes}.`);
	}

	private async tryLocalToSshTarTransfer(request: ITurboFileTransferRequest, expectedBytes: number, startedAt: number): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'local' || request.target.kind !== 'ssh' || !request.target.connection) {
			return undefined;
		}
		if (!shouldPreferTarForMultiItemTransfer(request.target.preferredProtocol)) {
			return undefined;
		}
		if (request.target.supportsTar === false || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}

		try {
			const stat = await fsp.stat(request.source.path);
			if (!stat.isDirectory()) {
				return undefined;
			}
			const bytes = Math.max(0, expectedBytes);

			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing tar upload.', true, { strategy: 'tar-upload' });
			let archiveBytes = 0;
			const onArchiveDelta = (delta: number): void => {
				this.throwIfTransferCanceled(request.progressId);
				archiveBytes += Math.max(0, delta);
				this.fireTransferProgress(request, bytes > 0 ? Math.min(archiveBytes, bytes) : archiveBytes, bytes, 'transfer', 'Tar upload in progress.', false, { strategy: 'tar-upload' });
			};
			this.markTransferDataStarted(request.progressId);
			await this.runLocalDirectoryTarUpload(request.source.path, request.target, request.progressId, onArchiveDelta, bytes);
			this.throwIfTransferCanceled(request.progressId);
			const resultBytes = Math.max(bytes, archiveBytes);
			this.fireTransferProgress(request, resultBytes, bytes, 'complete', 'Tar upload completed.', true, { strategy: 'tar-upload' });
			return this.createTransferResult(true, 'tar-upload', resultBytes, 'Tar upload completed.', startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			this.reportTransferFallback(error, request.progressId, 'sftp-upload');
			this.clearTransferDataTiming(request.progressId);
			return undefined;
		}
	}

	private async trySshToLocalTarTransfer(request: ITurboFileTransferRequest, expectedBytes: number, startedAt: number): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'local' || !request.source.connection) {
			return undefined;
		}
		if (!shouldPreferTarForMultiItemTransfer(request.source.preferredProtocol)) {
			return undefined;
		}
		if (request.source.supportsTar === false || looksLikeWindowsPath(request.source.path)) {
			return undefined;
		}

		try {
			const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
			if (sourceType !== 'directory') {
				return undefined;
			}
			const bytes = Math.max(0, expectedBytes);

			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing tar download.', true, { strategy: 'tar-download' });
			await fsp.rm(request.target.path, { recursive: true, force: true }).catch(() => undefined);
			await ensureLocalDirectory(request.target.path);
			let archiveBytes = 0;
			const onArchiveDelta = (delta: number): void => {
				this.throwIfTransferCanceled(request.progressId);
				archiveBytes += Math.max(0, delta);
				this.fireTransferProgress(request, bytes > 0 ? Math.min(archiveBytes, bytes) : archiveBytes, bytes, 'transfer', 'Tar download in progress.', false, { strategy: 'tar-download' });
			};
			this.markTransferDataStarted(request.progressId);
			await this.runRemoteDirectoryTarDownload(request.source, request.target.path, request.progressId, onArchiveDelta, bytes);
			this.throwIfTransferCanceled(request.progressId);
			const resultBytes = Math.max(bytes, archiveBytes);
			this.fireTransferProgress(request, resultBytes, bytes, 'complete', 'Tar download completed.', true, { strategy: 'tar-download' });
			return this.createTransferResult(true, 'tar-download', resultBytes, 'Tar download completed.', startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			this.reportTransferFallback(error, request.progressId, 'sftp-download');
			this.clearTransferDataTiming(request.progressId);
			return undefined;
		}
	}

	private async runLocalDirectoryTarUpload(localDirectory: string, target: ITurboFileTransferEndpoint, progressId: string | undefined, onArchiveDelta: ((delta: number) => void) | undefined, expectedBytes: number): Promise<void> {
		if (target.kind !== 'ssh' || !target.connection) {
			throw new Error('Missing SSH target.');
		}
		const startAttempt = createTarRetryProgressReporter(onArchiveDelta);
		const localTarRoot = await this.createLocalTarRootAliasIfNeeded(localDirectory);
		try {
			const checkNativeBudget = expectedBytes < LOCAL_WARM_TAR_MAX_BYTES && !!this.getReadyTaskSftpSession(this.getDirectorySftpSessionKey(target.connection));
			if (await this.isWarmLocalTarCandidate(localTarRoot.path, progressId, { checkNativeBudget })
				&& await this.runWarmLocalTarUpload(['-cf', '-', '-C', localTarRoot.path, '.'], target, buildTarExtractToExactDirectoryCommand(target.path), progressId, startAttempt())) {
				return;
			}
			try {
				const parallelResult = await this.runParallelLocalDirectoryTarUpload(localTarRoot.path, target.connection, target.path, buildPrepareTarExtractToExactDirectoryCommand(target.path), buildTarExtractStreamToDirectoryCommand(target.path), progressId, startAttempt());
				if (parallelResult === 'insufficient-entries') {
					await this.runNativeLocalTarUpload(['-cf', '-', '-C', localTarRoot.path, '.'], target.connection, buildTarExtractStreamToDirectoryCommand(target.path), progressId, startAttempt());
				}
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				// Parallel raw tar|ssh has no remote zstd dependency and is the stable default fast path.
			}
			try {
				await this.runParallelLocalDirectoryTarZstdUpload(localTarRoot.path, target.connection, target.path, buildPrepareTarZstdExtractToExactDirectoryCommand(target.path), buildTarZstdExtractToDirectoryCommand(target.path), progressId, startAttempt());
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				// Parallel tar+zstd+ssh is the measured fast path. If unavailable, try single native tar|ssh.
			}
			try {
				await this.runNativeLocalTarUpload(['-cf', '-', '-C', localTarRoot.path, '.'], target.connection, buildTarExtractToExactDirectoryCommand(target.path), progressId, startAttempt());
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				throw new Error(`Native tar upload failed: ${formatTransferError(error)}`);
			}
		} finally {
			await localTarRoot.dispose();
		}
	}

	private async runRemoteDirectoryTarDownload(source: ITurboFileTransferEndpoint, localDirectory: string, progressId: string | undefined, onArchiveDelta: (delta: number) => void, expectedBytes: number): Promise<void> {
		if (source.kind !== 'ssh' || !source.connection) {
			throw new Error('Missing SSH source.');
		}
		const startAttempt = createTarRetryProgressReporter(onArchiveDelta);
		const command = buildTarCreateFromDirectoryCommand(source.path);
		const args = ['-xf', '-', '-C', localDirectory];
		const lease = expectedBytes > 0 && expectedBytes < LOCAL_WARM_TAR_MAX_BYTES ? this.acquireReadyTransferSession(source, progressId) : undefined;
		if (lease) {
			try {
				await this.pipeRemoteTarDownload(lease, command, args, progressId, startAttempt());
				return;
			} catch (error) {
				this.throwIfTransferCanceled(progressId);
				if (error instanceof TurboFileTransferCanceledError || !shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
			} finally {
				lease.release();
			}
		}
		try {
			await this.runNativeLocalTarDownload(source.connection, command, args, progressId, startAttempt());
			return;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			// Native ssh|tar is the fast path. If it is unavailable, fall back to the ssh2 stream path.
		}
		const configResult = await this.createConnectConfig(source.connection);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		await this.pipeRemoteTarDownload(configResult.config, command, args, progressId, startAttempt());
	}

	private async pipeRemoteTarDownload(config: (ConnectConfig & { readonly session?: never }) | IRemoteDirectorySftpSessionLease, command: string, tarArgs: string[], progressId: string | undefined, onArchiveDelta?: (delta: number) => void, remoteInput?: Uint8Array): Promise<void> {
		const borrowed = config.session;
		let client: ISSHClient | undefined;
		let sourceStream: { readonly stream: ISSHExecStream; readonly close: Promise<void> } | undefined;
		let tarProcess: ReturnType<typeof spawn> | undefined;
		const abort = async (): Promise<void> => {
			await Promise.allSettled([
				tarProcess ? killLocalProcessTree(tarProcess) : Promise.resolve(),
				abortSshExecStreamAndWait(sourceStream?.stream),
				borrowed ? this.abortDirectorySftpSessionAndWait(borrowed) : client ? abortSshClientAndWait(client) : Promise.resolve()
			]);
		};
		try {
			await this.runNativeTransferWithWatchdog(progressId, async (reportActivity, ensureActive) => {
				client = config.session ? config.session.client : await this.connect(config, progressId);
				ensureActive();
				sourceStream = await this.openRemoteCommandStream(client, command, 'tar download create', false, progressId, borrowed ? WARM_TRANSFER_CHANNEL_OPEN_TIMEOUT_MS : undefined);
				const charsetArgs = await this.getLocalTarCharsetArgs();
				ensureActive();
				tarProcess = spawn('tar.exe', [...charsetArgs, ...tarArgs], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
				if (!tarProcess.stdin || !tarProcess.stdout) {
					throw new Error('Local tar download did not provide pipes.');
				}
				tarProcess.stdout.resume();
				const tarClose = waitForLocalProcessClose(tarProcess, 'local tar download');
				await Promise.all([
					pipeline(sourceStream.stream as unknown as NodeJS.ReadableStream, createProgressPassThrough(delta => { reportActivity(); onArchiveDelta?.(delta); }), tarProcess.stdin),
					remoteInput ? writeInputToWritableStream(sourceStream.stream, remoteInput, 'tar download path list') : Promise.resolve(),
					sourceStream.close,
					tarClose
				]);
			}, abort);
		} finally {
			if (!borrowed) {
				client?.end();
			}
		}
	}

	private async createLocalTarRootAliasIfNeeded(localRoot: string, force = false): Promise<{ readonly path: string; readonly dispose: () => Promise<void> }> {
		if (platform() !== 'win32' || !(force || requiresLocalTarSafeRootAlias(localRoot))) {
			return {
				path: localRoot,
				dispose: async () => undefined
			};
		}

		const tempRoot = join(tmpdir(), `turbofile-tar-root-${randomUUID()}`);
		const aliasPath = join(tempRoot, 'root');
		try {
			await fsp.mkdir(tempRoot, { recursive: true });
			await fsp.symlink(localRoot, aliasPath, 'junction');
		} catch (error) {
			await fsp.rmdir(aliasPath).catch(() => undefined);
			await fsp.rmdir(tempRoot).catch(() => undefined);
			throw error;
		}

		return {
			path: aliasPath,
			dispose: async () => {
				await fsp.rmdir(aliasPath).catch(() => undefined);
				await fsp.rmdir(tempRoot).catch(() => undefined);
			}
		};
	}

	private async isWarmLocalTarCandidate(localRoot: string, progressId: string | undefined, options: { batch?: ITarBatchPlan; checkNativeBudget?: boolean }): Promise<boolean> {
		const { unknownNames, directoryNames: knownDirectoryNames = [], fileNames: knownFileNames = [] } = options.batch ?? {};
		let entryCount = 0;
		let totalBytes = 0;
		let visitedDirectoryCount = 0;
		const scanBudgetDeadline = Date.now() + LOCAL_WARM_TAR_SCAN_BUDGET_MS;
		const scanBudgetExceeded = Symbol('warmTarScanBudgetExceeded');
		let scanBudgetTimer: ReturnType<typeof setTimeout> | undefined;
		const scanBudgetPromise = new Promise<typeof scanBudgetExceeded>(resolve => {
			scanBudgetTimer = setTimeout(() => resolve(scanBudgetExceeded), LOCAL_WARM_TAR_SCAN_BUDGET_MS);
		});
		const hasScanBudget = (): boolean => Date.now() < scanBudgetDeadline;
		const awaitWithinScanBudget = async <T>(operation: Promise<T>, disposeLate?: (value: T) => void): Promise<T | typeof scanBudgetExceeded> => {
			if (!hasScanBudget()) {
				void operation.then(value => disposeLate?.(value), () => undefined);
				return scanBudgetExceeded;
			}
			const result = await Promise.race([operation, scanBudgetPromise]);
			if (result === scanBudgetExceeded) {
				void operation.then(value => disposeLate?.(value), () => undefined);
			}
			return result;
		};
		const countEntry = (): boolean => {
			if (!hasScanBudget()) {
				return false;
			}
			entryCount++;
			if (entryCount >= LOCAL_PARALLEL_TAR_MIN_ENTRIES) {
				return false;
			}
			return true;
		};
		const addLeafSize = (size: number): boolean => {
			if (!hasScanBudget()) {
				return false;
			}
			totalBytes += Math.max(0, size);
			if (totalBytes >= LOCAL_WARM_TAR_MAX_BYTES) {
				return false;
			}
			return true;
		};
		const inspectLeaf = async (relativePath: string): Promise<boolean> => {
			this.throwIfTransferCanceled(progressId);
			if (!hasScanBudget() || !countEntry()) {
				return false;
			}
			const stat = await awaitWithinScanBudget(fsp.lstat(join(localRoot, ...relativePath.split('/'))));
			if (stat === scanBudgetExceeded) {
				return false;
			}
			if (stat.isSocket()) {
				return false;
			}
			return addLeafSize(stat.size);
		};
		const inspectDirectory = async (initialRelativeDirectory: string): Promise<boolean> => {
			const directoryFrames: Array<{
				relativeDirectory: string;
				directory: Awaited<ReturnType<typeof fsp.opendir>>;
				iterator: AsyncIterator<import('fs').Dirent>;
				hasChildren: boolean;
			}> = [];
			const openDirectoryFrame = async (relativeDirectory: string): Promise<boolean> => {
				this.throwIfTransferCanceled(progressId);
				if (!hasScanBudget() || visitedDirectoryCount >= LOCAL_WARM_TAR_MAX_VISITED_DIRECTORIES) {
					return false;
				}
				visitedDirectoryCount++;
				const fullDirectory = relativeDirectory ? join(localRoot, ...relativeDirectory.split('/')) : localRoot;
				const directory = await awaitWithinScanBudget(
					fsp.opendir(fullDirectory),
					directory => void directory.close().catch(() => undefined)
				);
				if (directory === scanBudgetExceeded) {
					return false;
				}
				directoryFrames.push({
					relativeDirectory,
					directory,
					iterator: directory[Symbol.asyncIterator](),
					hasChildren: false
				});
				return true;
			};
			try {
				if (!await openDirectoryFrame(initialRelativeDirectory)) {
					return false;
				}
				while (directoryFrames.length) {
					this.throwIfTransferCanceled(progressId);
					if (!hasScanBudget()) {
						return false;
					}
					const frame = directoryFrames[directoryFrames.length - 1];
					const next = await awaitWithinScanBudget(frame.iterator.next());
					if (next === scanBudgetExceeded) {
						return false;
					}
					if (next.done) {
						directoryFrames.pop();
						void frame.directory.close().catch(() => undefined);
						if (!frame.hasChildren && frame.relativeDirectory && !countEntry()) {
							return false;
						}
						continue;
					}
					frame.hasChildren = true;
					const child = next.value;
					const relativePath = normalizeTarListPath(frame.relativeDirectory ? `${frame.relativeDirectory}/${child.name}` : child.name);
					if (child.isDirectory()) {
						if (!await openDirectoryFrame(relativePath)) {
							return false;
						}
						continue;
					}
					if (!await inspectLeaf(relativePath)) {
						return false;
					}
				}
				return true;
			} finally {
				for (const frame of directoryFrames) {
					void frame.directory.close().catch(() => undefined);
				}
			}
		};

		try {
			const hasExplicitRoots = unknownNames !== undefined || knownDirectoryNames.length > 0 || knownFileNames.length > 0;
			for (const name of knownFileNames) {
				if (!await inspectLeaf(normalizeTarListPath(name))) {
					return false;
				}
			}
			for (const name of knownDirectoryNames) {
				if (!await inspectDirectory(normalizeTarListPath(name))) {
					return false;
				}
			}
			for (const name of unknownNames ?? []) {
				if (!hasScanBudget()) {
					return false;
				}
				const relativePath = normalizeTarListPath(name);
				const stat = await awaitWithinScanBudget(fsp.lstat(join(localRoot, ...relativePath.split('/'))));
				if (stat === scanBudgetExceeded) {
					return false;
				}
				if (stat.isSocket()) {
					return false;
				}
				if (!(stat.isDirectory() ? await inspectDirectory(relativePath) : await inspectLeaf(relativePath))) {
					return false;
				}
			}
			if (!hasExplicitRoots) {
				const small = await inspectDirectory('');
				if (small || !options.checkNativeBudget || entryCount < LOCAL_PARALLEL_TAR_MIN_ENTRIES || !hasScanBudget()) {
					return small;
				}
				// Eight small files used to start up to twelve separate SSH processes.
				// Allow for Windows process startup, but bound the native walk by time, entries and size.
				const controller = new AbortController();
				const unregister = this.registerTransferCancelHandler(progressId, () => controller.abort());
				try {
					const fits = await fitsTurboFileTarBudget(app?.getAppPath(), localRoot, LOCAL_WARM_TAR_MAX_BYTES, LOCAL_NATIVE_TAR_SCAN_BUDGET_MS, controller.signal);
					this.throwIfTransferCanceled(progressId);
					return fits;
				} finally {
					unregister();
				}
			}
			return hasScanBudget() && entryCount < LOCAL_PARALLEL_TAR_MIN_ENTRIES && totalBytes < LOCAL_WARM_TAR_MAX_BYTES;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			return false;
		} finally {
			if (scanBudgetTimer) {
				clearTimeout(scanBudgetTimer);
			}
		}
	}

	private async runWarmLocalTarUpload(tarArgs: string[], target: ITurboFileTransferEndpoint, remoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<boolean> {
		let lease: IRemoteDirectorySftpSessionLease | undefined;
		let remoteStream: { readonly stream: ISSHExecStream; readonly close: Promise<void> } | undefined;
		let tarProcess: ReturnType<typeof spawn> | undefined;
		let completed = false;
		let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
		let rejectTransferFailure: ((error: Error) => void) | undefined;
		let transferFailureSettled = false;
		let inactivityStopped = false;
		const abort = async (): Promise<void> => {
			await Promise.allSettled([
				tarProcess ? killLocalProcessTree(tarProcess) : Promise.resolve(),
				abortSshExecStreamAndWait(remoteStream?.stream),
				lease ? this.abortDirectorySftpSessionAndWait(lease.session) : Promise.resolve()
			]);
		};
		const inactivityFailure = new Promise<never>((_resolve, reject) => {
			rejectTransferFailure = reject;
		});
		void inactivityFailure.catch(() => undefined);
		const failTransfer = (error: Error): void => {
			if (transferFailureSettled) {
				return;
			}
			transferFailureSettled = true;
			rejectTransferFailure?.(error);
		};
		const clearInactivityWatchdog = (): void => {
			if (inactivityTimer) {
				clearTimeout(inactivityTimer);
				inactivityTimer = undefined;
			}
		};
		const resetInactivityWatchdog = (): void => {
			if (inactivityStopped) {
				return;
			}
			clearInactivityWatchdog();
			inactivityTimer = setTimeout(() => {
				if (inactivityStopped) {
					return;
				}
				inactivityStopped = true;
				void abort();
				failTransfer(new Error('Warm tar upload stalled without data progress.'));
			}, WARM_TRANSFER_INACTIVITY_TIMEOUT_MS);
		};
		const runWithInactivityWatchdog = async <T>(task: () => Promise<T>): Promise<T> => {
			this.throwIfTransferCanceled(progressId);
			if (inactivityStopped) {
				return inactivityFailure;
			}
			resetInactivityWatchdog();
			try {
				return await Promise.race([task(), inactivityFailure]);
			} finally {
				clearInactivityWatchdog();
			}
		};
		const unregisterCancel = this.registerTransferCancelHandler(progressId, async () => {
			inactivityStopped = true;
			clearInactivityWatchdog();
			failTransfer(new TurboFileTransferCanceledError());
			await abort();
		});
		try {
			lease = this.acquireReadyTransferSession(target, progressId);
			if (!lease) {
				return false;
			}
			// Resolve the local tar dialect before owning a remote channel. The detector itself is
			// process-bounded, while this race also makes transfer cancellation immediate.
			const localTarCharsetArgs = await runWithInactivityWatchdog(() => this.getWarmLocalTarCharsetArgs());
			remoteStream = await this.openRemoteCommandStream(lease.session.client, remoteCommand, 'warm local tar upload extract', true, progressId, WARM_TRANSFER_CHANNEL_OPEN_TIMEOUT_MS);
			this.throwIfTransferCanceled(progressId);
			resetInactivityWatchdog();
			tarProcess = spawn('tar.exe', [...localTarCharsetArgs, ...tarArgs], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
			tarProcess.stderr?.resume();
			if (!tarProcess.stdout) {
				throw new Error('Warm local tar upload did not provide stdout.');
			}
			const tarClose = waitForLocalProcessClose(tarProcess, 'warm local tar upload create');
			await Promise.race([
				Promise.all([
					pipeline(tarProcess.stdout, createProgressPassThrough(delta => {
						if (inactivityStopped) {
							return;
						}
						resetInactivityWatchdog();
						onArchiveDelta?.(delta);
					}), remoteStream.stream as unknown as NodeJS.WritableStream),
					tarClose,
					remoteStream.close
				]),
				inactivityFailure
			]);
			this.throwIfTransferCanceled(progressId);
			completed = true;
			return true;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			return false;
		} finally {
			inactivityStopped = true;
			clearInactivityWatchdog();
			unregisterCancel();
			if (!completed) {
				await abort();
			}
			lease?.release();
		}
	}

	private async runNativeTransferWithWatchdog<T>(progressId: string | undefined, start: (reportActivity: () => void, ensureActive: () => void) => Promise<T>, abort: () => Promise<void>): Promise<T> {
		const watchdog = new TurboFileOperationWatchdog(() => void abort());
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => {
			watchdog.fail(new TurboFileTransferCanceledError());
			return abort();
		});
		const ensureActive = (): void => {
			watchdog.throwIfFailed();
			this.throwIfTransferCanceled(progressId);
		};
		try {
			ensureActive();
			return await watchdog.run(reportActivity => start(reportActivity, ensureActive), REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS,
				localize('turbofile.nativeTransferTimeout', 'Native transfer timed out without data progress.'));
		} catch (error) {
			await abort();
			throw error;
		} finally {
			unregisterCancel();
			watchdog.fail(new Error(localize('turbofile.nativeTransferClosed', 'Native transfer has stopped.')));
		}
	}

	private async runNativeLocalTarUpload(tarArgs: string[], connection: ITurboFileSshConnectionOptions, remoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		const tool = await resolveLocalSshTool();
		await withNativeOpenSshArgs(connection, tool, remoteCommand, async (sshArgs, env) => {
			let tarProcess: ReturnType<typeof spawn> | undefined;
			let sshProcess: ReturnType<typeof spawn> | undefined;
			const abort = async (): Promise<void> => {
				await Promise.allSettled([
					tarProcess ? killLocalProcessTree(tarProcess) : Promise.resolve(),
					sshProcess ? killLocalProcessTree(sshProcess) : Promise.resolve()
				]);
			};
			await this.runNativeTransferWithWatchdog(progressId, async (reportActivity, ensureActive) => {
				const charsetArgs = await this.getLocalTarCharsetArgs();
				ensureActive();
				tarProcess = spawn('tar.exe', [...charsetArgs, ...tarArgs], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
				sshProcess = spawn(tool.executable, sshArgs, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
				sshProcess.stdout?.resume();
				if (!tarProcess.stdout || !sshProcess.stdin) {
					throw new Error('Native tar upload did not provide required pipes.');
				}
				const tarClose = waitForLocalProcessClose(tarProcess, 'native tar upload create');
				const sshClose = waitForLocalProcessClose(sshProcess, 'native tar upload extract');
				await Promise.all([
					pipeline(tarProcess.stdout, createProgressPassThrough(delta => { reportActivity(); onArchiveDelta?.(delta); }), sshProcess.stdin),
					tarClose,
					sshClose
				]);
			}, abort);
		});
	}

	private async runNativeLocalTarDownload(connection: ITurboFileSshConnectionOptions, remoteCommand: string, tarArgs: string[], progressId: string | undefined, onArchiveDelta?: (delta: number) => void, remoteInput?: Uint8Array): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		const tool = await resolveLocalSshTool();
		await withNativeOpenSshArgs(connection, tool, remoteCommand, async (sshArgs, env) => {
			this.throwIfTransferCanceled(progressId);
			const sshProcess = spawn(tool.executable, sshArgs, { windowsHide: true, stdio: [remoteInput ? 'pipe' : 'ignore', 'pipe', 'pipe'], env });
			await this.pipeNativeTarDownload(sshProcess, tarArgs, progressId, onArchiveDelta, remoteInput);
		});
	}

	private async pipeNativeTarDownload(sshProcess: ChildProcess, tarArgs: string[], progressId: string | undefined, onArchiveDelta?: (delta: number) => void, remoteInput?: Uint8Array): Promise<void> {
		let tarProcess: ChildProcess | undefined;
		const stop = async (): Promise<void> => { await Promise.allSettled([killLocalProcessTree(sshProcess), tarProcess ? killLocalProcessTree(tarProcess) : Promise.resolve()]); };
		const sshClose = waitForLocalProcessClose(sshProcess, 'native tar download create');
		void sshClose.catch(() => undefined);
		await this.runNativeTransferWithWatchdog(progressId, async (reportActivity, ensureActive) => {
			const charsetArgs = await this.getLocalTarCharsetArgs();
			ensureActive();
			tarProcess = spawn('tar.exe', [...charsetArgs, ...tarArgs], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
			tarProcess.stdout?.resume();
			if (!sshProcess.stdout || !tarProcess.stdin) {
				throw new Error('Native tar download did not provide required pipes.');
			}
			const tarClose = waitForLocalProcessClose(tarProcess, 'native tar download extract');
			const archivePipeline = pipeline(sshProcess.stdout, createProgressPassThrough(delta => { reportActivity(); onArchiveDelta?.(delta); }), tarProcess.stdin);
			const inputWrite = remoteInput ? (() => {
				if (!sshProcess.stdin) {
					throw new Error('Native tar download did not provide stdin for the remote path list.');
				}
				return writeInputToWritableStream(sshProcess.stdin, remoteInput, 'native tar download path list');
			})() : Promise.resolve();
			await Promise.all([archivePipeline, inputWrite, sshClose, tarClose]);
		}, stop);
	}

	private async runParallelLocalDirectoryTarUpload(localDirectory: string, connection: ITurboFileSshConnectionOptions, targetDirectory: string, prepareRemoteCommand: string, extractRemoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<LocalParallelTarUploadResult> {
		// Kick off the remote rm+mkdir over its own ssh connection *concurrently* with the local
		// tree walk, so its handshake and (potentially large) remote cleanup latency overlaps the
		// collection instead of adding a serial ~1s round trip before any byte is sent.
		const sshTool = await resolveLocalSshTool();
		const preparePromise = this.runNativeSshCommand(connection, sshTool, prepareRemoteCommand, progressId);
		let entries: readonly string[];
		try {
			entries = await this.collectLocalTarRelativeEntries(localDirectory, undefined, [], [], progressId);
		} catch (error) {
			await preparePromise.catch(() => undefined);
			throw error;
		}
		if (entries.length < LOCAL_PARALLEL_TAR_MIN_ENTRIES) {
			await preparePromise;
			return 'insufficient-entries';
		}
		await this.runParallelLocalTarUpload(localDirectory, entries, connection, targetDirectory, undefined, extractRemoteCommand, progressId, onArchiveDelta, preparePromise);
		return 'transferred';
	}

	private async runParallelLocalDirectoryTarZstdUpload(localDirectory: string, connection: ITurboFileSshConnectionOptions, targetDirectory: string, prepareRemoteCommand: string, extractRemoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		const sshTool = await resolveLocalSshTool();
		const preparePromise = this.runNativeSshCommand(connection, sshTool, prepareRemoteCommand, progressId);
		let entries: readonly string[];
		try {
			entries = await this.collectLocalTarRelativeEntries(localDirectory, undefined, [], [], progressId);
		} catch (error) {
			await preparePromise.catch(() => undefined);
			throw error;
		}
		if (entries.length < LOCAL_PARALLEL_TAR_MIN_ENTRIES) {
			await preparePromise.catch(error => {
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
			});
			throw new Error('Not enough entries for parallel tar+zstd upload.');
		}
		await this.runParallelLocalTarZstdUpload(localDirectory, entries, connection, targetDirectory, undefined, extractRemoteCommand, progressId, onArchiveDelta, preparePromise);
	}

	private async runParallelLocalBatchTarUpload(plan: ITarBatchPlan, connection: ITurboFileSshConnectionOptions, targetDirectory: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<LocalParallelTarUploadResult> {
		// Prepare the remote target concurrently with the local tree walk so its ssh round trip
		// overlaps the collection rather than adding a serial delay before the first byte.
		const preparePromise = this.prepareRemoteBatchTarTarget(connection, targetDirectory, plan.targetNames, progressId, false);
		let entries: readonly string[];
		try {
			entries = plan.fileNames && plan.directoryNames && plan.unknownNames
				? await this.collectLocalTarRelativeEntries(plan.parentPath, plan.unknownNames, plan.directoryNames, plan.fileNames)
				: plan.containsDirectories
					? await this.collectLocalTarRelativeEntries(plan.parentPath, plan.names)
					: plan.names.map(normalizeTarListPath);
		} catch (error) {
			await preparePromise.catch(() => undefined);
			throw error;
		}
		if (entries.length < LOCAL_PARALLEL_TAR_MIN_ENTRIES) {
			await preparePromise;
			return 'insufficient-entries';
		}
		await this.runParallelLocalTarUpload(
			plan.parentPath,
			entries,
			connection,
			targetDirectory,
			undefined,
			buildTarExtractStreamToDirectoryCommand(targetDirectory),
			progressId,
			onArchiveDelta,
			preparePromise
		);
		return 'transferred';
	}

	private async runParallelLocalBatchTarZstdUpload(plan: ITarBatchPlan, connection: ITurboFileSshConnectionOptions, targetDirectory: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		const preparePromise = this.prepareRemoteBatchTarTarget(connection, targetDirectory, plan.targetNames, progressId, true);
		let entries: readonly string[];
		try {
			entries = plan.fileNames && plan.directoryNames && plan.unknownNames
				? await this.collectLocalTarRelativeEntries(plan.parentPath, plan.unknownNames, plan.directoryNames, plan.fileNames)
				: plan.containsDirectories
					? await this.collectLocalTarRelativeEntries(plan.parentPath, plan.names)
					: plan.names.map(normalizeTarListPath);
		} catch (error) {
			await preparePromise.catch(() => undefined);
			throw error;
		}
		if (entries.length < LOCAL_PARALLEL_TAR_MIN_ENTRIES) {
			await preparePromise.catch(error => {
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
			});
			throw new Error('Not enough entries for parallel batch tar+zstd upload.');
		}
		await this.runParallelLocalTarZstdUpload(
			plan.parentPath,
			entries,
			connection,
			targetDirectory,
			undefined,
			buildTarZstdExtractToDirectoryCommand(targetDirectory),
			progressId,
			onArchiveDelta,
			preparePromise
		);
	}

	private async runParallelLocalTarUpload(localRoot: string, entries: readonly string[], connection: ITurboFileSshConnectionOptions, targetDirectory: string, prepareRemoteCommand: string | undefined, extractRemoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void, preparePromise?: Promise<void>): Promise<void> {
		const tempRoot = join(tmpdir(), `turbofile-tar-${randomUUID()}`);
		try {
			const sshTool = await resolveLocalSshTool();
			await fsp.mkdir(tempRoot, { recursive: true });
			const chunks = await this.writeLocalTarChunkLists(tempRoot, entries, progressId);
			if (chunks.length < 2) {
				throw new Error('Parallel tar upload needs at least two chunks.');
			}
			await this.awaitTarPrepare(connection, sshTool, prepareRemoteCommand, preparePromise, progressId);
			await this.prepareParallelTarParentDirectories(connection, sshTool, targetDirectory, entries, progressId);
			await runTurboFileParallelTarTasks(chunks, localTransferWorkerLimit(chunks.length), (chunk, shouldStop) => this.runNativeLocalTarUploadChunkWithRetry(localRoot, chunk, connection, sshTool, extractRemoteCommand, progressId, onArchiveDelta, shouldStop));
		} finally {
			await preparePromise?.catch(() => undefined);
			await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async runParallelLocalTarZstdUpload(localRoot: string, entries: readonly string[], connection: ITurboFileSshConnectionOptions, targetDirectory: string, prepareRemoteCommand: string | undefined, extractRemoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void, preparePromise?: Promise<void>): Promise<void> {
		const tempRoot = join(tmpdir(), `turbofile-tar-zstd-${randomUUID()}`);
		try {
			const sshTool = await resolveLocalSshTool();
			const zstdTool = await resolveLocalZstdTool();
			await fsp.mkdir(tempRoot, { recursive: true });
			const chunks = await this.writeLocalTarChunkLists(tempRoot, entries, progressId);
			if (chunks.length < 2) {
				throw new Error('Parallel tar upload needs at least two chunks.');
			}
			await this.awaitTarPrepare(connection, sshTool, prepareRemoteCommand, preparePromise, progressId);
			await this.prepareParallelTarParentDirectories(connection, sshTool, targetDirectory, entries, progressId);
			await runTurboFileParallelTarTasks(chunks, localTransferWorkerLimit(chunks.length), chunk => this.runNativeLocalTarZstdUploadChunk(localRoot, chunk, connection, sshTool, zstdTool, extractRemoteCommand, progressId, onArchiveDelta));
		} finally {
			await preparePromise?.catch(() => undefined);
			await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/** Older GNU tar can fail when simultaneous extractors first create the same parent. */
	private async prepareParallelTarParentDirectories(connection: ITurboFileSshConnectionOptions, sshTool: ILocalSshTool, targetDirectory: string, entries: readonly string[], progressId: string | undefined): Promise<void> {
		const directories = getTurboFileTarParentDirectories(entries).map(directory => {
			const remotePath = joinRemotePath(targetDirectory, directory);
			return remotePath.startsWith('-') ? `./${remotePath}` : remotePath;
		});
		if (directories.length) {
			await this.runNativeSshCommandWithInput(connection, sshTool, 'LC_ALL=C xargs -0 -r -n 128 mkdir -p', createTarNullListBuffer(directories), progressId);
		}
	}

	/**
	 * Ensures the remote destination prep (rm+mkdir) is complete before chunk extraction starts.
	 * Callers either pass a `preparePromise` already running concurrently with the local tree walk,
	 * or a `prepareRemoteCommand` string to run here (the batch path prepares its target earlier).
	 */
	private async awaitTarPrepare(connection: ITurboFileSshConnectionOptions, sshTool: ILocalSshTool, prepareRemoteCommand: string | undefined, preparePromise: Promise<void> | undefined, progressId: string | undefined): Promise<void> {
		if (preparePromise) {
			await preparePromise;
			return;
		}
		if (prepareRemoteCommand) {
			await this.runNativeSshCommand(connection, sshTool, prepareRemoteCommand, progressId);
		}
	}

	private async scanUploadTree(root: string, progressId: string | undefined, accept: Parameters<typeof tryScanTurboFileUpload>[3]): Promise<boolean> {
		this.throwIfTransferCanceled(progressId);
		const controller = new AbortController();
		const unregister = this.registerTransferCancelHandler(progressId, () => controller.abort());
		try {
			const complete = await tryScanTurboFileUpload(app?.getAppPath(), root, controller.signal, accept);
			this.throwIfTransferCanceled(progressId);
			return complete;
		} finally {
			unregister();
		}
	}

	private async collectLocalTarRelativeEntries(localRoot: string, unknownNames?: readonly string[], knownDirectoryNames: readonly string[] = [], knownFileNames: readonly string[] = [], progressId?: string): Promise<string[]> {
		const entries: string[] = [];
		if (!unknownNames && !knownDirectoryNames.length && !knownFileNames.length) {
			if (await this.scanUploadTree(localRoot, progressId, (relative, type) => {
				if (type !== 'D') { entries.push(relative); }
			})) {
				return entries;
			}
			entries.length = 0;
		}
		const directoryQueue = knownDirectoryNames.map(normalizeTarListPath);
		const inspectDirectory = async (relativeDir: string): Promise<string[]> => {
			const fullDir = relativeDir ? join(localRoot, ...relativeDir.split('/')) : localRoot;
			const children = await fsp.readdir(fullDir, { withFileTypes: true });
			if (!children.length && relativeDir) {
				entries.push(relativeDir);
				return [];
			}
			const subDirectories: string[] = [];
			for (const child of children) {
				const childRelativePath = normalizeTarListPath(relativeDir ? `${relativeDir}/${child.name}` : child.name);
				if (child.isDirectory()) {
					subDirectories.push(childRelativePath);
				} else {
					// Tar can preserve symlinks, FIFOs and device nodes. Treat every non-directory
					// Dirent as a leaf so a fast pre-walk can never silently drop a selected source. Unix
					// sockets are the exception: tar formats cannot preserve them, so fail before a move can
					// ever clean the source tree.
					if (child.isSocket()) {
						throw new Error(`Cannot archive Unix socket: ${childRelativePath}`);
					}
					if (!child.isFile() && !child.isSymbolicLink() && !child.isBlockDevice() && !child.isCharacterDevice() && !child.isFIFO()) {
						const stat = await fsp.lstat(join(fullDir, child.name));
						if (stat.isSocket()) {
							throw new Error(`Cannot archive Unix socket: ${childRelativePath}`);
						}
					}
					entries.push(childRelativePath);
				}
			}
			return subDirectories;
		};

		entries.push(...knownFileNames.map(normalizeTarListPath));
		const hasExplicitRoots = unknownNames !== undefined || knownDirectoryNames.length > 0 || knownFileNames.length > 0;
		if (unknownNames?.length) {
			const unknownEntries = await mapLimit(unknownNames, LOCAL_DIRECTORY_STAT_CONCURRENCY, async name => {
				const relativePath = normalizeTarListPath(name);
				const stat = await fsp.lstat(join(localRoot, ...relativePath.split('/')));
				if (stat.isSocket()) {
					throw new Error(`Cannot archive Unix socket: ${relativePath}`);
				}
				return { relativePath, directory: stat.isDirectory() };
			});
			for (const entry of unknownEntries) {
				if (entry.directory) {
					directoryQueue.push(entry.relativePath);
				} else {
					entries.push(entry.relativePath);
				}
			}
		} else if (!hasExplicitRoots) {
			directoryQueue.push('');
		}

		await new Promise<void>((resolve, reject) => {
			let nextIndex = 0;
			let active = 0;
			let settled = false;
			const pump = (): void => {
				if (settled) {
					return;
				}
				while (active < LOCAL_DIRECTORY_STAT_CONCURRENCY && nextIndex < directoryQueue.length) {
					const relativeDir = directoryQueue[nextIndex++];
					active++;
					void inspectDirectory(relativeDir).then(subDirectories => {
						directoryQueue.push(...subDirectories);
					}, error => {
						if (!settled) {
							settled = true;
							reject(error);
						}
					}).finally(() => {
						active--;
						pump();
					});
				}
				if (active === 0 && nextIndex >= directoryQueue.length) {
					settled = true;
					resolve();
				}
			};
			pump();
		});
		return entries.sort((a, b) => FILE_ENTRY_NAME_COLLATOR.compare(a, b));
	}

	/**
	 * Pre-walk the local source tree on the Node side and write a null-separated file list so the
	 * bundled cygwin `rsync.exe` can skip its own recursive scan via `--files-from`. cygwin's
	 * per-entry `stat()` is ~10-50× slower than Node's `readdir(... withFileTypes)`, so a directory
	 * of 30k tiny files (the `1024x40` test set) keeps rsync silent for 20+ seconds before the
	 * first byte is sent. Building the list ourselves drops that to well under a second.
	 *
	 * Only runs on Windows (where cygwin's stat is the bottleneck) and only when every item shares
	 * the same parent directory so a single rsync invocation with one source root suffices.
	 * Returns `undefined` to indicate the caller should fall back to the per-item-argument form.
	 */
	private localTarListEncodingPromise: Promise<string> | undefined;

	/**
	 * The bundled Windows `tar.exe` (libarchive bsdtar) reads `-T` list files using the process
	 * ANSI code page, not UTF-8. Writing the list as UTF-8 makes non-ASCII names (e.g. Chinese)
	 * unreadable and aborts the transfer ("Couldn't visit directory: No such file or directory").
	 * Resolve the system code page once so list files are encoded the way bsdtar expects; falls
	 * back to UTF-8 on non-Windows or when detection fails.
	 */
	private async getLocalTarListEncoding(): Promise<string> {
		if (!this.localTarListEncodingPromise) {
			this.localTarListEncodingPromise = (async () => {
				if (platform() !== 'win32') {
					return 'utf8';
				}
				try {
					const encoding = await resolveTerminalEncoding();
					const iconv = await import('@vscode/iconv-lite-umd');
					return iconv.default.encodingExists(encoding) ? encoding : 'utf8';
				} catch {
					return 'utf8';
				}
			})();
		}
		return this.localTarListEncodingPromise;
	}

	private localTarCharsetArgsPromise: Promise<string[]> | undefined;

	/**
	 * Windows `tar.exe` is libarchive `bsdtar`, which interprets archive member names in the process
	 * ANSI code page (e.g. GBK) unless told otherwise. The peer on a transfer is a UTF-8 Linux host
	 * (GNU tar), so without this option non-ASCII names (e.g. Chinese) garble in both directions:
	 * on extract bsdtar reads the remote's raw UTF-8 bytes as GBK, and on create it would emit GBK.
	 * `--options hdrcharset=UTF-8` makes bsdtar read/write archive names as UTF-8 so both ends agree.
	 * The flag is only valid for bsdtar (GNU tar rejects --options and is already UTF-8 native), and
	 * only matters on Windows, so it is emitted just for a detected bsdtar. SSH↔SSH transfers never
	 * touch local tar, which is why they were never affected.
	 */
	private getLocalTarCharsetArgs(): Promise<string[]> {
		if (!this.localTarCharsetArgsPromise) {
			const detection = (async () => {
				if (platform() !== 'win32') {
					return [];
				}
				const version = await new Promise<string>((resolve, reject) => {
					execFile('tar.exe', ['--version'], { windowsHide: true, timeout: LOCAL_TAR_CHARSET_DETECTION_TIMEOUT_MS }, (error, stdout) => error ? reject(error) : resolve(stdout));
				});
				return /bsdtar|libarchive/i.test(version) ? ['--options', 'hdrcharset=UTF-8'] : [];
			})();
			const cachedDetection = detection.catch(error => {
				// A transient process-start timeout must not permanently misclassify Windows bsdtar.
				// Use its UTF-8-safe default for this attempt and let a later call retry detection.
				if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT' && this.localTarCharsetArgsPromise === cachedDetection) {
					this.localTarCharsetArgsPromise = undefined;
				}
				return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? [] : ['--options', 'hdrcharset=UTF-8'];
			});
			this.localTarCharsetArgsPromise = cachedDetection;
		}
		return this.localTarCharsetArgsPromise;
	}

	private async getWarmLocalTarCharsetArgs(): Promise<string[]> {
		if (platform() !== 'win32') {
			return [];
		}
		return Promise.race([
			this.getLocalTarCharsetArgs(),
			new Promise<string[]>(resolve => setTimeout(() => resolve(['--options', 'hdrcharset=UTF-8']), LOCAL_WARM_TAR_CHARSET_WAIT_MS))
		]);
	}

	private async createLocalTarListBuffer(entries: readonly string[]): Promise<Uint8Array> {
		const encoding = await this.getLocalTarListEncoding();
		if (encoding === 'utf8') {
			return createTarNullListBuffer(entries);
		}
		const iconv = await import('@vscode/iconv-lite-umd');
		return Buffer.from(iconv.default.encode(`${entries.join('\0')}\0`, encoding));
	}

	private async writeLocalTarChunkLists(tempRoot: string, entries: readonly string[], progressId?: string): Promise<ILocalTarChunk[]> {
		const chunkCount = Math.min(LOCAL_PARALLEL_TAR_CHUNK_COUNT, entries.length);
		const chunks = Array.from({ length: chunkCount }, (_, index) => ({
			index,
			listPath: join(tempRoot, `chunk-${String(index).padStart(2, '0')}.lst`),
			entryCount: Math.ceil((entries.length - index) / chunkCount)
		}));
		await runTurboFileParallelTarTasks(chunks, localTransferWorkerLimit(2), async chunk => {
			await fsp.writeFile(chunk.listPath, turboFileTarListBlocks(entries, chunk.index, chunkCount, block => {
				this.throwIfTransferCanceled(progressId);
				return this.createLocalTarListBuffer(block);
			}));
		});
		return chunks;
	}

	private async writeLocalTarListFile(tempRoot: string, names: readonly string[], progressId?: string): Promise<string> {
		const listPath = join(tempRoot, 'items.lst');
		await fsp.writeFile(listPath, turboFileTarListBlocks(names, 0, 1, block => {
			this.throwIfTransferCanceled(progressId);
			return this.createLocalTarListBuffer(block);
		}, normalizeTarListPath));
		return listPath;
	}

	private async runNativeSshCommand(connection: ITurboFileSshConnectionOptions, tool: ILocalSshTool, remoteCommand: string, progressId: string | undefined): Promise<void> {
		await withNativeOpenSshArgs(connection, tool, remoteCommand, async (sshArgs, env) => {
			await this.runCancelableLocalCommand(tool.executable, sshArgs, {
				env,
				inactivityTimeoutMs: REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS,
				inactivityMessage: localize('turbofile.nativePreparationTimeout', 'Remote transfer preparation timed out without output.')
			}, progressId);
		});
	}

	private async runNativeSshCommandWithInput(connection: ITurboFileSshConnectionOptions, tool: ILocalSshTool, remoteCommand: string, input: Uint8Array, progressId: string | undefined): Promise<void> {
		await withNativeOpenSshArgs(connection, tool, remoteCommand, async (sshArgs, env) => {
			let sshProcess: ReturnType<typeof spawn> | undefined;
			const abort = async (): Promise<void> => { await (sshProcess ? killLocalProcessTree(sshProcess) : Promise.resolve()); };
			await this.runNativeTransferWithWatchdog(progressId, async (reportActivity, ensureActive) => {
				ensureActive();
				sshProcess = spawn(tool.executable, sshArgs, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
				sshProcess.stdout?.on('data', reportActivity);
				sshProcess.stdout?.resume();
				if (!sshProcess.stdin) {
					throw new Error('Native ssh command did not provide stdin.');
				}
				const sshClose = waitForLocalProcessClose(sshProcess, 'native ssh command');
				await Promise.all([
					writeInputToWritableStream(sshProcess.stdin, input, 'native ssh command input'),
					sshClose
				]);
			}, abort);
		});
	}

	private async prepareRemoteBatchTarTarget(connection: ITurboFileSshConnectionOptions, targetDirectory: string, targetNames: readonly string[], progressId: string | undefined, requireZstd: boolean): Promise<void> {
		const sshTool = await resolveLocalSshTool();
		const command = buildPrepareTarExtractToDirectoryFromListCommand(targetDirectory, requireZstd);
		const targetPaths = targetNames.map(name => joinRemotePath(targetDirectory, name));
		await this.runNativeSshCommandWithInput(connection, sshTool, command, createTarNullListBuffer(targetPaths), progressId);
	}

	private async runNativeLocalTarUploadChunk(localRoot: string, chunk: ILocalTarChunk, connection: ITurboFileSshConnectionOptions, sshTool: ILocalSshTool, remoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		await withNativeOpenSshArgs(connection, sshTool, remoteCommand, async (sshArgs, sshEnv) => {
			let tarProcess: ReturnType<typeof spawn> | undefined;
			let sshProcess: ReturnType<typeof spawn> | undefined;
			const abort = async (): Promise<void> => {
				await Promise.allSettled([
					tarProcess ? killLocalProcessTree(tarProcess) : Promise.resolve(),
					sshProcess ? killLocalProcessTree(sshProcess) : Promise.resolve()
				]);
			};
			await this.runNativeTransferWithWatchdog(progressId, async (reportActivity, ensureActive) => {
				const charsetArgs = await this.getLocalTarCharsetArgs();
				ensureActive();
				tarProcess = spawn('tar.exe', [...charsetArgs, '-cf', '-', '-C', localRoot, '--null', '-T', chunk.listPath], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
				sshProcess = spawn(sshTool.executable, sshArgs, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: sshEnv });
				sshProcess.stdout?.resume();
				if (!tarProcess.stdout || !sshProcess.stdin) {
					throw new Error('Parallel tar upload did not provide required pipes.');
				}
				const tarClose = waitForLocalProcessClose(tarProcess, 'parallel tar upload create');
				const sshClose = waitForLocalProcessClose(sshProcess, 'parallel tar upload extract');
				// A source-side failure must still wait for the remote extractor to consume EOF and exit.
				const results = await Promise.allSettled([
					tarClose,
					sshClose,
					pipeline(tarProcess.stdout, createProgressPassThrough(delta => { reportActivity(); onArchiveDelta?.(delta); }), sshProcess.stdin)
				]);
				const failures = results.filter(result => result.status === 'rejected');
				const failure = failures.find(result => !shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(result.reason))) ?? failures[0];
				if (failure) {
					throw failure.reason;
				}
			}, abort);
		});
	}

	private async runNativeLocalTarUploadChunkWithRetry(localRoot: string, chunk: ILocalTarChunk, connection: ITurboFileSshConnectionOptions, sshTool: ILocalSshTool, remoteCommand: string, progressId: string | undefined, onArchiveDelta: ((delta: number) => void) | undefined, shouldStop: () => boolean): Promise<void> {
		let lastError: unknown;
		const startAttempt = createTarRetryProgressReporter(onArchiveDelta);
		for (let attempt = 0; attempt <= LOCAL_PARALLEL_TAR_CHUNK_RETRIES; attempt++) {
			if (attempt > 0) {
				await delay(150 * attempt);
			}
			if (shouldStop()) {
				return;
			}
			try {
				await this.runNativeLocalTarUploadChunk(localRoot, chunk, connection, sshTool, remoteCommand, progressId, startAttempt());
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				lastError = error;
			}
		}
		throw new Error(`Parallel tar chunk failed after retries: ${formatTransferError(lastError)}`);
	}

	private async runNativeLocalTarZstdUploadChunk(localRoot: string, chunk: ILocalTarChunk, connection: ITurboFileSshConnectionOptions, sshTool: ILocalSshTool, zstdTool: ILocalZstdTool, remoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		await withNativeOpenSshArgs(connection, sshTool, remoteCommand, async (sshArgs, sshEnv) => {
			let tarProcess: ReturnType<typeof spawn> | undefined;
			let zstdProcess: ReturnType<typeof spawn> | undefined;
			let sshProcess: ReturnType<typeof spawn> | undefined;
			const abort = async (): Promise<void> => {
				await Promise.allSettled([
					tarProcess ? killLocalProcessTree(tarProcess) : Promise.resolve(),
					zstdProcess ? killLocalProcessTree(zstdProcess) : Promise.resolve(),
					sshProcess ? killLocalProcessTree(sshProcess) : Promise.resolve()
				]);
			};
			await this.runNativeTransferWithWatchdog(progressId, async (reportActivity, ensureActive) => {
				const charsetArgs = await this.getLocalTarCharsetArgs();
				ensureActive();
				tarProcess = spawn('tar.exe', [...charsetArgs, '-cf', '-', '-C', localRoot, '--null', '-T', chunk.listPath], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
				zstdProcess = spawn(zstdTool.executable, [`-${LOCAL_TAR_ZSTD_LEVEL}`, '-T1', '-c'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: zstdTool.env });
				sshProcess = spawn(sshTool.executable, sshArgs, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: sshEnv });
				sshProcess.stdout?.resume();
				if (!tarProcess.stdout || !zstdProcess.stdin || !zstdProcess.stdout || !sshProcess.stdin) {
					throw new Error('Parallel tar upload did not provide required pipes.');
				}
				const tarClose = waitForLocalProcessClose(tarProcess, 'parallel tar upload create');
				const zstdClose = waitForLocalProcessClose(zstdProcess, 'parallel tar upload compress');
				const sshClose = waitForLocalProcessClose(sshProcess, 'parallel tar upload extract');
				const results = await Promise.allSettled([
					tarClose,
					zstdClose,
					sshClose,
					pipeline(tarProcess.stdout, createProgressPassThrough(delta => { reportActivity(); onArchiveDelta?.(delta); }), zstdProcess.stdin),
					pipeline(zstdProcess.stdout, sshProcess.stdin)
				]);
				const failures = results.filter(result => result.status === 'rejected');
				const failure = failures.find(result => !shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(result.reason))) ?? failures[0];
				if (failure) {
					throw failure.reason;
				}
			}, abort);
		});
	}

	private async runLocalScpUpload(request: ITurboFileTransferRequest, bytes: number, onProgress?: (transferredBytes: number) => void): Promise<void> {
		if (request.target.kind !== 'ssh' || !request.target.connection) {
			throw new Error('Missing SSH target.');
		}
		const localStat = await fsp.stat(request.source.path);
		const recursive = localStat.isDirectory();
		if (!recursive && localStat.size <= LOCAL_WARM_SCP_MAX_BYTES) {
			if (await this.tryWarmLocalScpUpload(request, localStat.size, onProgress)) {
				return;
			}
			this.clearTransferDataTiming(request.progressId);
		}
		const temporaryPath = await this.withDirectorySftp(request.target, async sftp => {
			this.throwIfTransferCanceled(request.progressId);
			if (recursive) {
				await this.withDirectorySshClient(request.target, client => this.execRemote(client, `${buildPortablePosixRm(request.target.path, true)} && ${buildPortablePosixMkdir(request.target.path)}`, { progressId: request.progressId }), request.progressId).catch(async () => {
					await this.ensureRemoteDirectory(sftp, request.target.path);
				});
			} else {
				await this.ensureRemoteDirectory(sftp, getRemoteParentPath(request.target.path));
				if (sftp.mapHomePath && sftp.mapHomePath(request.target.path) !== request.target.path) {
					// SCP writes in the shell namespace. Only replace the original after verifying the SFTP view.
					await this.getRemoteFileForReplacement(sftp, request.target.path);
					return joinRemotePath(getRemoteParentPath(request.target.path), `.turbofile-${randomUUID()}.part`);
				}
				await this.unlinkRemote(sftp, request.target.path).catch(() => undefined);
			}
			return undefined;
		}, request.progressId);
		if (!temporaryPath) {
			await this.sendLocalScpPath(request, request.target.connection, request.target.path, recursive, bytes, onProgress);
			return;
		}
		try {
			await this.sendLocalScpPath(request, request.target.connection, temporaryPath, false, bytes, onProgress);
			await this.withDirectorySftp(request.target, async sftp => {
				const uploaded = await this.remoteLstat(sftp, temporaryPath);
				if (!uploaded.isFile() || uploaded.size !== localStat.size) {
					throw new Error('SCP upload size mismatch.');
				}
				await this.replaceRemoteFile(sftp, temporaryPath, request.target.path, request.progressId);
			}, request.progressId);
		} catch (error) {
			await this.withDirectorySftp(request.target, sftp => this.unlinkRemoteBestEffort(sftp, temporaryPath)).catch(() => undefined);
			throw error;
		}
	}

	private async sendLocalScpPath(request: ITurboFileTransferRequest, connection: ITurboFileSshConnectionOptions, remotePath: string, recursive: boolean, bytes: number, onProgress?: (transferredBytes: number) => void): Promise<void> {
		if (canUseNativeOpenSshScpCommand(connection)) {
			try {
				await this.uploadPathWithNativeOpenSshScp(connection, request.source.path, remotePath, recursive, 0, bytes, onProgress, request.progressId);
				return;
			} catch (error) {
				if (this.isTransferCanceled(request.progressId)) {
					throw error;
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				this.clearTransferDataTiming(request.progressId);
			}
		}
		if (recursive) {
			throw new Error('Native OpenSSH scp.exe is required for directory SCP upload.');
		}
		await this.uploadFileWithScpProtocol(connection, request.source.path, remotePath, bytes, onProgress, request.progressId);
	}

	private async runLocalScpDownload(request: ITurboFileTransferRequest, bytes: number, onProgress?: (transferredBytes: number) => void): Promise<void> {
		if (request.source.kind !== 'ssh' || !request.source.connection) {
			throw new Error('Missing SSH source.');
		}
		await ensureLocalParentDirectory(request.target.path);
		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		const recursive = sourceType === 'directory';
		if (sourceType === 'file' && bytes <= LOCAL_WARM_SCP_MAX_BYTES) {
			if (await this.tryWarmLocalScpDownload(request, bytes, onProgress)) {
				return;
			}
			this.clearTransferDataTiming(request.progressId);
		}
		if (canUseNativeOpenSshScpCommand(request.source.connection)) {
			await fsp.rm(request.target.path, { recursive, force: true }).catch(() => undefined);
			if (recursive) {
				await ensureLocalDirectory(request.target.path);
			}
			const initialLocalSize = 0;
			try {
				await this.downloadPathWithNativeOpenSshScp(request.source.connection, request.source.path, request.target.path, recursive, initialLocalSize, bytes, onProgress, request.progressId);
				return;
			} catch (error) {
				if (this.isTransferCanceled(request.progressId)) {
					throw error;
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				this.clearTransferDataTiming(request.progressId);
			}
		}
		if (recursive) {
			throw new Error('Native OpenSSH scp.exe is required for directory SCP download.');
		}
		await this.downloadFileWithScpProtocol(request.source.connection, request.source.path, request.target.path, bytes, onProgress, request.progressId);
	}

	private async tryWarmLocalScpUpload(request: ITurboFileTransferRequest, bytes: number, onProgress?: (transferredBytes: number) => void): Promise<boolean> {
		if (request.target.kind !== 'ssh' || !request.target.connection || looksLikeWindowsPath(request.target.path)) {
			return false;
		}

		let lease: IRemoteDirectorySftpSessionLease | undefined;
		try {
			lease = this.acquireReadyTransferSession(request.target, request.progressId);
			if (!lease) {
				return false;
			}
			const targetParentPath = getRemoteParentPath(request.target.path);
			const tempTargetPath = `${request.target.path}.turbofile-scp-${randomUUID()}.part`;
			const nestedTempPath = joinRemotePath(request.target.path, getTransferName(tempTargetPath));
			const quotedTarget = quotePortablePosixOperand(request.target.path);
			const cleanupTemp = `${buildPortablePosixRm(tempTargetPath, false)}; if [ -d ${quotedTarget} ]; then ${buildPortablePosixRm(nestedTempPath, false)}; fi`;
			const directoryConflictMessage = `${WARM_SCP_TARGET_DIRECTORY_CONFLICT_MARKER}: target directory already exists`;
			const directoryConflict = `printf '\\001%s\\n' ${quotePosixShellArg(directoryConflictMessage)}; printf '%s\\n' ${quotePosixShellArg(directoryConflictMessage)} >&2; exit 73`;
			const ensureTargetIsNotDirectory = `[ ! -d ${quotedTarget} ] || { ${directoryConflict}; }`;
			const commitFailedMessage = `${WARM_SCP_COMMIT_FAILED_MARKER}: remote target commit failed`;
			const commitFailed = `printf '%s\\n' ${quotePosixShellArg(commitFailedMessage)} >&2; exit 74`;
			const portableCommitTemp = `if ! mv -f ${quotePortablePosixOperand(tempTargetPath)} ${quotedTarget}; then if [ -d ${quotedTarget} ]; then ${directoryConflict}; fi; ${commitFailed}; fi`;
			const commitTemp = `if ! mv -fT ${quotePortablePosixOperand(tempTargetPath)} ${quotedTarget}; then ${ensureTargetIsNotDirectory}; ${portableCommitTemp}; fi`;
			const command = `${buildPortablePosixMkdir(targetParentPath)} && trap ${quotePosixShellArg(cleanupTemp)} 0 1 2 15 && ${ensureTargetIsNotDirectory} && scp -t ${quotePortablePosixOperand(tempTargetPath)} && ${ensureTargetIsNotDirectory} && ${commitTemp} && ${ensureTargetIsNotDirectory}`;
			await this.uploadFileWithScpProtocolOnClient(lease.session.client, command, request.source.path, request.target.path, bytes, onProgress, request.progressId, WARM_TRANSFER_CHANNEL_OPEN_TIMEOUT_MS, WARM_SCP_CONTROL_TIMEOUT_MS, WARM_SCP_WRITE_INACTIVITY_TIMEOUT_MS, LOCAL_WARM_SCP_MAX_BYTES);
			this.rememberRemoteDirectory(request.target.connection, targetParentPath);
			return true;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (error instanceof Error && (error.message.includes(WARM_SCP_TARGET_DIRECTORY_CONFLICT_MARKER)
				|| error.message.includes(WARM_SCP_COMMIT_FAILED_MARKER))) {
				throw error;
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			return false;
		} finally {
			lease?.release();
		}
	}

	private async tryWarmLocalScpDownload(request: ITurboFileTransferRequest, bytes: number, onProgress?: (transferredBytes: number) => void): Promise<boolean> {
		if (request.source.kind !== 'ssh' || !request.source.connection || looksLikeWindowsPath(request.source.path)) {
			return false;
		}

		let lease: IRemoteDirectorySftpSessionLease | undefined;
		try {
			lease = this.acquireReadyTransferSession(request.source, request.progressId);
			if (!lease) {
				return false;
			}
			await this.downloadFileWithScpProtocolOnClient(lease.session.client, `exec scp -f ${quotePortablePosixOperand(request.source.path)}`, request.target.path, bytes, onProgress, request.progressId, WARM_TRANSFER_CHANNEL_OPEN_TIMEOUT_MS, WARM_SCP_CONTROL_TIMEOUT_MS, WARM_SCP_WRITE_INACTIVITY_TIMEOUT_MS, LOCAL_WARM_SCP_MAX_BYTES);
			return true;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			return false;
		} finally {
			lease?.release();
		}
	}

	private async uploadPathWithNativeOpenSshScp(connection: ITurboFileSshConnectionOptions, localPath: string, remotePath: string, recursive: boolean, initialRemoteSize: number, expectedBytes: number, onProgress: ((transferredBytes: number) => void) | undefined, progressId?: string): Promise<void> {
		let lastActivityAt = Date.now();
		const reportActivity = (): void => { lastActivityAt = Date.now(); };
		const stopGrowthTiming = recursive
			? this.beginRemotePathGrowthTiming(progressId, { kind: 'ssh', connection, path: remotePath }, initialRemoteSize, expectedBytes, onProgress, 1000, 500, reportActivity)
			: this.beginRemoteFileGrowthTiming(progressId, connection, remotePath, initialRemoteSize, expectedBytes, onProgress, undefined, undefined, reportActivity);
		try {
			if (recursive) {
				this.markTransferDataStarted(progressId);
			}
			const sourceArg = recursive ? getNativeScpLocalDirectoryContentsPath(localPath) : localPath;
			const targetArg = recursive ? ensureTrailingRemoteSlash(remotePath) : remotePath;
			await withNativeOpenSshScpBaseArgs(connection, (args, env) => this.runCancelableLocalCommand('scp.exe', [
				...args,
				...(recursive ? ['-r'] : []),
				sourceArg,
				formatNativeScpRemoteSpec(connection, shouldPreferLegacyScpMode(connection) ? escapeLegacyScpRemotePath(targetArg) : targetArg)
			], {
				env,
				inactivityTimeoutMs: recursive ? REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS : REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS,
				inactivityMessage: localize('turbofile.nativeScpTimeout', 'SCP transfer timed out without data progress.'),
				getActivityTime: () => lastActivityAt
			}, progressId), shouldPreferLegacyScpMode(connection));
		} finally {
			stopGrowthTiming();
		}
	}

	private async downloadPathWithNativeOpenSshScp(connection: ITurboFileSshConnectionOptions, remotePath: string, localPath: string, recursive: boolean, initialLocalSize: number, expectedBytes: number, onProgress: ((transferredBytes: number) => void) | undefined, progressId?: string): Promise<void> {
		let lastActivityAt = Date.now();
		const reportActivity = (): void => { lastActivityAt = Date.now(); };
		const stopGrowthTiming = recursive
			? this.beginTransferGrowthTiming(progressId, () => getLocalPathSize(localPath), initialLocalSize, expectedBytes, onProgress, 1000, 500, 1000, reportActivity, true)
			: this.beginTransferGrowthTiming(progressId, () => fsp.stat(localPath).then(stat => stat.size), initialLocalSize, expectedBytes, onProgress, undefined, undefined, undefined, reportActivity);
		try {
			if (recursive) {
				this.markTransferDataStarted(progressId);
			}
			const sourceArg = recursive ? getRemoteDirectoryContentsPath(remotePath) : remotePath;
			await withNativeOpenSshScpBaseArgs(connection, (args, env) => this.runCancelableLocalCommand('scp.exe', [
				...args,
				...(recursive ? ['-r'] : []),
				formatNativeScpRemoteSpec(connection, shouldPreferLegacyScpMode(connection) ? escapeLegacyScpRemotePath(sourceArg) : sourceArg),
				localPath
			], {
				env,
				inactivityTimeoutMs: recursive ? REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS : REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS,
				inactivityMessage: localize('turbofile.nativeScpTimeout', 'SCP transfer timed out without data progress.'),
				getActivityTime: () => lastActivityAt
			}, progressId), shouldPreferLegacyScpMode(connection));
		} finally {
			stopGrowthTiming();
		}
	}

	private async uploadFileWithScpProtocol(connection: ITurboFileSshConnectionOptions, localPath: string, remotePath: string, expectedBytes: number, onProgress?: (transferredBytes: number) => void, progressId?: string): Promise<void> {
		const configResult = await this.createConnectConfig(connection);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		let client: ISSHClient | undefined;
		try {
			client = await this.connect(configResult.config, progressId);
			await this.uploadFileWithScpProtocolOnClient(client, `scp -t ${quotePosixShellArg(remotePath)}`, localPath, remotePath, expectedBytes, onProgress, progressId);
		} finally {
			client?.end();
		}
	}

	private async uploadFileWithScpProtocolOnClient(client: ISSHClient, command: string, localPath: string, remotePath: string, expectedBytes: number, onProgress?: (transferredBytes: number) => void, progressId?: string, channelOpenTimeoutMs = REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS, controlTimeoutMs = SFTP_REQUEST_TIMEOUT_MS, writeInactivityTimeoutMs = REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS, maximumBytes?: number): Promise<void> {
		let stream: ISSHExecStream | undefined;
		let input: ReturnType<typeof createReadStream> | undefined;
		let completed = false;
		const abortChannel = async (): Promise<void> => {
			input?.destroy();
			await abortSshExecStreamAndWait(stream);
		};
		const cancel = async (): Promise<void> => {
			await Promise.allSettled([
				abortChannel(),
				abortSshClientAndWait(client)
			]);
		};
		const waitForStage = <T>(operation: Promise<T>, timeoutMs: number | undefined, context: string): Promise<T> => {
			operation = this.waitForTransferSession(operation, progressId);
			if (timeoutMs === undefined || timeoutMs <= 0) {
				return operation;
			}
			return new Promise<T>((resolve, reject) => {
				let settled = false;
				const timer = setTimeout(() => {
					if (settled) {
						return;
					}
					settled = true;
					void abortChannel();
					reject(new Error(`SCP timed out during ${context}.`));
				}, timeoutMs);
				const finish = (callback: () => void): void => {
					if (settled) {
						return;
					}
					settled = true;
					clearTimeout(timer);
					callback();
				};
				operation.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
			});
		};
		const unregisterCancel = this.registerTransferCancelHandler(progressId, cancel);
		try {
			this.throwIfTransferCanceled(progressId);
			stream = await this.openScpExec(client, command, progressId, channelOpenTimeoutMs);
			this.throwIfTransferCanceled(progressId);
			const reader = new ScpProtocolReader(stream);
			const closePromise = waitForScpClose(stream);
			void closePromise.catch(() => undefined);
			const stat = await fsp.stat(localPath);
			const totalBytes = stat.size;
			if (maximumBytes !== undefined && totalBytes > maximumBytes) {
				throw new Error(`SCP warm upload exceeded its ${maximumBytes}-byte limit.`);
			}
			void expectedBytes;
			let transferredBytes = 0;

			try {
				await waitForStage(readScpResponse(reader, 'start upload'), controlTimeoutMs, 'start upload acknowledgement');
			} catch (error) {
				try {
					await waitForStage(closePromise, controlTimeoutMs, 'failed upload remote close');
				} catch (closeError) {
					if (error instanceof Error && error.message.includes(WARM_SCP_TARGET_DIRECTORY_CONFLICT_MARKER)
						&& (!(closeError instanceof Error) || !closeError.message.includes(WARM_SCP_TARGET_DIRECTORY_CONFLICT_MARKER))) {
						throw error;
					}
					throw closeError;
				}
				throw error;
			}
			await waitForStage(writeScpData(stream, `C${formatScpMode(stat.mode)} ${totalBytes} ${sanitizeScpFileName(getTransferName(remotePath) || basename(localPath))}\n`), writeInactivityTimeoutMs, 'upload header write');
			await waitForStage(readScpResponse(reader, 'upload header'), controlTimeoutMs, 'upload header acknowledgement');

			if (totalBytes > 0) {
				input = createReadStream(localPath, { highWaterMark: 1024 * 1024, end: totalBytes - 1 });
				for await (const chunk of input) {
					this.throwIfTransferCanceled(progressId);
					const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
					this.markTransferDataStarted(progressId);
					await waitForStage(writeScpData(stream, buffer), writeInactivityTimeoutMs, 'file data write');
					transferredBytes += buffer.byteLength;
					onProgress?.(Math.min(transferredBytes, totalBytes));
				}
			}
			if (transferredBytes !== totalBytes) {
				throw new Error(`SCP source changed while uploading: expected ${totalBytes} bytes, read ${transferredBytes}.`);
			}

			await waitForStage(writeScpData(stream, Buffer.from([0])), writeInactivityTimeoutMs, 'upload completion write');
			await waitForStage(readScpResponse(reader, 'complete upload'), controlTimeoutMs, 'upload completion acknowledgement');
			stream.end();
			await waitForStage(closePromise, controlTimeoutMs, 'remote close');
			this.throwIfTransferCanceled(progressId);
			completed = true;
		} finally {
			unregisterCancel();
			if (!completed) {
				await abortChannel();
			}
		}
	}

	private async downloadFileWithScpProtocol(connection: ITurboFileSshConnectionOptions, remotePath: string, localPath: string, expectedBytes: number, onProgress?: (transferredBytes: number) => void, progressId?: string): Promise<void> {
		const configResult = await this.createConnectConfig(connection);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		let client: ISSHClient | undefined;
		try {
			client = await this.connect(configResult.config, progressId);
			await this.downloadFileWithScpProtocolOnClient(client, `scp -f ${quotePosixShellArg(remotePath)}`, localPath, expectedBytes, onProgress, progressId);
		} finally {
			client?.end();
		}
	}

	private async downloadFileWithScpProtocolOnClient(client: ISSHClient, command: string, localPath: string, expectedBytes: number, onProgress?: (transferredBytes: number) => void, progressId?: string, channelOpenTimeoutMs = REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS, controlTimeoutMs = SFTP_REQUEST_TIMEOUT_MS, dataInactivityTimeoutMs = REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS, maximumBytes?: number): Promise<void> {
		const tempPath = `${localPath}.turbofile-scp-${randomUUID()}.part`;
		let stream: ISSHExecStream | undefined;
		let output: Awaited<ReturnType<typeof fsp.open>> | undefined;
		let completed = false;
		let dataStageActive = false;
		let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
		let rejectInactivity: ((error: Error) => void) | undefined;
		let inactivitySettled = false;
		const abortChannel = (): Promise<void> => {
			return abortSshExecStreamAndWait(stream);
		};
		const cancel = async (): Promise<void> => {
			await Promise.allSettled([
				abortChannel(),
				abortSshClientAndWait(client)
			]);
		};
		const waitForStage = <T>(operation: Promise<T>, timeoutMs: number | undefined, context: string): Promise<T> => {
			operation = this.waitForTransferSession(operation, progressId);
			if (timeoutMs === undefined || timeoutMs <= 0) {
				return operation;
			}
			return new Promise<T>((resolve, reject) => {
				let settled = false;
				const timer = setTimeout(() => {
					if (settled) {
						return;
					}
					settled = true;
					void abortChannel();
					reject(new Error(`SCP timed out during ${context}.`));
				}, timeoutMs);
				const finish = (callback: () => void): void => {
					if (settled) {
						return;
					}
					settled = true;
					clearTimeout(timer);
					callback();
				};
				operation.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
			});
		};
		const clearInactivityWatchdog = (): void => {
			if (inactivityTimer) {
				clearTimeout(inactivityTimer);
				inactivityTimer = undefined;
			}
		};
		const resetInactivityWatchdog = (): void => {
			if (!dataStageActive || dataInactivityTimeoutMs === undefined || dataInactivityTimeoutMs <= 0) {
				return;
			}
			clearInactivityWatchdog();
			inactivityTimer = setTimeout(() => {
				if (!dataStageActive || inactivitySettled) {
					return;
				}
				inactivitySettled = true;
				void abortChannel();
				rejectInactivity?.(new Error('SCP download stalled without data progress.'));
			}, dataInactivityTimeoutMs);
		};
		const inactivityFailure = new Promise<never>((_resolve, reject) => rejectInactivity = reject);
		void inactivityFailure.catch(() => undefined);
		const unregisterCancel = this.registerTransferCancelHandler(progressId, cancel);
		try {
			this.throwIfTransferCanceled(progressId);
			await ensureLocalParentDirectory(localPath);
			stream = await this.openScpExec(client, command, progressId, channelOpenTimeoutMs);
			this.throwIfTransferCanceled(progressId);
			const reader = new ScpProtocolReader(stream, resetInactivityWatchdog);
			const closePromise = waitForScpClose(stream);
			void closePromise.catch(() => undefined);

			await waitForStage(writeScpData(stream, Buffer.from([0])), controlTimeoutMs, 'download request write');
			const header = await waitForStage(readScpFileHeader(reader, stream), controlTimeoutMs, 'download header');
			if (maximumBytes !== undefined && header.size > maximumBytes) {
				throw new Error(`SCP warm download exceeded its ${maximumBytes}-byte limit.`);
			}
			const totalBytes = header.size;
			void expectedBytes;
			await waitForStage(writeScpData(stream, Buffer.from([0])), controlTimeoutMs, 'download header acknowledgement');

			output = await fsp.open(tempPath, 'wx', 0o600);
			let transferredBytes = 0;
			dataStageActive = totalBytes > 0;
			resetInactivityWatchdog();
			const readPayload = async (): Promise<void> => {
				while (transferredBytes < totalBytes) {
					this.throwIfTransferCanceled(progressId);
					const chunk = await reader.readBytes(Math.min(1024 * 1024, totalBytes - transferredBytes));
					this.throwIfTransferCanceled(progressId);
					let written = 0;
					while (written < chunk.byteLength) {
						this.throwIfTransferCanceled(progressId);
						const result = await output!.write(chunk, written, chunk.byteLength - written, null);
						if (result.bytesWritten <= 0) {
							throw new Error('SCP download could not write the local temporary file.');
						}
						written += result.bytesWritten;
					}
					this.markTransferDataStarted(progressId);
					transferredBytes += chunk.byteLength;
					onProgress?.(transferredBytes);
				}
				await output!.close();
				output = undefined;
			};
			try {
				await this.waitForTransferSession(dataStageActive ? Promise.race([readPayload(), inactivityFailure]) : readPayload(), progressId);
			} finally {
				dataStageActive = false;
				clearInactivityWatchdog();
			}

			await waitForStage(readScpResponse(reader, 'complete download'), controlTimeoutMs, 'download completion acknowledgement');
			await waitForStage(writeScpData(stream, Buffer.from([0])), controlTimeoutMs, 'download completion write');
			stream.end();
			await waitForStage(closePromise, controlTimeoutMs, 'remote close');
			this.throwIfTransferCanceled(progressId);
			await fsp.rename(tempPath, localPath);
			completed = true;
		} finally {
			dataStageActive = false;
			clearInactivityWatchdog();
			unregisterCancel();
			await output?.close().catch(() => undefined);
			output = undefined;
			if (!completed) {
				await abortChannel();
				await fsp.rm(tempPath, { force: true }).catch(() => undefined);
			}
		}
	}

	private openScpExec(client: ISSHClient, command: string, progressId?: string, channelOpenTimeoutMs?: number): Promise<ISSHExecStream> {
		return new Promise((resolve, reject) => {
			let settled = false;
			let channelTimeout: ReturnType<typeof setTimeout> | undefined;
			let unregisterCancel: () => void = () => undefined;
			const finish = (callback: () => void): boolean => {
				if (settled) {
					return false;
				}
				settled = true;
				if (channelTimeout) {
					clearTimeout(channelTimeout);
				}
				unregisterCancel();
				callback();
				return true;
			};
			unregisterCancel = this.registerTransferCancelHandler(progressId, () => {
				finish(() => reject(new TurboFileTransferCanceledError()));
			});
			if (this.isTransferCanceled(progressId)) {
				finish(() => reject(new TurboFileTransferCanceledError()));
				return;
			}
			if (channelOpenTimeoutMs !== undefined && channelOpenTimeoutMs > 0) {
				channelTimeout = setTimeout(() => {
					finish(() => reject(new Error(`SCP timed out while waiting for an SSH exec channel.`)));
				}, channelOpenTimeoutMs);
			}
			try {
				client.exec(command, (error, stream) => {
					if (settled) {
						if (stream) {
							try {
								stream.close?.();
							} catch {
								// Best-effort cleanup only.
							}
							try {
								if (typeof stream.destroy === 'function') {
									stream.destroy();
								}
							} catch {
								// Best-effort cleanup only.
							}
						}
						return;
					}
					finish(() => {
						if (error) {
							reject(error);
							return;
						}
						const diagnostics = { stderr: '' };
						SCP_EXEC_DIAGNOSTICS.set(stream, diagnostics);
						stream.stderr.on('data', data => {
							diagnostics.stderr += data.toString();
						});
						stream.on('error', reject);
						resolve(stream);
					});
				});
			} catch (error) {
				finish(() => reject(error));
			}
		});
	}

	private async runLocalRsyncUpload(request: ITurboFileTransferRequest, expectedBytes: number, onProgressOutput?: (chunk: string) => void): Promise<void> {
		if (request.target.kind !== 'ssh' || !request.target.connection) {
			throw new Error('Missing SSH target.');
		}
		void expectedBytes;
		const connection = request.target.connection;
		const tool = await resolveLocalRsyncTool();
		const sourceIsDirectory = (await fsp.stat(request.source.path)).isDirectory();
		const mkdirTargetPath = sourceIsDirectory ? request.target.path : getRemoteParentPath(request.target.path);
		const sourcePath = toRsyncLocalPath(request.source.path, tool.pathFlavor);
		await withLocalRsyncSshEnvironment(connection, tool, (env, identityPath) => {
			return this.runCancelableLocalCommand(tool.executable, [
				...buildLocalRsyncOptionArgs(true),
				buildRsyncPathWithMkdirOption(mkdirTargetPath),
				'-e',
				buildLocalRsyncSshTransport(connection, tool.sshExecutable, identityPath),
				sourceIsDirectory ? ensureTrailingRemoteSlash(sourcePath) : sourcePath,
				formatRsyncRemoteSpec(connection, request.target.path)
			], {
				env,
				onStdout: onProgressOutput,
				onStderr: onProgressOutput,
				inactivityTimeoutMs: LOCAL_RSYNC_STALL_TIMEOUT_MS,
				inactivityMessage: `Local rsync upload produced no output for ${LOCAL_RSYNC_STALL_TIMEOUT_MS} ms.`
			}, request.progressId);
		});
	}

	private async runLocalRsyncDownload(request: ITurboFileTransferRequest, expectedBytes: number, onProgressOutput?: (chunk: string) => void): Promise<void> {
		if (request.source.kind !== 'ssh' || !request.source.connection) {
			throw new Error('Missing SSH source.');
		}
		void expectedBytes;
		const connection = request.source.connection;
		const tool = await resolveLocalRsyncTool();
		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		const sourceIsDirectory = sourceType === 'directory';
		if (sourceIsDirectory) {
			await ensureLocalDirectory(request.target.path);
		} else {
			await ensureLocalParentDirectory(request.target.path);
		}
		await withLocalRsyncSshEnvironment(connection, tool, (env, identityPath) => {
			return this.runCancelableLocalCommand(tool.executable, [
				...buildLocalRsyncOptionArgs(true),
				'-e',
				buildLocalRsyncSshTransport(connection, tool.sshExecutable, identityPath),
				formatRsyncRemoteSpec(connection, sourceIsDirectory ? ensureTrailingRemoteSlash(request.source.path) : request.source.path),
				toRsyncLocalPath(request.target.path, tool.pathFlavor)
			], {
				env,
				onStdout: onProgressOutput,
				onStderr: onProgressOutput,
				inactivityTimeoutMs: LOCAL_RSYNC_STALL_TIMEOUT_MS,
				inactivityMessage: `Local rsync download produced no output for ${LOCAL_RSYNC_STALL_TIMEOUT_MS} ms.`
			}, request.progressId);
		});
	}

	async transferBatch(request: ITurboFileBatchTransferRequest): Promise<ITurboFileBatchTransferResult> {
		if (request.operation === 'move' && !request.progressId) {
			request = { ...request, progressId: `turbofile-move-${randomUUID()}` };
		}
		const startedAt = Date.now();
		const strategy = getTransferStrategy(request.source, request.targetDirectory);
		const items = request.items.filter(item => !!item.sourcePath && !!item.targetName);
		if (request.progressId) {
			this.transferCancellationRequests.delete(request.progressId);
		}
		const scheduling = getBatchTransferSchedulingSnapshot(request, items, this.transferScheduler);
		const scheduledRequest: ITurboFileBatchTransferRequest = { ...request, schedulerConcurrency: scheduling.workerLimit };
		try {
			let result = await this.transferBatchCore(scheduledRequest);
			if (!result.ok) {
				const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
				const completed = Math.max(result.completed, Math.min(items.length, progress?.completedItems ?? 0));
				result = { ...result, strategy: progress?.strategy ?? result.strategy, bytes: Math.max(result.bytes, progress?.lastBytes ?? 0), completed, failed: Math.max(0, result.failed - (completed - result.completed)) };
			}
			this.recordTransferSchedulingResult(request.source, request.targetDirectory, result);
			if (result.ok && request.progressId && !this.transferProgressSnapshots.get(request.progressId)?.complete) {
				this.fireTransferProgress(request, result.bytes, result.bytes, 'complete', 'Transfer completed.', true, { strategy: result.strategy, completedItems: result.completed, totalItems: items.length });
			}
			if (!result.ok) {
				this.fireTransferProgress(request, result.bytes, Math.max(result.bytes, request.expectedBytes ?? 0), 'transfer', result.message, true, {
					strategy: result.strategy,
					completedItems: result.completed,
					totalItems: items.length,
					state: result.canceled ? 'canceled' : 'failed'
				});
			}
			return result;
		} catch (error) {
			this.recordTransferSchedulingFailure(request.source, request.targetDirectory, error);
			const canceled = !(error instanceof TurboFileRemoteCancellationError) && (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId));
			const message = canceled ? TRANSFER_CANCELED_MESSAGE : formatTransferError(error);
			const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
			const actualStrategy = progress?.strategy ?? strategy;
			const bytes = progress?.lastBytes ?? 0;
			const completed = Math.min(items.length, progress?.completedItems ?? 0);
			this.fireTransferProgress(request, bytes, Math.max(bytes, request.expectedBytes ?? 0), 'transfer', message, true, {
				strategy: actualStrategy,
				completedItems: completed,
				totalItems: items.length,
				state: canceled ? 'canceled' : 'failed'
			});
			if (request.progressId) {
				this.transferCancellationRequests.delete(request.progressId);
				this.transferCancelHandlers.delete(request.progressId);
			}
			this.scheduleTransferProgressCleanup(request.progressId);
			const failedItem = items[completed] ?? items[0];
			const result = this.createBatchTransferResult(false, actualStrategy, bytes, message, completed, items.length - completed, canceled || !failedItem ? [] : [{
				name: failedItem.displayName ?? failedItem.targetName,
				path: failedItem.sourcePath,
				message
			}], startedAt, request.progressId, canceled);
			return result;
		} finally {
			if (request.progressId) {
				this.progressScans.finish(request.progressId);
			}
		}
	}

	private async transferBatchCore(request: ITurboFileBatchTransferRequest): Promise<ITurboFileBatchTransferResult> {
		const startedAt = Date.now();
		const strategy = getTransferStrategy(request.source, request.targetDirectory);
		const items = request.items.filter(item => !!item.sourcePath && !!item.targetName);
		const operation = request.operation === 'move' ? 'move' : 'copy';
		if (!items.length) {
			return this.createBatchTransferResult(false, strategy, 0, 'No transfer items.', 0, 0, [], startedAt, request.progressId);
		}

		const expectedBytes = this.getBatchExpectedBytes(request, items);
		const sourceType: TurboFileFileType | undefined = items.some(item => item.sourceType === 'directory') ? 'directory' : items[0]?.sourceType;
		const transferPlan = resolveTransferPlan({ source: request.source, target: request.targetDirectory, sourceType, itemCount: items.length, strategyHint: request.strategyHint, attemptProtocol: request.attemptProtocol });
		const initialAttempt = transferPlan.attempts[0];
		const initialStrategy = transferAttemptToDirectionalStrategy(request.source, request.targetDirectory, initialAttempt);
		const sshToSsh = request.source.kind === 'ssh' && request.targetDirectory.kind === 'ssh';
		const initialIsRsync = initialAttempt?.protocol === 'rsync' && !sshToSsh;
		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, initialIsRsync ? 0 : expectedBytes, initialIsRsync ? 'transfer' : 'prepare', initialIsRsync ? 'Starting batch rsync transfer.' : 'Preparing batch transfer.', true, {
				...(initialIsRsync ? { strategy: initialStrategy } : {}),
				completedItems: 0,
				totalItems: items.length,
				currentName: items[0].displayName ?? items[0].targetName
			});

			const sameLocal = request.source.kind === 'local' && request.targetDirectory.kind === 'local';
			const sameRemote = request.source.kind === 'ssh'
				&& request.targetDirectory.kind === 'ssh'
				&& !!request.source.connection
				&& !!request.targetDirectory.connection
				&& isSameSshConnection(request.source.connection, request.targetDirectory.connection);

			if (sameLocal) {
				return await this.runLocalNativeBatchTransfer(request, items, operation, expectedBytes, startedAt);
			}
			if (sameRemote) {
				return await this.runSameRemoteNativeBatchTransfer(request, items, operation, expectedBytes, startedAt);
			}
			if (operation === 'move' && request.progressId) {
				this.fireTransferProgress(request, 0, expectedBytes, 'prepare', localize('turbofile.moveCapture', 'Recording source metadata for safe move cleanup.'), true);
				this.batchMoveSnapshots.set(request.progressId, await this.captureBatchMoveSources(request.source, items, request.progressId));
			}

			if (request.source.kind === 'ssh' && request.targetDirectory.kind === 'ssh') {
				return await this.runSshToSshBatchTransferPlan(request, items, operation, expectedBytes, startedAt);
			}

			const shouldTryTar = transferPlan.attempts.some(attempt => attempt.protocol === 'tar');
			const shouldFallbackFromTar = shouldTryTar && transferPlan.attempts.some(attempt => attempt.protocol === 'sftp');
			let tarBatch: ITurboFileBatchTransferResult | undefined;
			let tarFailure: unknown;
			if (shouldTryTar) {
				try {
					tarBatch = await this.tryBatchTarTransfer(request, items, 'copy', expectedBytes, startedAt);
				} catch (error) {
					if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
						throw new TurboFileTransferCanceledError();
					}
					if (!shouldFallbackFromTar || !shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
						throw error;
					}
					tarFailure = error;
				}
			}
			this.throwIfTransferCanceled(request.progressId);
			if (tarBatch && (tarBatch.ok || tarBatch.completed === items.length)) {
				if (operation === 'move' && tarBatch.ok && tarBatch.completed === items.length) {
					const cleanupFailures = await this.deleteBatchSources(request.source, items, request.progressId);
					if (cleanupFailures.length) {
						return this.createBatchTransferResult(false, tarBatch.strategy, tarBatch.bytes, `Batch transfer completed, but source cleanup failed for ${cleanupFailures.length} item(s).`, items.length, cleanupFailures.length, cleanupFailures, startedAt, request.progressId);
					}
				}
				return tarBatch;
			}
			if (shouldFallbackFromTar) {
				const sftpRequest = forceBatchTransferProtocol(request, 'sftp');
				const detail = tarFailure
					? localize('turbofile.batchTarFallbackCause', 'Tar transfer failed; switching to SFTP: {0}', formatTransferError(tarFailure))
					: localize('turbofile.batchTarUnavailable', 'Tar transfer unavailable; preparing SFTP fallback.');
				this.fireTransferProgress(sftpRequest, 0, expectedBytes, 'prepare', detail, true, {
					strategy: getTransferStrategy(sftpRequest.source, sftpRequest.targetDirectory),
					state: 'fallback',
					completedItems: 0,
					totalItems: items.length,
					currentName: items[0]?.displayName ?? items[0]?.targetName
				});
				const fallback = await this.runConcurrentBatchTransfer(sftpRequest, items, operation, expectedBytes, startedAt, true);
				this.clearRemoteDirectoryListingCache(request.targetDirectory);
				return fallback;
			}

			const localRsyncBatch = await this.tryLocalBatchRsyncTransfer(request, items, operation, expectedBytes, startedAt);
			this.throwIfTransferCanceled(request.progressId);
			if (localRsyncBatch && (localRsyncBatch.ok || localRsyncBatch.completed === items.length)) {
				return localRsyncBatch;
			}

			const fallback = await this.runConcurrentBatchTransfer(request, items, operation, expectedBytes, startedAt, false);
			this.clearRemoteDirectoryListingCache(request.targetDirectory);
			return fallback;
		} catch (error) {
			const canceled = !(error instanceof TurboFileRemoteCancellationError) && (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId));
			return this.createBatchTransferResult(false, strategy, 0, canceled ? TRANSFER_CANCELED_MESSAGE : formatTransferError(error), 0, items.length, canceled ? [] : [{
				name: items[0].displayName ?? items[0].targetName,
				path: items[0].sourcePath,
				message: formatTransferError(error)
			}], startedAt, request.progressId, canceled);
		} finally {
			if (request.progressId) {
				this.transferCancellationRequests.delete(request.progressId);
				this.transferCancelHandlers.delete(request.progressId);
				this.batchMoveSnapshots.delete(request.progressId);
			}
			this.scheduleTransferProgressCleanup(request.progressId);
		}
	}

	private getBatchExpectedBytes(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[]): number {
		const explicit = Math.max(0, request.expectedBytes ?? 0);
		if (explicit > 0) {
			return explicit;
		}
		// A subtotal for listed files must never cap a batch that also contains
		// unmeasured folders. The renderer resolves the complete selection separately.
		let total = 0;
		for (const item of items) {
			if (item.expectedBytes === undefined || item.expectedBytes < 0 || (item.sourceType !== 'file' && item.expectedBytes === 0)) {
				return 0;
			}
			total += item.expectedBytes;
		}
		return total;
	}

	private getInitialBatchTransferAttempt(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[]): ITurboFileTransferAttempt | undefined {
		const sourceType: TurboFileFileType | undefined = items.some(item => item.sourceType === 'directory') ? 'directory' : items[0]?.sourceType;
		return resolveTransferPlan({
			source: request.source,
			target: request.targetDirectory,
			sourceType,
			itemCount: items.length,
			strategyHint: request.strategyHint,
			attemptProtocol: request.attemptProtocol
		}).attempts[0];
	}

	private async runSshToSshBatchTransferPlan(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', expectedBytes: number, startedAt: number, preparedDirectRoute?: IPreparedDirectRoute): Promise<ITurboFileBatchTransferResult> {
		const sourceType = items.some(item => item.sourceType === 'directory') ? 'directory' : items[0]?.sourceType;
		let plan = resolveTransferPlan({
			source: request.source,
			target: request.targetDirectory,
			sourceType,
			itemCount: items.length,
			strategyHint: request.strategyHint,
			attemptProtocol: request.attemptProtocol
		});
		const preparedDirectRoutes = new Map<ITurboFileTransferAttempt, IPreparedDirectRoute>();
		if (request.strategyHint !== 'relay' && plan.attempts.some(attempt => attempt.route === 'direct')) {
			const selected = await this.resolveOrPrepareDirectAttempts(request.source, request.targetDirectory, plan.attempts, preparedDirectRoute, request.progressId);
			for (const prepared of selected) {
				preparedDirectRoutes.set(prepared.attempt, prepared.preparedRoute);
			}
			plan = {
				attempts: selected.length
					? [...selected.map(prepared => prepared.attempt), ...plan.attempts.filter(attempt => attempt.route === 'relay')]
					: resolveTransferPlan({
						source: request.source,
						target: request.targetDirectory,
						sourceType,
						itemCount: items.length,
						strategyHint: 'relay',
						attemptProtocol: request.attemptProtocol
					}).attempts
			};
		}
		const failures: ITurboFileBatchTransferFailure[] = [];
		const result = await runTurboFileBatchTransferFlow({
			attempts: plan.attempts,
			operation,
			totalItems: items.length,
			runAttempt: async attempt => {
				this.throwIfTransferCanceled(request.progressId);
				const selectedPreparedRoute = preparedDirectRoutes.get(attempt);
				this.fireTransferProgress(request, 0, attempt.protocol === 'rsync' ? 0 : expectedBytes, attempt.route === 'relay' ? 'relay-upload' : 'transfer', `Starting batch ${attempt.protocol} ${attempt.route} transfer.`, true, {
					strategy: transferAttemptToStrategy(attempt),
					route: attempt.route === 'relay' ? 'relay' : selectedPreparedRoute?.route,
					completedItems: 0,
					totalItems: items.length,
					currentName: items[0]?.displayName ?? items[0]?.targetName
				});
				const attemptResult = await this.runSshToSshBatchTransferAttempt(request, items, expectedBytes, startedAt, attempt, selectedPreparedRoute);
				this.throwIfTransferCanceled(request.progressId);
				return attemptResult;
			},
			cleanupSources: () => this.deleteBatchSources(request.source, items, request.progressId),
			createCleanupFailureResult: (successfulResult, cleanupFailures) => this.createBatchTransferResult(false, successfulResult.strategy, successfulResult.bytes, `Batch transfer completed, but source cleanup failed for ${cleanupFailures.length} item(s).`, items.length, cleanupFailures.length, [...cleanupFailures], startedAt, request.progressId),
			onIncompleteResult: incompleteResult => failures.push(...incompleteResult.failures),
			onAttemptError: (error, attempt, nextAttempt) => {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				failures.push({
					name: items[0]?.displayName ?? items[0]?.targetName ?? 'batch',
					path: items[0]?.sourcePath ?? request.source.path,
					message: `${attempt.protocol} ${attempt.route}: ${formatTransferError(error)}`
				});
				const selectedPreparedRoute = preparedDirectRoutes.get(attempt);
				if (attempt.route === 'direct' && selectedPreparedRoute && shouldInvalidatePreparedDirectRoute(error)) {
					this.forgetDirectScpProbeRoute(request.source, request.targetDirectory, selectedPreparedRoute.probeProtocol, selectedPreparedRoute.route, selectedPreparedRoute.generation);
				}
				if (nextAttempt) {
					const directFallback = attempt.route === 'direct' && nextAttempt.route === 'relay' ? getDirectFallbackProgress(error) : undefined;
					const nextPreparedRoute = preparedDirectRoutes.get(nextAttempt);
					this.fireTransferProgress(request, 0, nextAttempt.protocol === 'rsync' ? 0 : expectedBytes, nextAttempt.route === 'relay' ? 'relay-upload' : 'transfer', `${formatTransferError(error)}; ${directFallback ? directFallback.detail : `Falling back to batch ${nextAttempt.protocol} ${nextAttempt.route}.`}`, true, {
						strategy: transferAttemptToStrategy(nextAttempt),
						state: 'fallback',
						route: nextAttempt.route === 'relay' ? 'relay' : nextPreparedRoute?.route,
						...(directFallback ? { directFallbackReason: directFallback.directFallbackReason } : {}),
						completedItems: 0,
						totalItems: items.length,
						currentName: items[0]?.displayName ?? items[0]?.targetName
					});
				}
			}
		});
		if (result) {
			return result;
		}
		return this.createBatchTransferResult(false, transferAttemptToStrategy(plan.attempts[0]), 0, failures[0]?.message ?? 'Batch transfer unavailable.', 0, items.length, failures.length ? failures : items.map(item => ({
			name: item.displayName ?? item.targetName,
			path: item.sourcePath,
			message: 'No transfer attempt was available.'
		})), startedAt, request.progressId);
	}

	private async runSshToSshBatchTransferAttempt(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], expectedBytes: number, startedAt: number, attempt: ITurboFileTransferAttempt, preparedDirectRoute?: IPreparedDirectRoute): Promise<ITurboFileBatchTransferResult | undefined> {
		if (attempt.protocol === 'rsync') {
			return attempt.route === 'direct'
				? await this.tryDirectBatchRsyncTransfer(request, items, expectedBytes, startedAt, true, preparedDirectRoute?.route)
				: attempt.route === 'relay'
					? await this.tryTunneledBatchRsyncRelayTransfer(request, items, expectedBytes, startedAt, true)
					: undefined;
		}
		if (attempt.protocol === 'tar') {
			return this.tryBatchTarTransfer({
				...request,
				strategyHint: attempt.route === 'relay' ? 'relay' : 'direct'
			}, items, 'copy', expectedBytes, startedAt, true, preparedDirectRoute?.route);
		}
		const attemptRequest = forceBatchTransferProtocol(request, attempt.protocol);
		return this.runConcurrentBatchTransfer({
			...attemptRequest,
			strategyHint: attempt.route === 'relay' ? 'relay' : 'direct'
		}, items, 'copy', expectedBytes, startedAt, false, preparedDirectRoute);
	}

	private async runLocalNativeBatchTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', expectedBytes: number, startedAt: number): Promise<ITurboFileBatchTransferResult> {
		const totalBytes = Math.max(0, expectedBytes);
		this.fireTransferProgress(request, 0, totalBytes, 'transfer', operation === 'move' ? 'Moving locally.' : 'Copying locally.', true, {
			strategy: 'local-copy',
			completedItems: 0,
			totalItems: items.length,
			currentName: items[0]?.displayName ?? items[0]?.targetName
		});
		const sources = items.map(item => item.sourcePath);
		let transferredBytes = 0;
		if (operation === 'copy') {
			await ensureLocalDirectory(request.targetDirectory.path);
			for (const [index, item] of items.entries()) {
				this.throwIfTransferCanceled(request.progressId);
				const currentName = item.displayName ?? item.targetName;
				const progressBytes = totalBytes > 0 ? Math.min(transferredBytes, totalBytes) : transferredBytes;
				this.fireTransferProgress(request, progressBytes, totalBytes, 'transfer', 'Copying locally.', index === 0, {
					strategy: 'local-copy',
					completedItems: index,
					totalItems: items.length,
					currentName
				});
				await this.copyLocalPath(item.sourcePath, this.joinBatchTargetPath(request.targetDirectory, item.targetName), delta => {
					this.throwIfTransferCanceled(request.progressId);
					transferredBytes += delta;
					const progressBytes = totalBytes > 0 ? Math.min(transferredBytes, totalBytes) : transferredBytes;
					this.fireTransferProgress(request, progressBytes, totalBytes, 'transfer', 'Copying locally.', false, {
						strategy: 'local-copy',
						completedItems: index,
						totalItems: items.length,
						currentName
					});
				}, request.progressId);
				const completedBytes = totalBytes > 0 ? Math.min(transferredBytes, totalBytes) : transferredBytes;
				this.fireTransferProgress(request, completedBytes, totalBytes, 'transfer', 'Copying locally.', false, {
					strategy: 'local-copy',
					completedItems: index + 1,
					totalItems: items.length,
					currentName
				});
			}
		} else if (platform() === 'win32' || looksLikeWindowsPath(request.targetDirectory.path) || sources.some(looksLikeWindowsPath)) {
			await ensureLocalDirectory(request.targetDirectory.path);
			this.markTransferDataStarted(request.progressId);
			let movedBytes = 0;
			const completedMoves: Array<{ readonly sourcePath: string; readonly targetPath: string }> = [];
			try {
				for (const [index, item] of items.entries()) {
					this.throwIfTransferCanceled(request.progressId);
					const currentName = item.displayName ?? item.targetName;
					const targetPath = this.joinBatchTargetPath(request.targetDirectory, item.targetName);
					let copiedBytes = 0;
					await this.moveLocalPathNative(item.sourcePath, targetPath, request.progressId, delta => {
						copiedBytes += delta;
						const progressBytes = movedBytes + copiedBytes;
						this.fireTransferProgress(request, totalBytes > 0 ? Math.min(progressBytes, totalBytes) : progressBytes, totalBytes, 'transfer', 'Moving locally.', false, {
							strategy: 'local-copy',
							completedItems: index,
							totalItems: items.length,
							currentName
						});
					});
					completedMoves.push({ sourcePath: item.sourcePath, targetPath });
					movedBytes += Math.max(copiedBytes, item.expectedBytes ?? 0);
					transferredBytes = movedBytes;
					this.fireTransferProgress(request, totalBytes > 0 ? Math.min(movedBytes, totalBytes) : movedBytes, totalBytes, 'transfer', 'Moving locally.', false, {
						strategy: 'local-copy',
						completedItems: index + 1,
						totalItems: items.length,
						currentName
					});
				}
			} catch (error) {
				await this.rollbackLocalMoves(completedMoves);
				throw error;
			}
		} else {
			await ensureLocalParentDirectory(this.joinBatchTargetPath(request.targetDirectory, items[0].targetName));
			await ensureLocalDirectory(request.targetDirectory.path);
			const plan = createPosixNativeBatchTransferPlan(items, request.targetDirectory.path, operation);
			this.markTransferDataStarted(request.progressId);
			await this.runCancelableLocalCommand('sh', ['-c', plan.command], {
				input: plan.input,
				onStderr: createRemoteCopyProgressReader(bytes => {
					if (bytes > transferredBytes) {
						transferredBytes = bytes;
						this.fireTransferProgress(request, bytes, totalBytes, 'transfer', 'Moving locally.', false, { strategy: 'local-copy' });
					}
				}),
				inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
				inactivityMessage: 'Local POSIX batch move produced no progress.'
			}, request.progressId);
		}
		this.throwIfTransferCanceled(request.progressId);
		const resultBytes = Math.max(transferredBytes, totalBytes);
		this.fireTransferProgress(request, resultBytes, totalBytes, 'complete', 'Batch local transfer completed.', true, {
			strategy: 'local-copy',
			completedItems: items.length,
			totalItems: items.length
		});
		return this.createBatchTransferResult(true, operation === 'move' ? 'local-copy' : 'local-copy', resultBytes, 'Batch local transfer completed.', items.length, 0, [], startedAt, request.progressId);
	}

	private async runSameRemoteNativeBatchTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', expectedBytes: number, startedAt: number): Promise<ITurboFileBatchTransferResult> {
		let copiedBytes = 0;
		let observedBytes = 0;
		let lastActivityAt = Date.now();
		const reportActivity = (): void => { lastActivityAt = Date.now(); };
		const monitoredOptions: IRemoteExecOptions = {
			progressId: request.progressId,
			inactivityTimeoutMs: REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS,
			inactivityMessage: localize('turbofile.remoteBatchTimeout', 'Remote batch transfer timed out without activity.'),
			getActivityTime: () => lastActivityAt
		};
		const runObservedTransfer = async (run: (options: IRemoteExecOptions) => Promise<void>, nativeCounters: boolean): Promise<void> => {
			lastActivityAt = Date.now();
			const measured = await this.monitorRemoteBatchNativeCopy(request, items, expectedBytes,
				onStderr => run({ ...monitoredOptions, onStderr }), reportActivity, nativeCounters);
			observedBytes = Math.max(observedBytes, measured);
		};
		this.fireTransferProgress(request, 0, expectedBytes, 'transfer', operation === 'move' ? 'Moving on remote host.' : 'Copying on remote host.', true, {
			strategy: 'remote-copy',
			completedItems: 0,
			totalItems: items.length,
			currentName: items[0]?.displayName ?? items[0]?.targetName
		});
		const sources = items.map(item => item.sourcePath);
		this.markTransferDataStarted(request.progressId);
		const runPosixPlan = (command: string, input: Uint8Array, options: IRemoteExecOptions): Promise<void> => this.withDirectorySshClient(request.source, client => {
			const run = async (control?: TurboFileRemoteProcessControl, beforeAbort?: () => Promise<void>): Promise<void> => {
				await this.execRemoteWithInput(client, control?.wrap(command) ?? command, input, {
					...options,
					progressId: control ? undefined : request.progressId,
					onStderr: chunk => { control?.accept(chunk); options.onStderr?.(chunk); },
					onExit: () => control?.complete(),
					beforeAbort,
					filterStderr: output => (control?.filterStderr(output) ?? output).replace(/^TURBOFILE_COPY_BYTES=\d+\r?\n/gm, '')
				});
			};
			return request.progressId ? this.withOwnedRemoteProcess(client, request.progressId, run) : run();
		}, request.progressId);
		const windows = looksLikeWindowsPath(request.targetDirectory.path) || sources.some(looksLikeWindowsPath);
		const nativeOperation = async (options: IRemoteExecOptions): Promise<void> => {
			if (windows) {
				const input = Buffer.from(JSON.stringify(items.map(item => ({
					sourcePath: item.sourcePath,
					targetPath: this.joinBatchTargetPath(request.targetDirectory, item.targetName),
					sourceType: item.sourceType ?? 'unknown'
				}))), 'utf8');
				await this.withDirectorySshClient(request.source, client => this.execRemoteWithInput(client, buildWindowsMappedBatchFromInputCommand(operation), input, options), request.progressId);
			} else {
				const plan = createPosixNativeBatchTransferPlan(items, request.targetDirectory.path, operation);
				// The native plan already emits heartbeat output during long copies and moves.
				await runPosixPlan(plan.command, plan.input, options);
			}
		};
		await this.runRemoteMutationWithSftpFallback(
			request.source,
			operation === 'move' ? 'batch-move' : 'batch-copy',
			request.progressId,
			() => runObservedTransfer(nativeOperation, !windows),
			windows ? undefined : async () => {
				const plan = createPosixPortableBatchTransferPlan(items, request.targetDirectory.path, operation);
				await runObservedTransfer(options => runPosixPlan(plan.command, plan.input, options), false);
			},
			() => this.withDirectorySftp(request.source, async sftp => {
				await this.ensureRemoteDirectory(sftp, request.targetDirectory.path);
				for (const item of items) {
					this.throwIfTransferCanceled(request.progressId);
					const targetPath = this.joinBatchTargetPath(request.targetDirectory, item.targetName);
					if (operation === 'move') {
						await this.moveRemotePathWithSftp(sftp, item.sourcePath, targetPath, request.progressId);
					} else {
						await this.copyRemotePathWithSftp(sftp, item.sourcePath, targetPath, delta => {
							copiedBytes += delta;
							this.fireTransferProgress(request, copiedBytes, expectedBytes, 'transfer', 'Copying on remote host over SFTP.', false, { strategy: 'remote-copy' });
						}, request.progressId);
					}
				}
			}, request.progressId)
		);
		this.throwIfTransferCanceled(request.progressId);
		// Never reset an unknown-total transfer back to zero when the native command finishes.
		const resultBytes = Math.max(expectedBytes, copiedBytes, observedBytes);
		this.fireTransferProgress(request, resultBytes, expectedBytes, 'complete', 'Batch remote native transfer completed.', true, {
			strategy: 'remote-copy',
			completedItems: items.length,
			totalItems: items.length
		});
		this.clearRemoteDirectoryListingCache(request.source);
		this.clearRemoteDirectoryListingCache(request.targetDirectory);
		return this.createBatchTransferResult(true, 'remote-copy', resultBytes, 'Batch remote native transfer completed.', items.length, 0, [], startedAt, request.progressId);
	}

	/** Prefer counters on the command channel. Only probe target sizes when the host is silent. */
	private async monitorRemoteBatchNativeCopy(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], expectedBytes: number, operation: (onStderr: (chunk: string) => void) => Promise<void>, onActivity: () => void, nativeCounters: boolean): Promise<number> {
		let lastTransferred = 0;
		let lastCounterAt = nativeCounters ? Date.now() : 0;
		let stopped = false;
		const report = (bytes: number): void => {
			const transferred = expectedBytes > 0 ? Math.min(expectedBytes, bytes) : bytes;
			if (stopped || transferred <= lastTransferred) {
				return;
			}
			lastTransferred = transferred;
			onActivity();
			this.fireTransferProgress(request, transferred, expectedBytes, 'transfer', request.operation === 'move' ? 'Moving on remote host.' : 'Copying on remote host.', false, {
				strategy: 'remote-copy',
				completedItems: 0,
				totalItems: items.length,
				currentName: items[0]?.displayName ?? items[0]?.targetName
			});
		};
		const handleNativeProgress = createRemoteCopyProgressReader(bytes => {
			lastCounterAt = Date.now();
			report(bytes);
		});
		let probe: { command: string; input: Uint8Array } | undefined;
		const stop = this.beginTransferGrowthTiming(request.progressId, async () => {
			if (nativeCounters && Date.now() - lastCounterAt < 3 * TRANSFER_PROGRESS_EVENT_INTERVAL_MS) {
				return lastTransferred;
			}
			// One stdin manifest per batch, including BusyBox and Windows SSH hosts.
			probe ??= buildBatchTargetSizeProbe(items.map(item => this.joinBatchTargetPath(request.targetDirectory, item.targetName)));
			const { command, input } = probe;
			const output = await this.withDirectorySshClient(request.source, client => this.execRemoteWithInput(client, command, input, { progressId: request.progressId }), request.progressId);
			return parseSizeCommandOutput(output.toString());
		}, 0, expectedBytes, report, 1000, TRANSFER_PROGRESS_EVENT_INTERVAL_MS, 1000, onActivity, true);
		try {
			await operation(handleNativeProgress);
		} finally {
			stopped = true;
			stop();
		}
		return lastTransferred;
	}

	private async tryLocalBatchRsyncTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', expectedBytes: number, startedAt: number): Promise<ITurboFileBatchTransferResult | undefined> {
		const isUpload = request.source.kind === 'local' && request.targetDirectory.kind === 'ssh' && !!request.targetDirectory.connection;
		const isDownload = request.source.kind === 'ssh' && request.targetDirectory.kind === 'local' && !!request.source.connection;
		if (!isUpload && !isDownload) {
			return undefined;
		}
		if (items.length <= 1 && items.every(item => item.sourceType !== 'directory')) {
			return undefined;
		}
		const protocol = isUpload ? request.targetDirectory.preferredProtocol : request.source.preferredProtocol;
		if (protocol !== 'rsync') {
			return undefined;
		}
		if (isUpload && looksLikeWindowsPath(request.targetDirectory.path)) {
			return undefined;
		}
		if (isDownload && (looksLikeWindowsPath(request.source.path) || items.some(item => looksLikeWindowsPath(item.sourcePath)))) {
			return undefined;
		}
		if (!canBatchRsyncPreserveTargetNames(items)) {
			return undefined;
		}

		const connection = isUpload ? request.targetDirectory.connection! : request.source.connection!;
		try {
			const tool = await resolveLocalRsyncTool();
			const initialTotalBytes = Math.max(0, expectedBytes);
			let transferredBytes = 0;

			// Fire 'transfer' (not 'prepare') right away: rsync starts immediately and may stay quiet
			// while scanning its file list, and the last phase label should not read as "preparing".
			this.fireTransferProgress(request, 0, initialTotalBytes, 'transfer', isUpload ? 'Starting batch rsync upload.' : 'Starting batch rsync download.', true, {
				strategy: isUpload ? 'rsync-upload' : 'rsync-download',
				completedItems: 0,
				totalItems: items.length,
				currentName: items[0]?.displayName ?? items[0]?.targetName
			});
			// Explicit paths are always supplied as a NUL-delimited list. Grouping by source parent
			// preserves the historical flattened-basename behavior without exposing argv limits.
			const sourceGroups = createTurboFileRsyncSourceGroups(
				items.map(item => item.sourcePath),
				isUpload && platform() === 'win32' ? 'windows' : 'posix'
			);
			if (!isUpload) {
				await ensureLocalDirectory(request.targetDirectory.path);
			}
			await withLocalRsyncSshEnvironment(connection, tool, async (env, identityPath) => {
				for (const group of sourceGroups) {
					this.throwIfTransferCanceled(request.progressId);
					const progress = this.createRsyncProgressReporter(request, initialTotalBytes, 'transfer', isUpload ? 'Batch rsync upload in progress.' : 'Batch rsync download in progress.', {
						strategy: isUpload ? 'rsync-upload' : 'rsync-download',
						completedItems: 0,
						totalItems: items.length
					}, undefined, transferredBytes);
					const sourceBase = isUpload
						? ensureTrailingRemoteSlash(toRsyncLocalPath(group.sourceBase, tool.pathFlavor))
						: formatRsyncRemoteSpec(connection, ensureTrailingRemoteSlash(group.sourceBase));
					const target = isUpload
						? formatRsyncRemoteSpec(connection, ensureTrailingRemoteSlash(request.targetDirectory.path))
						: toRsyncLocalPath(request.targetDirectory.path, tool.pathFlavor);
					const args = [
						...buildLocalRsyncOptionArgs(true),
						'--files-from=-',
						'--from0',
						'-r',
						...(isUpload ? [buildRsyncPathWithMkdirOption(request.targetDirectory.path)] : []),
						'-e',
						buildLocalRsyncSshTransport(connection, tool.sshExecutable, identityPath),
						sourceBase,
						target
					];
					await this.runCancelableLocalCommand(tool.executable, args, {
						env,
						input: createTarNullListBuffer(group.relativePaths),
						onStdout: progress.handleOutput,
						onStderr: progress.handleOutput,
						inactivityTimeoutMs: LOCAL_RSYNC_STALL_TIMEOUT_MS,
						inactivityMessage: `Batch rsync ${isUpload ? 'upload' : 'download'} produced no output for ${LOCAL_RSYNC_STALL_TIMEOUT_MS} ms.`
					}, request.progressId);
					transferredBytes = progress.getLastBytes();
				}
			});

			const cleanupFailures = operation === 'move' ? await this.deleteBatchSources(request.source, items, request.progressId) : [];
			const bytes = transferredBytes || expectedBytes;
			this.fireTransferProgress(request, bytes, 0, 'complete', isUpload ? 'Batch rsync upload completed.' : 'Batch rsync download completed.', true, {
				strategy: isUpload ? 'rsync-upload' : 'rsync-download',
				completedItems: items.length,
				totalItems: items.length
			});
			this.clearRemoteDirectoryListingCache(isUpload ? request.targetDirectory : request.source);
			return this.createBatchTransferResult(cleanupFailures.length === 0, isUpload ? 'rsync-upload' : 'rsync-download', bytes, cleanupFailures.length ? `Batch rsync completed, but source cleanup failed for ${cleanupFailures.length} item(s).` : 'Batch rsync completed.', items.length, cleanupFailures.length, cleanupFailures, startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
			this.fireTransferProgress(request, progress?.lastBytes ?? 0, 0, 'prepare', localize('turbofile.transferAttemptFallback', 'Transfer attempt failed; trying a compatible fallback: {0}', formatTransferError(error)), true, { strategy: progress?.strategy, state: 'fallback' });
			return undefined;
		}
	}

	private async tryDirectBatchRsyncTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], expectedBytes: number, startedAt: number, allowAutoFast = false, preparedRoute?: TurboFileDirectSshRoute): Promise<ITurboFileBatchTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.targetDirectory.kind !== 'ssh' || !request.source.connection || !request.targetDirectory.connection) {
			return undefined;
		}
		const protocol = getSshToSshTransferProtocol(request.source);
		if (protocol !== 'rsync' && !(allowAutoFast && protocol === 'auto-fast')) {
			return undefined;
		}
		if (request.source.supportsRsync !== true || request.targetDirectory.supportsRsync !== true) {
			return undefined;
		}
		if (looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.targetDirectory.path) || items.some(item => looksLikeWindowsPath(item.sourcePath))) {
			return undefined;
		}
		if (!canBatchRsyncPreserveTargetNames(items)) {
			return undefined;
		}

		return preparedRoute
			? this.runPreparedDirectRouteAttempt(preparedRoute, route => this.tryDirectBatchRsyncTransferRoute(request, items, expectedBytes, startedAt, route))
			: undefined;
	}

	private async tryDirectBatchRsyncTransferRoute(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], expectedBytes: number, startedAt: number, route: TurboFileDirectSshRoute): Promise<ITurboFileBatchTransferResult> {
		const executorEndpoint = route === 'source-push' ? request.source : request.targetDirectory;
		const remoteEndpoint = route === 'source-push' ? request.targetDirectory : request.source;
		if (!executorEndpoint.connection || !remoteEndpoint.connection) {
			throw new Error('Batch direct rsync route is missing SSH connection details.');
		}
		const executorLease = await this.acquireTransferSession(executorEndpoint, request.progressId);
		const client = executorLease.session.client;
		const remote = remoteEndpoint.connection;
		const controlLease = this.acquirePreparedDirectSshControlConnection(executorLease.session, remote);
		const controlPath = controlLease.controlPath;
		let credential: IRemoteScpCredential | undefined;
		let lastActivityAt = Date.now();
		const markActivity = (): void => {
			lastActivityAt = Date.now();
		};
		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, 0, 'transfer', 'Starting batch rsync direct transfer.', true, {
				strategy: 'rsync-direct',
				route,
				completedItems: 0,
				totalItems: items.length,
				currentName: items[0]?.displayName ?? items[0]?.targetName
			});
			credential = await this.prepareRemoteScpCredential(client, remote, request.progressId, executorLease.session.sftp);
			const remoteUserHost = `${remote.username}@${remote.host}`;
			const sshBinary = await this.resolveRemoteRsyncSshBinary(client, executorEndpoint.connection);
			const sshTransport = buildOptimizedRsyncSshCommand(remote.port || 22, !!remote.password, sshBinary, credential.identityPath, controlPath);
			const sshpassPrefix = buildSshpassPrefix(remote.password);
			const rsyncOptions = buildRsyncOptions(true);
			const listOptions = ['--files-from=-', '--from0', '-r'].join(' ');
			const rsyncPathOption = route === 'source-push' ? ` ${buildRsyncPathWithMkdirShellOption(request.targetDirectory.path)}` : '';
			const targetSpec = route === 'source-push'
				? `${remoteUserHost}:${ensureTrailingRemoteSlash(request.targetDirectory.path)}`
				: ensureTrailingRemoteSlash(request.targetDirectory.path);
			const sourceGroups = createTurboFileRsyncSourceGroups(items.map(item => item.sourcePath), 'posix');
			let transferredBytes = 0;
			for (let groupIndex = 0; groupIndex < sourceGroups.length; groupIndex++) {
				const group = sourceGroups[groupIndex];
				const sourceSpec = route === 'source-push'
					? ensureTrailingRemoteSlash(group.sourceBase)
					: `${remoteUserHost}:${ensureTrailingRemoteSlash(group.sourceBase)}`;
				const rsyncCommandCore = `${sshpassPrefix}rsync ${rsyncOptions} ${listOptions}${rsyncPathOption} -e ${quotePosixShellArg(sshTransport)} ${quotePosixShellArg(sourceSpec)} ${quotePosixShellArg(targetSpec)}`;
				const rsyncCommand = route === 'source-push' ? rsyncCommandCore : `mkdir -p ${quotePosixShellArg(request.targetDirectory.path)} && ${rsyncCommandCore}`;
				const progress = this.createRsyncProgressReporter(request, 0, 'rsync-direct', 'Batch direct rsync transfer in progress.', {
					strategy: 'rsync-direct',
					route,
					completedItems: 0,
					totalItems: items.length
				}, markActivity, transferredBytes);
				this.throwIfTransferCanceled(request.progressId);
				markActivity();
				const executableCommand = wrapRemoteCredentialCommand(
					rsyncCommand,
					credential.cleanupCommand,
					credential.activePath,
					groupIndex < sourceGroups.length - 1
				);
				await this.execRemote(client, executableCommand, {
					input: createTarNullListBuffer(group.relativePaths),
					onStdout: progress.handleOutput,
					onStderr: progress.handleOutput,
					inactivityTimeoutMs: DIRECT_RSYNC_STALL_TIMEOUT_MS,
					inactivityMessage: `Batch direct rsync ${route} produced no transfer progress for ${DIRECT_RSYNC_STALL_TIMEOUT_MS} ms.`,
					getActivityTime: () => lastActivityAt,
					progressId: request.progressId
				});
				transferredBytes = progress.getLastBytes();
			}
			this.throwIfTransferCanceled(request.progressId);
			const bytes = transferredBytes || expectedBytes;
			this.fireTransferProgress(request, bytes, 0, 'complete', 'Batch direct rsync completed.', true, {
				strategy: 'rsync-direct',
				route,
				completedItems: items.length,
				totalItems: items.length
			});
			this.clearRemoteDirectoryListingCache(request.targetDirectory);
			return this.createBatchTransferResult(true, 'rsync-direct', bytes, 'Batch direct rsync completed.', items.length, 0, [], startedAt, request.progressId);
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw error;
		} finally {
			controlLease.release();
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorLease.session, credential.identityPath, credential.activePath);
			}
			executorLease.release();
		}
	}

	private async tryTunneledBatchRsyncRelayTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], expectedBytes: number, startedAt: number, allowAutoFast = false): Promise<ITurboFileBatchTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.targetDirectory.kind !== 'ssh' || !request.source.connection || !request.targetDirectory.connection) {
			return undefined;
		}
		const protocol = getSshToSshTransferProtocol(request.source);
		if (protocol !== 'rsync' && !(allowAutoFast && protocol === 'auto-fast')) {
			return undefined;
		}
		if (request.source.supportsRsync !== true || request.targetDirectory.supportsRsync !== true) {
			return undefined;
		}
		if (looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.targetDirectory.path) || items.some(item => looksLikeWindowsPath(item.sourcePath))) {
			return undefined;
		}
		if (!canBatchRsyncPreserveTargetNames(items)) {
			return undefined;
		}

		const sourceConfigResult = await this.createConnectConfig(request.source.connection);
		if (!sourceConfigResult.ok) {
			return undefined;
		}

		const client = await this.connect(sourceConfigResult.config);
		const forwardedSockets = new Set<Socket>();
		let received = 0;
		let closedBytes = 0;
		const wireSample = () => {
			let sent = closedBytes;
			for (const socket of forwardedSockets) {
				sent += socket.bytesWritten;
			}
			return { received, sent };
		};
		let forwardedPort: number | undefined;
		let credential: IRemoteScpCredential | undefined;
		const unregisterCancel = this.registerTransferCancelHandler(request.progressId, async () => {
			for (const socket of forwardedSockets) {
				socket.destroy();
			}
			await abortSshClientAndWait(client);
		});
		client.on('tcp connection', (_details: ISSHForwardedTcpDetails, accept: () => NodeJS.ReadWriteStream, reject: () => void): void => {
			if (this.isTransferCanceled(request.progressId)) {
				reject();
				return;
			}
			const channel = accept() as NodeJS.ReadWriteStream & { destroy(error?: Error): void };
			const socket = connectTcp(request.targetDirectory.connection!.port || 22, request.targetDirectory.connection!.host);
			forwardedSockets.add(socket);
			socket.on('close', () => {
				closedBytes += socket.bytesWritten;
				forwardedSockets.delete(socket);
			});
			socket.on('error', () => channel.destroy());
			channel.on('error', () => socket.destroy());
			channel.on('close', () => socket.destroy());
			socket.pipe(channel);
			channel.pipe(socket);
			channel.on('data', (chunk: Buffer) => received += chunk.length);
		});

		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, 0, 'transfer', 'Starting batch rsync relay transfer.', true, {
				strategy: 'rsync-relay',
				completedItems: 0,
				totalItems: items.length,
				currentName: items[0]?.displayName ?? items[0]?.targetName
			});
			if (!await this.canUseLocalRsync(client, !!request.targetDirectory.connection.password)) {
				return undefined;
			}
			forwardedPort = await this.forwardIn(client, RSYNC_RELAY_BIND_HOST, 0, request.progressId);
			const target = request.targetDirectory.connection;
			const targetUserHost = `${target.username}@${RSYNC_RELAY_BIND_HOST}`;
			const sshBinary = await this.resolveRemoteRsyncSshBinary(client, request.source.connection);
			credential = await this.prepareRemoteScpCredential(client, target, request.progressId, undefined, true);
			const sshTransport = buildOptimizedRsyncSshCommand(forwardedPort, !!target.password, sshBinary, credential.identityPath);
			const sshpassPrefix = buildSshpassPrefix(target.password);
			if (!await this.canUseTargetRsyncThroughRelay(client, targetUserHost, sshTransport, sshpassPrefix, credential, request.progressId)) {
				return undefined;
			}
			const rsyncOptions = buildRsyncOptions(true);
			const listOptions = ['--files-from=-', '--from0', '-r'].join(' ');
			const targetSpec = `${targetUserHost}:${ensureTrailingRemoteSlash(request.targetDirectory.path)}`;
			const sourceGroups = createTurboFileRsyncSourceGroups(items.map(item => item.sourcePath), 'posix');
			let transferredBytes = 0;
			for (const group of sourceGroups) {
				const rsyncCommand = `${sshpassPrefix}rsync ${rsyncOptions} ${listOptions} ${buildRsyncPathWithMkdirShellOption(request.targetDirectory.path)} -e ${quotePosixShellArg(sshTransport)} ${quotePosixShellArg(ensureTrailingRemoteSlash(group.sourceBase))} ${quotePosixShellArg(targetSpec)}`;
				const progress = this.createRsyncProgressReporter(request, 0, 'relay-upload', 'Batch rsync relay transfer in progress.', {
					get relayWire() { return wireSample(); },
					strategy: 'rsync-relay',
					completedItems: 0,
					totalItems: items.length
				}, undefined, transferredBytes);
				await this.execRemote(client, wrapRemoteCredentialCommand(rsyncCommand, credential.cleanupCommand, credential.activePath, true), {
					input: createTarNullListBuffer(group.relativePaths),
					onStdout: progress.handleOutput,
					onStderr: progress.handleOutput,
					inactivityTimeoutMs: DIRECT_RSYNC_STALL_TIMEOUT_MS,
					inactivityMessage: `Batch rsync relay produced no transfer progress for ${DIRECT_RSYNC_STALL_TIMEOUT_MS} ms.`,
					getActivityTime: progress.getActivityTime,
					progressId: request.progressId
				});
				transferredBytes = progress.getLastBytes();
			}
			this.throwIfTransferCanceled(request.progressId);
			const bytes = transferredBytes || expectedBytes;
			this.fireTransferProgress(request, bytes, 0, 'complete', 'Batch rsync relay completed.', true, {
				strategy: 'rsync-relay',
				completedItems: items.length,
				totalItems: items.length
			});
			this.clearRemoteDirectoryListingCache(request.targetDirectory);
			return this.createBatchTransferResult(true, 'rsync-relay', bytes, 'Batch rsync relay completed.', items.length, 0, [], startedAt, request.progressId);
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
			this.fireTransferProgress(request, progress?.lastBytes ?? 0, 0, 'prepare', localize('turbofile.transferAttemptFallback', 'Transfer attempt failed; trying a compatible fallback: {0}', formatTransferError(error)), true, { strategy: progress?.strategy, state: 'fallback' });
			return undefined;
		} finally {
			unregisterCancel();
			if (forwardedPort !== undefined) {
				await this.unforwardIn(client, RSYNC_RELAY_BIND_HOST, forwardedPort).catch(() => undefined);
			}
			for (const socket of forwardedSockets) {
				socket.destroy();
			}
			if (credential?.cleanupCommand) {
				await this.execRemote(client, credential.cleanupCommand, { timeoutMs: 2000 }).catch(() => undefined);
			}
			client.end();
		}
	}

	private async tryBatchTarTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', expectedBytes: number, startedAt: number, forceProtocol = false, preverifiedDirectRoute?: TurboFileDirectSshRoute): Promise<ITurboFileBatchTransferResult | undefined> {
		if (request.source.kind === 'local' && request.targetDirectory.kind === 'ssh') {
			if (!forceProtocol && !shouldPreferTarForMultiItemTransfer(request.targetDirectory.preferredProtocol)) {
				return undefined;
			}
			if (request.targetDirectory.supportsTar === false || looksLikeWindowsPath(request.targetDirectory.path)) {
				return undefined;
			}
			const plans = createLocalBatchTarPlans(items);
			if (!plans?.length) {
				return undefined;
			}
			let bytes = Math.max(0, expectedBytes);
			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing batch tar upload.', true, { strategy: 'tar-upload', completedItems: 0, totalItems: items.length });
			let archiveBytes = 0;
			const onArchiveDelta = (delta: number): void => {
				this.throwIfTransferCanceled(request.progressId);
				archiveBytes += Math.max(0, delta);
				this.fireTransferProgress(request, bytes > 0 ? Math.min(archiveBytes, bytes) : archiveBytes, bytes, 'transfer', 'Batch tar upload in progress.', false, { strategy: 'tar-upload', completedItems: 0, totalItems: items.length });
			};
			this.markTransferDataStarted(request.progressId);
			await this.runLocalBatchTarUploads(plans, request.targetDirectory, request.progressId, onArchiveDelta);
			const resultBytes = Math.max(bytes, archiveBytes);
			await this.cleanupBatchSourcesAfterTar(request, items, operation);
			this.fireTransferProgress(request, resultBytes, resultBytes, 'complete', 'Batch tar upload completed.', true, { strategy: 'tar-upload', completedItems: items.length, totalItems: items.length });
			return this.createBatchTransferResult(true, 'tar-upload', resultBytes, 'Batch tar upload completed.', items.length, 0, [], startedAt, request.progressId);
		}

		if (request.source.kind === 'ssh' && request.targetDirectory.kind === 'local') {
			if (!forceProtocol && !shouldPreferTarForMultiItemTransfer(request.source.preferredProtocol)) {
				return undefined;
			}
			if (request.source.supportsTar === false || looksLikeWindowsPath(request.source.path)) {
				return undefined;
			}
			const plan = this.createRemoteBatchTarPlan(items);
			if (!plan) {
				return undefined;
			}
			let bytes = Math.max(0, expectedBytes);
			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing batch tar download.', true, { strategy: 'tar-download', completedItems: 0, totalItems: items.length });
			await this.prepareLocalBatchTarTarget(request.targetDirectory.path, plan.targetNames);
			let archiveBytes = 0;
			const onArchiveDelta = (delta: number): void => {
				this.throwIfTransferCanceled(request.progressId);
				archiveBytes += Math.max(0, delta);
				this.fireTransferProgress(request, bytes > 0 ? Math.min(archiveBytes, bytes) : archiveBytes, bytes, 'transfer', 'Batch tar download in progress.', false, { strategy: 'tar-download', completedItems: 0, totalItems: items.length });
			};
			this.markTransferDataStarted(request.progressId);
			await this.runRemoteBatchTarDownload(request.source, plan, request.targetDirectory.path, request.progressId, onArchiveDelta);
			const resultBytes = Math.max(bytes, archiveBytes);
			await this.cleanupBatchSourcesAfterTar(request, items, operation);
			this.fireTransferProgress(request, resultBytes, resultBytes, 'complete', 'Batch tar download completed.', true, { strategy: 'tar-download', completedItems: items.length, totalItems: items.length });
			return this.createBatchTransferResult(true, 'tar-download', resultBytes, 'Batch tar download completed.', items.length, 0, [], startedAt, request.progressId);
		}

		if (request.source.kind === 'ssh' && request.targetDirectory.kind === 'ssh') {
			if (!forceProtocol && !shouldPreferTarForMultiItemTransfer(getSshToSshTransferProtocol(request.source))) {
				return undefined;
			}
			if (request.source.supportsTar === false || request.targetDirectory.supportsTar === false || looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.targetDirectory.path)) {
				return undefined;
			}
			const plan = this.createRemoteBatchTarPlan(items);
			if (!plan) {
				return undefined;
			}
			const bytes = Math.max(0, expectedBytes);
			let directFailure: unknown;
			if (request.strategyHint !== 'relay') {
				try {
					const directResult = await this.tryDirectBatchTarTransfer(request, items, plan, bytes, startedAt, preverifiedDirectRoute);
					if (directResult) {
						return directResult;
					}
				} catch (error) {
					if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
						throw new TurboFileTransferCanceledError();
					}
					directFailure = error;
				}
			}
			if (request.strategyHint === 'direct') {
				if (directFailure) {
					throw directFailure;
				}
				return undefined;
			}
			return this.tryRelayBatchTarTransfer(request, items, plan, bytes, startedAt);
		}

		return undefined;
	}

	private createRemoteBatchTarPlan(items: readonly ITurboFileBatchTransferItem[]): ITarBatchPlan | undefined {
		if (!items.length) {
			return undefined;
		}
		const parentPath = getRemoteParentPath(items[0].sourcePath);
		const names: string[] = [];
		const targetNames: string[] = [];
		for (const item of items) {
			const name = getTransferName(item.sourcePath);
			if (!name || getRemoteParentPath(item.sourcePath) !== parentPath || item.targetName !== name) {
				return undefined;
			}
			names.push(name);
			targetNames.push(item.targetName);
		}
		return { parentPath, names, targetNames };
	}

	private async prepareLocalBatchTarTarget(targetDirectory: string, targetNames: readonly string[]): Promise<void> {
		await ensureLocalDirectory(targetDirectory);
		await mapLimit(targetNames, BATCH_TRANSFER_WORKERS, targetName => fsp.rm(join(targetDirectory, targetName), { recursive: true, force: true }).catch(() => undefined));
	}

	private async cleanupBatchSourcesAfterTar(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move'): Promise<void> {
		if (operation !== 'move') {
			return;
		}
		const cleanupFailures = await this.deleteBatchSources(request.source, items, request.progressId);
		if (cleanupFailures.length) {
			throw new Error(`Batch transfer completed, but source cleanup failed for ${cleanupFailures.length} item(s).`);
		}
	}

	private async runLocalBatchTarUploads(plans: readonly ITarBatchPlan[], targetDirectory: ITurboFileTransferEndpoint, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		for (const plan of plans) {
			this.throwIfTransferCanceled(progressId);
			await this.runLocalBatchTarUpload(plan, targetDirectory, progressId, onArchiveDelta);
		}
	}

	private async runLocalBatchTarUpload(plan: ITarBatchPlan, targetDirectory: ITurboFileTransferEndpoint, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		if (targetDirectory.kind !== 'ssh' || !targetDirectory.connection) {
			throw new Error('Missing SSH target.');
		}
		const startAttempt = createTarRetryProgressReporter(onArchiveDelta);
		const localTarRoot = await this.createLocalTarRootAliasIfNeeded(plan.parentPath, plan.requiresSafeParentPath === true);
		const tarPlan = localTarRoot.path === plan.parentPath
			? plan
			: { ...plan, parentPath: localTarRoot.path };
		try {
			if (await this.isWarmLocalTarCandidate(tarPlan.parentPath, progressId, { batch: tarPlan })) {
				const warmRemoteCommand = buildTarExtractToDirectoryCommand(targetDirectory.path, tarPlan.targetNames);
				if (isTurboFileBatchCommandSafe(warmRemoteCommand)) {
					const tempRoot = join(tmpdir(), `turbofile-warm-batch-tar-${randomUUID()}`);
					await fsp.mkdir(tempRoot, { recursive: true });
					try {
						const listPath = await this.writeLocalTarListFile(tempRoot, tarPlan.names, progressId);
						if (await this.runWarmLocalTarUpload(['-cf', '-', '-C', tarPlan.parentPath, '--null', '-T', listPath], targetDirectory, warmRemoteCommand, progressId, startAttempt())) {
							return;
						}
					} finally {
						await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
					}
				}
			}
			try {
				const parallelResult = await this.runParallelLocalBatchTarUpload(tarPlan, targetDirectory.connection, targetDirectory.path, progressId, startAttempt());
				if (parallelResult === 'insufficient-entries') {
					await this.runNativeLocalBatchTarUploadFromList(tarPlan, targetDirectory.connection, buildTarExtractStreamToDirectoryCommand(targetDirectory.path), progressId, startAttempt());
				}
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				// Parallel raw tar|ssh is the stable default for local multi-file/folder uploads.
			}
			try {
				await this.runParallelLocalBatchTarZstdUpload(tarPlan, targetDirectory.connection, targetDirectory.path, progressId, startAttempt());
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				// Parallel tar+zstd+ssh is the measured fast path. If unavailable, try single native tar|ssh.
			}
			try {
				await this.prepareRemoteBatchTarTarget(targetDirectory.connection, targetDirectory.path, tarPlan.targetNames, progressId, false);
				await this.runNativeLocalBatchTarUploadFromList(tarPlan, targetDirectory.connection, buildTarExtractStreamToDirectoryCommand(targetDirectory.path), progressId, startAttempt());
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
					throw error;
				}
				throw new Error(`Native batch tar upload failed: ${formatTransferError(error)}`);
			}
		} finally {
			await localTarRoot.dispose();
		}
	}

	private async runNativeLocalBatchTarUploadFromList(plan: ITarBatchPlan, connection: ITurboFileSshConnectionOptions, remoteCommand: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		const tempRoot = join(tmpdir(), `turbofile-batch-tar-${randomUUID()}`);
		await fsp.mkdir(tempRoot, { recursive: true });
		try {
			const listPath = await this.writeLocalTarListFile(tempRoot, plan.names, progressId);
			await this.runNativeLocalTarUpload(['-cf', '-', '-C', plan.parentPath, '--null', '-T', listPath], connection, remoteCommand, progressId, onArchiveDelta);
		} finally {
			await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async runRemoteBatchTarDownload(source: ITurboFileTransferEndpoint, plan: ITarBatchPlan, targetDirectory: string, progressId: string | undefined, onArchiveDelta?: (delta: number) => void): Promise<void> {
		if (source.kind !== 'ssh' || !source.connection) {
			throw new Error('Missing SSH source.');
		}
		const sourcePlan = createRemoteBatchTarSourcePlan(plan.parentPath, plan.names);
		try {
			await this.runNativeLocalTarDownload(source.connection, sourcePlan.command, ['-xf', '-', '-C', targetDirectory], progressId, onArchiveDelta, sourcePlan.input);
			return;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			// Native ssh|tar is preferred for speed; ssh2 remains the compatibility fallback.
		}
		const configResult = await this.createConnectConfig(source.connection);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}
		await this.pipeRemoteTarDownload(configResult.config, sourcePlan.command, ['-xf', '-', '-C', targetDirectory], progressId, onArchiveDelta, sourcePlan.input);
	}

	private async tryDirectBatchTarTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], plan: ITarBatchPlan, expectedBytes: number, startedAt: number, preparedRoute?: TurboFileDirectSshRoute): Promise<ITurboFileBatchTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.targetDirectory.kind !== 'ssh' || !request.source.connection || !request.targetDirectory.connection) {
			return undefined;
		}
		return preparedRoute
			? this.runPreparedDirectRouteAttempt(preparedRoute, route => this.tryDirectBatchTarTransferRoute(request, items, plan, expectedBytes, startedAt, route))
			: undefined;
	}

	private async tryDirectBatchTarTransferRoute(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], plan: ITarBatchPlan, expectedBytes: number, startedAt: number, route: TurboFileDirectSshRoute): Promise<ITurboFileBatchTransferResult> {
		const executorEndpoint = route === 'source-push' ? request.source : request.targetDirectory;
		const remoteEndpoint = route === 'source-push' ? request.targetDirectory : request.source;
		if (!executorEndpoint.connection || !remoteEndpoint.connection || !request.targetDirectory.connection) {
			throw new Error('Direct batch tar route is missing SSH connection details.');
		}
		const executorLease = await this.acquireTransferSession(executorEndpoint, request.progressId);
		const client = executorLease.session.client;
		const remote = remoteEndpoint.connection;
		const controlLease = this.acquirePreparedDirectSshControlConnection(executorLease.session, remote);
		const controlPath = controlLease.controlPath;
		let credential: IRemoteScpCredential | undefined;
		let lastActivityAt = Date.now();
		try {
			const remoteUserHost = `${remote.username}@${remote.host}`;
			const sshpassPrefix = buildSshpassPrefix(remote.password);
			const sourcePlan = createRemoteBatchTarSourcePlan(plan.parentPath, plan.names);
			const sizingIdentityPath = remote.password ? undefined : '/tmp/turbofile-scp-00000000-0000-0000-0000-000000000000.key';
			const sizingSshCommand = buildDirectScpSshCommand(remote.port || 22, !!remote.password, sizingIdentityPath, controlPath);
			const sizingCommand = route === 'source-push'
				? buildTarItemsSourcePushCommand(plan.parentPath, plan.names, request.targetDirectory.path, plan.targetNames, remoteUserHost, sizingSshCommand, sshpassPrefix)
				: buildTarItemsTargetPullCommand(plan.parentPath, plan.names, request.targetDirectory.path, plan.targetNames, remoteUserHost, sizingSshCommand, sshpassPrefix);
			const sizingActivePath = `${sizingIdentityPath ?? '/tmp/turbofile-scp-placeholder.key'}.active`;
			const sizingCleanupCommand = buildPortablePosixRmMany([sizingIdentityPath ?? '/tmp/turbofile-scp-placeholder.key', sizingActivePath], false);
			const wrappedSizingCommand = wrapRemoteCredentialCommand(sizingCommand, sizingCleanupCommand, sizingActivePath);
			const usePreparedTarget = !isTurboFileBatchCommandSafe(wrappedSizingCommand);
			if (usePreparedTarget) {
				await this.prepareRemoteBatchTarTarget(request.targetDirectory.connection, request.targetDirectory.path, plan.targetNames, request.progressId, false);
			}
			credential = await this.prepareRemoteScpCredential(client, remoteEndpoint.connection, request.progressId, executorLease.session.sftp);
			const sshCommand = buildDirectScpSshCommand(remote.port || 22, !!remote.password, credential.identityPath, controlPath);
			const commandCore = usePreparedTarget
				? route === 'source-push'
					? buildPreparedTarItemsSourcePushCommand(sourcePlan.command, request.targetDirectory.path, remoteUserHost, sshCommand, sshpassPrefix)
					: buildPreparedTarItemsTargetPullCommand(sourcePlan.command, request.targetDirectory.path, remoteUserHost, sshCommand, sshpassPrefix)
				: route === 'source-push'
					? buildTarItemsSourcePushCommand(plan.parentPath, plan.names, request.targetDirectory.path, plan.targetNames, remoteUserHost, sshCommand, sshpassPrefix)
					: buildTarItemsTargetPullCommand(plan.parentPath, plan.names, request.targetDirectory.path, plan.targetNames, remoteUserHost, sshCommand, sshpassPrefix);
			const command = wrapRemoteCredentialCommand(commandCore, credential.cleanupCommand, credential.activePath);
			const tarProgress = this.createDirectTarProgressReporter(request, expectedBytes, 'Batch direct tar transfer in progress.', {
				strategy: 'tar-direct', route, completedItems: 0, totalItems: items.length
			}, () => lastActivityAt = Date.now());
			const reportTarProgress = tarProgress.reportTarProgress;
			this.fireTransferProgress(request, 0, expectedBytes, 'prepare', 'Preparing batch direct tar transfer.', true, { strategy: 'tar-direct', route, completedItems: 0, totalItems: items.length });
			this.markTransferDataStarted(request.progressId);
			await this.execRemote(client, command, {
				input: sourcePlan.input,
				onStderr: reportTarProgress,
				inactivityTimeoutMs: DIRECT_TAR_STALL_TIMEOUT_MS,
				inactivityMessage: `Direct batch tar ${route} produced no stream progress for ${DIRECT_TAR_STALL_TIMEOUT_MS} ms.`,
				getActivityTime: () => lastActivityAt,
				progressId: request.progressId
			});
			this.throwIfTransferCanceled(request.progressId);
			const bytes = Math.max(expectedBytes, tarProgress.getTransferredBytes());
			this.fireTransferProgress(request, bytes, expectedBytes, 'complete', 'Batch direct tar completed.', true, { strategy: 'tar-direct', route, completedItems: items.length, totalItems: items.length });
			return this.createBatchTransferResult(true, 'tar-direct', bytes, 'Batch direct tar completed.', items.length, 0, [], startedAt, request.progressId);
		} finally {
			controlLease.release();
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorLease.session, credential.identityPath, credential.activePath);
			}
			executorLease.release();
		}
	}

	private async tryRelayBatchTarTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], plan: ITarBatchPlan, expectedBytes: number, startedAt: number): Promise<ITurboFileBatchTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.targetDirectory.kind !== 'ssh' || !request.source.connection || !request.targetDirectory.connection) {
			return undefined;
		}
		const [sourceLease, targetLease] = await this.acquireTransferSessionPair(request.source, request.targetDirectory, request.progressId);
		const sourceClient = sourceLease.session.client;
		const targetClient = targetLease.session.client;
		let sourceExecStream: ISSHExecStream | undefined;
		let targetExecStream: ISSHExecStream | undefined;
		let streamsCompleted = false;
		let transferredBytes = 0;
		const unregisterCancel = this.registerTransferCancelHandler(request.progressId, async () => {
			await Promise.allSettled([
				abortSshExecStreamAndWait(sourceExecStream),
				abortSshExecStreamAndWait(targetExecStream),
				this.abortDirectorySftpSessionAndWait(sourceLease.session),
				this.abortDirectorySftpSessionAndWait(targetLease.session)
			]);
		});
		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, expectedBytes, 'prepare', 'Preparing batch tar relay.', true, { strategy: 'tar-relay', route: 'relay', completedItems: 0, totalItems: items.length });
			const sourcePlan = createRemoteBatchTarSourcePlan(plan.parentPath, plan.names);
			let targetCommand = buildTarExtractToDirectoryCommand(request.targetDirectory.path, plan.targetNames);
			if (!isTurboFileBatchCommandSafe(targetCommand)) {
				await this.execRemoteWithInput(
					targetClient,
					buildPrepareTarExtractToDirectoryFromListCommand(request.targetDirectory.path, false),
					createTarNullListBuffer(plan.targetNames.map(name => joinRemotePath(request.targetDirectory.path, name))),
					{
						inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
						inactivityMessage: 'Batch tar target preparation produced no progress.',
						progressId: request.progressId
					}
				);
				targetCommand = buildTarExtractStreamToDirectoryCommand(request.targetDirectory.path);
			}
			const onArchiveDelta = (delta: number, relayDownloadedBytes: number): void => {
				transferredBytes += Math.max(0, delta);
				this.fireTransferProgress(request, expectedBytes > 0 ? Math.min(transferredBytes, expectedBytes) : transferredBytes, expectedBytes, 'relay-upload', 'Batch tar relay in progress.', false, { strategy: 'tar-relay', relayDownloadedBytes, route: 'relay', completedItems: 0, totalItems: items.length });
			};
			const [sourceResult, targetResult] = await Promise.allSettled([
				this.openRemoteCommandStream(sourceClient, sourcePlan.command, 'batch tar relay create', false, request.progressId).then(result => {
					sourceExecStream = result.stream;
					return result;
				}),
				this.openRemoteCommandStream(targetClient, targetCommand, 'batch tar relay extract', true, request.progressId).then(result => {
					targetExecStream = result.stream;
					return result;
				})
			]);
			if (sourceResult.status === 'rejected') {
				throw sourceResult.reason;
			}
			if (targetResult.status === 'rejected') {
				throw targetResult.reason;
			}
			const sourceStream = sourceResult.value;
			const targetStream = targetResult.value;
			this.markTransferDataStarted(request.progressId);
			await this.relayRemoteStreamsWithWatchdog(sourceStream, targetStream, onArchiveDelta, request.progressId, sourcePlan.input);
			streamsCompleted = true;
			this.throwIfTransferCanceled(request.progressId);
			const bytes = Math.max(expectedBytes, transferredBytes);
			this.fireTransferProgress(request, bytes, expectedBytes, 'complete', 'Batch tar relay completed.', true, { strategy: 'tar-relay', route: 'relay', completedItems: items.length, totalItems: items.length });
			return this.createBatchTransferResult(true, 'tar-relay', bytes, 'Batch tar relay completed.', items.length, 0, [], startedAt, request.progressId);
		} finally {
			unregisterCancel();
			if (!streamsCompleted) {
				await Promise.allSettled([abortSshExecStreamAndWait(sourceExecStream), abortSshExecStreamAndWait(targetExecStream)]);
			}
			sourceLease.release();
			targetLease.release();
		}
	}

	private async runConcurrentBatchTransfer(request: ITurboFileBatchTransferRequest, items: readonly ITurboFileBatchTransferItem[], operation: 'copy' | 'move', expectedBytes: number, startedAt: number, disableRsync: boolean, preparedDirectRoute?: IPreparedDirectRoute): Promise<ITurboFileBatchTransferResult> {
		const sourceReceipts = new Map<string, ISftpMoveReceipt>();
		const transferredByItem = new Array<number>(items.length).fill(0);
		const totalByItem = items.map(item => Math.max(0, item.expectedBytes ?? 0));
		let aggregateTransferredBytes = 0;
		let aggregateDownloadedBytes = 0;
		const relay = request.strategyHint === 'relay';
		let aggregateTotalBytes = totalByItem.reduce((sum, value) => sum + value, 0);
		const successfulItems: ITurboFileBatchTransferItem[] = [];
		const failures: ITurboFileBatchTransferFailure[] = [];
		const successfulStrategies = new Set<ITurboFileTransferResult['strategy']>();
		const childProgressIds = new Set<string>();
		let completedItems = 0;
		let completedBytes = 0;
		const unregisterCancel = this.registerTransferCancelHandler(request.progressId, async () => {
			const results = await Promise.allSettled([...childProgressIds].map(childProgressId => this.cancelTransfer(childProgressId)));
			if (results.some(result => result.status === 'rejected' || !result.value.ok)) {
				throw new TurboFileRemoteCancellationError();
			}
		});
		const workerLimit = localTransferWorkerLimit(Math.min(items.length, request.schedulerConcurrency ?? 1), availableParallelism(), freemem(), true);
		const preserveDirectErrors = request.strategyHint === 'direct' && request.source.kind === 'ssh' && request.targetDirectory.kind === 'ssh';
		const fallbackStrategy = request.strategyHint === 'relay'
			? transferAttemptToDirectionalStrategy(request.source, request.targetDirectory, this.getInitialBatchTransferAttempt(request, items))
			: getTransferStrategy(request.source, request.targetDirectory);

		try {
			const chosenStrategy = await runTurboFileConcurrentBatchAttempt({
				fallbackStrategy,
				run: async controller => {
					await mapLimit(items, workerLimit, async (item, index) => {
						this.throwIfTransferCanceled(request.progressId);
						const childProgressId = `${request.progressId ?? 'turbofile-batch'}-${index}-${randomUUID()}`;
						childProgressIds.add(childProgressId);
						if (operation === 'move' || request.operation === 'move') {
							const receipt: ISftpMoveReceipt = { sourceKind: request.source.kind, rootPath: item.sourcePath, files: [], directories: new Set() };
							sourceReceipts.set(item.sourcePath, receipt);
							this.sftpMoveReceipts.set(childProgressId, receipt);
						}
						const childSource = disableRsync ? { ...request.source, path: item.sourcePath, supportsRsync: false } : { ...request.source, path: item.sourcePath };
						const childTarget = disableRsync ? { ...request.targetDirectory, path: this.joinBatchTargetPath(request.targetDirectory, item.targetName), supportsRsync: false } : { ...request.targetDirectory, path: this.joinBatchTargetPath(request.targetDirectory, item.targetName) };
						let downloaded = 0;
						const disposable = this.onDynamicTransferProgress(childProgressId)(event => {
							const downloading = relay && event.phase === 'relay-download';
							const nextTransferredBytes = downloading ? 0 : Math.max(0, event.transferredBytes);
							if (relay) {
								const received = event.relayDownloadedBytes ?? (downloading ? event.transferredBytes : Math.max(downloaded, nextTransferredBytes));
								aggregateDownloadedBytes += received - downloaded;
								downloaded = received;
							}
							aggregateTransferredBytes += nextTransferredBytes - transferredByItem[index];
							transferredByItem[index] = nextTransferredBytes;
							const nextTotalBytes = Math.max(totalByItem[index], event.totalBytes);
							aggregateTotalBytes += nextTotalBytes - totalByItem[index];
							totalByItem[index] = nextTotalBytes;
							// A child completion must not mark its still-running parent batch completed.
							this.fireBatchAggregateProgress(request, aggregateTransferredBytes, Math.max(expectedBytes, aggregateTotalBytes), relay ? 'relay-upload' : event.phase === 'complete' ? 'transfer' : event.phase, event.detail ?? 'Batch transfer in progress.', completedItems, items.length, item.displayName ?? item.targetName, false, event.strategy, relay ? aggregateDownloadedBytes : undefined);
						});
						try {
							const result = await this.transferFileCore({
								source: childSource,
								target: childTarget,
								sourceType: item.sourceType,
							expectedBytes: item.expectedBytes,
							progressId: childProgressId,
							strategyHint: disableRsync && request.source.kind === 'ssh' && request.targetDirectory.kind === 'ssh' ? 'direct' : request.strategyHint,
							attemptProtocol: request.attemptProtocol
						}, preserveDirectErrors, preparedDirectRoute, request.progressId ?? '');
							controller.recordResult(result);
							if (result.ok) {
								if (!['sftp-upload', 'sftp-download', 'sftp-relay'].includes(result.strategy)) {
									sourceReceipts.delete(item.sourcePath);
								}
								successfulStrategies.add(result.strategy);
								if (relay) {
									aggregateDownloadedBytes += result.bytes - downloaded;
								}
								successfulItems.push(item);
								completedBytes += result.bytes;
								const nextTransferredBytes = Math.max(transferredByItem[index], result.bytes);
								aggregateTransferredBytes += nextTransferredBytes - transferredByItem[index];
								transferredByItem[index] = nextTransferredBytes;
								const nextTotalBytes = Math.max(totalByItem[index], result.bytes);
								aggregateTotalBytes += nextTotalBytes - totalByItem[index];
								totalByItem[index] = nextTotalBytes;
							} else if (result.canceled) {
								throw new TurboFileTransferCanceledError();
							} else {
								failures.push({ name: item.displayName ?? item.targetName, path: item.sourcePath, message: result.message });
							}
						} catch (error) {
							if (!preserveDirectErrors || !controller.captureDirectError(error)) {
								throw error;
							}
						} finally {
							completedItems++;
							childProgressIds.delete(childProgressId);
							this.sftpMoveReceipts.delete(childProgressId);
							disposable.dispose();
							this.fireBatchAggregateProgress(request, aggregateTransferredBytes, Math.max(expectedBytes, aggregateTotalBytes), relay ? 'relay-upload' : 'transfer', 'Batch transfer in progress.', completedItems, items.length, item.displayName ?? item.targetName, false, undefined, relay ? aggregateDownloadedBytes : undefined);
						}
					});
				}
			});

			if (request.operation === 'move' && request.progressId && failures.length === 0 && successfulItems.length === items.length && sourceReceipts.size) {
				// SSH-to-SSH attempts defer cleanup to their coordinator. Keep their confirmed
				// SFTP receipts even though this inner attempt intentionally runs as a copy.
				this.batchMoveSnapshots.set(request.progressId, new Map([...sourceReceipts, ...this.batchMoveSnapshots.get(request.progressId) ?? []]));
			}
			if (operation === 'move' && failures.length === 0 && successfulItems.length === items.length) {
				const cleanupFailures = await this.deleteBatchSources(request.source, successfulItems, request.progressId, sourceReceipts);
				failures.push(...cleanupFailures);
			}
			const bytes = Math.max(completedBytes, expectedBytes > 0 && failures.length === 0 ? expectedBytes : 0);
			if (failures.length === 0) {
				const progressBytes = Math.max(bytes, aggregateTransferredBytes);
				this.fireTransferProgress(request, progressBytes, Math.max(progressBytes, aggregateTotalBytes), 'complete', 'Batch transfer completed.', true, {
					strategy: chosenStrategy,
					completedItems: successfulItems.length,
					totalItems: items.length
				});
			}
			const failed = failures.length;
			return this.createBatchTransferResult(failed === 0, chosenStrategy, bytes, failed === 0 ? 'Batch transfer completed.' : `Batch transfer completed with ${failed} failure(s).`, successfulItems.length, failed, failures, startedAt, request.progressId);
		} catch (error) {
			if (!(error instanceof TurboFileRemoteCancellationError) && (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId))) {
				return this.createBatchTransferResult(false, [...successfulStrategies][0] ?? fallbackStrategy, Math.max(completedBytes, aggregateTransferredBytes), TRANSFER_CANCELED_MESSAGE, successfulItems.length, failures.length, failures, startedAt, request.progressId, true);
			}
			throw error;
		} finally {
			unregisterCancel();
		}
	}

	private fireBatchAggregateProgress(request: ITurboFileBatchTransferRequest, transferredBytes: number, totalBytes: number, phase: ITurboFileTransferProgressEvent['phase'], detail: string, completedItems: number, totalItems: number, currentName?: string, force = false, strategy?: ITurboFileTransferResult['strategy'], relayDownloadedBytes?: number): void {
		this.fireTransferProgress(request, transferredBytes, totalBytes, phase, detail, force, {
			relayDownloadedBytes,
			strategy,
			completedItems,
			totalItems,
			currentName
		});
	}

	private async deleteBatchSources(source: ITurboFileTransferEndpoint, items: readonly ITurboFileBatchTransferItem[], progressId?: string, receipts?: ReadonlyMap<string, ISftpMoveReceipt>): Promise<ITurboFileBatchTransferFailure[]> {
		const failures: ITurboFileBatchTransferFailure[] = [];
		// A pre-transfer snapshot can contain nanosecond timestamps and directory identities.
		// Never replace that stronger evidence with the seconds-only SFTP receipt.
		const snapshots = new Map([...receipts ?? [], ...this.batchMoveSnapshots.get(progressId ?? '') ?? []]);
		for (const item of items) {
			try {
				const snapshot = snapshots.get(item.sourcePath);
				if (!snapshot) {
					throw new Error(localize('turbofile.moveMissingSnapshot', 'The copy completed, but the source was kept because its original metadata could not be verified: {0}', item.sourcePath));
				}
				await this.deleteSftpMoveSources(source, snapshot, progressId);
			} catch (error) {
				failures.push({ name: item.displayName ?? item.targetName, path: item.sourcePath, message: formatTransferError(error) });
			}
		}
		return failures;
	}

	private async captureBatchMoveSources(source: ITurboFileTransferEndpoint, items: readonly ITurboFileBatchTransferItem[], progressId?: string): Promise<Map<string, ITurboFileMoveSnapshot>> {
		const paths = items.map(item => item.sourcePath);
		const checkCanceled = (): void => this.throwIfTransferCanceled(progressId);
		if (source.kind === 'local') {
			return captureTurboFileLocalMoveSnapshots(paths, checkCanceled);
		}
		if (!paths.some(looksLikeWindowsPath)) {
			try {
				const output = await this.withSshClient(source, client => this.execRemoteWithInput(client, buildTurboFilePosixMoveCaptureCommand(), encodeTurboFileMoveCapturePaths(paths), {
					progressId,
					inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
					inactivityMessage: 'Move metadata capture produced no progress.'
				}));
				checkCanceled();
				return decodeTurboFileRemoteMoveSnapshots(paths, output);
			} catch (error) {
				if (!formatTransferError(error).includes('TURBOFILE_MOVE_PYTHON_UNAVAILABLE')) { throw error; }
			}
		}
		return this.withSftp(source, sftp => captureTurboFileRemoteMoveSnapshots(paths, {
			stat: path => this.remoteLstat(sftp, path),
			readDirectory: path => this.readRemoteDirectory(sftp, path)
		}, checkCanceled), progressId);
	}

	/** Remove only the unchanged files whose SFTP commits were acknowledged, then empty directories. */
	private async deleteSftpMoveSources(source: ITurboFileTransferEndpoint, receipt: ISftpMoveReceipt, progressId?: string): Promise<void> {
		let retained = receipt.retained ?? false;
		const directories = [...receipt.directories].sort((a, b) => b.length - a.length);
		const unsafeDirectories = new Set<string>();
		const hasUnsafeParent = (file: string): boolean => {
			let current = source.kind === 'local' ? dirname(file) : getRemoteParentPath(file);
			for (;;) {
				if (unsafeDirectories.has(current)) { return true; }
				const parent = source.kind === 'local' ? dirname(current) : getRemoteParentPath(current);
				if (parent === current || !parent) { return false; }
				current = parent;
			}
		};
		if (source.kind === 'local') {
			const identities = new Map(receipt.directoryMetadata?.map(entry => [entry.path, entry]));
			for (const directory of directories) {
				this.throwIfTransferCanceled(progressId);
				const current = await fsp.lstat(directory).catch(() => undefined);
				const expected = identities.get(directory);
				if (!current?.isDirectory() || current.isSymbolicLink() || (expected && (current.ino !== expected.ino || current.dev !== expected.dev))) {
					unsafeDirectories.add(directory);
					retained = true;
				}
			}
			for (const file of receipt.files) {
				this.throwIfTransferCanceled(progressId);
				if (hasUnsafeParent(file.path)) { retained = true; continue; }
				try {
					const current = await fsp.lstat(file.path);
					if (!current.isFile() || current.size !== file.size || current.mtimeMs !== file.mtime || current.ctimeMs !== file.ctime || current.ino !== file.ino || (file.dev !== undefined && current.dev !== file.dev)) {
						retained = true;
						continue;
					}
					await fsp.unlink(file.path);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { retained = true; }
				}
			}
			for (const directory of directories) {
				this.throwIfTransferCanceled(progressId);
				if (unsafeDirectories.has(directory) || hasUnsafeParent(directory)) { retained = true; continue; }
				await fsp.rmdir(directory).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { retained = true; } });
			}
		} else {
			if (receipt.files.some(file => !file.mtimeNs || !file.ctimeNs || !file.inoText || !file.devText)) {
				throw new Error(localize('turbofile.moveRemoteMetadataInsufficient', 'The copy completed, but the source was kept: this device only supplies coarse file timestamps, so changes to the source cannot be safely ruled out. The move is only partially completed.'));
			}
			if (receipt.rootPath && !looksLikeWindowsPath(receipt.rootPath)) {
				try {
					const output = await this.withSshClient(source, client => this.execRemoteWithInput(client, buildTurboFilePosixMoveCleanupCommand(), encodeTurboFileMoveCleanupSnapshot(receipt), {
						progressId,
						inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
						inactivityMessage: 'Safe move cleanup produced no progress.'
					}));
					const result: { retained?: boolean } = JSON.parse(output.toString('utf8'));
					if (result.retained !== false) {
						throw new Error(localize('turbofile.moveChangedSourcePreserved', 'The copy completed. New, changed, or unavailable source items were preserved; the move is only partially completed.'));
					}
					return;
				} catch (error) {
					if (!formatTransferError(error).includes('TURBOFILE_MOVE_PYTHON_UNAVAILABLE')) { throw error; }
				}
			}
			if (receipt.files.length) {
				throw new Error(localize('turbofile.moveRemoteVerifierUnavailable', 'The copy completed, but the source was kept because precise source verification is unavailable on this device. The move is only partially completed.'));
			}
			await this.withSftp(source, async sftp => {
				for (const directory of directories) {
					this.throwIfTransferCanceled(progressId);
					const current = await this.remoteLstat(sftp, directory).catch(() => undefined);
					if (!current?.isDirectory() || current.isSymbolicLink()) { unsafeDirectories.add(directory); retained = true; }
				}
				for (const file of receipt.files) {
					this.throwIfTransferCanceled(progressId);
					if (hasUnsafeParent(file.path)) { retained = true; continue; }
					try {
						const current = await this.remoteLstat(sftp, file.path);
						if (!current.isFile() || current.isSymbolicLink() || current.size !== file.size || current.mtime !== file.mtime) {
							retained = true;
							continue;
						}
						await this.unlinkRemote(sftp, file.path);
					} catch (error) {
						if (!isRemotePathMissingError(error)) { retained = true; }
					}
				}
				for (const directory of directories) {
					this.throwIfTransferCanceled(progressId);
					if (unsafeDirectories.has(directory) || hasUnsafeParent(directory)) { retained = true; continue; }
					await this.rmdirRemote(sftp, directory).catch(error => { if (!isRemotePathMissingError(error)) { retained = true; } });
				}
			}, progressId);
		}
		if (retained) {
			throw new Error(localize('turbofile.moveChangedSourcePreserved', 'The copy completed. New, changed, or unavailable source items were preserved; the move is only partially completed.'));
		}
	}

	private joinBatchTargetPath(targetDirectory: ITurboFileTransferEndpoint, targetName: string): string {
		return joinRemotePath(targetDirectory.path, targetName);
	}

	private recordTransferSchedulingResult(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, result: ITurboFileTransferResult | ITurboFileBatchTransferResult): void {
		if (result.ok) {
			this.forEachUniqueTransferEndpoint(source, target, endpoint => this.transferScheduler.recordSuccess(endpoint));
			return;
		}
		const messages = 'failures' in result && result.failures.length ? result.failures.map(failure => failure.message) : [result.message];
		const failures = messages.map(message => classifyTurboFileTransferFailure(new Error(message)));
		const failure = failures.find(candidate => candidate.category === 'no-space')
			?? failures.find(candidate => candidate.reduceConcurrency)
			?? failures[0]
			?? classifyTurboFileTransferFailure(new Error(result.message));
		this.recordClassifiedTransferSchedulingFailure(source, target, failure);
	}

	private recordTransferSchedulingFailure(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, error: unknown): void {
		this.recordClassifiedTransferSchedulingFailure(source, target, classifyTurboFileTransferFailure(error));
	}

	private recordClassifiedTransferSchedulingFailure(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, failure: ITurboFileTransferFailure): void {
		const endpoints = failure.category === 'no-space' ? [target] : [source, target];
		this.forEachUniqueTransferEndpoint(...endpoints, endpoint => this.transferScheduler.recordResult(endpoint, failure));
	}

	private forEachUniqueTransferEndpoint(...args: [...ITurboFileTransferEndpoint[], (endpoint: ITurboFileTransferEndpoint) => void]): void {
		const callback = args.pop() as (endpoint: ITurboFileTransferEndpoint) => void;
		const seen = new Set<string>();
		for (const endpoint of args as ITurboFileTransferEndpoint[]) {
			const key = getTurboFileTransferDeviceKey(endpoint);
			if (!seen.has(key)) {
				seen.add(key);
				callback(endpoint);
			}
		}
	}

	private createBatchTransferResult(ok: boolean, strategy: ITurboFileTransferResult['strategy'], bytes: number, message: string, completed: number, failed: number, failures: ITurboFileBatchTransferFailure[], startedAt: number, progressId?: string, canceled = false): ITurboFileBatchTransferResult {
		const durationMs = this.getTransferDurationMs(progressId, startedAt);
		return {
			ok,
			strategy,
			bytes,
			message,
			completed,
			failed,
			failures,
			canceled,
			durationMs,
			averageBytesPerSecond: Math.round(bytes / (durationMs / 1000))
		};
	}

	async createDirectory(endpoint: ITurboFileTransferEndpoint): Promise<ITurboFileFileOperationResult> {
		return this.createDirectoryCore(endpoint);
	}

	private async createDirectoryCore(endpoint: ITurboFileTransferEndpoint): Promise<ITurboFileFileOperationResult> {
		try {
			if (endpoint.kind === 'local') {
				await fsp.mkdir(endpoint.path, { recursive: true });
			} else {
				// Keep mutations on the task SFTP session instead of the pane browsing session. Some NAS
				// implementations expose different write permissions/state on a long-lived directory session.
				for (let attempt = 0; ; attempt++) {
					try {
						await this.withSftp(endpoint, sftp => this.ensureRemoteDirectory(sftp, endpoint.path));
						break;
					} catch (error) {
						// A few NAS products expose a restricted SFTP mkdir implementation while
						// allowing the same account to create directories through its SSH shell.
						// Try that path only for an explicit permission-style SFTP failure; all
						// other errors keep the normal bounded transport retry behavior below.
						if (!looksLikeWindowsPath(endpoint.path) && isRemotePermissionError(error) && !(endpoint.connection && isTurboFileSftpHome(endpoint.connection, endpoint.path))) {
							try {
								await this.withSshClient(endpoint, client => this.execRemote(client, buildPortablePosixMkdir(endpoint.path)), undefined);
								break;
							} catch {
								// Preserve the original SFTP error when the shell is unavailable or
								// has the same permission restriction.
							}
						}
						const retryDelay = attempt < REMOTE_DIRECTORY_READ_MAX_ATTEMPTS - 1 && shouldRetryRemoteDirectoryRead(error)
							? getRemoteDirectoryReadRetryDelay(attempt)
							: undefined;
						if (retryDelay === undefined) {
							throw error;
						}
						await new Promise(resolve => setTimeout(resolve, retryDelay));
					}
				}
			}
			this.clearRemoteDirectoryListingCache(endpoint);
			return { ok: true, message: 'Directory created.' };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	async movePathsToTrash(request: ITurboFileMoveToTrashRequest): Promise<ITurboFileTrashOperationResult> {
		if (request.progressId) {
			this.transferCancellationRequests.delete(request.progressId);
		}
		try {
			const result = await this.movePathsToTrashCore(request);
			return this.isTransferCanceled(request.progressId) ? this.createCanceledTrashOperationResult() : result;
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				return this.createCanceledTrashOperationResult();
			}
			throw error;
		} finally {
			this.clearTaskCancellation(request.progressId);
		}
	}

	private async movePathsToTrashCore(request: ITurboFileMoveToTrashRequest): Promise<ITurboFileTrashOperationResult> {
		const deviceIdentity = getTurboFileTrashDeviceIdentity(this.withLocalTrashIdentity(request.device));
		const validationResults: ITurboFileTrashItemResult[] = [];
		const validSources: ITurboFileTrashSource[] = [];
		for (const source of request.sources) {
			this.throwIfTransferCanceled(request.progressId);
			try {
				if (source.endpoint.kind !== request.device.kind) {
					throw new Error('Recycle-bin source does not belong to the selected device.');
				}
				if (getFileOperationDeviceKey(source.endpoint) !== getFileOperationDeviceKey(request.device)) {
					throw new Error('Recycle-bin source belongs to a different device connection.');
				}
				if (isTurboFileProtectedTrashSource(source.endpoint.path, looksLikeWindowsPath(source.endpoint.path))) {
					throw new Error('Refusing to move a filesystem root or recycle-bin path to the recycle bin.');
				}
				validSources.push(source);
			} catch (error) {
				validationResults.push({ path: source.endpoint.path, ok: false, message: error instanceof Error ? error.message : String(error) });
			}
		}
		let trashResults: ITurboFileTrashItemResult[];
		if (request.device.kind === 'ssh' && validSources.length) {
			trashResults = await this.moveRemotePathsToTrash(validSources, deviceIdentity, request.progressId);
		} else {
			const workerLimit = validSources.some(source => source.type === 'directory') ? BATCH_TRANSFER_DIRECTORY_WORKERS : BATCH_TRANSFER_WORKERS;
			const preparedRoots = new Set<string>();
			trashResults = await mapLimit(validSources, workerLimit, async source => {
				try {
					this.throwIfTransferCanceled(request.progressId);
					const item = await this.moveLocalPathToTrash(source, deviceIdentity, preparedRoots);
					this.clearRemoteDirectoryListingCache(source.endpoint);
					return { id: item.id, path: source.endpoint.path, ok: true, message: 'Moved to recycle bin.' } satisfies ITurboFileTrashItemResult;
				} catch (error) {
					return { path: source.endpoint.path, ok: false, message: error instanceof Error ? error.message : String(error) } satisfies ITurboFileTrashItemResult;
				}
			});
		}
		const fallback = await runTurboFileTrashFallback(
			validSources,
			trashResults,
			endpoint => this.deletePathCore(endpoint, true, request.progressId),
			(entries, task) => {
				const workerLimit = entries.some(entry => entry.source.type === 'directory') ? BATCH_TRANSFER_DIRECTORY_WORKERS : BATCH_TRANSFER_WORKERS;
				return mapLimit(entries, workerLimit, task);
			}
		);
		trashResults = fallback.results;
		return this.createTrashOperationResult(
			combineTurboFileTrashOperationResults(validationResults, trashResults),
			fallback.usedFallback
				? localize('turbofileTrashFallbackOperationSucceeded', 'Deleted. Some items could not be moved to the recycle bin and were permanently deleted.')
				: 'Moved to recycle bin.'
		);
	}

	async listTrashItems(device: ITurboFileTrashDevice): Promise<ITurboFileTrashListing> {
		try {
			const normalizedDevice = this.withLocalTrashIdentity(device);
			const items = normalizedDevice.kind === 'local'
				? await this.listLocalTrashItems(normalizedDevice)
				: await this.listRemoteTrashItems(normalizedDevice);
			return {
				ok: true,
				message: 'Recycle bin loaded.',
				items: sortTurboFileTrashItems(items),
				inaccessibleVolumes: []
			};
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
				items: [],
				inaccessibleVolumes: []
			};
		}
	}

	async restoreTrashItems(request: ITurboFileRestoreTrashRequest): Promise<ITurboFileTrashOperationResult> {
		return this.restoreTrashItemsCore(request);
	}

	private async restoreTrashItemsCore(request: ITurboFileRestoreTrashRequest): Promise<ITurboFileTrashOperationResult> {
		const device = this.withLocalTrashIdentity(request.device);
		const expectedIdentity = getTurboFileTrashDeviceIdentity(device);
		const results: ITurboFileTrashItemResult[] = [];
		for (const item of request.items) {
			try {
				if (item.deviceIdentity !== expectedIdentity) {
					throw new Error('Recycle-bin item belongs to a different device.');
				}
				const result = device.kind === 'local'
					? await this.restoreLocalTrashItem(item, request.conflictPolicy)
					: await this.restoreRemoteTrashItem(device, item, request.conflictPolicy);
				results.push(result);
			} catch (error) {
				results.push({ id: item.id, path: item.originalPath, ok: false, message: error instanceof Error ? error.message : String(error) });
			}
		}
		return this.createTrashOperationResult(results, 'Recycle-bin items restored.');
	}

	async restoreTrashPaths(request: ITurboFileRestoreTrashPathsRequest): Promise<ITurboFileTrashOperationResult> {
		const device = this.withLocalTrashIdentity(request.device);
		const item = request.item;
		if (item.type !== 'directory' || item.deviceIdentity !== getTurboFileTrashDeviceIdentity(device) || !this.isSafeTrashItem(item)) {
			return this.createTrashOperationResult(request.paths.map(path => ({
				relativePath: path.relativePath,
				path: path.relativePath,
				ok: false,
				message: 'Recycle-bin directory is invalid or belongs to a different device.'
			})), 'No recycle-bin files were restored.');
		}

		const windowsPath = device.kind === 'local' || !!device.windows || looksLikeWindowsPath(item.payloadPath);
		const seen = new Set<string>();
		const results: ITurboFileTrashItemResult[] = [];
		for (const requestedPath of request.paths) {
			try {
				const child = resolveTurboFileTrashChildPaths(item, requestedPath.relativePath, windowsPath);
				const key = windowsPath ? child.relativePath.toLocaleLowerCase() : child.relativePath;
				if (seen.has(key)) {
					throw new Error('Duplicate recycle-bin child path.');
				}
				seen.add(key);
				const result = device.kind === 'local'
					? await this.restoreLocalTrashPath(item, child.relativePath, child.payloadPath, child.originalPath, request.conflictPolicy)
					: await this.restoreRemoteTrashPath(device, item, child.relativePath, child.payloadPath, child.originalPath, request.conflictPolicy);
				results.push(result);
			} catch (error) {
				results.push({
					relativePath: requestedPath.relativePath,
					path: requestedPath.relativePath,
					ok: false,
					message: error instanceof Error ? error.message : String(error)
				});
			}
		}
		return this.createTrashOperationResult(results, 'Recycle-bin files restored.');
	}

	private async restoreLocalTrashPath(item: ITurboFileTrashItem, relativePath: string, payloadPath: string, originalPath: string, conflictPolicy: ITurboFileRestoreTrashPathsRequest['conflictPolicy']): Promise<ITurboFileTrashItemResult> {
		let targetPath = originalPath;
		if (await this.localPathExists(targetPath)) {
			if (conflictPolicy === 'cancel') {
				return { relativePath, path: originalPath, ok: false, conflict: true, message: 'An item with the same name already exists.' };
			}
			targetPath = await this.findLocalKeepBothPath(targetPath);
		}
		if (!await this.localPathExists(payloadPath)) {
			throw new Error('Recycle-bin file no longer exists.');
		}
		await fsp.mkdir(dirname(targetPath), { recursive: true });
		await fsp.rename(payloadPath, targetPath);
		await this.cleanupLocalTrashPathAfterRestore(item, payloadPath);
		return { relativePath, path: originalPath, restoredPath: targetPath, ok: true, message: 'Restored.' };
	}

	private async cleanupLocalTrashPathAfterRestore(item: ITurboFileTrashItem, payloadPath: string): Promise<void> {
		let parent = dirname(payloadPath);
		while (!trashPathsEqual(parent, item.payloadPath, true)) {
			if (!parent || !parent.toLocaleLowerCase().startsWith(`${item.payloadPath.replace(/[\\/]+$/, '').toLocaleLowerCase()}\\`)) {
				break;
			}
			try {
				await fsp.rmdir(parent);
			} catch {
				break;
			}
			parent = dirname(parent);
		}
		const remaining = await fsp.readdir(item.payloadPath).catch(error => {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return [];
			}
			throw error;
		});
		if (!remaining.length) {
			try {
				await fsp.rmdir(item.payloadPath);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
					throw error;
				}
			}
			await fsp.rm(join(item.trashRoot, 'info', `${item.id}.json`), { force: true });
		}
	}

	private async restoreRemoteTrashPath(device: ITurboFileTrashDevice, item: ITurboFileTrashItem, relativePath: string, payloadPath: string, originalPath: string, conflictPolicy: ITurboFileRestoreTrashPathsRequest['conflictPolicy']): Promise<ITurboFileTrashItemResult> {
		if (!device.connection) {
			throw new Error('SSH recycle-bin operations require a connection.');
		}
		const endpoint: ITurboFileTransferEndpoint = { kind: 'ssh', path: payloadPath, connection: device.connection, label: device.label };
		let targetPath = originalPath;
		let conflict = false;
		await this.withDirectorySftp(endpoint, async sftp => {
			if (!await this.remotePathExists(sftp, payloadPath)) {
				throw new Error('Recycle-bin file no longer exists.');
			}
			if (await this.remotePathExists(sftp, targetPath)) {
				if (conflictPolicy === 'cancel') {
					conflict = true;
					return;
				}
				targetPath = await this.findRemoteKeepBothPath(sftp, targetPath);
			}
			await this.ensureRemoteDirectory(sftp, getRemoteParentPath(targetPath));
		});
		if (conflict) {
			return { relativePath, path: originalPath, ok: false, conflict: true, message: 'An item with the same name already exists.' };
		}
		await this.moveRemotePathWithFallback(endpoint, targetPath);
		await this.cleanupRemoteTrashPathAfterRestore(endpoint, item, payloadPath);
		return { relativePath, path: originalPath, restoredPath: targetPath, ok: true, message: 'Restored.' };
	}

	private async cleanupRemoteTrashPathAfterRestore(endpoint: ITurboFileTransferEndpoint, item: ITurboFileTrashItem, payloadPath: string): Promise<void> {
		const windowsPath = looksLikeWindowsPath(item.payloadPath);
		await this.withDirectorySftp(endpoint, async sftp => {
			let parent = getRemoteParentPath(payloadPath);
			while (!trashPathsEqual(parent, item.payloadPath, windowsPath) && isTrashChildPath(item.payloadPath, parent, windowsPath)) {
				try {
					await this.rmdirRemote(sftp, parent);
				} catch {
					break;
				}
				parent = getRemoteParentPath(parent);
			}
			const remaining = await this.readRemoteDirectory(sftp, item.payloadPath).catch(() => undefined);
			if (remaining?.length === 0) {
				await this.rmdirRemote(sftp, item.payloadPath).catch(() => undefined);
				await this.unlinkRemote(sftp, joinRemotePath(joinRemotePath(item.trashRoot, 'info'), `${item.id}.json`));
			}
		});
	}

	async renameTrashItem(request: ITurboFileRenameTrashItemRequest): Promise<ITurboFileFileOperationResult> {
		return this.renameTrashItemCore(request);
	}

	private async renameTrashItemCore(request: ITurboFileRenameTrashItemRequest): Promise<ITurboFileFileOperationResult> {
		const device = this.withLocalTrashIdentity(request.device);
		const name = request.name.trim();
		if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
			return { ok: false, message: 'Recycle-bin item name is invalid.' };
		}
		if (request.item.deviceIdentity !== getTurboFileTrashDeviceIdentity(device) || !this.isSafeTrashItem(request.item)) {
			return { ok: false, message: 'Recycle-bin item is invalid or belongs to a different device.' };
		}

		const item: ITurboFileTrashItem = {
			...request.item,
			originalName: name,
			originalPath: replaceTrashItemOriginalName(request.item.originalPath, name)
		};
		const metadataPath = joinRemotePath(joinRemotePath(item.trashRoot, 'info'), `${item.id}.json`);
		const endpoint: ITurboFileTransferEndpoint = device.kind === 'local'
			? { kind: 'local', path: metadataPath, label: device.label }
			: { kind: 'ssh', path: metadataPath, connection: device.connection, label: device.label };
		if (endpoint.kind === 'ssh' && !endpoint.connection) {
			return { ok: false, message: 'SSH recycle-bin operations require a connection.' };
		}
		return this.writeFileCore(endpoint, JSON.stringify(item), 'utf8');
	}

	async permanentlyDeleteTrashItems(request: ITurboFileTrashItemsRequest): Promise<ITurboFileTrashOperationResult> {
		if (request.progressId) {
			this.transferCancellationRequests.delete(request.progressId);
		}
		try {
			const result = await this.permanentlyDeleteTrashItemsCore(request);
			return this.isTransferCanceled(request.progressId) ? this.createCanceledTrashOperationResult() : result;
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				return this.createCanceledTrashOperationResult();
			}
			throw error;
		} finally {
			this.clearTaskCancellation(request.progressId);
		}
	}

	private async permanentlyDeleteTrashItemsCore(request: ITurboFileTrashItemsRequest): Promise<ITurboFileTrashOperationResult> {
		const device = this.withLocalTrashIdentity(request.device);
		const expectedIdentity = getTurboFileTrashDeviceIdentity(device);
		const validItems = request.items.filter(item => item.deviceIdentity === expectedIdentity && this.isSafeTrashItem(item));
		if (!validItems.length) {
			return this.createTrashOperationResult(request.items.map(item => ({
				id: item.id,
				path: item.originalPath,
				ok: false,
				message: 'Recycle-bin item is invalid or belongs to a different device.'
			})), 'No recycle-bin items were deleted.');
		}
		const results = await this.deleteTrashItemsNative(device, validItems, request.progressId);
		return this.createTrashOperationResult(results, 'Recycle-bin items permanently deleted.');
	}

	async emptyTrash(device: ITurboFileTrashDevice, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileTrashOperationResult> {
		const progressId = options.progressId;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			const result = await this.emptyTrashCore(device, progressId);
			return this.isTransferCanceled(progressId) ? this.createCanceledTrashOperationResult() : result;
		} catch (error) {
			if (this.isTransferCanceled(progressId)) {
				return this.createCanceledTrashOperationResult();
			}
			throw error;
		} finally {
			this.clearTaskCancellation(progressId);
		}
	}

	private async emptyTrashCore(device: ITurboFileTrashDevice, progressId?: string): Promise<ITurboFileTrashOperationResult> {
		return this.emptyTrashNative(this.withLocalTrashIdentity(device), progressId);
	}

	async getTrashState(device: ITurboFileTrashDevice): Promise<ITurboFileTrashState> {
		try {
			const hasItems = await this.hasTrashItemsNative(this.withLocalTrashIdentity(device));
			return { ok: true, message: hasItems ? 'Recycle bin contains items.' : 'Recycle bin is empty.', hasItems, itemCount: hasItems ? 1 : 0 };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error), hasItems: false, itemCount: 0 };
		}
	}

	private withLocalTrashIdentity(device: ITurboFileTrashDevice): ITurboFileTrashDevice {
		if (device.kind !== 'local' || device.localUserIdentity) {
			return device;
		}
		const info = userInfo();
		const domain = process.env.USERDOMAIN?.trim();
		return {
			...device,
			localUserIdentity: domain ? `${domain}\\${info.username}` : info.username
		};
	}

	private createTrashOperationResult(results: readonly ITurboFileTrashItemResult[], successMessage: string): ITurboFileTrashOperationResult {
		const completed = results.filter(result => result.ok).length;
		const failed = results.length - completed;
		return {
			ok: failed === 0,
			message: failed === 0 ? successMessage : `${completed} succeeded, ${failed} failed.`,
			completed,
			failed,
			results
		};
	}

	private async moveLocalPathToTrash(source: ITurboFileTrashSource, deviceIdentity: string, preparedRoots: Set<string>): Promise<ITurboFileTrashItem> {
		const { trashRoot, volumeId } = this.resolveLocalTrashRoot(source.endpoint.path, deviceIdentity);
		const filesDirectory = join(trashRoot, 'files');
		const infoDirectory = join(trashRoot, 'info');
		const id = createTurboFileTrashItemId();
		const payloadPath = join(filesDirectory, id);
		const pendingPath = join(infoDirectory, `${id}.pending.json`);
		const metadataPath = join(infoDirectory, `${id}.json`);
		const item: ITurboFileTrashItem = {
			id,
			originalName: basename(source.endpoint.path),
			originalPath: source.endpoint.path,
			deletedAt: Date.now(),
			type: source.type,
			knownSize: source.type === 'file' ? source.knownSize : undefined,
			volumeId,
			trashRoot,
			payloadPath,
			deviceIdentity
		};
		// Share only successful preparation within this batch. One worker's failure
		// must never send other workers into the permanent-delete fallback.
		const reused = preparedRoots.has(trashRoot);
		if (!reused) {
			await fsp.mkdir(filesDirectory, { recursive: true });
			await fsp.mkdir(infoDirectory, { recursive: true });
			preparedRoots.add(trashRoot);
		}
		await this.hideLocalTrashContainer(trashRoot);
		const withDirectory = async (directory: string, operation: () => Promise<void>) => {
			try {
				await operation();
			} catch (error) {
				// A concurrent cleanup may have removed the bin between items.
				// Retry only a missing destination directory, never a missing source.
				if (!reused || (error as NodeJS.ErrnoException).code !== 'ENOENT' || await this.localPathExists(directory)) {
					throw error;
				}
				preparedRoots.delete(trashRoot);
				await fsp.mkdir(directory, { recursive: true });
				await operation();
			}
		};
		await withDirectory(infoDirectory, () => fsp.writeFile(pendingPath, JSON.stringify(item), { encoding: 'utf8', flag: 'wx' }));
		try {
			await withDirectory(filesDirectory, () => fsp.rename(source.endpoint.path, payloadPath));
			await fsp.rename(pendingPath, metadataPath);
		} catch (error) {
			const sourceStillExists = await this.localPathExists(source.endpoint.path);
			const payloadExists = await this.localPathExists(payloadPath);
			if (sourceStillExists && !payloadExists) {
				await fsp.rm(pendingPath, { force: true }).catch(() => undefined);
			}
			throw error;
		}
		this.rememberTrashRoot(deviceIdentity, trashRoot);
		return item;
	}

	private async listLocalTrashItems(device: ITurboFileTrashDevice): Promise<ITurboFileTrashItem[]> {
		const deviceIdentity = getTurboFileTrashDeviceIdentity(device);
		const roots = await this.getLocalTrashRoots(deviceIdentity);
		const itemsByRoot = await mapLimit([...roots], BATCH_TRANSFER_DIRECTORY_WORKERS, async trashRoot => {
			const infoDirectory = join(trashRoot, 'info');
			let entries: string[];
			try {
				entries = await fsp.readdir(infoDirectory);
			} catch {
				return [];
			}
			const values = await mapLimit(entries, BATCH_TRANSFER_WORKERS, async entry => {
				if (!entry.endsWith('.json')) {
					return undefined;
				}
				const metadataPath = join(infoDirectory, entry);
				try {
					const parsed = JSON.parse(await fsp.readFile(metadataPath, 'utf8'));
					if (!isTurboFileTrashMetadata(parsed) || parsed.deviceIdentity !== deviceIdentity) {
						return undefined;
					}
					if (entry.endsWith('.pending.json')) {
						await this.recoverLocalPendingTrashItem(parsed, metadataPath);
					}
					if (await this.localPathExists(parsed.payloadPath)) {
						return parsed;
					}
				} catch {
					// Corrupt metadata remains on disk for diagnosis and is not exposed as restorable data.
				}
				return undefined;
			});
			return values.filter((item): item is ITurboFileTrashItem => !!item);
		});
		return itemsByRoot.flat();
	}

	private async recoverLocalPendingTrashItem(item: ITurboFileTrashItem, pendingPath: string): Promise<void> {
		const sourceExists = await this.localPathExists(item.originalPath);
		const payloadExists = await this.localPathExists(item.payloadPath);
		if (payloadExists && !sourceExists) {
			await fsp.rename(pendingPath, join(item.trashRoot, 'info', `${item.id}.json`));
		} else if (sourceExists && !payloadExists) {
			await fsp.rm(pendingPath, { force: true });
		}
	}

	private async restoreLocalTrashItem(item: ITurboFileTrashItem, conflictPolicy: ITurboFileRestoreTrashRequest['conflictPolicy']): Promise<ITurboFileTrashItemResult> {
		let targetPath = item.originalPath;
		if (await this.localPathExists(targetPath)) {
			if (conflictPolicy === 'cancel') {
				return { id: item.id, path: item.originalPath, ok: false, conflict: true, message: 'An item with the same name already exists.' };
			}
			targetPath = await this.findLocalKeepBothPath(targetPath);
		}
		await fsp.mkdir(dirname(targetPath), { recursive: true });
		await fsp.rename(item.payloadPath, targetPath);
		await fsp.rm(join(item.trashRoot, 'info', `${item.id}.json`), { force: true });
		return { id: item.id, path: item.originalPath, restoredPath: targetPath, ok: true, message: 'Restored.' };
	}

	private async findLocalKeepBothPath(originalPath: string): Promise<string> {
		const parent = dirname(originalPath);
		const name = basename(originalPath);
		for (let ordinal = 1; ordinal < 10000; ordinal++) {
			const candidate = join(parent, createTurboFileKeepBothName(name, ordinal));
			if (!await this.localPathExists(candidate)) {
				return candidate;
			}
		}
		throw new Error('Unable to create a unique restore name.');
	}

	private resolveLocalTrashRoot(sourcePath: string, deviceIdentity: string): { readonly trashRoot: string; readonly volumeId: string } {
		const uncMatch = /^(\\\\[^\\]+\\[^\\]+)(?:\\|$)/.exec(sourcePath);
		if (uncMatch) {
			const volumeId = uncMatch[1].toLowerCase();
			const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
			return { trashRoot: `${uncMatch[1]}\\.turbofile-trash-${userKey}\\turbofile`, volumeId };
		}
		const match = /^([A-Za-z]):[\\/]/.exec(sourcePath);
		if (!match) {
			throw new Error('Local recycle-bin deletion requires an absolute Windows path.');
		}
		const drive = match[1].toUpperCase();
		const volumeId = drive;
		const localAppDataDrive = /^([A-Za-z]):[\\/]/.exec(process.env.LOCALAPPDATA ?? '')?.[1]?.toUpperCase();
		if (drive === localAppDataDrive && process.env.LOCALAPPDATA) {
			return { trashRoot: join(process.env.LOCALAPPDATA, 'TurboFile', 'RecycleBin', volumeId), volumeId };
		}
		const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
		return { trashRoot: `${drive}:\\.turbofile-trash-${userKey}\\turbofile`, volumeId };
	}

	private async hideLocalTrashContainer(trashRoot: string): Promise<void> {
		if (platform() !== 'win32') {
			return;
		}
		const container = dirname(trashRoot);
		if (!basename(container).toLowerCase().startsWith('.turbofile-trash-')) {
			return;
		}
		const key = container.toLowerCase();
		if (this.hiddenLocalTrashContainers.has(key)) {
			return;
		}
		this.hiddenLocalTrashContainers.add(key);
		try {
			await runLocalCommand('attrib.exe', ['+H', '+S', container]);
		} catch {
			this.hiddenLocalTrashContainers.delete(key);
		}
	}

	private async getLocalTrashRoots(deviceIdentity: string): Promise<Set<string>> {
		const roots = new Set(this.trashRootsByDeviceIdentity.get(deviceIdentity));
		const localAppDataDrive = /^([A-Za-z]):[\\/]/.exec(process.env.LOCALAPPDATA ?? '')?.[1]?.toUpperCase();
		await Promise.all(Array.from({ length: 26 }, async (_, index) => {
			const code = 65 + index;
			const drive = String.fromCharCode(code);
			const { trashRoot } = this.resolveLocalTrashRoot(`${drive}:\\`, deviceIdentity);
			if (drive === localAppDataDrive || await this.localPathExists(dirname(trashRoot))) {
				roots.add(trashRoot);
			}
		}));
		await Promise.all([...roots].map(trashRoot => this.hideLocalTrashContainer(trashRoot)));
		return roots;
	}

	private localPathExists(path: string): Promise<boolean> {
		return fsp.stat(path).then(() => true, () => false);
	}

	private async moveRemotePathsToTrash(sources: readonly ITurboFileTrashSource[], deviceIdentity: string, progressId?: string): Promise<ITurboFileTrashItemResult[]> {
		const first = sources[0];
		const results: Array<ITurboFileTrashItemResult | undefined> = new Array(sources.length);
		const preparedItems: IPreparedRemoteTrashItem[] = [];
		const rootsByParent = new Map<string, { readonly trashRoot: string; readonly volumeId: string }>();
		const windowsPath = looksLikeWindowsPath(first.endpoint.path);
		if (!windowsPath) {
			const probePaths = Array.from(new Set(sources.map(source => source.type === 'directory' ? source.endpoint.path : getRemoteParentPath(source.endpoint.path))));
			if (probePaths.length > 1) {
				const batchRoots = await this.resolveRemoteTrashRoots(first.endpoint, probePaths, progressId).catch(() => new Map<string, { readonly trashRoot: string; readonly volumeId: string }>());
				for (const [probePath, root] of batchRoots) {
					rootsByParent.set(probePath, root);
				}
			}
		}
		for (const [sourceIndex, source] of sources.entries()) {
			this.throwIfTransferCanceled(progressId);
			try {
				const parentKey = source.type === 'directory' ? source.endpoint.path : getRemoteParentPath(source.endpoint.path);
				let root = rootsByParent.get(parentKey);
				if (!root) {
					root = await this.resolveRemoteTrashRoot(source.endpoint, deviceIdentity, progressId);
					rootsByParent.set(parentKey, root);
				}
				const filesDirectory = joinRemotePath(root.trashRoot, 'files');
				const infoDirectory = joinRemotePath(root.trashRoot, 'info');
				const id = createTurboFileTrashItemId();
				const item: ITurboFileTrashItem = {
					id,
					originalName: getTransferName(source.endpoint.path),
					originalPath: source.endpoint.path,
					deletedAt: Date.now(),
					type: source.type,
					knownSize: source.type === 'file' ? source.knownSize : undefined,
					volumeId: root.volumeId,
					trashRoot: root.trashRoot,
					payloadPath: joinRemotePath(filesDirectory, id),
					deviceIdentity
				};
				preparedItems.push({
					sourceIndex,
					source,
					item,
					pendingPath: joinRemotePath(infoDirectory, `${id}.pending.json`),
					metadataPath: joinRemotePath(infoDirectory, `${id}.json`)
				});
			} catch (error) {
				results[sourceIndex] = { path: source.endpoint.path, ok: false, message: error instanceof Error ? error.message : String(error) };
			}
		}
		if (!preparedItems.length) {
			return results.filter((result): result is ITurboFileTrashItemResult => result !== undefined);
		}

		let moveResults: readonly IRemoteTrashMoveResult[];
		try {
			moveResults = await this.runRemoteMutationWithSftpFallback(
				first.endpoint,
				'trash-move',
				progressId,
				async () => {
					const command = windowsPath ? buildWindowsTrashMoveBatchCommand() : buildPosixTrashMoveBatchCommand();
					const input = windowsPath
						? Buffer.from(JSON.stringify(preparedItems.map(prepared => ({
							id: prepared.item.id,
							sourcePath: prepared.source.endpoint.path,
							payloadPath: prepared.item.payloadPath,
							pendingPath: prepared.pendingPath,
							metadataPath: prepared.metadataPath,
							metadata: JSON.stringify(prepared.item)
						}))), 'utf8')
						: Buffer.from(`${preparedItems.flatMap(prepared => [
							prepared.item.id, prepared.source.endpoint.path, prepared.item.payloadPath, prepared.pendingPath, prepared.metadataPath, JSON.stringify(prepared.item)
						]).join('\0')}\0`, 'utf8');
					const output = await this.withSshClient(first.endpoint, client => this.execRemoteWithInput(client, command, input, windowsPath
						? { progressId }
						: { progressId, inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS, inactivityMessage: 'Recycle-bin batch move produced no progress.' }), progressId);
					const parsed = parseRemoteTrashMoveResults(output, windowsPath);
					if (parsed.length !== preparedItems.length || parsed.some(result => !result.ok)) {
						throw new Error(parsed.find(result => !result.ok)?.message ?? 'Remote recycle-bin batch move was incomplete.');
					}
					return parsed;
				},
				undefined,
				() => this.moveRemoteTrashItemsWithSftp(first.endpoint, preparedItems, progressId)
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			moveResults = preparedItems.map(prepared => ({ id: prepared.item.id, ok: false, message }));
		}
		const moveResultById = new Map(moveResults.map(result => [result.id, result]));
		for (const prepared of preparedItems) {
			const moveResult = moveResultById.get(prepared.item.id) ?? { id: prepared.item.id, ok: false, message: 'Remote move returned no result.' };
			if (!moveResult.ok) {
				results[prepared.sourceIndex] = { id: prepared.item.id, path: prepared.source.endpoint.path, ok: false, message: moveResult.message ?? 'Remote move failed.' };
				continue;
			}
			this.rememberTrashRoot(deviceIdentity, prepared.item.trashRoot);
			this.clearRemoteDirectoryListingCache(prepared.source.endpoint);
			results[prepared.sourceIndex] = { id: prepared.item.id, path: prepared.source.endpoint.path, ok: true, message: 'Moved to recycle bin.' };
		}
		return results.filter((result): result is ITurboFileTrashItemResult => result !== undefined);
	}

	private async moveRemoteTrashItemsWithSftp(endpoint: ITurboFileTransferEndpoint, preparedItems: readonly IPreparedRemoteTrashItem[], progressId?: string): Promise<IRemoteTrashMoveResult[]> {
		return this.withDirectorySftp(endpoint, async sftp => {
			const results: IRemoteTrashMoveResult[] = [];
			for (const prepared of preparedItems) {
				this.throwIfTransferCanceled(progressId);
				try {
					const filesDirectory = getRemoteParentPath(prepared.item.payloadPath);
					const infoDirectory = getRemoteParentPath(prepared.metadataPath);
					await Promise.all([
						this.ensureRemoteDirectory(sftp, filesDirectory),
						this.ensureRemoteDirectory(sftp, infoDirectory)
					]);
					let [sourceExists, payloadExists, metadataExists, pendingExists] = await Promise.all([
						this.remotePathExists(sftp, prepared.source.endpoint.path),
						this.remotePathExists(sftp, prepared.item.payloadPath),
						this.remotePathExists(sftp, prepared.metadataPath),
						this.remotePathExists(sftp, prepared.pendingPath)
					]);
					if (!sourceExists && payloadExists && metadataExists) {
						results.push({ id: prepared.item.id, ok: true });
						continue;
					}
					if (!sourceExists && payloadExists && !metadataExists) {
						if (!pendingExists) {
							await this.writeRemoteBuffer(sftp, prepared.pendingPath, Buffer.from(JSON.stringify(prepared.item), 'utf8'));
							pendingExists = true;
						}
						await this.renameRemote(sftp, prepared.pendingPath, prepared.metadataPath);
						results.push({ id: prepared.item.id, ok: true });
						continue;
					}
					if (!sourceExists) {
						throw new Error(`Recycle-bin source does not exist: ${prepared.source.endpoint.path}`);
					}
					if (payloadExists || metadataExists) {
						throw new Error(`Recycle-bin target already exists: ${prepared.item.id}`);
					}
					if (!pendingExists) {
						await this.writeRemoteBuffer(sftp, prepared.pendingPath, Buffer.from(JSON.stringify(prepared.item), 'utf8'));
					}
					let payloadMoved = false;
					try {
						await this.renameRemote(sftp, prepared.source.endpoint.path, prepared.item.payloadPath);
						payloadMoved = true;
						await this.renameRemote(sftp, prepared.pendingPath, prepared.metadataPath);
					} catch (error) {
						if (payloadMoved) {
							await this.renameRemote(sftp, prepared.item.payloadPath, prepared.source.endpoint.path).catch(() => undefined);
						}
						await this.unlinkRemote(sftp, prepared.pendingPath).catch(() => undefined);
						throw error;
					}
					results.push({ id: prepared.item.id, ok: true });
				} catch (error) {
					results.push({ id: prepared.item.id, ok: false, message: error instanceof Error ? error.message : String(error) });
				}
			}
			return results;
		}, progressId);
	}

	private async listRemoteTrashItems(device: ITurboFileTrashDevice): Promise<ITurboFileTrashItem[]> {
		const connection = device.connection;
		if (!connection) {
			throw new Error('SSH recycle-bin operations require a connection.');
		}
		const deviceIdentity = getTurboFileTrashDeviceIdentity(device);
		const endpoint: ITurboFileTransferEndpoint = { kind: 'ssh', path: device.windows ? 'C:\\' : '/', connection, label: device.label };
		const rememberedRoots = [...(this.trashRootsByDeviceIdentity.get(deviceIdentity) ?? [])];
		const windowsPath = !!device.windows;
		const records = await this.runRemoteMutationWithSftpFallback(
			endpoint,
			'trash-list',
			undefined,
			async () => {
				const command = windowsPath
					? buildWindowsTrashListCommand(deviceIdentity, rememberedRoots)
					: buildPosixTrashListCommand(rememberedRoots);
				const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteBytes(client, command, {
					inactivityTimeoutMs: REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS,
					inactivityMessage: 'Recycle-bin metadata listing produced no output.'
				}));
				return parseRemoteTrashMetadataRecords(output, windowsPath);
			},
			undefined,
			() => this.listRemoteTrashMetadataWithSftp(endpoint, rememberedRoots, windowsPath)
		);
		const items: ITurboFileTrashItem[] = [];
		const pending: Array<{ readonly item: ITurboFileTrashItem; readonly metadataPath: string }> = [];
		const seenIds = new Set<string>();
		for (const record of records) {
			try {
				const parsed = JSON.parse(record.metadata);
				if (!isTurboFileTrashMetadata(parsed) || parsed.deviceIdentity !== deviceIdentity || !this.isSafeTrashItem(parsed)) {
					continue;
				}
				const isPending = record.metadataPath.endsWith('.pending.json');
				const expectedMetadataPath = joinRemotePath(joinRemotePath(parsed.trashRoot, 'info'), `${parsed.id}${isPending ? '.pending' : ''}.json`);
				if (!trashPathsEqual(record.metadataPath, expectedMetadataPath, windowsPath) || seenIds.has(parsed.id)) {
					continue;
				}
				this.rememberTrashRoot(deviceIdentity, parsed.trashRoot);
				seenIds.add(parsed.id);
				if (isPending) {
					pending.push({ item: parsed, metadataPath: record.metadataPath });
				} else {
					items.push(parsed);
				}
			} catch {
				// Keep corrupt remote metadata untouched for diagnosis.
			}
		}
		if (pending.length) {
			const recoveredIds = await this.recoverRemotePendingTrashItemsNative(endpoint, pending, windowsPath);
			for (const value of pending) {
				if (recoveredIds.has(value.item.id)) {
					items.push(value.item);
				}
			}
		}
		return items;
	}

	private async listRemoteTrashMetadataWithSftp(endpoint: ITurboFileTransferEndpoint, rememberedRoots: readonly string[], windowsPath: boolean): Promise<IRemoteTrashMetadataRecord[]> {
		return this.withDirectorySftp(endpoint, async sftp => {
			const roots = await this.getRemoteTrashRootsForSftp(sftp, rememberedRoots, windowsPath);
			const records: IRemoteTrashMetadataRecord[] = [];
			for (const root of roots) {
				const infoDirectory = joinRemotePath(root, 'info');
				const entries = await this.readRemoteDirectory(sftp, infoDirectory).catch(() => []);
				for (const entry of entries) {
					if (!entry.filename.endsWith('.json') || !entry.attrs.isFile()) {
						continue;
					}
					const metadataPath = joinRemotePath(infoDirectory, entry.filename);
					const metadata = await this.readRemoteFileWithSftp(sftp, metadataPath, Math.max(0, entry.attrs.size));
					records.push({ metadataPath, metadata: metadata.toString('utf8') });
				}
			}
			return records;
		});
	}

	private async recoverRemotePendingTrashItemsNative(endpoint: ITurboFileTransferEndpoint, pending: readonly { readonly item: ITurboFileTrashItem; readonly metadataPath: string }[], windowsPath: boolean): Promise<Set<string>> {
		const command = windowsPath ? buildWindowsTrashPendingRecoveryCommand() : buildPosixTrashPendingRecoveryCommand();
		const input = windowsPath
			? Buffer.from(JSON.stringify(pending.map(value => ({ id: value.item.id, sourcePath: value.item.originalPath, payloadPath: value.item.payloadPath, pendingPath: value.metadataPath, metadataPath: joinRemotePath(joinRemotePath(value.item.trashRoot, 'info'), `${value.item.id}.json`) }))), 'utf8')
			: Buffer.from(`${pending.flatMap(value => [value.item.id, value.item.originalPath, value.item.payloadPath, value.metadataPath, joinRemotePath(joinRemotePath(value.item.trashRoot, 'info'), `${value.item.id}.json`)]).join('\0')}\0`, 'utf8');
		const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteWithInput(client, command, input, { timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS }));
		return new Set(parseRemoteTrashMoveResults(output, windowsPath).filter(result => result.ok).map(result => result.id));
	}

	private async restoreRemoteTrashItem(device: ITurboFileTrashDevice, item: ITurboFileTrashItem, conflictPolicy: ITurboFileRestoreTrashRequest['conflictPolicy']): Promise<ITurboFileTrashItemResult> {
		const connection = device.connection;
		if (!connection) {
			throw new Error('SSH recycle-bin operations require a connection.');
		}
		const endpoint: ITurboFileTransferEndpoint = { kind: 'ssh', path: item.payloadPath, connection, label: device.label };
		let targetPath = item.originalPath;
		await this.withDirectorySftp(endpoint, async sftp => {
			if (await this.remotePathExists(sftp, targetPath)) {
				if (conflictPolicy === 'cancel') {
					return;
				}
				targetPath = await this.findRemoteKeepBothPath(sftp, targetPath);
			}
			await this.ensureRemoteDirectory(sftp, getRemoteParentPath(targetPath));
		});
		if (targetPath === item.originalPath) {
			const conflict = await this.withDirectorySftp(endpoint, sftp => this.remotePathExists(sftp, targetPath));
			if (conflict) {
				return { id: item.id, path: item.originalPath, ok: false, conflict: true, message: 'An item with the same name already exists.' };
			}
		}
		await this.moveRemotePathWithFallback(endpoint, targetPath);
		await this.withDirectorySftp(endpoint, sftp => this.unlinkRemote(sftp, joinRemotePath(joinRemotePath(item.trashRoot, 'info'), `${item.id}.json`)));
		return { id: item.id, path: item.originalPath, restoredPath: targetPath, ok: true, message: 'Restored.' };
	}

	private async findRemoteKeepBothPath(sftp: ISFTPWrapper, originalPath: string): Promise<string> {
		const parent = getRemoteParentPath(originalPath);
		const name = getTransferName(originalPath);
		for (let ordinal = 1; ordinal < 10000; ordinal++) {
			const candidate = joinRemotePath(parent, createTurboFileKeepBothName(name, ordinal));
			if (!await this.remotePathExists(sftp, candidate)) {
				return candidate;
			}
		}
		throw new Error('Unable to create a unique restore name.');
	}

	private async resolveRemoteTrashRoots(endpoint: ITurboFileTransferEndpoint, probePaths: readonly string[], progressId?: string): Promise<Map<string, { readonly trashRoot: string; readonly volumeId: string }>> {
		const input = createTarNullListBuffer(probePaths);
		const output = await this.withSshClient(endpoint, client => this.execRemoteWithInput(client, buildPosixTrashRootBatchCommand(), input, {
			progressId,
			inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
			inactivityMessage: 'Recycle-bin filesystem detection produced no progress.'
		}), progressId);
		const fields = output.toString('utf8').split('\0');
		const roots = new Map<string, { readonly trashRoot: string; readonly volumeId: string }>();
		for (let index = 0; index + 2 < fields.length; index += 3) {
			const probePath = fields[index];
			const volumeId = fields[index + 1];
			const trashRoot = fields[index + 2];
			if (probePath && volumeId && trashRoot) {
				roots.set(probePath, { trashRoot, volumeId });
			}
		}
		return roots;
	}

	private async resolveRemoteTrashRoot(endpoint: ITurboFileTransferEndpoint, deviceIdentity: string, progressId?: string): Promise<{ readonly trashRoot: string; readonly volumeId: string }> {
		if (looksLikeWindowsPath(endpoint.path)) {
			const uncMatch = /^(\\\\[^\\]+\\[^\\]+)(?:\\|$)/.exec(endpoint.path);
			if (uncMatch) {
				const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
				return {
					trashRoot: `${uncMatch[1]}\\.turbofile-trash-${userKey}\\turbofile`,
					volumeId: uncMatch[1].toLowerCase()
				};
			}
			const drive = endpoint.path.slice(0, 1).toUpperCase();
			const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
			return { trashRoot: `${drive}:\\.turbofile-trash-${userKey}\\turbofile`, volumeId: drive };
		}
		const details = await this.withSshClient(endpoint, async client => {
			const command = [
				'set -eu',
				`p=${quotePosixShellArg(endpoint.path)}`,
				'mount_point="$(findmnt -T "$p" -n -o TARGET 2>/dev/null || df -P "$p" | awk \'NR==2 { print $6 }\')"',
				'home_point="$(findmnt -T "$HOME" -n -o TARGET 2>/dev/null || df -P "$HOME" | awk \'NR==2 { print $6 }\')"',
				'printf "%s\\n%s\\n%s\\n%s\\n" "$mount_point" "$home_point" "$(id -u)" "$HOME"'
			].join('; ');
			return (await this.execRemoteBytes(client, command, { progressId })).toString('utf8').split(/\r?\n/);
		}, progressId);
		const mountPoint = details[0]?.trim();
		const homeMountPoint = details[1]?.trim();
		const uid = details[2]?.trim();
		const homePath = details[3]?.trim();
		if (!mountPoint || !uid || (mountPoint === homeMountPoint && !homePath)) {
			throw new Error('Unable to resolve the source filesystem for the recycle bin.');
		}
		const trashRoot = mountPoint === homeMountPoint
			? joinRemotePath(joinRemotePath(homePath, '.local/share/Trash'), 'turbofile')
			: joinRemotePath(joinRemotePath(mountPoint, `.Trash-${uid}`), 'turbofile');
		return { trashRoot, volumeId: mountPoint };
	}

	private rememberTrashRoot(deviceIdentity: string, trashRoot: string): void {
		let roots = this.trashRootsByDeviceIdentity.get(deviceIdentity);
		if (!roots) {
			roots = new Set();
			this.trashRootsByDeviceIdentity.set(deviceIdentity, roots);
		}
		roots.add(trashRoot);
	}

	private isSafeTrashItem(item: ITurboFileTrashItem): boolean {
		if (!item.id || !item.trashRoot || !item.payloadPath) {
			return false;
		}
		const windowsPath = looksLikeWindowsPath(item.trashRoot);
		const expectedPayloadPath = joinRemotePath(joinRemotePath(item.trashRoot, 'files'), item.id);
		return trashPathsEqual(item.payloadPath, expectedPayloadPath, windowsPath);
	}

	private async deleteTrashItemsNative(device: ITurboFileTrashDevice, items: readonly ITurboFileTrashItem[], progressId?: string): Promise<ITurboFileTrashItemResult[]> {
		if (device.kind === 'local') {
			const workerLimit = items.some(item => item.type === 'directory') ? BATCH_TRANSFER_DIRECTORY_WORKERS : BATCH_TRANSFER_WORKERS;
			return mapLimit(items, workerLimit, async item => {
				try {
					this.throwIfTransferCanceled(progressId);
					await fsp.rm(item.payloadPath, { recursive: true, force: true });
					await fsp.rm(join(item.trashRoot, 'info', `${item.id}.json`), { force: true });
					return { id: item.id, path: item.originalPath, ok: true, message: 'Permanently deleted.' };
				} catch (error) {
					return { id: item.id, path: item.originalPath, ok: false, message: error instanceof Error ? error.message : String(error) };
				}
			});
		}

		if (!device.connection) {
			return items.map(item => ({ id: item.id, path: item.originalPath, ok: false, message: 'SSH recycle-bin operations require a connection.' }));
		}
		const windowsPath = !!device.windows || looksLikeWindowsPath(items[0].payloadPath);
		const endpoint: ITurboFileTransferEndpoint = { kind: 'ssh', path: items[0].payloadPath, connection: device.connection, label: device.label };
		try {
			const completedResults = await this.runRemoteMutationWithSftpFallback(
				endpoint,
				'trash-delete',
				progressId,
				async () => {
					const command = windowsPath ? buildWindowsTrashDeleteBatchCommand() : buildPosixTrashDeleteBatchCommand();
					const input = windowsPath
						? Buffer.from(JSON.stringify(items.map(item => ({ id: item.id, payloadPath: item.payloadPath, metadataPath: joinRemotePath(joinRemotePath(item.trashRoot, 'info'), `${item.id}.json`) }))), 'utf8')
						: Buffer.from(`${items.flatMap(item => [item.id, item.payloadPath, joinRemotePath(joinRemotePath(item.trashRoot, 'info'), `${item.id}.json`)]).join('\0')}\0`, 'utf8');
					const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteWithInput(client, command, input, windowsPath
						? { progressId }
						: { progressId, inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS, inactivityMessage: 'Recycle-bin deletion produced no progress.' }), progressId);
					const parsed = parseRemoteTrashMoveResults(output, windowsPath);
					if (parsed.length !== items.length || parsed.some(result => !result.ok)) {
						throw new Error(parsed.find(result => !result.ok)?.message ?? 'Remote recycle-bin deletion was incomplete.');
					}
					return parsed;
				},
				undefined,
				() => this.withDirectorySftp(endpoint, async sftp => {
					const results: IRemoteTrashMoveResult[] = [];
					for (const item of items) {
						try {
							await this.deleteRemotePathWithSftp(sftp, item.payloadPath, progressId);
							await this.deleteRemotePathWithSftp(sftp, joinRemotePath(joinRemotePath(item.trashRoot, 'info'), `${item.id}.json`), progressId);
							results.push({ id: item.id, ok: true });
						} catch (error) {
							results.push({ id: item.id, ok: false, message: error instanceof Error ? error.message : String(error) });
						}
					}
					return results;
				}, progressId)
			);
			const remoteResults = new Map(completedResults.map(result => [result.id, result]));
			return items.map(item => {
				const result = remoteResults.get(item.id);
				return {
					id: item.id,
					path: item.originalPath,
					ok: result?.ok === true,
					message: result?.ok ? 'Permanently deleted.' : result?.message ?? 'Remote delete returned no result.'
				};
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return items.map(item => ({ id: item.id, path: item.originalPath, ok: false, message }));
		}
	}

	private async emptyTrashNative(device: ITurboFileTrashDevice, progressId?: string): Promise<ITurboFileTrashOperationResult> {
		if (device.kind === 'local') {
			try {
				const deviceIdentity = getTurboFileTrashDeviceIdentity(device);
				const roots = await this.getLocalTrashRoots(deviceIdentity);
				const counts = await Promise.all([...roots].map(async trashRoot => {
					this.throwIfTransferCanceled(progressId);
					const infoDirectory = join(trashRoot, 'info');
					const count = await fsp.readdir(infoDirectory).then(entries => entries.filter(entry => entry.endsWith('.json')).length, () => 0);
					await Promise.all([
						fsp.rm(join(trashRoot, 'files'), { recursive: true, force: true }),
						fsp.rm(infoDirectory, { recursive: true, force: true })
					]);
					return count;
				}));
				const completed = counts.reduce((total, count) => total + count, 0);
				return { ok: true, message: completed ? 'Recycle bin emptied.' : 'Recycle bin is empty.', completed, failed: 0, results: [] };
			} catch (error) {
				return { ok: false, message: error instanceof Error ? error.message : String(error), completed: 0, failed: 1, results: [] };
			}
		}

		if (!device.connection) {
			return { ok: false, message: 'SSH recycle-bin operations require a connection.', completed: 0, failed: 1, results: [] };
		}
		const deviceIdentity = getTurboFileTrashDeviceIdentity(device);
		const rememberedRoots = [...(this.trashRootsByDeviceIdentity.get(deviceIdentity) ?? [])];
		const windowsPath = !!device.windows;
		const endpoint: ITurboFileTransferEndpoint = { kind: 'ssh', path: windowsPath ? 'C:\\' : '/', connection: device.connection, label: device.label };
		try {
			const completed = await this.runRemoteMutationWithSftpFallback(
				endpoint,
				'trash-empty',
				progressId,
				async () => {
					const command = windowsPath
						? buildWindowsTrashEmptyCommand(deviceIdentity, rememberedRoots)
						: buildPosixTrashEmptyCommand(rememberedRoots);
					const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteBytes(client, command, windowsPath
						? { progressId }
						: { progressId, inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS, inactivityMessage: 'Remote recycle-bin emptying produced no progress.' }), progressId);
					return parseSizeCommandOutput(output.toString());
				},
				undefined,
				() => this.emptyRemoteTrashWithSftp(endpoint, rememberedRoots, windowsPath, progressId)
			);
			return { ok: true, message: completed ? 'Recycle bin emptied.' : 'Recycle bin is empty.', completed, failed: 0, results: [] };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error), completed: 0, failed: 1, results: [] };
		}
	}

	private async hasTrashItemsNative(device: ITurboFileTrashDevice): Promise<boolean> {
		const deviceIdentity = getTurboFileTrashDeviceIdentity(device);
		if (device.kind === 'local') {
			const roots = await this.getLocalTrashRoots(deviceIdentity);
			const states = await Promise.all([...roots].map(trashRoot => fsp.readdir(join(trashRoot, 'info')).then(entries => entries.some(entry => entry.endsWith('.json')), () => false)));
			return states.some(Boolean);
		}
		if (!device.connection) {
			throw new Error('SSH recycle-bin operations require a connection.');
		}
		const rememberedRoots = [...(this.trashRootsByDeviceIdentity.get(deviceIdentity) ?? [])];
		const windowsPath = !!device.windows;
		const endpoint: ITurboFileTransferEndpoint = { kind: 'ssh', path: windowsPath ? 'C:\\' : '/', connection: device.connection, label: device.label };
		return this.runRemoteMutationWithSftpFallback(
			endpoint,
			'trash-has-items',
			undefined,
			async () => {
				const command = windowsPath
					? buildWindowsTrashHasItemsCommand(deviceIdentity, rememberedRoots)
					: buildPosixTrashHasItemsCommand(rememberedRoots);
				const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteBytes(client, command, { timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS }));
				return output.toString('utf8').trim() === '1';
			},
			undefined,
			() => this.remoteTrashHasItemsWithSftp(endpoint, rememberedRoots, windowsPath)
		);
	}

	private async emptyRemoteTrashWithSftp(endpoint: ITurboFileTransferEndpoint, rememberedRoots: readonly string[], windowsPath: boolean, progressId?: string): Promise<number> {
		return this.withDirectorySftp(endpoint, async sftp => {
			const roots = await this.getRemoteTrashRootsForSftp(sftp, rememberedRoots, windowsPath);
			let completed = 0;
			for (const root of roots) {
				this.throwIfTransferCanceled(progressId);
				const infoDirectory = joinRemotePath(root, 'info');
				const entries = await this.readRemoteDirectory(sftp, infoDirectory).catch(() => []);
				completed += entries.filter(entry => entry.filename.endsWith('.json') && entry.attrs.isFile()).length;
				await this.deleteRemotePathWithSftp(sftp, joinRemotePath(root, 'files'), progressId);
				await this.deleteRemotePathWithSftp(sftp, infoDirectory, progressId);
			}
			return completed;
		}, progressId);
	}

	private async remoteTrashHasItemsWithSftp(endpoint: ITurboFileTransferEndpoint, rememberedRoots: readonly string[], windowsPath: boolean): Promise<boolean> {
		return this.withDirectorySftp(endpoint, async sftp => {
			const roots = await this.getRemoteTrashRootsForSftp(sftp, rememberedRoots, windowsPath);
			for (const root of roots) {
				const entries = await this.readRemoteDirectory(sftp, joinRemotePath(root, 'info')).catch(() => []);
				if (entries.some(entry => entry.filename.endsWith('.json') && entry.attrs.isFile())) {
					return true;
				}
			}
			return false;
		});
	}

	private async getRemoteTrashRootsForSftp(sftp: ISFTPWrapper, rememberedRoots: readonly string[], windowsPath: boolean): Promise<string[]> {
		const roots = new Set(rememberedRoots);
		if (!windowsPath) {
			const home = await this.realpathRemote(sftp, '.').catch(() => undefined);
			if (home) {
				roots.add(joinRemotePath(home, '.local/share/Trash/turbofile'));
			}
		}
		return [...roots];
	}

	private async remotePathExists(sftp: ISFTPWrapper, path: string): Promise<boolean> {
		try {
			await this.remoteStat(sftp, path);
			return true;
		} catch {
			return false;
		}
	}

	async deletePath(endpoint: ITurboFileTransferEndpoint, recursive = true, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileFileOperationResult> {
		return this.deletePaths([endpoint], recursive, options);
	}

	private async deletePathCore(endpoint: ITurboFileTransferEndpoint, recursive = true, progressId?: string): Promise<ITurboFileFileOperationResult> {
		this.throwIfTransferCanceled(progressId);
		if (endpoint.kind !== 'local') {
			return await runTurboFileSingleRemoteDelete(
				endpoint,
				() => this.deleteRemotePathNative(endpoint, recursive, progressId),
				() => this.withSftp(endpoint, async sftp => {
					this.throwIfTransferCanceled(progressId);
					const stats = await this.remoteStat(sftp, endpoint.path);
					if (stats.isDirectory()) {
						await this.deleteRemoteDirectory(sftp, endpoint.path);
					} else {
						await this.unlinkRemote(sftp, endpoint.path);
					}
				}, progressId),
				() => this.clearRemoteDirectoryListingCache(endpoint)
			);
		}
		try {
			await fsp.rm(endpoint.path, { recursive, force: true });
			this.clearRemoteDirectoryListingCache(endpoint);
			return { ok: true, message: 'Path deleted.' };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	async deletePaths(endpoints: readonly ITurboFileTransferEndpoint[], recursive = true, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileFileOperationResult> {
		const progressId = options.progressId;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			const result = await this.deletePathsCore(endpoints, recursive, progressId);
			return this.isTransferCanceled(progressId) ? { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true } : result;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				return { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true };
			}
			throw error;
		} finally {
			this.clearTaskCancellation(progressId);
		}
	}

	private async deletePathsCore(endpoints: readonly ITurboFileTransferEndpoint[], recursive = true, progressId?: string): Promise<ITurboFileFileOperationResult> {
		this.throwIfTransferCanceled(progressId);
		const targets = endpoints.filter(endpoint => !!endpoint.path);
		if (!targets.length) {
			return { ok: true, message: 'Nothing to delete.' };
		}
		if (targets.length === 1) {
			return this.deletePathCore(targets[0], recursive, progressId);
		}

		try {
			const first = targets[0];
			if (first.kind === 'local') {
				const workerLimit = recursive ? BATCH_TRANSFER_DIRECTORY_WORKERS : BATCH_TRANSFER_WORKERS;
				await mapLimit(targets, workerLimit, async endpoint => {
					this.throwIfTransferCanceled(progressId);
					await fsp.rm(endpoint.path, { recursive, force: true });
				});
				for (const endpoint of targets) {
					this.clearRemoteDirectoryListingCache(endpoint);
				}
				return { ok: true, message: 'Paths deleted.' };
			}

			if (looksLikeWindowsPath(first.path)) {
				for (const endpoint of targets) {
					this.assertSafeDeletePath(endpoint.path);
				}
				const input = Buffer.from(JSON.stringify(targets.map(endpoint => endpoint.path)), 'utf8');
				await this.withSshClient(first, client => this.execRemoteWithInput(client, buildWindowsDeleteManyFromInputCommand(recursive), input, { progressId }), progressId);
			} else {
				// POSIX remote: feed the NUL-delimited paths to `xargs -0 rm` in a single round trip;
				// xargs batches the actual rm invocations server-side so this scales to any selection
				// size without ever hitting the shell's argument-length limit.
				const input = createTarNullListBuffer(targets.map(endpoint => endpoint.path));
				const workerLimit = recursive ? BATCH_TRANSFER_DIRECTORY_WORKERS : BATCH_TRANSFER_WORKERS;
				return await runTurboFilePosixBatchDelete(
					targets,
					workerLimit,
					() => this.withSshClient(first, client => this.execRemoteWithInput(client, buildPosixDeleteManyFromInputCommand(recursive), input, {
						progressId,
						inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
						inactivityMessage: 'Remote POSIX batch delete produced no progress.'
					}), progressId),
					endpoint => this.deletePathCore(endpoint, recursive, progressId),
					endpoint => this.clearRemoteDirectoryListingCache(endpoint)
				);
			}
			this.clearRemoteDirectoryListingCache(first);
			return { ok: true, message: 'Paths deleted.' };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	private async deleteRemotePathNative(endpoint: ITurboFileTransferEndpoint, recursive: boolean, progressId?: string): Promise<void> {
		this.assertSafeDeletePath(endpoint.path);
		const command = looksLikeWindowsPath(endpoint.path)
			? buildWindowsDeleteCommand(endpoint.path, recursive)
			: buildPosixDeleteCommand(endpoint.path, recursive);
		await this.withSshClient(endpoint, client => this.execRemote(client, command, { progressId }), progressId);
	}

	private assertSafeDeletePath(path: string): void {
		if (!isTurboFileSafeDeletePath(path)) {
			throw new Error('Refusing to delete a filesystem root.');
		}
	}

	async renamePath(endpoint: ITurboFileTransferEndpoint, targetPath: string, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileFileOperationResult> {
		const progressId = options.progressId;
		const strategy = endpoint.kind === 'local' ? 'local-copy' : 'remote-copy';
		let transferred = 0;
		let acceptingProgress = true;
		const onDelta = progressId ? (delta: number): void => {
			if (acceptingProgress && !this.isTransferCanceled(progressId) && Number.isSafeInteger(delta) && delta > 0 && Number.isSafeInteger(transferred + delta)) {
				transferred += delta;
				this.fireTransferProgress(options, transferred, 0, 'transfer', localize('turbofile.movingPath', 'Moving {0}.', getTransferName(endpoint.path)), false, { strategy });
			}
		} : undefined;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			this.throwIfTransferCanceled(progressId);
			this.fireTransferProgress(options, 0, 0, 'transfer', localize('turbofile.movingPath', 'Moving {0}.', getTransferName(endpoint.path)), true, { strategy });
			const result = await this.renamePathCore(endpoint, targetPath, progressId, onDelta);
			this.throwIfTransferCanceled(progressId);
			this.fireTransferProgress(options, transferred, 0, result.ok ? 'complete' : 'transfer', result.message, true, { strategy, state: result.ok ? 'completed' : 'failed' });
			return result;
		} catch (error) {
			const canceled = !(error instanceof TurboFileRemoteCancellationError) && (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId));
			const message = canceled ? TRANSFER_CANCELED_MESSAGE : formatTransferError(error);
			this.fireTransferProgress(options, transferred, 0, 'transfer', message, true, { strategy, state: canceled ? 'canceled' : 'failed' });
			return { ok: false, message, ...(canceled ? { canceled: true } : {}) };
		} finally {
			acceptingProgress = false;
			this.clearTaskCancellation(progressId);
			this.scheduleTransferProgressCleanup(progressId);
		}
	}

	private async renamePathCore(endpoint: ITurboFileTransferEndpoint, targetPath: string, progressId?: string, onDelta?: (delta: number) => void): Promise<ITurboFileFileOperationResult> {
		try {
			this.throwIfTransferCanceled(progressId);
			if (endpoint.kind === 'local') {
				await this.moveLocalPathNative(endpoint.path, targetPath, progressId, onDelta);
			} else {
				await this.moveRemotePathWithFallback(endpoint, targetPath, progressId, onDelta);
			}
			this.clearRemoteDirectoryListingCache(endpoint);
			this.clearRemoteDirectoryListingCache(endpoint, targetPath);
			return { ok: true, message: 'Path renamed.' };
		} catch (error) {
			if (error instanceof TurboFileRemoteCancellationError) {
				throw error;
			}
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	async movePathsIntoDirectory(sources: readonly ITurboFileTransferEndpoint[], targetDirectory: string, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileFileOperationResult> {
		const progressId = options.progressId;
		const strategy = sources[0]?.kind === 'local' ? 'local-copy' : 'remote-copy';
		let transferred = 0;
		let acceptingProgress = true;
		const onDelta = progressId ? (delta: number): void => {
			if (acceptingProgress && !this.isTransferCanceled(progressId) && Number.isSafeInteger(delta) && delta > 0 && Number.isSafeInteger(transferred + delta)) {
				transferred += delta;
				this.fireTransferProgress(options, transferred, 0, 'transfer', localize('turbofile.movingPaths', 'Moving selected paths.'), false, { strategy });
			}
		} : undefined;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			this.throwIfTransferCanceled(progressId);
			this.fireTransferProgress(options, 0, 0, 'transfer', localize('turbofile.movingPaths', 'Moving selected paths.'), true, { strategy });
			const result = await this.movePathsIntoDirectoryCore(sources, targetDirectory, progressId, onDelta);
			this.throwIfTransferCanceled(progressId);
			this.fireTransferProgress(options, transferred, 0, result.ok ? 'complete' : 'transfer', result.message, true, { strategy, state: result.ok ? 'completed' : 'failed' });
			return result;
		} catch (error) {
			const canceled = !(error instanceof TurboFileRemoteCancellationError) && (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId));
			this.fireTransferProgress(options, transferred, 0, 'transfer', canceled ? TRANSFER_CANCELED_MESSAGE : formatTransferError(error), true, { strategy, state: canceled ? 'canceled' : 'failed' });
			if (canceled) {
				return { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true };
			}
			if (error instanceof TurboFileRemoteCancellationError) {
				return { ok: false, message: error.message };
			}
			throw error;
		} finally {
			acceptingProgress = false;
			this.clearTaskCancellation(progressId);
			this.scheduleTransferProgressCleanup(progressId);
		}
	}

	private async movePathsIntoDirectoryCore(sources: readonly ITurboFileTransferEndpoint[], targetDirectory: string, progressId?: string, onDelta?: (delta: number) => void): Promise<ITurboFileFileOperationResult> {
		this.throwIfTransferCanceled(progressId);
		const targets = sources.filter(endpoint => !!endpoint.path);
		if (!targets.length) {
			return { ok: true, message: 'Nothing to move.' };
		}
		const first = targets[0];
		const windowsPath = looksLikeWindowsPath(targetDirectory) || looksLikeWindowsPath(first.path);

		try {
			if (first.kind === 'local') {
				await mapLimit(targets, BATCH_TRANSFER_WORKERS, endpoint => this.moveLocalPathNative(endpoint.path, joinRemotePath(targetDirectory, getTransferName(endpoint.path)), progressId, onDelta));
			} else if (windowsPath) {
				// Windows remote: move each into the directory. Rare path, kept simple for correctness.
				for (const endpoint of targets) {
					this.throwIfTransferCanceled(progressId);
					await this.moveRemotePathWithFallback(endpoint, joinRemotePath(targetDirectory, getTransferName(endpoint.path)), progressId, onDelta);
				}
			} else {
				// POSIX remote: a single round trip moves the whole selection. The NUL-delimited sources
				// are fed to `xargs -0`, which runs `mv -- <files> <dir>` server-side (batching as needed
				// to stay under the argument-length limit), so a 1000-file move is one near-instant rename
				// instead of 1000 separate SSH round trips. `mv` drops each file into <dir> under its own
				// name, so no per-file target path needs computing.
				await this.runRemoteMutationWithSftpFallback(
					first,
					'batch-move',
					progressId,
					async () => {
						const progress = progressId && onDelta ? new TurboFileMoveProgressParser(onDelta) : undefined;
						const command = buildPosixMoveManyIntoDirectoryFromInputCommand(targetDirectory, !!progress);
						const input = createTarNullListBuffer(targets.map(endpoint => endpoint.path));
						try {
							await this.withSshClient(first, client => {
								const run = (control?: TurboFileRemoteProcessControl, beforeAbort?: () => Promise<void>) => this.execRemoteWithInput(client, control?.wrap(command) ?? command, input, {
									progressId: control ? undefined : progressId,
									onStderr: chunk => { control?.accept(chunk); progress?.accept(chunk); },
									onExit: () => control?.complete(), beforeAbort,
									filterStderr: output => control?.filterStderr(output) ?? output,
									inactivityTimeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS,
									inactivityMessage: 'Remote POSIX batch move produced no progress.'
								});
								return progress ? this.withOwnedRemoteProcess(client, progressId, run) : run();
							}, progressId);
						} finally {
							progress?.dispose();
						}
					},
					async () => {
						const items = targets.map(endpoint => ({ sourcePath: endpoint.path, targetName: getTransferName(endpoint.path), sourceType: 'unknown' as const }));
						const plan = createPosixPortableBatchTransferPlan(items, targetDirectory, 'move');
						await this.withDirectorySshClient(first, client => this.execRemoteWithInput(client, plan.command, plan.input, { progressId }), progressId);
					},
					() => this.withDirectorySftp(first, async sftp => {
						await this.ensureRemoteDirectory(sftp, targetDirectory);
						for (const endpoint of targets) {
							await this.moveRemotePathWithSftp(sftp, endpoint.path, joinRemotePath(targetDirectory, getTransferName(endpoint.path)), progressId);
						}
					}, progressId)
				);
			}
			this.clearRemoteDirectoryListingCache(first);
			this.clearRemoteDirectoryListingCache(first, targetDirectory);
			return { ok: true, message: 'Paths moved.' };
		} catch (error) {
			if (error instanceof TurboFileRemoteCancellationError) {
				throw error;
			}
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	private async measureTransferDirectory(endpoint: ITurboFileTransferEndpoint, progressId: string | undefined, signal: AbortSignal): Promise<{ size: number; tarBytes: number }> {
		this.throwIfTransferCanceled(progressId);
		if (endpoint.kind === 'local') {
			return measureTurboFileProgressSize(app?.getAppPath(), endpoint.path, signal);
		}
		if (!looksLikeWindowsPath(endpoint.path)) {
			// Stream metadata into awk on the source. A missing end marker rejects partial find output.
			try {
				const command = `export LC_ALL=C; low=''; if command -v nice >/dev/null 2>&1; then low='nice -n 10'; fi; ($low find ${quotePosixShellArg(endpoint.path)} -printf '%y %s\\n' && echo END) | awk '$1=="END" {done=1; next} {t+=512} $1=="f" {s+=$2; t+=int(($2+511)/512)*512} END {if (!done) exit 1; printf "%.0f %.0f\\n",s+0,t}'`;
				const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteBytes(client, command, { progressId }), progressId);
				const [size, tarBytes] = output.toString().trim().split(/\s+/).map(Number);
				if (Number.isSafeInteger(size) && size >= 0 && Number.isSafeInteger(tarBytes) && tarBytes >= size + 512) {
					return { size, tarBytes };
				}
			} catch {
				this.throwIfTransferCanceled(progressId);
			}
		}
		let tarBytes = 0;
		const size = await this.withDirectorySftp(endpoint, sftp => this.getRemotePathSize(sftp, endpoint.path, progressId, bytes => tarBytes += 512 + Math.ceil(bytes / 512) * 512), progressId);
		return { size, tarBytes };
	}

	async calculatePathSize(endpoint: ITurboFileTransferEndpoint, options: ITurboFileCancelableOperationOptions & { forTransfer?: boolean; transferProgressId?: string } = {}): Promise<ITurboFilePathSizeResult> {
		const progressId = options.progressId;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			if (options.forTransfer) {
				const controller = new AbortController();
				const unregister = this.registerTransferCancelHandler(progressId, () => controller.abort());
				try {
					const device = endpoint.kind === 'local' ? 'local' : 'ssh:' + endpoint.connection?.host.toLowerCase();
					const totals = await this.progressScans.measure(options.transferProgressId, endpoint.path, device, controller.signal,
						() => this.measureTransferDirectory(endpoint, progressId, controller.signal));
					this.throwIfTransferCanceled(progressId);
					return { ok: true, message: 'Transfer size calculated.', ...totals };
				} finally {
					unregister();
				}
			}
			const size = await (endpoint.kind === 'local'
				? this.getCancelableLocalPathSize(endpoint.path, progressId)
				: this.getRemotePathSizeByCommand(endpoint, progressId));
			this.throwIfTransferCanceled(progressId);
			const humanSize = await this.getPathHumanSize(endpoint, size);
			return { ok: true, message: 'Path size calculated.', size, humanSize };
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				return { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true, size: 0 };
			}
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
				size: 0
			};
		} finally {
			this.clearTaskCancellation(progressId);
		}
	}

	async writeInternalClipboardMarker(): Promise<string> {
		// Only an opaque id leaves the renderer. The clipboard must never contain device credentials.
		const marker = randomUUID();
		clipboard.writeBuffer(TURBOFILE_CLIPBOARD_FORMAT, Buffer.from(marker));
		if (clipboard.readBuffer(TURBOFILE_CLIPBOARD_FORMAT).toString() !== marker) {
			throw new Error('Unable to write the file clipboard.');
		}
		return marker;
	}

	async readWindowsClipboardFiles(): Promise<ITurboFileWindowsClipboardFilesResult> {
		try {
			const internalMarker = clipboard.readBuffer(TURBOFILE_CLIPBOARD_FORMAT).toString();
			if (internalMarker) {
				return { ok: true, message: '', paths: [], operation: 'copy', internalMarker };
			}
			const { paths, operation } = await readWindowsClipboardFilePaths();
			return {
				ok: paths.length > 0,
				message: paths.length > 0 ? 'Windows clipboard files loaded.' : 'No Windows files in clipboard.',
				paths,
				operation
			};
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
				paths: [],
				operation: 'copy'
			};
		}
	}

	async startWindowsFileDrag(request: ITurboFileStartWindowsDragRequest): Promise<ITurboFileStartWindowsDragResult> {
		if (platform() !== 'win32') {
			return { ok: false, message: 'Windows file drag is only supported on Windows.' };
		}
		if (!isValidWindowsDragToken(request.sessionId)) {
			return { ok: false, message: 'Invalid Windows drag session.' };
		}
		if (this.activeWindowsDragSessions.has(request.sessionId)) {
			return { ok: false, message: 'Windows drag session is already active.' };
		}
		this.activeWindowsDragSessions.add(request.sessionId);

		try {
			const window = BrowserWindow.fromId(request.windowId);
			if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
				return { ok: false, message: 'No TurboFile window is available for Windows drag.' };
			}

			const operation = request.operation ?? 'copy';
			if (request.source.kind !== 'local' && request.source.kind !== 'ssh') {
				return { ok: false, message: 'Unsupported Windows drag source.' };
			}
			const useDirectLocalDrag = request.source.kind === 'local' && operation === 'copy';
			if (!useDirectLocalDrag) {
				return await this.startCapturedWindowsFileDrag(request, window);
			}

			const files = request.items
				.map(item => item.sourcePath)
				.filter(path => isWindowsClipboardPath(path));
			if (!files.length) {
				return { ok: false, message: 'No local Windows files are available to drag.' };
			}

			try {
				if (!this.canStartWindowsFileDrag(request, window)) {
					return { ok: false, canceled: true, message: 'Windows drag gesture ended.' };
				}
				this.performWindowsOleDrag(window, files);
				return { ok: true, message: 'Windows file drag started.' };
			} catch (error) {
				return {
					ok: false,
					message: error instanceof Error ? error.message : String(error)
				};
			}
		} finally {
			this.completedInternalWindowsDrags.delete(request.sessionId);
			this.activeWindowsDragSessions.delete(request.sessionId);
		}
	}

	async completeWindowsFileDrag(sessionId: string): Promise<void> {
		if (this.activeWindowsDragSessions.has(sessionId)) {
			this.completedInternalWindowsDrags.add(sessionId);
		}
	}

	async cancelPendingWindowsFileDrag(sessionId: string): Promise<void> {
		if (this.pendingWindowsDragSession?.id === sessionId) {
			this.pendingWindowsDragSession.canceled = true;
		}
	}

	private canStartWindowsFileDrag(request: ITurboFileStartWindowsDragRequest, window: BrowserWindow): boolean {
		// A delayed IPC or shell setup must not start another drag after the gesture is over.
		return !this.windowsOleDragActive && !window.isDestroyed() && !window.webContents.isDestroyed()
			&& Date.now() - request.initiatedAt < 500;
	}

	private performWindowsOleDrag(window: BrowserWindow, files: string[]): void {
		this.windowsOleDragActive = true;
		try {
			window.webContents.startDrag({ file: files[0], files, icon: createWindowsDragIcon() });
		} finally {
			this.windowsOleDragActive = false;
		}
	}

	private async startCapturedWindowsFileDrag(request: ITurboFileStartWindowsDragRequest, window: BrowserWindow): Promise<ITurboFileStartWindowsDragResult> {
		if (!request.items.length) {
			return { ok: false, message: 'No files are available to drag.' };
		}

		const token = request.sessionId;
		const fakeDirectoryName = createWindowsDragFakeDirectoryName(token);
		const paths = this.getWindowsDragCopyHookPaths(token, fakeDirectoryName);
		const pending = { id: token, canceled: false };
		this.pendingWindowsDragSession = pending;
		try {
			// Wait for both operations to settle so cleanup cannot race marker creation on failure.
			const preparations = await Promise.allSettled([
				this.ensureWindowsDragCopyHookRegistered(),
				fsp.mkdir(paths.fakeDirectory, { recursive: true })
			]);
			for (const preparation of preparations) {
				if (preparation.status === 'rejected') {
					throw preparation.reason;
				}
			}
			if (pending.canceled || this.pendingWindowsDragSession !== pending || !this.canStartWindowsFileDrag(request, window)) {
				return { ok: false, canceled: true, message: 'Windows drag gesture ended.' };
			}
			this.pendingWindowsDragSession = undefined;
			this.performWindowsOleDrag(window, [paths.fakeDirectory]);

			const targetDirectory = await this.waitForWindowsDragCopyHookTarget(paths.targetFile, fakeDirectoryName, token);
			if (!targetDirectory) {
				return { ok: true, message: 'Windows drag completed inside TurboFile.', internal: true };
			}
			return { ok: true, message: 'Windows drop target captured.', targetDirectory };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				message,
				canceled: message.includes('timed out')
			};
		} finally {
			if (this.pendingWindowsDragSession === pending) {
				this.pendingWindowsDragSession = undefined;
			}
			await fsp.rmdir(paths.fakeDirectory).catch(() => undefined);
			await fsp.rmdir(paths.activeRoot).catch(() => undefined);
			await fsp.rm(paths.targetFile, { force: true }).catch(() => undefined);
		}
	}

	private getWindowsDragCopyHookPaths(token: string, fakeDirectoryName: string): { readonly activeRoot: string; readonly fakeDirectory: string; readonly targetFile: string } {
		const root = this.getWindowsDragCopyHookRoot();
		const activeRoot = join(root, TURBOFILE_WINDOWS_DRAG_ACTIVE_DIR, token);
		return {
			activeRoot,
			fakeDirectory: join(activeRoot, fakeDirectoryName),
			targetFile: join(root, TURBOFILE_WINDOWS_DRAG_TARGETS_DIR, `${token}.target`)
		};
	}

	private getWindowsDragCopyHookRoot(): string {
		const localAppData = process.env.LOCALAPPDATA;
		if (!localAppData) {
			throw new Error('LOCALAPPDATA is required for SSH drag to Windows.');
		}
		return join(localAppData, TURBOFILE_WINDOWS_DRAG_APP_DIR, TURBOFILE_WINDOWS_DRAG_ROOT_DIR);
	}

	private async waitForWindowsDragCopyHookTarget(targetFile: string, fakeDirectoryName: string, sessionId: string, timeoutMs = WINDOWS_DRAG_TARGET_SETTLE_MS): Promise<string | undefined> {
		const deadline = Date.now() + timeoutMs;
		const desktopFallbackDirs = this.getWindowsDragDesktopFallbackDirs();
		while (Date.now() < deadline) {
			if (this.completedInternalWindowsDrags.has(sessionId)) {
				return undefined;
			}
			// 1) The CopyHook captured the destination. This covers drops onto ordinary directories and
			//    open Explorer windows (the hook is registered for the file-system Directory class).
			try {
				const raw = await fsp.readFile(targetFile, 'utf8');
				const captured = raw.replace(/^\uFEFF/, '');
				if (captured) {
					const targetDirectory = normalizeWindowsCopyHookDestination(captured, fakeDirectoryName);
					if (!isWindowsClipboardPath(targetDirectory)) {
						throw new Error(`Captured Windows drop target is invalid: ${targetDirectory}`);
					}
					return targetDirectory;
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
					throw error;
				}
			}

			// 2) Fallback for drops onto the live Desktop. The desktop background is a special shell
			//    folder, so its drop is handled by the desktop's own drop target and never consults the
			//    Directory CopyHook (confirmed via the hook log: ordinary folders on any drive fire the
			//    hook, the relocated D:\Desktop drop does not). In that case Explorer physically copies
			//    the empty fake folder onto the desktop, so detect it there and use the desktop \u2014 resolved
			//    through Electron so it follows a relocated (e.g. D:\Desktop) shell folder \u2014 as the target.
			for (const desktopDir of desktopFallbackDirs) {
				const landedFolder = join(desktopDir, fakeDirectoryName);
				try {
					if ((await fsp.stat(landedFolder)).isDirectory()) {
						await fsp.rmdir(landedFolder);
						return desktopDir;
					}
				} catch {
					// The fake folder has not landed in this candidate yet; keep polling.
				}
			}
			await delay(WINDOWS_DRAG_COPY_HOOK_POLL_MS);
		}

		throw new Error('Windows drop target capture timed out.');
	}

	/**
	 * Resolves the real Desktop directory for the "桌面" quick-nav shortcut. `app.getPath('desktop')`
	 * follows a Desktop relocated to another drive (e.g. D:\Desktop), so clicking 桌面 lands on the
	 * folder the OS actually uses — which is also where Explorer drops dragged files.
	 */
	async getLocalDesktopPath(): Promise<string> {
		try {
			const desktop = app.getPath('desktop');
			if (desktop) {
				return desktop;
			}
		} catch {
			// Electron could not resolve the desktop; fall back to the profile path below.
		}
		if (process.env.USERPROFILE) {
			return join(process.env.USERPROFILE, 'Desktop');
		}
		return '';
	}

	/** Discovers local saved sessions only when the device import UI requests them. */
	async discoverSavedSshDevices() {
		return discoverTurboFileSavedSshDevices();
	}

	/**
	 * Candidate Desktop directories used to recover a drop the Directory CopyHook never saw (see
	 * {@link waitForWindowsDragCopyHookTarget}). `app.getPath('desktop')` honors a relocated Desktop
	 * (e.g. moved to D:\), and the raw profile Desktop is added as a defensive secondary.
	 */
	private getWindowsDragDesktopFallbackDirs(): string[] {
		const dirs: string[] = [];
		const add = (dir: string | undefined): void => {
			if (dir && !dirs.some(existing => existing.toLowerCase() === dir.toLowerCase())) {
				dirs.push(dir);
			}
		};
		try {
			add(app.getPath('desktop'));
		} catch {
			// Electron could not resolve the desktop; fall back to the profile path below.
		}
		if (process.env.USERPROFILE) {
			add(join(process.env.USERPROFILE, 'Desktop'));
		}
		return dirs;
	}

	private async ensureWindowsDragCopyHookRegistered(): Promise<void> {
		if (!this.windowsDragCopyHookRegistrationPromise) {
			this.windowsDragCopyHookRegistrationPromise = this.registerWindowsDragCopyHook().catch(error => {
				this.windowsDragCopyHookRegistrationPromise = undefined;
				throw error;
			});
		}
		await this.windowsDragCopyHookRegistrationPromise;
	}

	private async registerWindowsDragCopyHook(): Promise<void> {
		const dllPath = this.resolveWindowsDragCopyHookDllPath();
		const clsidKey = `HKCU\\Software\\Classes\\CLSID\\${TURBOFILE_WINDOWS_DRAG_COPY_HOOK_CLSID}`;
		const inprocKey = `${clsidKey}\\InprocServer32`;
		const handlerKey = 'HKCU\\Software\\Classes\\Directory\\shellex\\CopyHookHandlers\\TurboFileCopyHook';
		await runLocalCommand('reg.exe', ['add', clsidKey, '/ve', '/d', 'TurboFile Windows Drag CopyHook', '/f']);
		await runLocalCommand('reg.exe', ['add', inprocKey, '/ve', '/d', dllPath, '/f']);
		await runLocalCommand('reg.exe', ['add', inprocKey, '/v', 'ThreadingModel', '/t', 'REG_SZ', '/d', 'Apartment', '/f']);
		await runLocalCommand('reg.exe', ['add', handlerKey, '/ve', '/d', TURBOFILE_WINDOWS_DRAG_COPY_HOOK_CLSID, '/f']);
		await runLocalPowerShellScript(createWindowsShellAssociationChangedScript());
	}

	private resolveWindowsDragCopyHookDllPath(): string {
		const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
		const candidates = [
			// The installer keeps shell-loaded DLLs outside resources so an update can preserve
			// Explorer's old mapping while registering this version for the next shell session.
			join(dirname(app.getPath('exe')), 'shell', 'drag-ext', app.getVersion(), 'x64', 'TurboFileDragExt.dll'),
			join(process.cwd(), 'resources', 'turbofile', 'drag-ext', 'x64', 'TurboFileDragExt.dll'),
			join(app.getAppPath(), 'resources', 'turbofile', 'drag-ext', 'x64', 'TurboFileDragExt.dll'),
			resourcesPath ? join(resourcesPath, 'app', 'resources', 'turbofile', 'drag-ext', 'x64', 'TurboFileDragExt.dll') : undefined,
			resourcesPath ? join(resourcesPath, 'resources', 'turbofile', 'drag-ext', 'x64', 'TurboFileDragExt.dll') : undefined
		].filter((candidate): candidate is string => !!candidate);
		const found = candidates.find(candidate => existsSync(candidate));
		if (!found) {
			throw new Error(`TurboFile Windows drag extension DLL was not found. Run scripts\\build-turbofile-drag-ext.ps1. Checked: ${candidates.join(', ')}`);
		}
		return found;
	}

	async readFile(endpoint: ITurboFileTransferEndpoint, options: ITurboFileReadFileOptions = {}): Promise<ITurboFileReadFileResult> {
		const encoding = options.encoding ?? 'utf8';
		const maxBytes = options.maxBytes ?? DEFAULT_READ_LIMIT;
		const mime = getMimeType(endpoint.path);
		try {
			const buffer = endpoint.kind === 'local'
				? await this.readLocalFileBuffer(endpoint.path, maxBytes)
				: await this.withDirectorySftp(endpoint, sftp => this.readRemoteDocument(sftp, endpoint.path, maxBytes));
			const imageSize = mime.startsWith('image/') ? getImageSize(buffer) : undefined;
			return {
				ok: true,
				message: 'File loaded.',
				content: encoding === 'base64' ? buffer.toString('base64') : buffer.toString('utf8'),
				encoding,
				mime,
				size: buffer.byteLength,
				width: imageSize?.width,
				height: imageSize?.height,
				originalWidth: imageSize?.width,
				originalHeight: imageSize?.height
			};
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
				content: '',
				encoding,
				mime,
				size: 0
			};
		}
	}

	async readLocalGridThumbnail(path: string, width: number, size: number, firstBatch: boolean): Promise<TurboFileImageBatchPacket | undefined> {
		try {
			return await this.bmpThumbnails.readLocal(app.getAppPath(), path, width, size, firstBatch);
		} catch {
			// Optional acceleration. The regular reader owns all errors and retries.
		}
		return undefined;
	}

	async readImage(endpoint: ITurboFileTransferEndpoint, options: ITurboFileReadImageOptions = {}): Promise<ITurboFileReadFileResult> {
		const encoding = options.encoding ?? 'base64';
		try {
			const result = await this.readImageBuffer(endpoint, options);
			return {
				ok: true,
				message: 'Image loaded.',
				content: encoding === 'base64' ? result.buffer.toString('base64') : result.buffer.toString('utf8'),
				encoding,
				mime: result.mime,
				size: result.buffer.byteLength,
				width: result.width,
				height: result.height,
				originalWidth: result.originalWidth,
				originalHeight: result.originalHeight
			};
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
				content: '',
				encoding,
				mime: getMimeType(endpoint.path),
				size: 0
			};
		}
	}

	async readImageBatch(endpoint: ITurboFileTransferEndpoint, paths: readonly string[], maxWidth = 0, binary = false): Promise<TurboFileImageBatchPacket[]> {
		const targets = [...new Set(paths.filter(path => !!path))];
		if (!targets.length) {
			return [];
		}

		if (endpoint.kind !== 'ssh' || !endpoint.connection) {
			return Promise.all(targets.map(async path => {
				try {
					const stat = await fsp.stat(path);
					if (stat.size > IMAGE_BATCH_MAX_FILE_BYTES) {
						return { path, ok: false, oversized: true };
					}
					const buffer = await fsp.readFile(path);
					return { path, ok: true, content: buffer.toString('base64'), mime: getMimeType(path) };
				} catch (error) {
					return { path, ok: false, message: error instanceof Error ? error.message : String(error) };
				}
			}));
		}

		// The batch command is POSIX shell; a Windows SSH host can't run it. Report oversized so the
		// caller transparently falls back to the per-image resource path that handles Windows remotes.
		if (looksLikeWindowsPath(targets[0])) {
			return targets.map(path => ({ path, ok: false, oversized: true }));
		}

		// One SSH round trip streams the whole page back, length-framed. Small originals stream raw
		// (instant, zero processing — works on any weak board). Larger originals are downscaled to a
		// small JPEG by a remote tool when one is available (vipsthumbnail preferred, then ImageMagick),
		// so the transfer shrinks by ~10-50x and big images load nearly as fast as small ones; boards
		// with no image tool simply stream the original bytes. The client does no re-encoding.
		await this.acquireImageReadSlot();
		try {
			const command = buildPosixReadImagesBatchCommand(targets, IMAGE_BATCH_MAX_FILE_BYTES, maxWidth);
			const output = await this.withDirectorySshClient(endpoint, client => this.execRemoteBytes(client, command, {
				inactivityTimeoutMs: REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS,
				inactivityMessage: 'Image batch read produced no output.',
				timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS
			}));
			const packets = parseImageBatchOutput(output, binary);
			if (binary && maxWidth > 0) {
				for (let i = 0; i < packets.length; i++) {
					const packet = packets[i];
					if (Array.isArray(packet) && packet[0].mime === 'image/bmp' && packet[1].byteLength > 320 * 1024) {
						const bytes = packet[1].buffer;
						const bmp = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
						const scaled = await this.bmpThumbnails.scale(app.getAppPath(), packet[0].path, bmp, maxWidth).catch(() => undefined);
						if (Array.isArray(scaled) && scaled[1].byteLength <= 320 * 1024) {
							packets[i] = scaled;
						}
					}
				}
			}
			return packets;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return targets.map(path => ({ path, ok: false, message, transient: true }));
		} finally {
			this.releaseImageReadSlot();
		}
	}

	async readImageMetadataBatch(endpoint: ITurboFileTransferEndpoint, paths: readonly string[]): Promise<ITurboFileImageMetadataEntry[]> {
		const targets = [...new Set(paths.filter(path => !!path))];
		if (!targets.length) {
			return [];
		}

		if (endpoint.kind !== 'ssh' || !endpoint.connection) {
			const entries = await mapLimit(targets, IMAGE_METADATA_LOCAL_CONCURRENCY, async path => {
				try {
					const stat = await fsp.stat(path);
					const headerLength = Math.min(stat.size, IMAGE_METADATA_HEADER_BYTES);
					const bytes = Buffer.alloc(headerLength);
					let bytesRead = 0;
					if (headerLength > 0) {
						const handle = await fsp.open(path, 'r');
						try {
							while (bytesRead < headerLength) {
								const chunk = await handle.read(bytes, bytesRead, headerLength - bytesRead, bytesRead);
								if (chunk.bytesRead <= 0) {
									break;
								}
								bytesRead += chunk.bytesRead;
							}
						} finally {
							await handle.close();
						}
					}
					const parsed = readTurboFileImageDimensions(path, bytes.subarray(0, bytesRead));
					return { path, size: stat.size, modified: stat.mtimeMs, ...(parsed ? { width: parsed.width, height: parsed.height } : {}) };
				} catch {
					return undefined;
				}
			});
			return entries.filter((entry): entry is ITurboFileImageMetadataEntry => !!entry);
		}

		const chunks = chunkImageMetadataPaths(targets);
		return this.withDirectorySshClient(endpoint, async client => {
			const chunkEntries = await mapLimit(chunks, IMAGE_METADATA_REMOTE_CONCURRENCY, async chunk => {
				let lastError: unknown;
				for (let attempt = 0; attempt < 2; attempt++) {
					try {
						if (looksLikeWindowsPath(chunk[0])) {
							const output = await this.execRemoteBytes(client, buildWindowsReadImageMetadataBatchCommand(chunk, IMAGE_METADATA_HEADER_BYTES), { timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS });
							return parseWindowsImageMetadataBatchOutput(output);
						}
						const output = await this.execRemoteBytes(client, buildPosixReadImageMetadataBatchCommand(chunk, IMAGE_METADATA_HEADER_BYTES), {
							inactivityTimeoutMs: REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS,
							inactivityMessage: 'Image metadata batch read produced no output.',
							timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS
						});
						return parseTurboFileImageMetadataFrames(output);
					} catch (error) {
						lastError = error;
					}
				}
				throw lastError instanceof Error ? lastError : new Error('Image metadata batch read failed.');
			});
			return chunkEntries.flat();
		});
	}

	async createImageResource(endpoint: ITurboFileTransferEndpoint, options: ITurboFileImageResourceOptions = {}): Promise<ITurboFileImageResourceResult> {
		try {
			const now = Date.now();
			this.trimExpiredImageResources(now);
			this.ensureImageResourceCleanupTimer();

			const token = randomUUID();
			this.imageResourceDescriptors.set(token, {
				endpoint,
				options: { ...options },
				createdAt: now,
				expiresAt: now + IMAGE_RESOURCE_TTL_MS
			});

			return {
				ok: true,
				message: 'Image resource created.',
				url: `${TURBOFILE_IMAGE_RESOURCE_SCHEME}://${token}`,
				mime: getMimeType(endpoint.path)
			};
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
				mime: getMimeType(endpoint.path)
			};
		}
	}

	async releaseImageResource(url: string): Promise<void> {
		const token = this.getImageResourceToken(url);
		if (token) {
			this.imageResourceDescriptors.delete(token);
		}
	}

	private ensureTurboFileImageProtocolRegistered(): void {
		TurboFileSshMainService.imageProtocolService = this;
		if (TurboFileSshMainService.imageProtocolRegistered) {
			return;
		}

		protocol.handle(TURBOFILE_IMAGE_RESOURCE_SCHEME, request => {
			const service = TurboFileSshMainService.imageProtocolService;
			if (!service) {
				return new Response('TurboFile image service is unavailable.', { status: 503 });
			}
			return service.handleTurboFileImageProtocolRequest(request);
		});
		TurboFileSshMainService.imageProtocolRegistered = true;
	}

	private async handleTurboFileImageProtocolRequest(request: GlobalRequest): Promise<GlobalResponse> {
		try {
			const token = this.getImageResourceToken(request.url);
			if (!token) {
				return new Response('Invalid TurboFile image resource.', { status: 400 });
			}

			const descriptor = this.imageResourceDescriptors.get(token);
			if (!descriptor) {
				return new Response('TurboFile image resource was not found.', { status: 404 });
			}

			const now = Date.now();
			if (descriptor.expiresAt <= now) {
				this.imageResourceDescriptors.delete(token);
				return new Response('TurboFile image resource expired.', { status: 410 });
			}

			descriptor.expiresAt = now + IMAGE_RESOURCE_TTL_MS;
			const result = await this.readImageBuffer(descriptor.endpoint, descriptor.options);
			const body = result.buffer.buffer.slice(result.buffer.byteOffset, result.buffer.byteOffset + result.buffer.byteLength) as ArrayBuffer;
			return new Response(body, {
				status: 200,
				headers: {
					'Content-Type': result.mime || getMimeType(descriptor.endpoint.path),
					'Cache-Control': 'no-store'
				}
			});
		} catch (error) {
			return new Response(error instanceof Error ? error.message : String(error), { status: 500 });
		}
	}

	private getImageResourceToken(url: string): string | undefined {
		try {
			const parsed = new URL(url);
			if (parsed.protocol !== `${TURBOFILE_IMAGE_RESOURCE_SCHEME}:`) {
				return undefined;
			}
			const token = parsed.hostname || parsed.pathname.replace(/^\/+/, '').split('/')[0];
			return token ? decodeURIComponent(token) : undefined;
		} catch {
			return undefined;
		}
	}

	private ensureImageResourceCleanupTimer(): void {
		if (this.imageResourceCleanupTimer) {
			return;
		}
		this.imageResourceCleanupTimer = setInterval(() => this.trimExpiredImageResources(Date.now()), IMAGE_RESOURCE_CLEANUP_INTERVAL_MS);
		(this.imageResourceCleanupTimer as unknown as { unref?: () => void }).unref?.();
	}

	private trimExpiredImageResources(now: number): void {
		for (const [token, descriptor] of this.imageResourceDescriptors) {
			if (descriptor.expiresAt <= now) {
				this.imageResourceDescriptors.delete(token);
			}
		}
		if (this.imageResourceDescriptors.size === 0 && this.imageResourceCleanupTimer) {
			clearInterval(this.imageResourceCleanupTimer);
			this.imageResourceCleanupTimer = undefined;
		}
	}

	async writeClipboardImage(content: string, mime: string, encoding: TurboFileContentEncoding = 'base64'): Promise<ITurboFileFileOperationResult> {
		try {
			const buffer = Buffer.from(content, encoding);
			const image = nativeImage.createFromBuffer(buffer);
			if (image.isEmpty()) {
				return { ok: false, message: `无法解析图片数据：${mime || 'unknown'}` };
			}
			clipboard.writeImage(image);
			return { ok: true, message: 'Image copied to clipboard.' };
		} catch (error) {
			return {
				ok: false,
				message: error instanceof Error ? error.message : String(error)
			};
		}
	}

	async writeFile(endpoint: ITurboFileTransferEndpoint, content: string, encoding: TurboFileContentEncoding = 'utf8'): Promise<ITurboFileFileOperationResult> {
		return this.writeFileCore(endpoint, content, encoding);
	}

	private async writeFileCore(endpoint: ITurboFileTransferEndpoint, content: string, encoding: TurboFileContentEncoding): Promise<ITurboFileFileOperationResult> {
		const buffer = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
		try {
			if (endpoint.kind === 'local') {
				await fsp.mkdir(dirname(endpoint.path), { recursive: true });
				await fsp.writeFile(endpoint.path, buffer);
			} else {
				await this.withDirectorySftp(endpoint, sftp => this.saveRemoteDocument(sftp, endpoint.path, buffer));
			}
			this.clearRemoteDirectoryListingCache(endpoint);
			return { ok: true, message: 'File saved.' };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	private async saveRemoteDocument(sftp: ISFTPWrapper, remotePath: string, content: Buffer): Promise<void> {
		const parent = getRemoteParentPath(remotePath);
		await this.ensureRemoteDirectory(sftp, parent);
		await this.getRemoteFileForReplacement(sftp, remotePath);
		const temporaryPath = joinRemotePath(parent, `.turbofile-${randomUUID()}.part`);
		let created = false;
		try {
			await this.writeRemoteBuffer(sftp, temporaryPath, content, () => { created = true; });
			// Verify the editor's staged bytes before replacing the original, including equal-size corruption.
			await this.readRemoteDocument(sftp, temporaryPath, content.length, content);
			await this.replaceRemoteFile(sftp, temporaryPath, remotePath);
			created = false;
		} finally {
			if (created) {
				await this.cleanupRemoteOwnedTemporary(sftp, temporaryPath);
			}
		}
	}

	private async readRemoteDocument(sftp: ISFTPWrapper, remotePath: string, maxBytes: number, expected?: Buffer): Promise<Buffer> {
		const handle = await this.openRemoteFile(sftp, remotePath, 'r');
		try {
			// Read the size and contents from the same open file. A save may replace the path in between.
			const stat = await this.getSftpOperationWatchdog(sftp).run(() => new Promise<ISFTPStats>((resolve, reject) => {
				sftp.fstat(handle, (error, result) => error ? reject(error) : resolve(result));
			}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpStatTimeout', 'SFTP timed out while reading remote file attributes.'));
			if (stat.isDirectory() || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > maxBytes) {
				throw new Error(localize('turbofile.remoteDocumentReadSize', 'Cannot read remote document: {0}', remotePath));
			}
			const mismatch = () => new Error(localize('turbofile.remoteDocumentSaveMismatch', 'The saved bytes could not be verified. The original document was preserved.'));
			if (expected && stat.size !== expected.length) {
				throw mismatch();
			}
			const content = Buffer.alloc(expected ? Math.min(stat.size, REMOTE_DIRECT_READ_CHUNK_BYTES) : stat.size);
			for (let position = 0; position < stat.size; position += REMOTE_DIRECT_READ_CHUNK_BYTES) {
				const length = Math.min(REMOTE_DIRECT_READ_CHUNK_BYTES, stat.size - position);
				const chunk = expected ? content.subarray(0, length) : content.subarray(position, position + length);
				await this.readRemoteFileChunkExact(sftp, handle, chunk, length, position, remotePath);
				if (expected && !chunk.equals(expected.subarray(position, position + length))) {
					throw mismatch();
				}
			}
			return content;
		} finally {
			await this.closeRemoteFile(sftp, handle);
		}
	}

	async compressPath(endpoint: ITurboFileTransferEndpoint, targetPath?: string, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileFileOperationResult> {
		const progressId = options.progressId;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			const result = await this.compressPathCore(endpoint, targetPath, progressId);
			return this.isTransferCanceled(progressId) ? { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true } : result;
		} catch (error) {
			if (this.isTransferCanceled(progressId)) {
				return { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true };
			}
			throw error;
		} finally {
			this.clearTaskCancellation(progressId);
		}
	}

	private async getCancelableLocalPathSize(path: string, progressId?: string): Promise<number> {
		this.throwIfTransferCanceled(progressId);
		const stat = await fsp.stat(path);
		if (!stat.isDirectory()) {
			return stat.size;
		}
		if (platform() !== 'win32') {
			return this.getCancelableLocalDirectorySize(path, progressId);
		}
		let output = '';
		try {
			await this.runCancelableLocalCommand('robocopy.exe', buildWindowsDirectorySizeRobocopyArgs(path, join(tmpdir(), 'turbofile-size-probe')), {
				successExitCodes: [0, 1, 2, 3, 4, 5, 6, 7],
				onStdout: chunk => output += chunk
			}, progressId);
			return parseWindowsRobocopySizeOutput(output);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			return this.getCancelableLocalDirectorySize(path, progressId);
		}
	}

	private async getCancelableLocalDirectorySize(path: string, progressId?: string): Promise<number> {
		return measureTurboFileDirectory(path, () => this.throwIfTransferCanceled(progressId));
	}

	private async compressPathCore(endpoint: ITurboFileTransferEndpoint, targetPath?: string, progressId?: string): Promise<ITurboFileFileOperationResult> {
		try {
			this.throwIfTransferCanceled(progressId);
			const archivePath = getTurboFileArchivePath(endpoint.path, targetPath);
			if (endpoint.kind === 'local') {
				await this.runCancelableLocalCommand('tar.exe', [...await this.getLocalTarCharsetArgs(), '-a', '-cf', archivePath, '-C', dirname(endpoint.path), basename(endpoint.path)], {}, progressId);
			} else if (endpoint.connection && (isTurboFileSftpHome(endpoint.connection, endpoint.path) || isTurboFileSftpHome(endpoint.connection, archivePath))) {
				await this.compressRemotePathWithSftp(endpoint, archivePath, progressId);
			} else {
				const command = buildRemoteCompressCommand(endpoint.path, archivePath);
				await this.runRemoteMutationWithSftpFallback(
					endpoint,
					'compress',
					progressId,
					() => this.withSshClient(endpoint, client => this.execRemote(client, command, { progressId }), progressId),
					undefined,
					() => this.compressRemotePathWithSftp(endpoint, archivePath, progressId)
				);
			}
			this.clearRemoteDirectoryListingCache(endpoint, archivePath);
			return { ok: true, message: `Archive created: ${archivePath}` };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	async extractPath(endpoint: ITurboFileTransferEndpoint, targetDirectory?: string, options: ITurboFileCancelableOperationOptions = {}): Promise<ITurboFileFileOperationResult> {
		const progressId = options.progressId;
		if (progressId) {
			this.transferCancellationRequests.delete(progressId);
		}
		try {
			const result = await this.extractPathCore(endpoint, targetDirectory, progressId);
			return this.isTransferCanceled(progressId) ? { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true } : result;
		} catch (error) {
			if (this.isTransferCanceled(progressId)) {
				return { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true };
			}
			throw error;
		} finally {
			this.clearTaskCancellation(progressId);
		}
	}

	private async extractPathCore(endpoint: ITurboFileTransferEndpoint, targetDirectory?: string, progressId?: string): Promise<ITurboFileFileOperationResult> {
		try {
			this.throwIfTransferCanceled(progressId);
			let outputDirectory = targetDirectory ?? getDefaultExtractDirectory(endpoint.path);
			if (endpoint.kind === 'local') {
				outputDirectory = await getAvailableLocalDirectory(outputDirectory);
				await fsp.mkdir(outputDirectory, { recursive: true });
				// bsdtar (Windows tar.exe / libarchive) extracts tar*, zip, 7z and rar. Force UTF-8 only
				// for tar-family archives; zip/rar/7z carry their own encoding (zip UTF-8 flag, otherwise
				// the creator's code page) and libarchive must auto-detect it to avoid garbling names.
				const charsetArgs = isTurboFileTarFamilyArchivePath(endpoint.path) ? await this.getLocalTarCharsetArgs() : [];
				await this.runCancelableLocalCommand('tar.exe', [...charsetArgs, '-xf', endpoint.path, '-C', outputDirectory], {}, progressId);
			} else {
				const quotedArchive = quotePosixShellArg(endpoint.path);
				const outputSetup = `out=${quotePosixShellArg(outputDirectory)}; if [ -e "$out" ] && [ ! -d "$out" ]; then out="$out"_extracted; fi; mkdir -p "$out"`;
				const command = `${outputSetup} && ${buildTurboFileRemoteExtractCommand(endpoint.path, quotedArchive)}`;
				outputDirectory = await this.runRemoteMutationWithSftpFallback(
					endpoint,
					'extract',
					progressId,
					async () => {
						await this.withSshClient(endpoint, client => this.execRemote(client, command, { progressId }), progressId);
						return outputDirectory;
					},
					undefined,
					() => this.extractRemotePathWithSftp(endpoint, outputDirectory, progressId)
				);
			}
			this.clearRemoteDirectoryListingCache(endpoint, outputDirectory);
			return { ok: true, message: `Archive extracted: ${outputDirectory}` };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	async createSshTerminal(options: ITurboFileSshConnectionOptions, cwd: string, cols: number, rows: number): Promise<ITurboFileSshTerminalSession> {
		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		// Use a dedicated connection per terminal instead of reusing the directory-browsing client.
		// Sharing coupled the terminal's lifetime to the directory session's idle timer, so an
		// unrelated idle eviction could close the client mid-task and kill the terminal. A dedicated
		// connection lives until the user closes the terminal (or a real network failure).
		const client = await this.connect(configResult.config);
		let stream: ISSHShellStream | undefined;
		try {
			stream = await this.openShell(client, cols, rows);
			const sessionId = randomUUID();
			const session: ITurboFileSshTerminalMainSession = {
				client,
				stream,
				dataEmitter: new Emitter<string>(),
				exitEmitter: new Emitter<number | undefined>(),
				dataBuffer: [],
				bootstrapBuffer: '',
				bootstrapping: true,
				hasDataListener: false,
				closed: false
			};
			this.terminalSessions.set(sessionId, session);

			stream.on('data', data => {
				const chunk = data.toString();
				if (session.bootstrapping) {
					session.bootstrapBuffer += chunk;
					const markerIndex = session.bootstrapBuffer.indexOf(SSH_TERMINAL_READY_MARKER);
					if (markerIndex >= 0) {
						const remaining = session.bootstrapBuffer.slice(markerIndex + SSH_TERMINAL_READY_MARKER.length).replace(/^\r?\n/, '');
						session.bootstrapBuffer = '';
						session.bootstrapping = false;
						if (remaining) {
							if (session.hasDataListener) {
								session.dataEmitter.fire(remaining);
							} else {
								session.dataBuffer.push(remaining);
							}
						}
					}
					return;
				}
				if (session.hasDataListener) {
					session.dataEmitter.fire(chunk);
				} else {
					session.dataBuffer.push(chunk);
				}
			});
			stream.on('error', error => {
				const chunk = `\r\n极速传 SSH terminal error: ${error.message}\r\n`;
				if (session.hasDataListener) {
					session.dataEmitter.fire(chunk);
				} else {
					session.dataBuffer.push(chunk);
				}
			});
			stream.on('close', code => this.cleanupSshTerminalSession(sessionId, code ?? undefined));
			client.on('close', () => this.cleanupSshTerminalSession(sessionId, undefined));

			stream.write(buildShellBootstrapCommand(cwd));

			return {
				sessionId,
				cwd,
				pid: this.terminalSessionSequence++
			};
		} catch (error) {
			stream?.end();
			client.end();
			throw error;
		}
	}

	async writeSshTerminal(sessionId: string, data: string): Promise<void> {
		const session = this.terminalSessions.get(sessionId);
		if (!session || session.closed) {
			return;
		}
		session.stream.write(data);
	}

	async resizeSshTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
		const session = this.terminalSessions.get(sessionId);
		if (!session || session.closed) {
			return;
		}
		session.stream.setWindow?.(rows, cols, 0, 0);
	}

	async shutdownSshTerminal(sessionId: string): Promise<void> {
		this.cleanupSshTerminalSession(sessionId, undefined);
	}

	private async trySameRemoteCopy(request: ITurboFileTransferRequest, startedAt: number): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (!isSameSshConnection(request.source.connection, request.target.connection)) {
			return undefined;
		}

		this.throwIfTransferCanceled(request.progressId);
		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		const expectedBytes = Math.max(0, request.expectedBytes ?? 0);
		let bytes = expectedBytes;
		if (sourceType === 'file' && bytes <= 0) {
			bytes = await this.getRemotePathSizeByCommand(request.source, request.progressId).catch(() => expectedBytes);
		}
		this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing remote copy.', true, { strategy: 'remote-copy' });

		const isWindowsCopy = looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path);
		const reportsNativeProgress = !isWindowsCopy;
		const command = isWindowsCopy
			? buildWindowsCopyCommand(request.source.path, request.target.path)
			: buildPosixCopyCommand(request.source.path, request.target.path, reportsNativeProgress);

		this.fireTransferProgress(request, 0, bytes, 'transfer', 'Remote copy in progress.', true, { strategy: 'remote-copy' });
		let sftpTransferredBytes = 0;
		const observedBytes = await this.runRemoteMutationWithSftpFallback(
			request.source,
			'copy',
			request.progressId,
			() => this.execRemoteCopyWithProgress(request, command, bytes, sourceType, reportsNativeProgress),
			undefined,
			() => this.withDirectorySftp(request.source, sftp => this.copyRemotePathWithSftp(sftp, request.source.path, request.target.path, delta => {
				sftpTransferredBytes += delta;
				this.fireTransferProgress(request, bytes > 0 ? Math.min(sftpTransferredBytes, bytes) : sftpTransferredBytes, bytes, 'transfer', 'Copying over SFTP.', false, { strategy: 'remote-copy' });
			}, request.progressId), request.progressId)
		);
		this.throwIfTransferCanceled(request.progressId);
		// The last sampled /proc counter can precede completion (and reflinks may not write
		// content at all). It is not the final file size. Resolve an unknown directory total
		// after the copy finishes, even when no progress counters were available.
		const resultBytes = bytes > 0 ? bytes : sourceType === 'directory'
			? await this.getRemotePathContentSizeByCommand(request.target, request.progressId)
			: observedBytes;
		return this.createTransferResult(true, 'remote-copy', resultBytes, 'Remote copy completed.', startedAt, request.progressId);
	}

	private async tryDirectTarTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false, preverifiedDirectRoute?: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (request.strategyHint === 'relay') {
			return undefined;
		}
		if (!forceProtocol && getSshToSshTransferProtocol(request.source) !== 'tar') {
			return undefined;
		}
		if (request.source.supportsTar === false || request.target.supportsTar === false || looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}

		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		if (sourceType !== 'directory') {
			return undefined;
		}

		const bytes = Math.max(0, request.expectedBytes ?? 0);

		return preverifiedDirectRoute
			? this.runPreparedDirectRouteAttempt(preverifiedDirectRoute, route => this.tryDirectTarTransferRoute(request, startedAt, bytes, route))
			: undefined;
	}

	private async tryDirectTarTransferRoute(request: ITurboFileTransferRequest, startedAt: number, expectedBytes: number, route: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult> {
		const executorEndpoint = route === 'source-push' ? request.source : request.target;
		const remoteEndpoint = route === 'source-push' ? request.target : request.source;
		if (!executorEndpoint.connection || !remoteEndpoint.connection) {
			throw new Error('Direct tar route is missing SSH connection details.');
		}

		const executorLease = await this.acquireTransferSession(executorEndpoint, request.progressId);
		const client = executorLease.session.client;
		const remote = remoteEndpoint.connection;
		const controlLease = this.acquirePreparedDirectSshControlConnection(executorLease.session, remote);
		const controlPath = controlLease.controlPath;
		let credential: IRemoteScpCredential | undefined;
		let lastActivityAt = Date.now();
		const markActivity = (): void => {
			lastActivityAt = Date.now();
		};
		try {
			this.throwIfTransferCanceled(request.progressId);
			credential = await this.prepareRemoteScpCredential(client, remoteEndpoint.connection, request.progressId, executorLease.session.sftp);
			const remoteUserHost = `${remote.username}@${remote.host}`;
			const sshpassPrefix = buildSshpassPrefix(remote.password);
			const sshCommand = buildDirectScpSshCommand(remote.port || 22, !!remote.password, credential.identityPath, controlPath);
			const command = wrapRemoteCredentialCommand(route === 'source-push'
				? buildTarSourcePushCommand(request.source.path, request.target.path, remoteUserHost, sshCommand, sshpassPrefix)
				: buildTarTargetPullCommand(request.source.path, request.target.path, remoteUserHost, sshCommand, sshpassPrefix), credential.cleanupCommand, credential.activePath);
			const tarProgress = this.createDirectTarProgressReporter(request, expectedBytes, 'Direct tar transfer in progress.', { strategy: 'tar-direct', route }, markActivity);
			const reportTarProgress = tarProgress.reportTarProgress;

			this.fireTransferProgress(request, 0, expectedBytes, 'prepare', 'Preparing direct tar transfer.', true, { strategy: 'tar-direct', route });
			this.markTransferDataStarted(request.progressId);
			await this.execRemote(client, command, {
				onStderr: reportTarProgress,
				inactivityTimeoutMs: DIRECT_TAR_STALL_TIMEOUT_MS,
				inactivityMessage: `Direct tar ${route} produced no stream progress for ${DIRECT_TAR_STALL_TIMEOUT_MS} ms.`,
				getActivityTime: () => lastActivityAt,
				progressId: request.progressId
			});
			this.throwIfTransferCanceled(request.progressId);
			if (expectedBytes > 0) {
				const targetSize = await this.getRemotePathContentSizeByCommand(request.target, request.progressId).catch(() => expectedBytes);
				this.throwIfTransferCanceled(request.progressId);
				if (targetSize !== expectedBytes) {
					throw new Error(`Direct tar size mismatch: expected ${expectedBytes}, got ${targetSize}.`);
				}
			}
			const bytes = Math.max(expectedBytes, tarProgress.getTransferredBytes());
			this.fireTransferProgress(request, bytes, expectedBytes, 'complete', 'Direct tar completed.', true, { strategy: 'tar-direct', route });
			return this.createTransferResult(true, 'tar-direct', bytes, 'Direct tar completed.', startedAt, request.progressId);
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw error;
		} finally {
			controlLease.release();
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorLease.session, credential.identityPath, credential.activePath);
			}
			executorLease.release();
		}
	}

	private createCanceledTrashOperationResult(): ITurboFileTrashOperationResult {
		return { ok: false, message: TRANSFER_CANCELED_MESSAGE, canceled: true, completed: 0, failed: 0, results: [] };
	}

	private async tryDirectRsyncTransfer(request: ITurboFileTransferRequest, startedAt: number, allowAutoFast = false, preparedRoute?: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (request.strategyHint === 'relay') {
			return undefined;
		}
		const protocol = getSshToSshTransferProtocol(request.source);
		if (protocol !== 'rsync' && !(allowAutoFast && protocol === 'auto-fast')) {
			return undefined;
		}
		if (request.source.supportsRsync !== true || request.target.supportsRsync !== true) {
			return undefined;
		}
		if (looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}
		this.throwIfTransferCanceled(request.progressId);

		return preparedRoute
			? this.runPreparedDirectRouteAttempt(preparedRoute, route => this.tryDirectRsyncTransferRoute(request, startedAt, route))
			: undefined;
	}

	private async tryDirectRsyncTransferRoute(request: ITurboFileTransferRequest, startedAt: number, route: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult> {
		const executorEndpoint = route === 'source-push' ? request.source : request.target;
		const remoteEndpoint = route === 'source-push' ? request.target : request.source;
		if (!executorEndpoint.connection || !remoteEndpoint.connection) {
			throw new Error('Direct rsync route is missing SSH connection details.');
		}
		const executorLease = await this.acquireTransferSession(executorEndpoint, request.progressId);
		const client = executorLease.session.client;
		const remote = remoteEndpoint.connection;
		const controlLease = this.acquirePreparedDirectSshControlConnection(executorLease.session, remote);
		const controlPath = controlLease.controlPath;
		let credential: IRemoteScpCredential | undefined;
		let lastActivityAt = Date.now();
		const markActivity = (): void => {
			lastActivityAt = Date.now();
		};
		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, 0, 'transfer', 'Starting direct rsync transfer.', true, { strategy: 'rsync-direct', route });
			const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
			const sourceIsDirectory = sourceType === 'directory';
			const sshBinary = await this.resolveRemoteRsyncSshBinary(client, executorEndpoint.connection);
			credential = await this.prepareRemoteScpCredential(client, remote, request.progressId, executorLease.session.sftp);
			const remoteUserHost = `${remote.username}@${remote.host}`;
			const sshTransport = buildOptimizedRsyncSshCommand(remote.port || 22, !!remote.password, sshBinary, credential.identityPath, controlPath);
			const sshpassPrefix = buildSshpassPrefix(remote.password);
			let bytes = 0;

			const remoteTargetPath = sourceIsDirectory ? request.target.path : getRemoteParentPath(request.target.path);
			const rsyncOptions = buildRsyncOptions(true);
			const rsyncPathOption = route === 'source-push' ? ` ${buildRsyncPathWithMkdirShellOption(remoteTargetPath)}` : '';
			const rsyncSourcePath = sourceIsDirectory ? ensureTrailingRemoteSlash(request.source.path) : request.source.path;
			const rsyncTargetPath = sourceIsDirectory ? ensureTrailingRemoteSlash(request.target.path) : request.target.path;
			const rsyncSourceArg = route === 'source-push' ? rsyncSourcePath : `${remoteUserHost}:${rsyncSourcePath}`;
			const rsyncTargetArg = route === 'source-push' ? `${remoteUserHost}:${rsyncTargetPath}` : rsyncTargetPath;
			const rsyncCommandCore = `${sshpassPrefix}rsync ${rsyncOptions}${rsyncPathOption} -e ${quotePosixShellArg(sshTransport)} ${quotePosixShellArg(rsyncSourceArg)} ${quotePosixShellArg(rsyncTargetArg)}`;
			const rsyncCommand = wrapRemoteCredentialCommand(route === 'source-push' ? rsyncCommandCore : `mkdir -p ${quotePosixShellArg(remoteTargetPath)} && ${rsyncCommandCore}`, credential.cleanupCommand, credential.activePath);
			const progress = this.createRsyncProgressReporter(request, 0, 'rsync-direct', 'Direct rsync transfer in progress.', { strategy: 'rsync-direct', route }, markActivity);

			this.throwIfTransferCanceled(request.progressId);
			markActivity();
			await this.execRemote(client, rsyncCommand, {
				onStdout: progress.handleOutput,
				onStderr: progress.handleOutput,
				inactivityTimeoutMs: DIRECT_RSYNC_STALL_TIMEOUT_MS,
				inactivityMessage: `Direct rsync ${route} produced no transfer progress for ${DIRECT_RSYNC_STALL_TIMEOUT_MS} ms.`,
				getActivityTime: () => lastActivityAt,
				progressId: request.progressId
			});
			this.throwIfTransferCanceled(request.progressId);

			bytes = progress.getLastBytes() || Math.max(0, request.expectedBytes ?? 0);

			return this.createTransferResult(true, 'rsync-direct', bytes, 'Direct rsync completed.', startedAt, request.progressId);
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw error;
		} finally {
			controlLease.release();
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorLease.session, credential.identityPath, credential.activePath);
			}
			executorLease.release();
		}
	}

	private async prepareDirectSshControlConnection(executorSession: IRemoteDirectorySftpSession, remoteConnection: ITurboFileSshConnectionOptions): Promise<string | false | undefined> {
		const cacheKey = this.getDirectSshControlConnectionKey(executorSession, remoteConnection);
		const cached = this.directSshControlConnections.get(cacheKey);
		const refreshMs = cached?.controlPath
			? DIRECT_SSH_CONTROL_REFRESH_MS
			: cached?.unsupported ? DIRECT_SSH_CONTROL_UNSUPPORTED_REFRESH_MS : DIRECT_SSH_CONTROL_FAILURE_RETRY_MS;
		if (cached && cached.generation === executorSession.generation && Date.now() - cached.checkedAt < refreshMs) {
			this.rememberDirectSshControlConnection(cacheKey, cached);
			return cached.unsupported ? false : cached.controlPath;
		}
		const pendingKey = `${cacheKey}@${executorSession.generation}`;
		const pending = this.directSshControlConnectionPending.get(pendingKey);
		if (pending) {
			return pending;
		}

		let started!: Promise<string | false | undefined>;
		started = this.establishDirectSshControlConnection(cacheKey, executorSession, remoteConnection).finally(() => {
			if (this.directSshControlConnectionPending.get(pendingKey) === started) {
				this.directSshControlConnectionPending.delete(pendingKey);
			}
		});
		this.directSshControlConnectionPending.set(pendingKey, started);
		return started;
	}

	private async establishDirectSshControlConnection(cacheKey: string, executorSession: IRemoteDirectorySftpSession, remoteConnection: ITurboFileSshConnectionOptions): Promise<string | false | undefined> {
		const controlPathPrefix = '/tmp/tf-';
		const pathHash = createHash('sha256')
			.update(`${this.directSshControlInstanceId}\0${cacheKey}`)
			.digest('hex')
			.slice(0, 20);
		const controlPath = `${controlPathPrefix}${this.directSshControlInstanceId}-${pathHash}`;
		const startedAt = performance.now();
		const getRemainingMs = () => Math.max(0, DIRECT_SSH_CONTROL_PREPARE_TIMEOUT_MS - (performance.now() - startedAt));
		const requireRemainingMs = (phase: string): number => {
			const remainingMs = getRemainingMs();
			if (remainingMs <= 0) {
				throw new Error(`SSH control preparation exhausted its time budget before ${phase}.`);
			}
			return remainingMs;
		};
		const existingAtStart = this.directSshControlConnections.get(cacheKey);
		const remoteUserHost = `${remoteConnection.username}@${remoteConnection.host}`;
		const checkCommand = buildDirectSshControlCheckCommand(remoteConnection.port || 22, controlPath, remoteUserHost);
		const runControlCheck = async (): Promise<boolean> => {
			const readyMarker = `__TURBOFILE_SSH_CONTROL_READY_${randomUUID().replace(/-/g, '')}__`;
			const checkWithMarker = `if ${checkCommand} >/dev/null 2>&1; then printf %s ${quotePosixShellArg(readyMarker)}; fi`;
			const output = await this.execRemoteBytes(executorSession.client, checkWithMarker, { timeoutMs: requireRemainingMs('validation') });
			return output.toString('utf8').includes(readyMarker);
		};
		let verifiedDeadSocket = false;
		let credential: IRemoteScpCredential | undefined;
		try {
			if (existingAtStart?.controlPath) {
				try {
					if (await runControlCheck()) {
						this.rememberDirectSshControlConnection(cacheKey, { ...existingAtStart, checkedAt: Date.now(), generation: Math.max(existingAtStart.generation, executorSession.generation) });
						return existingAtStart.controlPath;
					}
					verifiedDeadSocket = true;
				} catch {
					// A channel or session timeout says nothing about the socket itself. Keep the last
					// verified path and let the next pane refresh validate it again.
					this.rememberDirectSshControlConnection(cacheKey, existingAtStart);
					return existingAtStart.controlPath;
				}
			}

			const supportedMarker = `__TURBOFILE_OPENSSH_SUPPORTED_${randomUUID().replace(/-/g, '')}__`;
			const unsupportedMarker = `__TURBOFILE_OPENSSH_UNSUPPORTED_${randomUUID().replace(/-/g, '')}__`;
			const capabilityCommand = `ssh_version=$(ssh -V 2>&1 || true)\ncase "$ssh_version" in OpenSSH_*) printf %s ${quotePosixShellArg(supportedMarker)} ;; *) printf %s ${quotePosixShellArg(unsupportedMarker)} ;; esac`;
			const capabilityOutput = await this.execRemoteBytes(executorSession.client, capabilityCommand, { timeoutMs: requireRemainingMs('OpenSSH capability detection') });
			const capabilityText = capabilityOutput.toString('utf8');
			if (capabilityText.includes(unsupportedMarker)) {
				this.rememberDirectSshControlConnection(cacheKey, { checkedAt: Date.now(), generation: executorSession.generation, unsupported: true });
				return false;
			}
			if (!capabilityText.includes(supportedMarker)) {
				throw new Error('SSH control capability detection returned an indeterminate result.');
			}

			credential = await this.prepareRemoteScpCredential(executorSession.client, remoteConnection, undefined, executorSession.sftp, true, undefined, requireRemainingMs('credential preparation'), true);
			const establishCommand = `${buildSshpassPrefix(remoteConnection.password)}${buildDirectScpSshCommand(remoteConnection.port || 22, !!remoteConnection.password, credential.identityPath, controlPath)} ${quotePosixShellArg(remoteUserHost)} ${quotePosixShellArg('true')} </dev/null >/dev/null 2>&1`;
			const command = wrapRemoteCredentialCommand(establishCommand, credential.cleanupCommand, credential.activePath);
			await this.execRemoteBytes(executorSession.client, command, { timeoutMs: requireRemainingMs('connection establishment') });
			if (!await runControlCheck()) {
				verifiedDeadSocket = true;
				throw new Error('SSH control master validation failed.');
			}
			const existing = this.directSshControlConnections.get(cacheKey);
			this.rememberDirectSshControlConnection(cacheKey, {
				checkedAt: Date.now(),
				generation: Math.max(existing?.generation ?? executorSession.generation, executorSession.generation),
				controlPath
			});
			return controlPath;
		} catch (error) {
			// Unsupported/legacy SSH clients keep using the exact pre-existing command line. A later
			// pane refresh retries capability detection in case the connection or client changed.
			const existing = this.directSshControlConnections.get(cacheKey);
			if (existing && existing.generation > executorSession.generation) {
				return existing.unsupported ? false : existing.controlPath;
			}
			if (existingAtStart?.controlPath && !verifiedDeadSocket) {
				this.rememberDirectSshControlConnection(cacheKey, existingAtStart);
				return existingAtStart.controlPath;
			}
			// Do not advertise a socket which failed an actual `ssh -O check`. The stable path is
			// retained implicitly and the short negative TTL lets the detached pane retry reuse a
			// late master, while a transfer never mistakes a dead socket for a prepared transport.
			this.rememberDirectSshControlConnection(cacheKey, { checkedAt: Date.now(), generation: executorSession.generation });
			return undefined;
		} finally {
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorSession, credential.identityPath, credential.activePath);
			} else {
				this.touchDirectorySftpSession(executorSession.key, executorSession.generation);
			}
		}
	}

	private getPreparedDirectSshControlPath(executorSession: IRemoteDirectorySftpSession, remoteConnection: ITurboFileSshConnectionOptions): string | undefined {
		const cacheKey = this.getDirectSshControlConnectionKey(executorSession, remoteConnection);
		const cached = this.directSshControlConnections.get(cacheKey);
		if (cached) {
			this.rememberDirectSshControlConnection(cacheKey, cached);
		}
		return cached?.controlPath;
	}

	private acquirePreparedDirectSshControlConnection(executorSession: IRemoteDirectorySftpSession, remoteConnection: ITurboFileSshConnectionOptions): IDirectSshControlLease {
		const cacheKey = this.getDirectSshControlConnectionKey(executorSession, remoteConnection);
		const controlPath = this.getPreparedDirectSshControlPath(executorSession, remoteConnection);
		if (!controlPath || this.activeDirectSshControlConnections.has(cacheKey)) {
			// A second simultaneous command opens its own TCP connection. This preserves the original
			// parallel-transfer behavior on servers configured with MaxSessions=1 while the first
			// command still receives the prewarmed transport.
			return { release: () => undefined };
		}
		this.activeDirectSshControlConnections.add(cacheKey);
		let released = false;
		return {
			controlPath,
			release: () => {
				if (released) {
					return;
				}
				released = true;
				this.activeDirectSshControlConnections.delete(cacheKey);
			}
		};
	}

	private getDirectSshControlConnectionKey(executorSession: IRemoteDirectorySftpSession, remoteConnection: ITurboFileSshConnectionOptions): string {
		// The OpenSSH master runs on the executor host and outlives the ssh2/SFTP session used to
		// create it. Keep its path stable across pane-session generations; a new generation verifies
		// the same socket in the background while the transfer hot path can reuse it immediately.
		const executorFingerprint = createHash('sha256').update(executorSession.key).digest('hex');
		return `${executorFingerprint}=>${getDirectScpProbeConnectionKey(remoteConnection)}`;
	}

	private rememberDirectSshControlConnection(cacheKey: string, entry: { readonly checkedAt: number; readonly generation: number; readonly controlPath?: string; readonly unsupported?: boolean }): void {
		const current = this.directSshControlConnections.get(cacheKey);
		if (current && current.generation > entry.generation) {
			return;
		}
		this.directSshControlConnections.delete(cacheKey);
		this.directSshControlConnections.set(cacheKey, entry);
		while (this.directSshControlConnections.size > DIRECT_SSH_CONTROL_CACHE_LIMIT) {
			const oldestKey = this.directSshControlConnections.keys().next().value;
			if (typeof oldestKey !== 'string') {
				break;
			}
			this.directSshControlConnections.delete(oldestKey);
		}
	}

	private resolvePreparedDirectScpRoute(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, protocol: DirectRouteProbeProtocol): PreparedDirectRouteDecision {
		if (source.kind !== 'ssh' || target.kind !== 'ssh' || !source.connection || !target.connection) {
			return { kind: 'relay' };
		}

		const cachedRoute = this.getCachedDirectScpProbeRouteSnapshot(source.connection, target.connection, protocol);
		if (cachedRoute) {
			return { kind: 'direct', route: cachedRoute.route, generation: cachedRoute.generation };
		}
		if (this.getCachedDirectScpProbeUnavailable(source.connection, target.connection, protocol)) {
			return { kind: 'relay' };
		}

		return { kind: 'unknown' };
	}

	private resolvePreparedDirectAttempts(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, attempts: readonly ITurboFileTransferAttempt[], inherited?: IPreparedDirectRoute): IPreparedDirectAttempt[] {
		if (looksLikeWindowsPath(source.path) || looksLikeWindowsPath(target.path)) {
			return [];
		}
		const prepared: IPreparedDirectAttempt[] = [];
		for (const attempt of attempts) {
			if (attempt.route !== 'direct') {
				continue;
			}
			const probeProtocol = getPreparedDirectRouteProtocol(attempt);
			if (!isPreparedDirectRouteProtocolSupported(source, target, probeProtocol)) {
				continue;
			}
			const decision = this.resolvePreparedDirectScpRoute(source, target, probeProtocol);
			if (decision.kind === 'direct') {
				prepared.push({
					attempt,
					preparedRoute: inherited?.probeProtocol === probeProtocol
						&& inherited.route === decision.route
						&& inherited.generation === decision.generation
						? inherited
						: { route: decision.route, probeProtocol, generation: decision.generation }
				});
			}
		}
		return prepared;
	}

	private async resolveOrPrepareDirectAttempts(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, attempts: readonly ITurboFileTransferAttempt[], inherited?: IPreparedDirectRoute, progressId?: string): Promise<IPreparedDirectAttempt[]> {
		const cached = this.resolvePreparedDirectAttempts(source, target, attempts, inherited);
		if (cached.length || looksLikeWindowsPath(source.path) || looksLikeWindowsPath(target.path)) {
			return cached;
		}

		const plannedProtocols = new Set<DirectRouteProbeProtocol>();
		for (const attempt of attempts) {
			if (attempt.route === 'direct' && isPreparedDirectRouteProtocolSupported(source, target, attempt.protocol)) {
				plannedProtocols.add(getPreparedDirectRouteProtocol(attempt));
			}
		}

		const unknownProtocols = [...plannedProtocols].filter(protocol => this.resolvePreparedDirectScpRoute(source, target, protocol).kind === 'unknown');
		if (!unknownProtocols.length) {
			return [];
		}

		// A cache miss means "unknown", never "relay". Every foreground transfer for the same
		// device pair shares the pane's in-flight proof through directScpProbePending. Start missing
		// fallback protocols together and continue as soon as any planned direct route is proven.
		// A cold proof may need SSH authentication on both servers. Give the already bounded
		// background proof its full budget, rather than declaring relay after only 800 ms.
		// Cancel only this transfer's wait: other transfers still share the same proof.
		this.throwIfTransferCanceled(progressId);
		const pending = unknownProtocols.map(protocol => this.getOrStartDirectScpProbePair(source, target, protocol));
		await this.waitForTransferSession(withTurboFileTimeout(new Promise<void>(resolve => {
			let remaining = pending.length;
			let settled = false;
			const handleSettledProbe = (): void => {
				remaining--;
				if (settled) {
					return;
				}
				if (this.resolvePreparedDirectAttempts(source, target, attempts, inherited).length || remaining === 0) {
					settled = true;
					resolve();
				}
			};
			for (const probe of pending) {
				void probe.then(handleSettledProbe, handleSettledProbe);
			}
		}), DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS, 'Direct route foreground decision timed out.').catch(() => undefined), progressId);

		// A proof that is still indeterminate at the foreground deadline must not strand the
		// operation. Use relay now while the same single-flight proof continues in the background.
		return this.resolvePreparedDirectAttempts(source, target, attempts, inherited);
	}

	private getOrStartDirectScpProbePair(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, protocol: DirectRouteProbeProtocol, forceRefresh = false): Promise<void> {
		if (!source.connection || !target.connection) {
			return Promise.resolve();
		}
		if (!forceRefresh && (this.getCachedDirectScpProbeRoute(source.connection, target.connection, protocol)
			|| this.getCachedDirectScpProbeUnavailable(source.connection, target.connection, protocol))) {
			return Promise.resolve();
		}

		const pendingKey = getDirectScpProbePairKey(source.connection, target.connection, protocol);
		const existing = this.directScpProbePending.get(pendingKey);
		if (existing) {
			return existing;
		}

		let started!: Promise<void>;
		started = this.runDirectScpProbePair(source, target, protocol).then(outcome => {
			if (outcome.kind === 'direct') {
				this.rememberDirectScpProbeRoute(source.connection!, target.connection!, protocol, outcome.route);
			} else if (outcome.confirmedUnavailable && outcome.sourceSession && outcome.targetSession) {
				// Persist only a conclusive two-direction failure. Pane preparation retries indeterminate
				// outcomes in the background; transfers themselves never start or wait for those retries.
				this.rememberDirectScpProbeUnavailable(source.connection!, target.connection!, protocol);
			}
		}).catch(() => undefined).finally(() => {
			if (this.directScpProbePending.get(pendingKey) === started) {
				this.directScpProbePending.delete(pendingKey);
			}
		});
		this.directScpProbePending.set(pendingKey, started);
		return started;
	}

	private async runDirectScpProbePair(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, protocol: DirectRouteProbeProtocol): Promise<IDirectScpProbeOutcome> {
		if (!source.connection || !target.connection) {
			return { kind: 'relay' };
		}

		const startedAt = performance.now();
		const sessionBudget = Math.max(1, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS - (performance.now() - startedAt));
		const getReusableProbeSession = async (connection: ITurboFileSshConnectionOptions): Promise<IRemoteDirectorySftpSession | undefined> => {
			const session = await this.getReusableDirectorySftpSession(connection);
			if (session) {
				// A timed-out Promise.all may settle later, so restore the idle timer as soon as
				// each borrowed session resolves instead of relying only on the probe cleanup.
				this.touchDirectorySftpSession(session.key, session.generation);
			}
			return session;
		};
		const sessions = await withTurboFileTimeout(Promise.all([
			getReusableProbeSession(source.connection),
			getReusableProbeSession(target.connection)
		]), sessionBudget, 'Direct SCP probe sessions were not ready.').catch(() => undefined);
		const sourceSession = sessions?.[0];
		const targetSession = sessions?.[1];
		if (!sourceSession || !targetSession) {
			return { kind: 'relay' };
		}

		const nonce = randomUUID();
		const sourceProbePath = `/tmp/.turbofile-scp-probe-${nonce}-source`;
		const sourcePushTargetPath = `/tmp/.turbofile-scp-probe-${nonce}-push`;
		const targetPullTargetPath = `/tmp/.turbofile-scp-probe-${nonce}-pull`;
		try {
			const prepareBudget = Math.max(1, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS - (performance.now() - startedAt));
			if (protocol === 'scp' && !await this.createEmptyRemoteProbeFile(sourceSession, sourceProbePath, prepareBudget)) {
				return { kind: 'relay', sourceSession, targetSession };
			}
			const remainingMs = Math.max(0, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS - (performance.now() - startedAt));
			if (remainingMs <= 0) {
				return { kind: 'relay', sourceSession, targetSession };
			}

			const decision = await coordinateTurboFileDirectRouteProbe({
				deadlineMs: remainingMs,
				probe: (route, token) => this.probeDirectScpRoute(
					source,
					target,
					sourceSession,
					targetSession,
					sourceProbePath,
					sourcePushTargetPath,
					targetPullTargetPath,
					route,
					protocol,
					token,
					startedAt
				)
			});
			return decision.kind === 'direct'
				? { ...decision, sourceSession, targetSession }
				// Preserve the coordinator's distinction between a conclusive two-direction
				// failure and a timeout/indeterminate result. Only conclusive failures may be
				// cached as relay; transient probe failures remain eligible for background retry.
				: { ...decision, sourceSession, targetSession };
		} catch {
			return { kind: 'relay', sourceSession, targetSession };
		} finally {
			if (protocol === 'scp') {
				this.scheduleDirectScpProbeCleanup(sourceSession, targetSession, sourceProbePath, sourcePushTargetPath, targetPullTargetPath);
			}
		}
	}

	private async createEmptyRemoteProbeFile(session: IRemoteDirectorySftpSession, path: string, timeoutMs: number): Promise<boolean> {
		try {
			await this.execRemote(session.client, `umask 077; : > ${quotePosixShellArg(path)}`, { timeoutMs: Math.max(1, timeoutMs) });
			return true;
		} catch {
			void this.unlinkRemoteBestEffort(session.sftp, path);
			return false;
		}
	}

	private async probeDirectScpRoute(
		source: ITurboFileTransferEndpoint,
		target: ITurboFileTransferEndpoint,
		sourceSession: IRemoteDirectorySftpSession,
		targetSession: IRemoteDirectorySftpSession,
		sourceProbePath: string,
		sourcePushTargetPath: string,
		targetPullTargetPath: string,
		route: TurboFileDirectSshRoute,
		protocol: DirectRouteProbeProtocol,
		token: CancellationToken,
		startedAt: number
	): Promise<TurboFileDirectVerification> {
		if (!source.connection || !target.connection || token.isCancellationRequested) {
			return 'indeterminate';
		}

		const executorSession = route === 'source-push' ? sourceSession : targetSession;
		const remoteConnection = route === 'source-push' ? target.connection : source.connection;
		let credential: IRemoteScpCredential | undefined;
		const runProof = async (proofCredential: IRemoteScpCredential, controlPath: string | undefined): Promise<TurboFileDirectVerification> => {
			if (token.isCancellationRequested) {
				return 'indeterminate';
			}
			const remainingMs = Math.max(0, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS - (performance.now() - startedAt));
			if (remainingMs <= 0) {
				return 'indeterminate';
			}
			const marker = `__TURBOFILE_DIRECT_SCP_READY__${randomUUID()}`;
			const command = wrapRemoteCredentialCommand(protocol === 'scp'
				? buildDirectScpProbeCommand(
					remoteConnection,
					proofCredential.identityPath,
					route,
					sourceProbePath,
					sourcePushTargetPath,
					targetPullTargetPath,
					marker,
					controlPath
				)
				: protocol === 'tar'
					? buildDirectTarProbeCommand(remoteConnection, proofCredential.identityPath, marker, controlPath)
					: protocol === 'rsync'
						? buildDirectRsyncProbeCommand(remoteConnection, proofCredential.identityPath, marker, controlPath)
						: buildDirectSftpProbeCommand(remoteConnection, proofCredential.identityPath, marker, controlPath), proofCredential.cleanupCommand, proofCredential.activePath);
			const output = await this.execRemoteBytes(executorSession.client, command, { timeoutMs: remainingMs, token });
			return output.toString('utf8') === marker ? 'available' : 'indeterminate';
		};
		try {
			const controlLease = this.acquirePreparedDirectSshControlConnection(executorSession, remoteConnection);
			try {
				if (controlLease.controlPath) {
					try {
						const verification = await runProof({}, controlLease.controlPath);
						if (verification === 'available' || token.isCancellationRequested) {
							return verification;
						}
					} catch {
						if (token.isCancellationRequested) {
							return 'indeterminate';
						}
						// The multiplexed master may have disappeared after preparation. Fall through to
						// the original strict temporary-key proof before classifying the direction.
					}
				}
			} finally {
				controlLease.release();
			}
			const credentialBudget = Math.max(0, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS - (performance.now() - startedAt));
			if (credentialBudget <= 0) {
				return 'indeterminate';
			}
			credential = await this.prepareRemoteScpCredential(executorSession.client, remoteConnection, undefined, executorSession.sftp, true, token, credentialBudget);
			if (token.isCancellationRequested) {
				return 'indeterminate';
			}
			return await runProof(credential, undefined);
		} catch (error) {
			return error instanceof TurboFileRemoteCommandExitError ? 'unavailable' : 'indeterminate';
		} finally {
			this.touchDirectorySftpSession(executorSession.key, executorSession.generation);
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorSession, credential.identityPath, credential.activePath);
			}
		}
	}

	private scheduleDirectProbeCredentialCleanup(session: IRemoteDirectorySftpSession, identityPath: string, activePath?: string): void {
		const cleanup = async (candidate: IRemoteDirectorySftpSession): Promise<boolean> => {
			try {
				const cleaned = await Promise.all([
					this.unlinkRemoteBestEffort(candidate.sftp, identityPath),
					activePath ? this.unlinkRemoteBestEffort(candidate.sftp, activePath) : Promise.resolve(true)
				]);
				return cleaned.every(Boolean);
			} finally {
				this.touchDirectorySftpSession(candidate.key, candidate.generation);
			}
		};
		void cleanup(session).then(cleaned => {
			if (cleaned) {
				return;
			}
			setTimeout(() => {
				const currentPromise = this.directorySftpSessions.get(session.key);
				if (!currentPromise) {
					return;
				}
				void currentPromise.then(current => current.closed ? undefined : cleanup(current), () => undefined);
			}, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS + DIRECT_SCP_PROBE_CLEANUP_DELAY_MS);
		});
	}

	private scheduleDirectScpProbeCleanup(
		sourceSession: IRemoteDirectorySftpSession,
		targetSession: IRemoteDirectorySftpSession,
		sourceProbePath: string,
		sourcePushTargetPath: string,
		targetPullTargetPath: string
	): void {
		const cleanup = (): void => {
			void Promise.all([
				this.unlinkRemoteBestEffort(sourceSession.sftp, sourceProbePath),
				this.unlinkRemoteBestEffort(targetSession.sftp, sourcePushTargetPath),
				this.unlinkRemoteBestEffort(targetSession.sftp, targetPullTargetPath)
			]).finally(() => {
				this.touchDirectorySftpSession(sourceSession.key, sourceSession.generation);
				this.touchDirectorySftpSession(targetSession.key, targetSession.generation);
			});
		};
		setTimeout(cleanup, DIRECT_SCP_PROBE_CLEANUP_DELAY_MS);
		setTimeout(cleanup, DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS + DIRECT_SCP_PROBE_CLEANUP_DELAY_MS);
	}

	private restorePersistedDirectRoutes(): void {
		const now = Date.now();
		const stored = this.stateService.getItem<readonly IPersistedDirectRoute[]>(DIRECT_ROUTE_PERSISTENCE_KEY, []);
		for (const entry of stored) {
			if (!isPersistedDirectRoute(entry) || now - entry.preparedAt >= DIRECT_ROUTE_PERSISTENCE_TTL_MS) {
				continue;
			}
			const normalized = normalizePersistedDirectRoute(entry.sourceKey, entry.targetKey, entry.protocol, entry.route, entry.preparedAt);
			this.persistedDirectRoutes.set(getPersistedDirectRouteKey(normalized.sourceKey, normalized.targetKey, normalized.protocol), normalized);
			this.preparedDirectRouteCache.rememberRoute(normalized.sourceKey, normalized.targetKey, normalized.protocol, normalized.route, normalized.preparedAt);
		}
		this.savePersistedDirectRoutes();
	}

	private rememberPersistedDirectRoute(sourceKey: string, targetKey: string, protocol: DirectRouteProbeProtocol, route: TurboFileDirectSshRoute, preparedAt: number): void {
		const entry = normalizePersistedDirectRoute(sourceKey, targetKey, protocol, route, preparedAt);
		const key = getPersistedDirectRouteKey(entry.sourceKey, entry.targetKey, protocol);
		this.persistedDirectRoutes.delete(key);
		this.persistedDirectRoutes.set(key, entry);
		while (this.persistedDirectRoutes.size > DIRECT_ROUTE_PERSISTENCE_LIMIT) {
			const oldestKey = this.persistedDirectRoutes.keys().next().value;
			if (typeof oldestKey !== 'string') {
				break;
			}
			this.persistedDirectRoutes.delete(oldestKey);
		}
		this.savePersistedDirectRoutes();
	}

	private forgetPersistedDirectRoute(sourceKey: string, targetKey: string, protocol: DirectRouteProbeProtocol): void {
		const normalized = normalizePersistedDirectRoute(sourceKey, targetKey, protocol, 'source-push', 0);
		if (this.persistedDirectRoutes.delete(getPersistedDirectRouteKey(normalized.sourceKey, normalized.targetKey, protocol))) {
			this.savePersistedDirectRoutes();
		}
	}

	private async compressRemotePathWithSftp(endpoint: ITurboFileTransferEndpoint, archivePath: string, progressId?: string): Promise<void> {
		const tempRoot = join(tmpdir(), `turbofile-remote-compress-${randomUUID()}`);
		const sourceDirectory = join(tempRoot, 'source');
		const localSourcePath = join(sourceDirectory, getTransferName(endpoint.path) || 'item');
		const localArchivePath = join(tempRoot, /\.zip$/i.test(archivePath) ? 'archive.zip' : 'archive.tar.gz');
		try {
			await fsp.mkdir(sourceDirectory, { recursive: true });
			await this.withDirectorySftp(endpoint, async sftp => {
				await this.downloadRemotePathWithSftp(sftp, endpoint.path, localSourcePath, progressId);
				this.throwIfTransferCanceled(progressId);
				await this.runCancelableLocalCommand('tar.exe', [...await this.getLocalTarCharsetArgs(), '-a', '-cf', localArchivePath, '-C', sourceDirectory, basename(localSourcePath)], {}, progressId);
				this.throwIfTransferCanceled(progressId);
				await this.ensureRemoteDirectory(sftp, getRemoteParentPath(archivePath));
				await this.fastPut(sftp, localArchivePath, archivePath, this.createSftpTransferOptions(undefined, progressId));
			}, progressId);
		} finally {
			await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async extractRemotePathWithSftp(endpoint: ITurboFileTransferEndpoint, outputDirectory: string, progressId?: string): Promise<string> {
		const tempRoot = join(tmpdir(), `turbofile-remote-extract-${randomUUID()}`);
		const localArchivePath = join(tempRoot, basename(endpoint.path) || 'archive');
		const localOutputDirectory = join(tempRoot, 'output');
		try {
			await fsp.mkdir(localOutputDirectory, { recursive: true });
			return await this.withDirectorySftp(endpoint, async sftp => {
				const archiveStats = await this.remoteStat(sftp, endpoint.path);
				await this.fastGetWithFallback(sftp, endpoint.path, localArchivePath, Math.max(0, archiveStats.size), undefined, progressId);
				this.throwIfTransferCanceled(progressId);
				const charsetArgs = isTurboFileTarFamilyArchivePath(endpoint.path) ? await this.getLocalTarCharsetArgs() : [];
				await this.runCancelableLocalCommand('tar.exe', [...charsetArgs, '-xf', localArchivePath, '-C', localOutputDirectory], {}, progressId);
				this.throwIfTransferCanceled(progressId);
				let resolvedOutputDirectory = outputDirectory;
				const existing = await this.remoteStat(sftp, resolvedOutputDirectory).catch(() => undefined);
				if (existing && !existing.isDirectory()) {
					resolvedOutputDirectory = `${resolvedOutputDirectory}_extracted`;
				}
				await this.uploadDirectory(sftp, localOutputDirectory, resolvedOutputDirectory, undefined, progressId);
				return resolvedOutputDirectory;
			}, progressId);
		} finally {
			await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private savePersistedDirectRoutes(): void {
		this.stateService.setItem(DIRECT_ROUTE_PERSISTENCE_KEY, [...this.persistedDirectRoutes.values()]);
	}

	private getCachedDirectScpProbeRoute(source: ITurboFileSshConnectionOptions, target: ITurboFileSshConnectionOptions, protocol: DirectRouteProbeProtocol): TurboFileDirectSshRoute | undefined {
		return this.getCachedDirectScpProbeRouteSnapshot(source, target, protocol)?.route;
	}

	private getCachedDirectScpProbeRouteSnapshot(source: ITurboFileSshConnectionOptions, target: ITurboFileSshConnectionOptions, protocol: DirectRouteProbeProtocol): ITurboFilePreparedDirectRouteSnapshot | undefined {
		const preferred = this.directSshRouteCache.get(getDirectSshRouteCacheKey(source, target));
		return this.preparedDirectRouteCache.getRouteSnapshot(
			getDirectScpProbeConnectionKey(source),
			getDirectScpProbeConnectionKey(target),
			protocol,
			preferred
		);
	}

	private getCachedDirectScpProbeUnavailable(source: ITurboFileSshConnectionOptions, target: ITurboFileSshConnectionOptions, protocol: DirectRouteProbeProtocol): boolean {
		return this.preparedDirectRouteCache.isRelay(getDirectScpProbeConnectionKey(source), getDirectScpProbeConnectionKey(target), protocol);
	}

	private rememberDirectScpProbeRoute(
		source: ITurboFileSshConnectionOptions,
		target: ITurboFileSshConnectionOptions,
		protocol: DirectRouteProbeProtocol,
		route: TurboFileDirectSshRoute
	): void {
		const reverseRoute = invertDirectSshRoute(route);
		const sourceKey = getDirectScpProbeConnectionKey(source);
		const targetKey = getDirectScpProbeConnectionKey(target);
		const preparedAt = Date.now();
		this.preparedDirectRouteCache.rememberRoute(sourceKey, targetKey, protocol, route, preparedAt);
		this.directSshRouteCache.set(getDirectSshRouteCacheKey(source, target), route);
		this.directSshRouteCache.set(getDirectSshRouteCacheKey(target, source), reverseRoute);
		this.rememberPersistedDirectRoute(sourceKey, targetKey, protocol, route, preparedAt);
	}

	private rememberDirectScpProbeUnavailable(
		source: ITurboFileSshConnectionOptions,
		target: ITurboFileSshConnectionOptions,
		protocol: DirectRouteProbeProtocol
	): void {
		const sourceKey = getDirectScpProbeConnectionKey(source);
		const targetKey = getDirectScpProbeConnectionKey(target);
		this.preparedDirectRouteCache.rememberRelay(sourceKey, targetKey, protocol);
		this.forgetPersistedDirectRoute(sourceKey, targetKey, protocol);
	}

	private forgetDirectScpProbeRoute(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, protocol: DirectRouteProbeProtocol, route: TurboFileDirectSshRoute, generation: number): void {
		if (!source.connection || !target.connection) {
			return;
		}
		const sourceKey = getDirectScpProbeConnectionKey(source.connection);
		const targetKey = getDirectScpProbeConnectionKey(target.connection);
		const snapshot = this.preparedDirectRouteCache.getRouteSnapshot(sourceKey, targetKey, protocol);
		this.preparedDirectRouteCache.forgetRoute(sourceKey, targetKey, protocol, route, generation);
		if (snapshot?.route === route && snapshot.generation === generation) {
			this.forgetPersistedDirectRoute(sourceKey, targetKey, protocol);
		}
	}

	private async runPreparedDirectRouteAttempt<T>(
		route: TurboFileDirectSshRoute,
		run: (route: TurboFileDirectSshRoute) => Promise<T>
	): Promise<T> {
		try {
			return await run(route);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError) {
				throw error;
			}
			throw new TurboFileDirectDataError(route, [{ route, stage: 'initial' }], error);
		}
	}

	private async resolveRemoteRsyncSshBinary(client: ISSHClient, connection: ITurboFileSshConnectionOptions): Promise<string> {
		const cacheKey = getSshConnectionRouteKey(connection);
		const cached = this.remoteRsyncSshBinaryCache.get(cacheKey);
		if (cached) {
			return cached;
		}

		try {
			const output = await this.execRemoteBytes(client, [
				'if [ -x /usr/bin/ssh.original ]; then printf %s /usr/bin/ssh.original;',
				'elif [ -x /usr/bin/ssh.bak ]; then printf %s /usr/bin/ssh.bak;',
				'else command -v ssh || printf %s ssh; fi'
			].join(' '), { timeoutMs: 2000 });
			const binary = output.toString('utf8').trim().split(/\r?\n/)[0];
			const normalized = binary && /^[A-Za-z0-9_./-]+$/.test(binary) ? binary : 'ssh';
			this.remoteRsyncSshBinaryCache.set(cacheKey, normalized);
			return normalized;
		} catch {
			this.remoteRsyncSshBinaryCache.set(cacheKey, 'ssh');
			return 'ssh';
		}
	}

	private async tryDirectScpTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false, preverifiedRoute?: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (request.strategyHint === 'relay') {
			return undefined;
		}
		const transferMode = getSshToSshTransferProtocol(request.source);
		if (!forceProtocol && transferMode !== 'scp' && transferMode !== 'auto-fast') {
			return undefined;
		}
		if (looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}
		this.throwIfTransferCanceled(request.progressId);

		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		if (sourceType !== 'file' && sourceType !== 'directory') {
			return undefined;
		}
		const sourceIsDirectory = sourceType === 'directory';

		let bytes = Math.max(0, request.expectedBytes ?? 0);
		if (!sourceIsDirectory && bytes <= 0) {
			bytes = await this.getRemotePathSizeByCommand(request.source, request.progressId).catch(() => 0);
		}
		if (!sourceIsDirectory && bytes <= 0) {
			return undefined;
		}

		if (preverifiedRoute) {
			return this.runPreparedDirectRouteAttempt(preverifiedRoute, route => this.tryDirectScpTransferRoute(request, startedAt, sourceIsDirectory, bytes, route));
		}

		return undefined;
	}

	private async tryDirectScpTransferRoute(request: ITurboFileTransferRequest, startedAt: number, sourceIsDirectory: boolean, bytes: number, route: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult> {
		const executorEndpoint = route === 'source-push' ? request.source : request.target;
		const remoteEndpoint = route === 'source-push' ? request.target : request.source;
		if (!executorEndpoint.connection || !remoteEndpoint.connection) {
			throw new Error('Direct SCP route is missing SSH connection details.');
		}

		const executorLease = await this.acquireTransferSession(executorEndpoint, request.progressId);
		const client = executorLease.session.client;
		const remote = remoteEndpoint.connection;
		const controlLease = this.acquirePreparedDirectSshControlConnection(executorLease.session, remote);
		const controlPath = controlLease.controlPath;
		let credential: IRemoteScpCredential | undefined;
		let stopGrowthTiming: () => void = () => undefined;
		let transferredBytes = 0;
		let lastActivityAt = Date.now();
		const reportActivity = (): void => { lastActivityAt = Date.now(); };
		try {
			this.throwIfTransferCanceled(request.progressId);
			const remotePath = route === 'source-push' ? request.target.path : request.source.path;
			if (/[\r\n\0]/.test(remotePath)) {
				throw new Error('SCP paths cannot contain NUL or line breaks.');
			}
			const shellPath = escapeLegacyScpRemotePath(remotePath.replace(/\/+$/, ''));
			const needsShellQuoting = shellPath !== remotePath.replace(/\/+$/, '');
			// Legacy scp parses the remote path in a second shell. Use its escaped spelling and
			// select -O only on clients that advertise it; older clients already use that protocol.
			const legacyProtocol = needsShellQuoting && await this.supportsDirectScpLegacyOption(executorEndpoint, client, request.progressId);
			const targetParentPath = getRemoteParentPath(request.target.path);
			const targetPrepareCommand = sourceIsDirectory
				? `${buildPortablePosixRm(request.target.path, true)} && ${buildPortablePosixMkdir(targetParentPath)}`
				: `${buildPortablePosixMkdir(targetParentPath)} && ${buildPortablePosixRm(request.target.path, false)}`;
			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing direct SCP transfer.', true, { strategy: 'scp-direct', route });
			const preparedWithWarmTarget = route === 'source-push'
				&& await this.prepareDirectTargetWithWarmSession(request.target, targetPrepareCommand, request.progressId);
			if (route === 'target-pull') {
				await this.execRemote(client, targetPrepareCommand, { timeoutMs: DIRECT_TRANSFER_STALL_TIMEOUT_MS, progressId: request.progressId });
			}
			this.throwIfTransferCanceled(request.progressId);
			credential = await this.prepareRemoteScpCredential(client, remoteEndpoint.connection, request.progressId, executorLease.session.sftp);
			const remoteUserHost = `${remote.username}@${remote.host}`;
			const sshpassPrefix = buildSshpassPrefix(remote.password);
			const mkdirCommand = route === 'source-push'
				? `${sshpassPrefix}${buildDirectScpSshCommand(remote.port || 22, !!remote.password, credential.identityPath, controlPath)} ${quotePosixShellArg(remoteUserHost)} ${quotePosixShellArg(targetPrepareCommand)}`
				: targetPrepareCommand;
			// Copy the named directory to a non-existent exact target. A source ending in '/.' is
			// rejected by legacy SCP receivers; precreating the target would instead add an extra level.
			const sourcePath = sourceIsDirectory ? request.source.path.replace(/\/+$/, '') : request.source.path;
			const targetPath = sourceIsDirectory ? request.target.path.replace(/\/+$/, '') : request.target.path;
			const sourceArg = route === 'source-push' ? sourcePath : `${remoteUserHost}:${shellPath}`;
			const targetArg = route === 'source-push' ? `${remoteUserHost}:${shellPath}` : targetPath;
			const scpCommand = wrapRemoteCredentialCommand(`${sshpassPrefix}${buildDirectScpCommand(remote.port || 22, !!remote.password, credential.identityPath, sourceIsDirectory, controlPath, 5, legacyProtocol)} ${quotePosixShellArg(sourceArg)} ${quotePosixShellArg(targetArg)}`, credential.cleanupCommand, credential.activePath);

			if (route === 'source-push' && !preparedWithWarmTarget) {
				const retainedPreparation = wrapRemoteCredentialCommand(mkdirCommand, credential.cleanupCommand, credential.activePath, true);
				await this.execRemote(client, retainedPreparation, { timeoutMs: DIRECT_TRANSFER_STALL_TIMEOUT_MS, progressId: request.progressId });
			}
			this.throwIfTransferCanceled(request.progressId);
			stopGrowthTiming = sourceIsDirectory
				? this.beginRemotePathGrowthTiming(request.progressId, request.target, 0, bytes, currentBytes => {
					transferredBytes = Math.max(transferredBytes, currentBytes);
					this.fireTransferProgress(request, transferredBytes, bytes, 'transfer', 'Direct SCP transfer in progress.', false, { strategy: 'scp-direct', route });
				}, undefined, undefined, reportActivity)
				: this.beginRemoteFileGrowthTiming(request.progressId, request.target.connection!, request.target.path, 0, bytes, currentBytes => {
					transferredBytes = Math.max(transferredBytes, currentBytes);
					this.fireTransferProgress(request, transferredBytes, bytes, 'transfer', 'Direct SCP transfer in progress.', false, { strategy: 'scp-direct', route });
				}, undefined, undefined, reportActivity);
			this.markTransferDataStarted(request.progressId);
			await this.execRemote(client, scpCommand, {
				progressId: request.progressId,
				inactivityTimeoutMs: sourceIsDirectory ? REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS : REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS,
				inactivityMessage: localize('turbofile.directTransferTimeout', 'Direct transfer timed out without data progress.'),
				getActivityTime: () => lastActivityAt
			});
			this.throwIfTransferCanceled(request.progressId);
			if (!sourceIsDirectory) {
				const targetSize = await this.withDirectorySftp(request.target, async sftp => (await this.remoteStat(sftp, request.target.path)).size, request.progressId).catch(() => this.getRemotePathSizeByCommand(request.target, request.progressId));
				this.throwIfTransferCanceled(request.progressId);
				if (targetSize !== bytes) {
					await this.withDirectorySftp(request.target, sftp => this.unlinkRemote(sftp, request.target.path), request.progressId).catch(() => undefined);
					throw new Error(`Direct SCP size mismatch: expected ${bytes}, got ${targetSize}.`);
				}
			}
			// An unknown directory total cannot be finalized from the last periodic sample.
			// Resolve it after SCP exits, keeping recursive discovery out of transfer startup.
			stopGrowthTiming();
			const resultBytes = sourceIsDirectory && bytes <= 0
				? await this.getRemotePathContentSizeByCommand(request.target, request.progressId)
				: bytes;
			this.fireTransferProgress(request, resultBytes, resultBytes, 'transfer', 'Direct SCP transfer completed.', true, { strategy: 'scp-direct', route });
			return this.createTransferResult(true, 'scp-direct', resultBytes, 'Direct SCP completed.', startedAt, request.progressId);
		} catch (error) {
			if (this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw error;
		} finally {
			stopGrowthTiming();
			controlLease.release();
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorLease.session, credential.identityPath, credential.activePath);
			}
			executorLease.release();
		}
	}

	private supportsDirectScpLegacyOption(endpoint: ITurboFileTransferEndpoint, client: ISSHClient, progressId?: string): Promise<boolean> {
		const key = getFileOperationDeviceKey(endpoint);
		let pending = this.directScpLegacyOptionSupport.get(key);
		if (!pending) {
			let usage = '';
			pending = this.execRemote(client, 'LC_ALL=C scp 2>&1 || true', {
				progressId, timeoutMs: 5000,
				onStdout: chunk => { usage = `${usage}${chunk}`.slice(-4096); }
			})
				.then(() => /usage:\s*scp\s+\[-[^\]]*O/.test(usage))
				.catch(error => {
					this.directScpLegacyOptionSupport.delete(key);
					throw error;
				});
			this.directScpLegacyOptionSupport.set(key, pending);
		}
		return pending;
	}

	private async prepareDirectTargetWithWarmSession(target: ITurboFileTransferEndpoint, command: string, progressId: string | undefined): Promise<boolean> {
		if (!target.connection) {
			return false;
		}
		const targetLease = this.acquireReadyTransferSession(target, progressId);
		if (!targetLease) {
			return false;
		}
		try {
			this.throwIfTransferCanceled(progressId);
			await this.execRemote(targetLease.session.client, command, { timeoutMs: DIRECT_TRANSFER_STALL_TIMEOUT_MS, progressId });
			return true;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			return false;
		} finally {
			targetLease.release();
		}
	}

	private async prepareRemoteScpCredential(
		client: ISSHClient,
		remoteConnection: ITurboFileSshConnectionOptions,
		progressId: string | undefined,
		cleanupSftp?: ISFTPWrapper,
		strictPrivateKeyRead = false,
		token?: CancellationToken,
		timeoutMs?: number,
		deferFailureCleanup = false
	): Promise<IRemoteScpCredential> {
		const preparationStartedAt = performance.now();
		const runWithinPreparationBudget = <T>(phase: string, operation: () => Promise<T>): Promise<T> => {
			if (timeoutMs === undefined) {
				return operation();
			}
			const remainingMs = Math.max(0, timeoutMs - (performance.now() - preparationStartedAt));
			if (remainingMs <= 0) {
				return Promise.reject(new Error(`Remote credential preparation exhausted its time budget before ${phase}.`));
			}
			return withTurboFileTimeout(operation(), remainingMs, `Remote credential preparation timed out during ${phase}.`);
		};
		if (token?.isCancellationRequested) {
			throw new Error('Remote credential preparation canceled.');
		}
		if (remoteConnection.password) {
			return {};
		}
		const privateKey = remoteConnection.privateKey ?? (strictPrivateKeyRead
			? await runWithinPreparationBudget('private key read', () => this.readPrivateKey(remoteConnection.privateKeyPath))
			: await runWithinPreparationBudget('private key read', () => this.readPrivateKey(remoteConnection.privateKeyPath)).catch(() => undefined));
		this.throwIfTransferCanceled(progressId);
		if (token?.isCancellationRequested) {
			throw new Error('Remote credential preparation canceled.');
		}
		if (!privateKey) {
			return {};
		}

		const identityPath = `/tmp/turbofile-scp-${randomUUID()}.key`;
		const activePath = `${identityPath}.active`;
		const marker = `__TURBOFILE_SCP_KEY_${randomUUID().replace(/-/g, '')}__`;
		const normalizedKey = privateKey.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n?$/, '\n');
		const setupCommand = `umask 077 || exit $?\ncat > ${quotePosixShellArg(identityPath)} <<'${marker}'\n${normalizedKey}${marker}\nkey_status=$?\n[ "$key_status" -eq 0 ] || exit "$key_status"\nchmod 600 ${quotePosixShellArg(identityPath)} || exit $?`;
		const cleanupCommand = buildPortablePosixRmMany([identityPath, activePath], false);
		const expirationScript = [
			`key=${quotePosixShellArg(identityPath)}`,
			`active=${quotePosixShellArg(activePath)}`,
			'while [ -e "$key" ]; do',
			`  sleep ${REMOTE_SCP_CREDENTIAL_TTL_SECONDS}`,
			'  [ -e "$key" ] || break',
			'  pid=$(cat "$active" 2>/dev/null || true)',
			'  case "$pid" in *[!0-9]*|\'\') pid=;; esac',
			'  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then continue; fi',
			`  sleep ${REMOTE_SCP_CREDENTIAL_TTL_SECONDS}`,
			'  [ -e "$key" ] || break',
			'  pid=$(cat "$active" 2>/dev/null || true)',
			'  case "$pid" in *[!0-9]*|\'\') pid=;; esac',
			'  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then continue; fi',
			'  rm -f "$key" "$active"',
			'  break',
			'done',
			'rm -f "$active"'
		].join('\n');
		const expirationCommand = `if command -v nohup >/dev/null 2>&1; then nohup sh -c ${quotePosixShellArg(expirationScript)} </dev/null >/dev/null 2>&1 &\nfi`;
		const setupWithExpiration = `${setupCommand}\n${expirationCommand}`;
		try {
			const setupBudget = timeoutMs === undefined
				? REMOTE_SCP_CREDENTIAL_SETUP_TIMEOUT_MS
				: Math.max(0, timeoutMs - (performance.now() - preparationStartedAt));
			if (setupBudget <= 0) {
				throw new Error('Remote credential preparation exhausted its time budget before remote key setup.');
			}
			await this.execRemote(client, setupWithExpiration, { progressId, token, timeoutMs: setupBudget });
		} catch (error) {
			const cleanup = () => cleanupSftp
				? Promise.all([
					this.unlinkRemoteBestEffort(cleanupSftp, identityPath),
					this.unlinkRemoteBestEffort(cleanupSftp, activePath)
				]).then(() => undefined)
				: this.execRemote(client, cleanupCommand, { timeoutMs: 2000 }).catch(() => undefined);
			if (deferFailureCleanup) {
				void cleanup();
				setTimeout(() => void cleanup(), DIRECT_SCP_PROBE_CLEANUP_DELAY_MS);
				setTimeout(() => void cleanup(), DIRECT_SCP_PROBE_BACKGROUND_TIMEOUT_MS + DIRECT_SCP_PROBE_CLEANUP_DELAY_MS);
			} else {
				await cleanup();
			}
			throw error;
		}
		return {
			identityPath,
			activePath,
			cleanupCommand
		};
	}

	private async tryDirectSftpTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false, preparedRoute?: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (request.strategyHint === 'relay') {
			return undefined;
		}
		if (!forceProtocol && getSshToSshTransferProtocol(request.source) !== 'sftp') {
			return undefined;
		}
		if (looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}
		this.throwIfTransferCanceled(request.progressId);

		return preparedRoute
			? this.runPreparedDirectRouteAttempt(preparedRoute, route => this.tryDirectSftpTransferRoute(request, startedAt, route))
			: undefined;
	}

	private async tryDirectSftpTransferRoute(request: ITurboFileTransferRequest, startedAt: number, route: TurboFileDirectSshRoute): Promise<ITurboFileTransferResult> {
		const executorEndpoint = route === 'source-push' ? request.source : request.target;
		const remoteEndpoint = route === 'source-push' ? request.target : request.source;
		if (!executorEndpoint.connection || !remoteEndpoint.connection) {
			throw new Error('Direct SFTP route is missing SSH connection details.');
		}

		const remote = remoteEndpoint.connection;
		const remoteUserHost = `${remote.username}@${remote.host}`;
		const sshpassPrefix = buildSshpassPrefix(remote.password);
		const executorLease = await this.acquireTransferSession(executorEndpoint, request.progressId);
		const client = executorLease.session.client;
		const controlLease = this.acquirePreparedDirectSshControlConnection(executorLease.session, remote);
		const controlPath = controlLease.controlPath;
		let credential: IRemoteScpCredential | undefined;
		let stopGrowthTiming: () => void = () => undefined;
		let transferredBytes = 0;
		let lastActivityAt = Date.now();
		const reportActivity = (): void => { lastActivityAt = Date.now(); };
		try {
			this.throwIfTransferCanceled(request.progressId);
			const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
			if (sourceType !== 'file' && sourceType !== 'directory') {
				throw new Error(`Unsupported direct SFTP source type: ${sourceType}.`);
			}
			const expectedBytes = Math.max(0, request.expectedBytes ?? 0);
			let bytes = expectedBytes;
			if (sourceType === 'file' && bytes === 0) {
				bytes = await this.getRemotePathSizeByCommand(request.source, request.progressId).catch(() => expectedBytes);
			}

			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing direct SFTP transfer.', true, { strategy: 'sftp-direct', route });
			const targetParentPath = getRemoteParentPath(request.target.path);
			const sourceIsDirectory = sourceType === 'directory';
			const targetPrepareCommand = sourceIsDirectory
				? `${buildPortablePosixRm(request.target.path, true)} && ${buildPortablePosixMkdir(request.target.path)}`
				: buildPortablePosixMkdir(targetParentPath);
			const preparedWithWarmTarget = (!sourceIsDirectory && this.hasFreshRemoteDirectoryListing(request.target, targetParentPath))
				|| (route === 'source-push'
					&& await this.prepareDirectTargetWithWarmSession(request.target, targetPrepareCommand, request.progressId));
			if (route === 'target-pull' && !preparedWithWarmTarget) {
				await this.execRemote(client, targetPrepareCommand, { timeoutMs: DIRECT_TRANSFER_STALL_TIMEOUT_MS, progressId: request.progressId });
			}
			this.throwIfTransferCanceled(request.progressId);
			credential = await this.prepareRemoteScpCredential(client, remote, request.progressId, executorLease.session.sftp);
			const sftpCommand = `${sshpassPrefix}${buildOptimizedSftpCommand(remote.port || 22, !!remote.password, credential.identityPath, controlPath)} ${quotePosixShellArg(remoteUserHost)}`;
			const sshTransport = buildCompatibleSshCommand(remote.port || 22, !!remote.password, credential.identityPath, controlPath);
			const mkdirCommand = `${sshpassPrefix}${sshTransport} ${quotePosixShellArg(remoteUserHost)} ${quotePosixShellArg(targetPrepareCommand)}`;
			const batchVerb = sourceIsDirectory
				? route === 'source-push' ? 'put -pr' : 'get -pr'
				: route === 'source-push' ? 'put -p' : 'get -p';
			const batchSourcePath = sourceIsDirectory ? getRemoteDirectoryContentsPath(request.source.path) : request.source.path;
			const batchTargetPath = sourceIsDirectory ? ensureTrailingRemoteSlash(request.target.path) : request.target.path;
			const batch = `${batchVerb} ${quoteSftpBatchPath(batchSourcePath)} ${quoteSftpBatchPath(batchTargetPath)}\n`;
			const transferCommand = wrapRemoteCredentialCommand(`printf %s ${quotePosixShellArg(batch)} | ${sftpCommand}`, credential.cleanupCommand, credential.activePath);

			this.throwIfTransferCanceled(request.progressId);
			if (route === 'source-push' && !preparedWithWarmTarget) {
				const retainedPreparation = wrapRemoteCredentialCommand(mkdirCommand, credential.cleanupCommand, credential.activePath, true);
				await this.execRemote(client, retainedPreparation, { timeoutMs: DIRECT_TRANSFER_STALL_TIMEOUT_MS, progressId: request.progressId });
			}
			this.throwIfTransferCanceled(request.progressId);
			stopGrowthTiming = sourceType === 'directory'
				? this.beginRemotePathGrowthTiming(request.progressId, request.target, 0, bytes, currentBytes => {
					transferredBytes = Math.max(transferredBytes, currentBytes);
					this.fireTransferProgress(request, transferredBytes, bytes, 'transfer', 'Direct SFTP transfer in progress.', false, { strategy: 'sftp-direct', route });
				}, undefined, undefined, reportActivity)
				: this.beginRemoteFileGrowthTiming(request.progressId, request.target.connection!, request.target.path, 0, bytes, currentBytes => {
					transferredBytes = Math.max(transferredBytes, currentBytes);
					this.fireTransferProgress(request, transferredBytes, bytes, 'transfer', 'Direct SFTP transfer in progress.', false, { strategy: 'sftp-direct', route });
				}, undefined, undefined, reportActivity);
			this.markTransferDataStarted(request.progressId);
			await this.execRemote(client, transferCommand, {
				progressId: request.progressId,
				inactivityTimeoutMs: sourceType === 'directory' ? REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS : REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS,
				inactivityMessage: localize('turbofile.directTransferTimeout', 'Direct transfer timed out without data progress.'),
				getActivityTime: () => lastActivityAt
			});
			this.throwIfTransferCanceled(request.progressId);
			if (sourceType === 'file') {
				await this.verifySshUploadSize(request.target, bytes, 'Direct SFTP', request.progressId);
			}

			stopGrowthTiming();
			const resultBytes = Math.max(bytes, transferredBytes);
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, resultBytes, resultBytes, 'transfer', 'Direct SFTP transfer completed.', true, { strategy: 'sftp-direct', route });
			return this.createTransferResult(true, 'sftp-direct', resultBytes, 'Direct SFTP completed.', startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw error;
		} finally {
			stopGrowthTiming();
			controlLease.release();
			if (credential?.identityPath) {
				this.scheduleDirectProbeCredentialCleanup(executorLease.session, credential.identityPath, credential.activePath);
			}
			executorLease.release();
		}
	}

	private async tryTunneledRsyncRelayTransfer(request: ITurboFileTransferRequest, startedAt: number, allowAutoFast = false): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		const protocol = getSshToSshTransferProtocol(request.source);
		if (protocol !== 'rsync' && !(allowAutoFast && protocol === 'auto-fast')) {
			return undefined;
		}
		if (request.source.supportsRsync !== true || request.target.supportsRsync !== true || request.strategyHint === 'direct') {
			return undefined;
		}
		if (looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}

		const sourceConfigResult = await this.createConnectConfig(request.source.connection);
		if (!sourceConfigResult.ok) {
			return undefined;
		}

		const client = await this.connect(sourceConfigResult.config);
		const forwardedSockets = new Set<Socket>();
		let received = 0;
		let closedBytes = 0;
		const wireSample = () => {
			let sent = closedBytes;
			for (const socket of forwardedSockets) {
				sent += socket.bytesWritten;
			}
			return { received, sent };
		};
		let forwardedPort: number | undefined;
		let credential: IRemoteScpCredential | undefined;
		const unregisterCancel = this.registerTransferCancelHandler(request.progressId, async () => {
			for (const socket of forwardedSockets) {
				socket.destroy();
			}
			await abortSshClientAndWait(client);
		});
		const onForwardedConnection = (_details: ISSHForwardedTcpDetails, accept: () => NodeJS.ReadWriteStream, reject: () => void): void => {
			if (this.isTransferCanceled(request.progressId)) {
				reject();
				return;
			}
			const channel = accept() as NodeJS.ReadWriteStream & { destroy(error?: Error): void };
			const socket = connectTcp(request.target.connection!.port || 22, request.target.connection!.host);
			forwardedSockets.add(socket);
			socket.on('close', () => {
				closedBytes += socket.bytesWritten;
				forwardedSockets.delete(socket);
			});
			socket.on('error', () => channel.destroy());
			channel.on('error', () => socket.destroy());
			channel.on('close', () => socket.destroy());
			socket.pipe(channel);
			channel.pipe(socket);
			channel.on('data', (chunk: Buffer) => received += chunk.length);
		};
		client.on('tcp connection', onForwardedConnection);

		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, 0, 'transfer', 'Starting rsync relay transfer.', true, { strategy: 'rsync-relay' });
			const canUseLocalRsync = await this.canUseLocalRsync(client, !!request.target.connection.password);
			if (!canUseLocalRsync) {
				return undefined;
			}

			forwardedPort = await this.forwardIn(client, RSYNC_RELAY_BIND_HOST, 0, request.progressId);
			const target = request.target.connection;
			const targetUserHost = `${target.username}@${RSYNC_RELAY_BIND_HOST}`;
			const sshBinary = await this.resolveRemoteRsyncSshBinary(client, request.source.connection);
			credential = await this.prepareRemoteScpCredential(client, target, request.progressId, undefined, true);
			const sshTransport = buildOptimizedRsyncSshCommand(forwardedPort, !!target.password, sshBinary, credential.identityPath);
			const sshpassPrefix = buildSshpassPrefix(target.password);
			const sourceType = request.sourceType ?? await this.withSftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
			const sourceIsDirectory = sourceType === 'directory';
			let bytes = 0;

			const remoteTargetPath = sourceIsDirectory ? request.target.path : getRemoteParentPath(request.target.path);
			const canUseTargetRsync = await this.canUseTargetRsyncThroughRelay(client, targetUserHost, sshTransport, sshpassPrefix, credential, request.progressId);
			if (!canUseTargetRsync) {
				return undefined;
			}

			const rsyncOptions = buildRsyncOptions(true);
			const rsyncSourcePath = sourceIsDirectory ? ensureTrailingRemoteSlash(request.source.path) : request.source.path;
			const rsyncTargetPath = sourceIsDirectory ? ensureTrailingRemoteSlash(request.target.path) : request.target.path;
			const rsyncCommand = `${sshpassPrefix}rsync ${rsyncOptions} ${buildRsyncPathWithMkdirShellOption(remoteTargetPath)} -e ${quotePosixShellArg(sshTransport)} ${quotePosixShellArg(rsyncSourcePath)} ${quotePosixShellArg(`${targetUserHost}:${rsyncTargetPath}`)}`;
			const progress = this.createRsyncProgressReporter(request, 0, 'relay-upload', 'Rsync relay transfer in progress.', { strategy: 'rsync-relay', get relayWire() { return wireSample(); } });

			await this.execRemote(client, wrapRemoteCredentialCommand(rsyncCommand, credential.cleanupCommand, credential.activePath), {
				onStdout: progress.handleOutput,
				onStderr: progress.handleOutput,
				inactivityTimeoutMs: DIRECT_RSYNC_STALL_TIMEOUT_MS,
				inactivityMessage: `Rsync relay produced no transfer progress for ${DIRECT_RSYNC_STALL_TIMEOUT_MS} ms.`,
				getActivityTime: progress.getActivityTime,
				progressId: request.progressId
			});
			this.throwIfTransferCanceled(request.progressId);
			bytes = progress.getLastBytes() || Math.max(0, request.expectedBytes ?? 0);
			return this.createTransferResult(true, 'rsync-relay', bytes, 'Rsync relay completed.', startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw new Error(`Rsync relay failed: ${formatTransferError(error)}`);
		} finally {
			unregisterCancel();
			if (forwardedPort !== undefined) {
				await this.unforwardIn(client, RSYNC_RELAY_BIND_HOST, forwardedPort).catch(() => undefined);
			}
			for (const socket of forwardedSockets) {
				socket.destroy();
			}
			if (credential?.cleanupCommand) {
				await this.execRemote(client, credential.cleanupCommand, { timeoutMs: 2000 }).catch(() => undefined);
			}
			client.end();
		}
	}

	private async canUseLocalRsync(client: ISSHClient, hasPassword: boolean): Promise<boolean> {
		try {
			await this.execRemote(client, `command -v rsync >/dev/null 2>&1${hasPassword ? ' && command -v sshpass >/dev/null 2>&1' : ''}`);
			return true;
		} catch {
			return false;
		}
	}

	private async canUseTargetRsyncThroughRelay(client: ISSHClient, targetUserHost: string, sshTransport: string, sshpassPrefix: string, credential: IRemoteScpCredential, progressId?: string): Promise<boolean> {
		try {
			const command = `${sshpassPrefix}${sshTransport} ${quotePosixShellArg(targetUserHost)} ${quotePosixShellArg('command -v rsync >/dev/null 2>&1')}`;
			await this.execRemote(client, wrapRemoteCredentialCommand(command, credential.cleanupCommand, credential.activePath, true), { progressId });
			return true;
		} catch {
			return false;
		}
	}

	private async tryTarRelayTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (!forceProtocol && getSshToSshTransferProtocol(request.source) !== 'tar') {
			return undefined;
		}
		if (request.strategyHint === 'direct' || request.source.supportsTar === false || request.target.supportsTar === false || looksLikeWindowsPath(request.source.path) || looksLikeWindowsPath(request.target.path)) {
			return undefined;
		}

		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		if (sourceType !== 'directory') {
			return undefined;
		}

		const bytes = Math.max(0, request.expectedBytes ?? 0);

		const [sourceLease, targetLease] = await this.acquireTransferSessionPair(request.source, request.target, request.progressId);
		const sourceClient = sourceLease.session.client;
		const targetClient = targetLease.session.client;
		let sourceExecStream: ISSHExecStream | undefined;
		let targetExecStream: ISSHExecStream | undefined;
		let streamsCompleted = false;
		let transferredBytes = 0;
		const unregisterCancel = this.registerTransferCancelHandler(request.progressId, async () => {
			await Promise.allSettled([
				abortSshExecStreamAndWait(sourceExecStream),
				abortSshExecStreamAndWait(targetExecStream),
				this.abortDirectorySftpSessionAndWait(sourceLease.session),
				this.abortDirectorySftpSessionAndWait(targetLease.session)
			]);
		});
		try {
			this.throwIfTransferCanceled(request.progressId);
			this.fireTransferProgress(request, 0, bytes, 'prepare', 'Preparing tar relay.', true, { strategy: 'tar-relay', route: 'relay' });
			const onArchiveDelta = (delta: number, relayDownloadedBytes: number): void => {
				transferredBytes += Math.max(0, delta);
				this.fireTransferProgress(request, transferredBytes, bytes, 'relay-upload', 'Tar relay transfer in progress.', false, { strategy: 'tar-relay', relayDownloadedBytes, route: 'relay' });
			};
			const [sourceResult, targetResult] = await Promise.allSettled([
				this.openRemoteCommandStream(sourceClient, buildTarCreateFromDirectoryCommand(request.source.path), 'tar relay create', false, request.progressId).then(result => {
					sourceExecStream = result.stream;
					return result;
				}),
				this.openRemoteCommandStream(targetClient, buildTarExtractToExactDirectoryCommand(request.target.path), 'tar relay extract', true, request.progressId).then(result => {
					targetExecStream = result.stream;
					return result;
				})
			]);
			if (sourceResult.status === 'rejected') {
				throw sourceResult.reason;
			}
			if (targetResult.status === 'rejected') {
				throw targetResult.reason;
			}
			const sourceStream = sourceResult.value;
			const targetStream = targetResult.value;
			this.markTransferDataStarted(request.progressId);
			await this.relayRemoteStreamsWithWatchdog(sourceStream, targetStream, onArchiveDelta, request.progressId);
			streamsCompleted = true;
			this.throwIfTransferCanceled(request.progressId);
			if (bytes > 0) {
				const targetSize = await this.getRemotePathContentSizeByCommand(request.target, request.progressId).catch(() => bytes);
				if (targetSize !== bytes) {
					throw new Error(`Tar relay size mismatch: expected ${bytes}, got ${targetSize}.`);
				}
			}
			const resultBytes = Math.max(bytes, transferredBytes);
			this.fireTransferProgress(request, resultBytes, bytes, 'complete', 'Tar relay completed.', true, { strategy: 'tar-relay', route: 'relay' });
			this.clearRemoteDirectoryListingCache(request.target);
			return this.createTransferResult(true, 'tar-relay', resultBytes, 'Tar relay completed.', startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw new TurboFileTransferCanceledError();
			}
			throw new Error(`Tar relay failed: ${formatTransferError(error)}`);
		} finally {
			unregisterCancel();
			if (!streamsCompleted) {
				await Promise.allSettled([abortSshExecStreamAndWait(sourceExecStream), abortSshExecStreamAndWait(targetExecStream)]);
			}
			sourceLease.release();
			targetLease.release();
		}
	}

	private async tryStreamRelayTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (!forceProtocol && getSshToSshTransferProtocol(request.source) !== 'sftp') {
			return undefined;
		}

		let sourceLease: IRemoteDirectorySftpSessionLease | undefined;
		let targetLease: IRemoteDirectorySftpSessionLease | undefined;
		try {
			[sourceLease, targetLease] = await this.acquireTransferSessionPair(request.source, request.target, request.progressId);
			const sourceSftp = sourceLease.session.sftp;
			const targetSftp = targetLease.session.sftp;
			this.throwIfTransferCanceled(request.progressId);

			const sourceType = request.sourceType ?? getFileTypeFromStats(await this.remoteStat(sourceSftp, request.source.path));
			if (sourceType === 'directory') {
				return undefined;
			}

			const bytes = Math.max(0, request.expectedBytes ?? 0) || (await this.remoteStat(sourceSftp, request.source.path)).size;
			const totalBytes = bytes;
			this.fireTransferProgress(request, 0, totalBytes, 'prepare', 'Preparing SFTP parallel relay.', true, { strategy: 'sftp-relay' });
			const targetParentPath = getRemoteParentPath(request.target.path);
			const targetParentIsKnown = this.hasKnownRemoteDirectory(request.target, targetParentPath);
			if (!targetParentIsKnown) {
				await this.ensureRemoteDirectory(targetSftp, targetParentPath);
				this.rememberRemoteDirectory(request.target.connection, targetParentPath);
			}
			let streamedBytes = 0;
			let relayDownloadedBytes = 0;
			let nextReadReport = 0;
			const reportRelay = (): void => {
				this.fireTransferProgress(request, Math.min(streamedBytes, totalBytes), totalBytes, 'relay-upload', 'Parallel SFTP relay in progress.', false, { strategy: 'sftp-relay', relayDownloadedBytes });
			};
			await this.relayRemoteFileInParallel(sourceSftp, targetSftp, request.source.path, request.target.path, bytes, delta => {
				streamedBytes += delta;
				reportRelay();
			}, request.progressId, targetParentIsKnown ? async () => {
				await this.ensureRemoteDirectory(targetSftp, targetParentPath);
				this.rememberRemoteDirectory(request.target.connection!, targetParentPath);
			} : undefined, delta => {
				relayDownloadedBytes += delta;
				// A slow target may not acknowledge a write for several sampling intervals.
				const now = Date.now();
				if (now >= nextReadReport || relayDownloadedBytes === totalBytes) {
					nextReadReport = now + TRANSFER_PROGRESS_EVENT_INTERVAL_MS;
					reportRelay();
				}
			});
			this.throwIfTransferCanceled(request.progressId);
			// Every byte is counted only after the target WRITE request is acknowledged, and both handles
			// must close successfully before relayRemoteFileInParallel resolves. This is equivalent to the
			// old size stat without adding a final network round trip to every tiny transfer.
			if (streamedBytes !== bytes) {
				throw new Error(`SFTP relay byte acknowledgement mismatch: expected ${bytes}, got ${streamedBytes}.`);
			}
			return this.createTransferResult(true, 'sftp-relay', bytes, 'SFTP parallel relay completed.', startedAt, request.progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(request.progressId)) {
				throw error;
			}
			if (!shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			const progress = this.transferProgressSnapshots.get(request.progressId ?? '');
			this.fireTransferProgress(request, progress?.lastBytes ?? 0, 0, 'prepare', localize('turbofile.transferAttemptFallback', 'Transfer attempt failed; trying a compatible fallback: {0}', formatTransferError(error)), true, { strategy: progress?.strategy, state: 'fallback' });
			return undefined;
		} finally {
			sourceLease?.release();
			targetLease?.release();
		}
	}

	private async tryScpRelayTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		const transferMode = getSshToSshTransferProtocol(request.source);
		if (!forceProtocol && transferMode !== 'scp' && transferMode !== 'auto-fast') {
			return undefined;
		}
		const sourceType = request.sourceType ?? await this.withDirectorySftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
		if (sourceType !== 'file' && sourceType !== 'directory') {
			throw new Error(`Unsupported SCP relay source type: ${sourceType}.`);
		}

		const sourceIsDirectory = sourceType === 'directory';
		let bytes = Math.max(0, request.expectedBytes ?? 0);
		if (!sourceIsDirectory && bytes <= 0) {
			bytes = await this.getRemotePathSizeByCommand(request.source, request.progressId).catch(() => 0);
		}
		if (!sourceIsDirectory && bytes <= 0) {
			return undefined;
		}

		const relayRoot = join(tmpdir(), `turbofile-scp-relay-${randomUUID()}`);
		const relayPath = join(relayRoot, getTransferName(request.source.path) || 'payload');
		try {
			await fsp.mkdir(relayRoot, { recursive: true });
			this.fireTransferProgress(request, 0, bytes, 'relay-download', 'Preparing SCP relay.', true, { strategy: 'scp-relay' });
			let downloadedBytes = 0;
			await this.runLocalScpDownload({
				...request,
				target: { kind: 'local', path: relayPath },
				expectedBytes: bytes
			}, bytes, transferredBytes => {
				downloadedBytes = Math.max(downloadedBytes, transferredBytes);
				this.fireTransferProgress(request, downloadedBytes, bytes, 'relay-download', 'Downloading to relay cache over SCP.', false, { strategy: 'scp-relay' });
			});
			this.throwIfTransferCanceled(request.progressId);
			const cachedBytes = bytes || downloadedBytes;
			this.fireTransferProgress(request, cachedBytes, cachedBytes, 'relay-download', 'SCP relay download completed.', true, { strategy: 'scp-relay' });
			this.fireTransferProgress(request, 0, cachedBytes, 'relay-upload', 'Starting SCP relay upload.', true, { strategy: 'scp-relay' });

			let uploadedBytes = 0;
			await this.runLocalScpUpload({
				...request,
				source: { kind: 'local', path: relayPath },
				expectedBytes: bytes
			}, bytes, transferredBytes => {
				uploadedBytes = Math.max(uploadedBytes, transferredBytes);
				this.fireTransferProgress(request, uploadedBytes, cachedBytes, 'relay-upload', 'Uploading from relay cache over SCP.', false, { strategy: 'scp-relay' });
			});
			this.throwIfTransferCanceled(request.progressId);
			if (!sourceIsDirectory) {
				const targetSize = await this.getRemotePathSizeByCommand(request.target, request.progressId).catch(() => 0);
				if (targetSize !== bytes) {
					throw new Error(`SCP relay size mismatch: expected ${bytes}, got ${targetSize}.`);
				}
			}
			const resultBytes = bytes > 0 ? bytes : Math.max(downloadedBytes, uploadedBytes);
			this.fireTransferProgress(request, resultBytes, resultBytes, 'relay-upload', 'SCP relay completed.', true, { strategy: 'scp-relay' });
			return this.createTransferResult(true, 'scp-relay', resultBytes, 'SCP relay completed.', startedAt, request.progressId);
		} finally {
			await fsp.rm(relayRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async runSftpRelayTransfer(request: ITurboFileTransferRequest, startedAt: number, forceProtocol = false): Promise<ITurboFileTransferResult | undefined> {
		if (request.source.kind !== 'ssh' || request.target.kind !== 'ssh' || !request.source.connection || !request.target.connection) {
			return undefined;
		}
		if (!forceProtocol && getSshToSshTransferProtocol(request.source) !== 'sftp') {
			return undefined;
		}

		const relayRoot = join(tmpdir(), `turbofile-${randomUUID()}`);
		const relayPath = join(relayRoot, getTransferName(request.source.path) || 'payload');
		try {
			this.throwIfTransferCanceled(request.progressId);
			await fsp.mkdir(relayRoot, { recursive: true });
			const sourceType = request.sourceType ?? await this.withSftp(request.source, async sftp => getFileTypeFromStats(await this.remoteStat(sftp, request.source.path)), request.progressId).catch(() => 'unknown' as TurboFileFileType);
			let bytes = sourceType === 'directory' ? 0 : Math.max(0, request.expectedBytes ?? 0);
			if (sourceType === 'file' && bytes <= 0) {
				bytes = await this.getRemotePathSizeByCommand(request.source, request.progressId).catch(() => 0);
			}
			let downloadedBytes = 0;
			await this.withSftp(request.source, async sftp => {
				this.throwIfTransferCanceled(request.progressId);
				this.fireTransferProgress(request, 0, bytes, 'relay-download', 'Preparing SFTP relay.', true, { strategy: 'sftp-relay' });
				const onDownloadDelta = (delta: number): void => {
					this.throwIfTransferCanceled(request.progressId);
					downloadedBytes += delta;
					this.fireTransferProgress(request, downloadedBytes, bytes, 'relay-download', 'Downloading to relay cache.', false, { strategy: 'sftp-relay' });
				};
				if (sourceType === 'directory') {
					await this.downloadDirectory(sftp, request.source.path, relayPath, onDownloadDelta, request.progressId);
				} else {
					await this.fastGetWithFallback(sftp, request.source.path, relayPath, bytes, onDownloadDelta, request.progressId);
				}
			}, request.progressId);
			let uploadedBytes = 0;
			await this.withSftp(request.target, async sftp => {
				this.throwIfTransferCanceled(request.progressId);
				const relayStat = await fsp.stat(relayPath);
				const cachedBytes = bytes || downloadedBytes;
				this.fireTransferProgress(request, cachedBytes, cachedBytes, 'relay-download', 'SFTP relay download completed.', true, { strategy: 'sftp-relay' });
				this.fireTransferProgress(request, 0, cachedBytes, 'relay-upload', 'Starting SFTP relay upload.', true, { strategy: 'sftp-relay' });
				const onUploadDelta = (delta: number): void => {
					this.throwIfTransferCanceled(request.progressId);
					uploadedBytes += delta;
					this.fireTransferProgress(request, uploadedBytes, cachedBytes, 'relay-upload', 'Uploading from relay cache.', false, { strategy: 'sftp-relay' });
				};
				if (relayStat.isDirectory()) {
					await this.uploadDirectory(sftp, relayPath, request.target.path, onUploadDelta, request.progressId);
				} else {
					await this.ensureRemoteDirectory(sftp, getRemoteParentPath(request.target.path));
					await this.fastPutWithFallback(sftp, relayPath, request.target.path, bytes, onUploadDelta, request.progressId);
				}
			}, request.progressId);
			this.throwIfTransferCanceled(request.progressId);
			const resultBytes = bytes > 0 ? bytes : Math.max(downloadedBytes, uploadedBytes);
			this.fireTransferProgress(request, resultBytes, resultBytes, 'complete', 'SFTP relay completed.', true, { strategy: 'sftp-relay' });
			this.clearRemoteDirectoryListingCache(request.target);
			return this.createTransferResult(true, 'sftp-relay', resultBytes, 'SFTP relay completed.', startedAt, request.progressId);
		} finally {
			await fsp.rm(relayRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async createConnectConfig(options: ITurboFileSshConnectionOptions): Promise<{ ok: true; config: ConnectConfig } | { ok: false; message: string }> {
		const nativeRequire = await this.getNativeRequire();
		nativeRequire('ssh2');
		if (!options.host || !options.username) {
			return { ok: false, message: 'Host and username are required.' };
		}

		const config: ConnectConfig = {
			host: options.host,
			port: options.port || 22,
			username: options.username,
			readyTimeout: options.timeout ?? 10000,
			tryKeyboard: false,
			// Keep idle connections alive so long-running terminal tasks (and slow transfers) are not
			// dropped by NAT/firewall/server idle timeouts. ~15s pings, tolerate ~3min of unanswered
			// pings before treating the link as dead.
			keepaliveInterval: 15000,
			keepaliveCountMax: 12
		};

		if (isTurboFileSftpHome(options, '/home')) {
			this.nasHomes.set(config, { username: options.username, defaultPath: options.defaultPath });
		}
		if (options.password !== undefined) {
			config.password = options.password;
		}

		let privateKey: string | undefined;
		try {
			privateKey = options.privateKey ?? await this.readPrivateKey(options.privateKeyPath);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { ok: false, message };
		}

		if (privateKey) {
			config.privateKey = privateKey;
		}

		if (options.passphrase) {
			config.passphrase = options.passphrase;
		}

		return { ok: true, config };
	}

	private async readPrivateKey(privateKeyPath: string | undefined): Promise<string | undefined> {
		if (!privateKeyPath) {
			return undefined;
		}

		return fsp.readFile(privateKeyPath, 'utf8');
	}

	private async doTestConnection(config: ConnectConfig): Promise<ITurboFileSshConnectionResult> {
		try {
			const client = await this.connect(config);
			client.end();
			return { ok: true, message: 'SSH connection succeeded.' };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { ok: false, message };
		}
	}

	private async connect(config: ConnectConfig, progressId?: string, onClientCreated?: (client: ISSHClient) => void, shouldCancel?: () => boolean): Promise<ISSHClient> {
		this.throwIfTransferCanceled(progressId);
		const queuedCancellation = new AbortController();
		const unregisterQueuedCancel = this.registerTransferCancelHandler(progressId, async () => queuedCancellation.abort(new TurboFileTransferCanceledError()));
		let releaseHandshake: (() => void) | undefined;
		try {
			if (shouldCancel?.()) { throw new TurboFileTransferCanceledError(); }
			releaseHandshake = await this.sshHandshakeQueue.acquire(config.host ?? 'localhost', config.port ?? 22, queuedCancellation.signal);
			const nativeRequire = await this.getNativeRequire();
			this.throwIfTransferCanceled(progressId);
			if (queuedCancellation.signal.aborted || shouldCancel?.()) { throw new TurboFileTransferCanceledError(); }
			unregisterQueuedCancel();
			const ssh2Module = nativeRequire('ssh2') as { Client: new () => ISSHClient };
			const client = new ssh2Module.Client();
			this.sshConnectionConfigs.set(client, config);

			return await new Promise<ISSHClient>((resolve, reject) => {
				let settled = false;
				let unregisterCancel: () => void = () => undefined;

				const settle = (callback: () => void): void => {
					if (settled) {
						return;
					}
					settled = true;
					unregisterCancel();
					callback();
				};
				const cancel = async (): Promise<void> => {
					settle(() => reject(new TurboFileTransferCanceledError()));
					await abortSshClientAndWait(client);
				};

				client
					.on('ready', () => settle(() => resolve(client)))
					.on('error', error => settle(() => reject(error)))
					.on('close', () => {
						if (!settled) {
							settle(() => reject(new Error('SSH connection closed before authentication completed.')));
						}
					});
				unregisterCancel = this.registerTransferCancelHandler(progressId, cancel);
				onClientCreated?.(client);
				if (this.isTransferCanceled(progressId) || shouldCancel?.()) {
					void cancel();
					return;
				}

				try {
					client.connect(config);
				} catch (error) {
					settle(() => reject(error));
				}
			});
		} finally {
			unregisterQueuedCancel();
			releaseHandshake?.();
		}
	}

	private async getDirectorySftpSession(options: ITurboFileSshConnectionOptions, config: ConnectConfig): Promise<IRemoteDirectorySftpSession> {
		const key = this.getDirectorySftpSessionKey(options);
		while (true) {
			const existing = this.directorySftpSessions.get(key);
			if (existing) {
				let session: IRemoteDirectorySftpSession;
				try {
					session = await existing;
				} catch (error) {
					if (this.directorySftpSessions.get(key) !== existing) {
						continue;
					}
					throw error;
				}
				if (this.directorySftpSessions.get(key) !== existing || !this.directorySftpSessionGenerations.isCurrent(key, session.generation)) {
					continue;
				}
				if (!session.closed) {
					this.readyDirectorySftpSessions.set(key, session);
					this.touchDirectorySftpSession(key, session.generation);
					return session;
				}
				if (this.directorySftpSessionGenerations.clearIfCurrent(key, session.generation)) {
					this.directorySftpSessions.delete(key);
					this.clearDirectorySftpIdleTimer(key);
				}
				continue;
			}

			const generation = this.directorySftpSessionGenerations.next(key);
			let sessionPromise: Promise<IRemoteDirectorySftpSession>;
			sessionPromise = this.createDirectorySftpSession(key, generation, config).catch(error => {
				if (this.directorySftpSessions.get(key) === sessionPromise && this.directorySftpSessionGenerations.clearIfCurrent(key, generation)) {
					this.directorySftpSessions.delete(key);
					this.clearDirectorySftpIdleTimer(key);
				}
				throw error;
			});
			this.directorySftpSessions.set(key, sessionPromise);
			const session = await sessionPromise;
			if (session.closed || this.directorySftpSessions.get(key) !== sessionPromise || !this.directorySftpSessionGenerations.isCurrent(key, generation)) {
				continue;
			}
			this.readyDirectorySftpSessions.set(key, session);
			this.touchDirectorySftpSession(key, session.generation);
			return session;
		}
	}

	private async getReusableDirectorySftpSession(options: ITurboFileSshConnectionOptions): Promise<IRemoteDirectorySftpSession | undefined> {
		const key = this.getDirectorySftpSessionKey(options);
		while (true) {
			const existing = this.directorySftpSessions.get(key);
			if (!existing) {
				return undefined;
			}

			try {
				const session = await existing;
				if (this.directorySftpSessions.get(key) !== existing || !this.directorySftpSessionGenerations.isCurrent(key, session.generation)) {
					continue;
				}
				if (session.closed) {
					this.directorySftpSessionGenerations.clearIfCurrent(key, session.generation);
					this.directorySftpSessions.delete(key);
					this.clearDirectorySftpIdleTimer(key);
					return undefined;
				}

				// Keep the shared SSH client alive while the interactive terminal owns a shell channel.
				this.readyDirectorySftpSessions.set(key, session);
				this.clearDirectorySftpIdleTimer(key);
				return session;
			} catch {
				if (this.directorySftpSessions.get(key) !== existing) {
					continue;
				}
				return undefined;
			}
		}
	}

	private async ensureWarmDirectorySftpSession(options: ITurboFileSshConnectionOptions): Promise<IRemoteDirectorySftpSession> {
		const reusable = await this.getReusableDirectorySftpSession(options);
		if (reusable) {
			this.touchDirectorySftpSession(reusable.key, reusable.generation);
			return reusable;
		}
		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}
		return this.getDirectorySftpSession(options, configResult.config);
	}

	private async ensureWarmTaskSftpSession(options: ITurboFileSshConnectionOptions): Promise<IRemoteTaskSftpSession> {
		const key = this.getDirectorySftpSessionKey(options);
		const ready = this.getReadyTaskSftpSession(key);
		if (ready) {
			this.scheduleTaskSftpSessionIdle(ready);
			return ready;
		}
		const pending = this.taskSftpPrewarmPending.get(key);
		if (pending) {
			return pending;
		}

		let started!: Promise<IRemoteTaskSftpSession>;
		started = this.createTaskSftpSession(options).finally(() => {
			if (this.taskSftpPrewarmPending.get(key) === started) {
				this.taskSftpPrewarmPending.delete(key);
			}
		});
		this.taskSftpPrewarmPending.set(key, started);
		return started;
	}

	private async acquireTransferSession(endpoint: ITurboFileTransferEndpoint, progressId?: string): Promise<IRemoteDirectorySftpSessionLease> {
		if (!endpoint.connection) {
			throw new Error('SSH endpoint is missing connection options.');
		}
		this.throwIfTransferCanceled(progressId);
		const readyLease = this.acquireReadyTaskSftpSession(endpoint.connection, progressId);
		if (readyLease) {
			return readyLease;
		}
		const key = this.getDirectorySftpSessionKey(endpoint.connection);
		const pending = this.taskSftpPrewarmPending.get(key);
		if (pending) {
			const warmed = await this.waitForTransferSession(pending, progressId);
			const warmedLease = this.tryLeaseTaskSftpSession(warmed, progressId);
			if (warmedLease) {
				return warmedLease;
			}
		}
		const session = await this.waitForTransferSession(this.createTaskSftpSession(endpoint.connection, progressId), progressId);
		this.throwIfTransferCanceled(progressId);
		const lease = this.tryLeaseTaskSftpSession(session, progressId);
		if (!lease) {
			await this.closeTaskSftpSession(session);
			throw new Error('Prepared task SSH session was unavailable.');
		}
		return lease;
	}

	private acquireReadyTransferSession(endpoint: ITurboFileTransferEndpoint, progressId?: string): IRemoteDirectorySftpSessionLease | undefined {
		if (!endpoint.connection) {
			return undefined;
		}
		this.throwIfTransferCanceled(progressId);
		return this.acquireReadyTaskSftpSession(endpoint.connection, progressId);
	}

	private acquireReadyTaskSftpSession(options: ITurboFileSshConnectionOptions, progressId?: string): IRemoteDirectorySftpSessionLease | undefined {
		const session = this.getReadyTaskSftpSession(this.getDirectorySftpSessionKey(options));
		return session ? this.tryLeaseTaskSftpSession(session, progressId) : undefined;
	}

	private getReadyTaskSftpSession(key: string): IRemoteTaskSftpSession | undefined {
		const sessions = this.taskSftpSessions.get(key);
		if (!sessions) {
			return undefined;
		}
		for (const session of sessions) {
			if (!session.closed && !session.leased) {
				return session;
			}
		}
		return undefined;
	}

	private tryLeaseTaskSftpSession(session: IRemoteTaskSftpSession, progressId?: string): IRemoteDirectorySftpSessionLease | undefined {
		if (session.closed || session.leased) {
			return undefined;
		}
		session.leased = true;
		this.clearTaskSftpSessionIdle(session);
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => this.closeTaskSftpSession(session));
		let released = false;
		return {
			session,
			release: () => {
				if (released) {
					return;
				}
				released = true;
				unregisterCancel();
				session.leased = false;
				if (session.closed) {
					this.removeTaskSftpSession(session);
					return;
				}
				const sessions = this.taskSftpSessions.get(session.key);
				const retainedIdle = sessions ? [...sessions].filter(candidate => !candidate.closed && !candidate.leased).length : 0;
				if (retainedIdle > REMOTE_TASK_SFTP_RETAINED_IDLE_SESSIONS) {
					void this.closeTaskSftpSession(session);
					return;
				}
				this.scheduleTaskSftpSessionIdle(session);
			}
		};
	}

	private async waitForTransferSession<T>(promise: Promise<T>, progressId?: string): Promise<T> {
		if (!progressId) {
			return promise;
		}
		this.throwIfTransferCanceled(progressId);
		return new Promise<T>((resolve, reject) => {
			let settled = false;
			let unregisterCancel: () => void = () => undefined;
			const settle = (callback: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				unregisterCancel();
				callback();
			};
			unregisterCancel = this.registerTransferCancelHandler(progressId, () => settle(() => reject(new TurboFileTransferCanceledError())));
			if (this.isTransferCanceled(progressId)) {
				settle(() => reject(new TurboFileTransferCanceledError()));
				return;
			}
			promise.then(value => settle(() => resolve(value)), error => settle(() => reject(error)));
		});
	}

	private leaseDirectorySftpSession(session: IRemoteDirectorySftpSession): IRemoteDirectorySftpSessionLease {
		this.clearDirectorySftpIdleTimer(session.key);
		const currentLease = this.directorySftpSessionLeaseCounts.get(session.key);
		if (currentLease?.generation === session.generation) {
			currentLease.count++;
		} else {
			this.directorySftpSessionLeaseCounts.set(session.key, { generation: session.generation, count: 1 });
		}

		let released = false;
		return {
			session,
			release: () => {
				if (released) {
					return;
				}
				released = true;
				const lease = this.directorySftpSessionLeaseCounts.get(session.key);
				if (!lease || lease.generation !== session.generation) {
					return;
				}
				lease.count--;
				if (lease.count > 0) {
					return;
				}
				this.directorySftpSessionLeaseCounts.delete(session.key);
				if (!session.closed) {
					this.touchDirectorySftpSession(session.key, session.generation);
				}
			}
		};
	}

	private async acquireTransferSessionPair(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, progressId?: string): Promise<readonly [IRemoteDirectorySftpSessionLease, IRemoteDirectorySftpSessionLease]> {
		let sourceLease: IRemoteDirectorySftpSessionLease | undefined;
		let targetLease: IRemoteDirectorySftpSessionLease | undefined;
		let aborted = false;
		const acquire = async (endpoint: ITurboFileTransferEndpoint, assign: (lease: IRemoteDirectorySftpSessionLease) => void): Promise<IRemoteDirectorySftpSessionLease> => {
			const lease = await this.acquireTransferSession(endpoint, progressId);
			if (aborted) {
				lease.release();
				throw new Error('Paired SSH session acquisition was already aborted.');
			}
			assign(lease);
			return lease;
		};
		try {
			return await Promise.all([
				acquire(source, lease => sourceLease = lease),
				acquire(target, lease => targetLease = lease)
			]);
		} catch (error) {
			aborted = true;
			sourceLease?.release();
			targetLease?.release();
			throw error;
		}
	}

	private async abortDirectorySftpSessionAndWait(session: IRemoteDirectorySftpSession): Promise<void> {
		this.sftpOperationWatchdogs.get(session.sftp)?.fail(new TurboFileTransferCanceledError());
		try {
			session.sftp.end();
		} catch {
			// The subsystem may already be closing.
		}
		await abortSshClientAndWait(session.client);
	}

	private async createTaskSftpSession(options: ITurboFileSshConnectionOptions, progressId?: string): Promise<IRemoteTaskSftpSession> {
		this.throwIfTransferCanceled(progressId);
		const configResult = await this.createConnectConfig(options);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}
		const client = await this.connect(configResult.config, progressId);
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => abortSshClientAndWait(client));
		let sftp: ISFTPWrapper | undefined;
		try {
			this.throwIfTransferCanceled(progressId);
			sftp = await this.openSftp(client);
			this.throwIfTransferCanceled(progressId);
		} catch (error) {
			try {
				sftp?.end();
			} catch {
				// The task subsystem may already have closed with its SSH transport.
			}
			await abortSshClientAndWait(client);
			throw error;
		} finally {
			unregisterCancel();
		}

		const key = this.getDirectorySftpSessionKey(options);
		const session: IRemoteTaskSftpSession = {
			key,
			generation: this.taskSftpSessionSequence++,
			client,
			sftp,
			closed: false,
			leased: false
		};
		const markClosed = (): void => {
			if (!session.closed) {
				session.closed = true;
			}
			this.removeTaskSftpSession(session);
		};
		client.on('close', markClosed);
		client.on('error', markClosed);
		let sessions = this.taskSftpSessions.get(key);
		if (!sessions) {
			sessions = new Set();
			this.taskSftpSessions.set(key, sessions);
		}
		sessions.add(session);
		this.scheduleTaskSftpSessionIdle(session);
		return session;
	}

	private scheduleTaskSftpSessionIdle(session: IRemoteTaskSftpSession): void {
		this.clearTaskSftpSessionIdle(session);
		if (session.closed || session.leased || !this.taskSftpSessions.get(session.key)?.has(session)) {
			return;
		}
		session.idleTimer = setTimeout(() => void this.closeTaskSftpSession(session), REMOTE_TASK_SFTP_IDLE_MS);
	}

	private clearTaskSftpSessionIdle(session: IRemoteTaskSftpSession): void {
		if (session.idleTimer) {
			clearTimeout(session.idleTimer);
			session.idleTimer = undefined;
		}
	}

	private removeTaskSftpSession(session: IRemoteTaskSftpSession): void {
		this.clearTaskSftpSessionIdle(session);
		const sessions = this.taskSftpSessions.get(session.key);
		if (!sessions) {
			return;
		}
		sessions.delete(session);
		if (!sessions.size) {
			this.taskSftpSessions.delete(session.key);
		}
	}

	private async closeTaskSftpSession(session: IRemoteTaskSftpSession): Promise<void> {
		session.closed = true;
		this.removeTaskSftpSession(session);
		await this.abortDirectorySftpSessionAndWait(session);
	}

	private disposeTransferSession(session: IRemoteDirectorySftpSession): void {
		const taskSession = session as IRemoteTaskSftpSession;
		if (this.taskSftpSessions.get(session.key)?.has(taskSession) || typeof taskSession.leased === 'boolean') {
			void this.closeTaskSftpSession(taskSession);
			return;
		}
		this.disposeDirectorySftpSession(session.key, session.generation);
	}

	private async createDirectorySftpSession(key: string, generation: number, config: ConnectConfig): Promise<IRemoteDirectorySftpSession> {
		const client = await this.connect(config);
		let sftp: ISFTPWrapper | undefined;
		try {
			sftp = await this.openSftp(client);
		} catch (error) {
			client.end();
			throw error;
		}

		const session: IRemoteDirectorySftpSession = { key, generation, client, sftp, closed: false };
		const markClosed = (): void => {
			if (session.closed) {
				return;
			}
			session.closed = true;
			if (this.readyDirectorySftpSessions.get(key) === session) {
				this.readyDirectorySftpSessions.delete(key);
			}
			if (this.directorySftpSessionGenerations.clearIfCurrent(key, generation)) {
				this.directorySftpSessions.delete(key);
				this.clearDirectorySftpIdleTimer(key);
				this.directorySftpSessionLeaseCounts.delete(key);
			}
		};
		client.on('close', markClosed);
		client.on('error', markClosed);
		return session;
	}

	private touchDirectorySftpSession(key: string, generation: number): void {
		if (!this.directorySftpSessionGenerations.isCurrent(key, generation)) {
			return;
		}
		this.clearDirectorySftpIdleTimer(key);
		const timer = setTimeout(() => this.disposeDirectorySftpSession(key, generation), REMOTE_DIRECTORY_SFTP_IDLE_MS);
		this.directorySftpIdleTimers.set(key, timer);
	}

	private disposeDirectorySftpSession(key: string, generation: number): void {
		const lease = this.directorySftpSessionLeaseCounts.get(key);
		if (lease?.generation === generation && lease.count > 0) {
			this.clearDirectorySftpIdleTimer(key);
			return;
		}
		if (!this.directorySftpSessionGenerations.clearIfCurrent(key, generation)) {
			return;
		}
		const sessionPromise = this.directorySftpSessions.get(key);
		this.directorySftpSessions.delete(key);
		this.clearDirectorySftpIdleTimer(key);
		if (!sessionPromise) {
			return;
		}
		void sessionPromise.then(session => {
			if (session.closed) {
				return;
			}
			session.closed = true;
			if (this.readyDirectorySftpSessions.get(key) === session) {
				this.readyDirectorySftpSessions.delete(key);
			}
			try {
				session.sftp.end();
			} catch {
				// Ignore cleanup errors from already closed SFTP sessions.
			}
			try {
				session.client.end();
			} catch {
				// Ignore cleanup errors from already closed SSH clients.
			}
		}, () => undefined);
	}

	private clearDirectorySftpIdleTimer(key: string): void {
		const timer = this.directorySftpIdleTimers.get(key);
		if (timer) {
			clearTimeout(timer);
			this.directorySftpIdleTimers.delete(key);
		}
	}

	private getDirectorySftpSessionKey(options: ITurboFileSshConnectionOptions): string {
		return JSON.stringify({
			host: options.host,
			port: options.port || 22,
			username: options.username,
			defaultPath: options.defaultPath,
			password: options.password ?? '',
			privateKeyPath: options.privateKeyPath ?? '',
			privateKey: options.privateKey ?? '',
			passphrase: options.passphrase ?? ''
		});
	}

	private getRemoteDirectoryListingCacheKey(options: ITurboFileSshConnectionOptions, path: string): string {
		return `${this.getDirectorySftpSessionKey(options)}:${path.replace(/\\/g, '/')}`;
	}

	private hasFreshRemoteDirectoryListing(endpoint: ITurboFileTransferEndpoint, path: string): boolean {
		return endpoint.kind === 'ssh'
			&& !!endpoint.connection
			&& !!this.getRemoteDirectoryListingCache(this.getRemoteDirectoryListingCacheKey(endpoint.connection, path));
	}

	private hasKnownRemoteDirectory(endpoint: ITurboFileTransferEndpoint, path: string): boolean {
		return endpoint.kind === 'ssh'
			&& !!endpoint.connection
			&& this.knownRemoteDirectories.has(this.getRemoteDirectoryListingCacheKey(endpoint.connection, path));
	}

	private rememberRemoteDirectory(options: ITurboFileSshConnectionOptions, path: string): void {
		const cacheKey = this.getRemoteDirectoryListingCacheKey(options, path);
		// Keep the existence hint independent from the short-lived contents cache. It is only an
		// optimistic transfer hint: a failed target open always revalidates/creates the directory.
		this.knownRemoteDirectories.delete(cacheKey);
		this.knownRemoteDirectories.set(cacheKey, true);
		if (this.knownRemoteDirectories.size <= REMOTE_DIRECTORY_LISTING_CACHE_MAX_ENTRIES) {
			return;
		}
		const oldest = this.knownRemoteDirectories.keys().next().value;
		if (typeof oldest === 'string') {
			this.knownRemoteDirectories.delete(oldest);
		}
	}

	private getRemoteDirectoryListingCache(cacheKey: string): ITurboFileDirectoryListing | undefined {
		const cached = this.remoteDirectoryListingCache.get(cacheKey);
		if (!cached) {
			return undefined;
		}
		if (Date.now() >= cached.expiresAt) {
			this.remoteDirectoryListingCache.delete(cacheKey);
			return undefined;
		}
		return cached.listing;
	}

	private setRemoteDirectoryListingCache(cacheKey: string, listing: ITurboFileDirectoryListing): void {
		this.remoteDirectoryListingCache.set(cacheKey, {
			expiresAt: Date.now() + REMOTE_DIRECTORY_LISTING_CACHE_TTL_MS,
			listing
		});
		if (this.remoteDirectoryListingCache.size <= REMOTE_DIRECTORY_LISTING_CACHE_MAX_ENTRIES) {
			return;
		}
		const overflow = this.remoteDirectoryListingCache.size - REMOTE_DIRECTORY_LISTING_CACHE_MAX_ENTRIES;
		for (const key of [...this.remoteDirectoryListingCache.keys()].slice(0, overflow)) {
			this.remoteDirectoryListingCache.delete(key);
		}
	}

	private clearRemoteDirectoryListingCache(endpoint: ITurboFileTransferEndpoint, extraPath?: string): void {
		if (endpoint.kind !== 'ssh' || !endpoint.connection) {
			return;
		}
		const paths = new Set<string>();
		const path = extraPath ?? endpoint.path;
		paths.add(path);
		paths.add(getRemoteParentPath(path));
		for (const candidate of paths) {
			const cacheKey = this.getRemoteDirectoryListingCacheKey(endpoint.connection, candidate);
			this.remoteDirectoryListingGenerations.next(cacheKey);
			this.remoteDirectoryListingCache.delete(cacheKey);
		}
	}

	private async initializeSftpHome(client: ISSHClient, sftp: ISFTPWrapper, device: Pick<ITurboFileSshConnectionOptions, 'username' | 'defaultPath'>): Promise<ISFTPWrapper> {
		// One bounded capability check per connection, never per file or progress tick.
		let mapper = this.sftpHomeMappers.get(client);
		if (!mapper) {
			mapper = withTurboFileTimeout(this.execRemoteBytes(client, 'cd "$HOME" && pwd -P', { timeoutMs: 2500 }).then(home =>
				resolveTurboFileSftpHomeMapper(device, home.toString('utf8').trim(), async path => {
					try {
						return (await this.remoteStat(sftp, path)).isDirectory() ? 'directory' : 'unknown';
					} catch (error) {
						return isRemotePathMissingError(error) ? 'missing' : 'unknown';
					}
				})
			), 4000, 'SFTP home check timed out.').catch(() => undefined);
			this.sftpHomeMappers.set(client, mapper);
		}
		sftp.mapHomePath = await mapper;
		return sftp;
	}

	private openSftp(client: ISSHClient, timeoutMs = REMOTE_DIRECTORY_SFTP_OPEN_TIMEOUT_MS): Promise<ISFTPWrapper> {
		return new Promise((resolve, reject) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (callback: () => void): boolean => {
				if (settled) {
					return false;
				}
				settled = true;
				if (timer) {
					clearTimeout(timer);
				}
				client.off('close', onClose);
				client.off('error', onError);
				callback();
				return true;
			};
			const onClose = (): void => { finish(() => reject(new Error(localize('turbofile.sftpOpenConnectionClosed', 'SSH connection closed while opening the SFTP subsystem.')))); };
			const onError = (error: Error): void => { finish(() => reject(error)); };
			client.on('close', onClose);
			client.on('error', onError);
			timer = setTimeout(() => finish(() => reject(new Error('SFTP subsystem timed out while opening.'))), timeoutMs);
			try {
				client.sftp((error, sftp) => {
					if (settled) {
						try {
							sftp?.end();
						} catch {
							// A late subsystem belongs to the timed-out request and must not leak.
						}
						return;
					}
					finish(() => {
						if (error) {
							reject(error);
							return;
						}
						this.getSftpOperationWatchdog(sftp, client);
						const config = this.sshConnectionConfigs.get(client);
						if (config) { this.sftpConnectionConfigs.set(sftp, config); }
						const device = config && this.nasHomes.get(config);
						resolve(device ? this.initializeSftpHome(client, sftp, device) : sftp);
					});
				});
			} catch (error) {
				finish(() => reject(error));
			}
		});
	}

	private getSftpOperationWatchdog(sftp: ISFTPWrapper, client?: ISSHClient): TurboFileOperationWatchdog {
		let watchdog = this.sftpOperationWatchdogs.get(sftp);
		if (!watchdog) {
			watchdog = new TurboFileOperationWatchdog(() => {
				try {
					sftp.end();
				} finally {
					if (client) {
						void abortSshClientAndWait(client);
					}
				}
			});
			this.sftpOperationWatchdogs.set(sftp, watchdog);
			const monitor = watchdog;
			sftp.on('close', () => monitor.fail(new Error(localize('turbofile.sftpConnectionClosed', 'SFTP connection closed while waiting for a response.'))));
			sftp.on('error', error => monitor.fail(error));
			client?.on('close', () => monitor.fail(new Error(localize('turbofile.sshSftpConnectionClosed', 'SSH connection closed while waiting for an SFTP response.'))));
			client?.on('error', error => monitor.fail(error));
		}
		return watchdog;
	}

	private forwardIn(client: ISSHClient, bindAddr: string, bindPort: number, progressId?: string): Promise<number> {
		this.throwIfTransferCanceled(progressId);
		return new Promise((resolve, reject) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let unregisterCancel: () => void = () => undefined;
			const finish = (callback: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				unregisterCancel();
				clearTimeout(timer);
				client.off('close', onClose);
				client.off('error', onError);
				callback();
			};
			const onClose = (): void => finish(() => reject(new Error(localize('turbofile.forwardConnectionClosed', 'SSH connection closed while opening a forwarding channel.'))));
			const onError = (error: Error): void => finish(() => reject(error));
			client.on('close', onClose);
			client.on('error', onError);
			unregisterCancel = this.registerTransferCancelHandler(progressId, () => finish(() => reject(new TurboFileTransferCanceledError())));
			timer = setTimeout(() => finish(() => reject(new Error(localize('turbofile.forwardOpenTimeout', 'SSH forwarding channel timed out while opening.')))), REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS);
			try {
				client.forwardIn(bindAddr, bindPort, (error, port) => {
					if (settled) {
						if (!error) {
							try { client.unforwardIn(bindAddr, port, () => undefined); } catch { /* Release a late forwarding grant. */ }
						}
						return;
					}
					finish(() => error ? reject(error) : resolve(port));
				});
			} catch (error) {
				finish(() => reject(error));
			}
		});
	}

	private unforwardIn(client: ISSHClient, bindAddr: string, bindPort: number): Promise<void> {
		return new Promise((resolve, reject) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (callback: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				client.off('close', onClose);
				client.off('error', onError);
				callback();
			};
			const onClose = (): void => finish(resolve);
			const onError = (error: Error): void => finish(() => reject(error));
			client.on('close', onClose);
			client.on('error', onError);
			timer = setTimeout(() => finish(() => reject(new Error(localize('turbofile.forwardCleanupTimeout', 'SSH forwarding cleanup timed out.')))), 2000);
			try {
				client.unforwardIn(bindAddr, bindPort, error => finish(() => error ? reject(error) : resolve()));
			} catch (error) {
				finish(() => reject(error));
			}
		});
	}

	private openRemoteFile(sftp: ISFTPWrapper, remotePath: string, flags: string, mode?: number): Promise<Buffer> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			const callback = (error: Error | undefined, handle: Buffer): void => {
				if (error) {
					reject(error);
					return;
				}
				resolve(handle);
			};
			if (mode === undefined) { sftp.open(remotePath, flags, callback); }
			else { sftp.open(remotePath, flags, { mode }, callback); }
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpOpenTimeout', 'SFTP timed out while opening remote file.'));
	}

	private readRemoteFileChunk(sftp: ISFTPWrapper, handle: Buffer, buffer: Buffer, length: number, position: number): Promise<number> {
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.read(handle, buffer, 0, length, position, (error, bytesRead) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(bytesRead);
			});
		}), REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS, localize('turbofile.sftpReadTimeout', 'SFTP timed out while reading remote file data.'));
	}

	private writeRemoteFileChunk(sftp: ISFTPWrapper, handle: Buffer, buffer: Buffer, length: number, position: number): Promise<void> {
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.write(handle, buffer, 0, length, position, error => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		}), REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS, localize('turbofile.sftpWriteTimeout', 'SFTP timed out while writing remote file data.'));
	}

	private closeRemoteFile(sftp: ISFTPWrapper, handle: Buffer): Promise<void> {
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.close(handle, error => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpCloseTimeout', 'SFTP timed out while closing remote file.'));
	}

	private async readRemoteFileChunkExact(sftp: ISFTPWrapper, handle: Buffer, buffer: Buffer, length: number, position: number, sourcePath: string): Promise<void> {
		let bytesReadTotal = 0;
		while (bytesReadTotal < length) {
			const bytesRead = await this.readRemoteFileChunk(sftp, handle, buffer.subarray(bytesReadTotal), length - bytesReadTotal, position + bytesReadTotal);
			if (bytesRead <= 0) {
				throw new Error(`Unexpected EOF while relaying ${sourcePath} at ${position + bytesReadTotal}.`);
			}
			bytesReadTotal += bytesRead;
		}
	}

	private async relayRemoteFileInParallel(
		sourceSftp: ISFTPWrapper,
		targetSftp: ISFTPWrapper,
		sourcePath: string,
		targetPath: string,
		bytes: number,
		onDelta?: (delta: number) => void,
		progressId?: string,
		prepareTargetAfterOpenFailure?: () => Promise<void>,
		onRead?: (bytes: number) => void
	): Promise<void> {
		// Open the source first, then exclusively create a sibling temporary. The final path
		// remains untouched until every WRITE and both CLOSE requests have succeeded.
		const receipt = this.sftpMoveReceipts.get(progressId ?? '');
		const sourceStat = receipt?.sourceKind === 'ssh' ? await this.remoteStat(sourceSftp, sourcePath) : undefined;
		const sourceHandle = await this.openRemoteFile(sourceSftp, sourcePath, 'r');
		const temporaryPath = joinRemotePath(getRemoteParentPath(targetPath), `.turbofile-${randomUUID()}.part`);
		let targetHandle: Buffer | undefined;
		let operationError: unknown;
		const openTarget = async (): Promise<Buffer> => {
			const previous = await this.getRemoteFileForReplacement(targetSftp, targetPath);
			const temporaryMode = previous?.mode === undefined ? 0o666 : previous.mode & 0o666;
			try {
				return await this.openRemoteFile(targetSftp, temporaryPath, 'wx', temporaryMode);
			} catch (error) {
				if (!prepareTargetAfterOpenFailure) {
					throw error;
				}
				// A remembered pane directory may have been removed since it was listed. Repair it only
				// after the optimistic open fails, then retry exactly once so a stale hint is never hidden.
				await prepareTargetAfterOpenFailure();
				return this.openRemoteFile(targetSftp, temporaryPath, 'wx', temporaryMode);
			}
		};
		try {
			if (bytes <= 0) {
				targetHandle = await openTarget();
			} else {
				const firstLength = Math.min(SFTP_RELAY_CHUNK_SIZE, bytes);
				const firstBuffer = Buffer.allocUnsafe(firstLength);
				// After source open has confirmed readability, overlap the target OPEN round trip with the
				// first READ round trip. The old destination is never opened for writing.
				const [targetOpenResult, firstReadResult] = await Promise.allSettled([
					openTarget().then(handle => { targetHandle = handle; }),
					this.readRemoteFileChunkExact(sourceSftp, sourceHandle, firstBuffer, firstLength, 0, sourcePath)
				]);
				if (targetOpenResult.status === 'rejected') {
					throw targetOpenResult.reason;
				}
				if (firstReadResult.status === 'rejected') {
					throw firstReadResult.reason;
				}

				onRead?.(firstLength);
				await relayTurboFileChunks(bytes, firstBuffer, turboFileSftpWindow(SFTP_RELAY_CONCURRENCY),
					async (buffer, length, position) => {
						this.throwIfTransferCanceled(progressId);
						await this.readRemoteFileChunkExact(sourceSftp, sourceHandle, buffer, length, position, sourcePath);
						onRead?.(length);
					},
					async (buffer, length, position) => {
						this.throwIfTransferCanceled(progressId);
						await this.writeRemoteFileChunk(targetSftp, targetHandle!, buffer, length, position);
						onDelta?.(length);
					});
			}
		} catch (error) {
			operationError = error;
		} finally {
			const closeErrors = await Promise.all([
				targetHandle ? this.closeRemoteFile(targetSftp, targetHandle).then(() => undefined, error => error) : Promise.resolve(undefined),
				this.closeRemoteFile(sourceSftp, sourceHandle).then(() => undefined, error => error)
			]);
			if (!operationError) {
				const closeError = closeErrors.find(error => error !== undefined);
				if (closeError) {
					operationError = closeError;
				}
			}
		}
		try {
			if (operationError) {
				throw operationError;
			}
			this.throwIfTransferCanceled(progressId);
			if (sourceStat) {
				const current = await this.remoteStat(sourceSftp, sourcePath);
				if (current.size !== sourceStat.size || current.mtime !== sourceStat.mtime) {
					throw new Error(localize('turbofile.sftpSourceChanged', 'SFTP source changed during transfer: {0}', sourcePath));
				}
			}
			await this.replaceRemoteFile(targetSftp, temporaryPath, targetPath, progressId);
			if (sourceStat && receipt) {
				receipt.files.push({ path: sourcePath, size: sourceStat.size, mtime: sourceStat.mtime });
			}
		} finally {
			if (targetHandle) {
				await this.cleanupRemoteOwnedTemporary(targetSftp, temporaryPath);
			}
		}
	}

	private openShell(client: ISSHClient, cols: number, rows: number): Promise<ISSHShellStream> {
		return new Promise((resolve, reject) => {
			client.shell({
				term: 'xterm-256color',
				cols: Math.max(1, cols || 80),
				rows: Math.max(1, rows || 24),
				width: 0,
				height: 0,
				modes: {
					ECHO: 0
				}
			}, (error, stream) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(stream);
			});
		});
	}

	private cleanupSshTerminalSession(sessionId: string, exitCode: number | undefined): void {
		const session = this.terminalSessions.get(sessionId);
		if (!session || session.closed) {
			return;
		}

		session.closed = true;
		this.terminalSessions.delete(sessionId);
		try {
			session.stream.end();
		} catch {
			// Ignore cleanup errors from already closed SSH channels.
		}
		try {
			session.client.end();
		} catch {
			// Ignore cleanup errors from already closed SSH clients.
		}
		session.exitEmitter.fire(exitCode);
		session.dataEmitter.dispose();
		session.exitEmitter.dispose();
	}

	private async withSftp<T>(endpoint: ITurboFileTransferEndpoint, task: (sftp: ISFTPWrapper) => Promise<T>, progressId?: string): Promise<T> {
		if (!endpoint.connection) {
			throw new Error('SSH endpoint is missing connection options.');
		}
		this.throwIfTransferCanceled(progressId);
		const lease = await this.acquireTransferSession(endpoint, progressId);
		const abort = (): Promise<void> => this.abortDirectorySftpSessionAndWait(lease.session);
		const unregisterCancel = this.registerTransferCancelHandler(progressId, abort);
		let succeeded = false;
		try {
			this.throwIfTransferCanceled(progressId);
			const result = await task(lease.session.sftp);
			succeeded = true;
			return result;
		} finally {
			unregisterCancel();
			lease.release();
			if (!succeeded) {
				this.disposeTransferSession(lease.session);
			}
		}
	}

	private async withDirectorySftp<T>(endpoint: ITurboFileTransferEndpoint, task: (sftp: ISFTPWrapper) => Promise<T>, progressId?: string): Promise<T> {
		if (!endpoint.connection) {
			throw new Error('SSH endpoint is missing connection options.');
		}

		const lease = progressId
			? await this.acquireTransferSession(endpoint, progressId)
			: await (async (): Promise<IRemoteDirectorySftpSessionLease> => {
				const configResult = await this.createConnectConfig(endpoint.connection!);
				if (!configResult.ok) {
					throw new Error(configResult.message);
				}
				return this.leaseDirectorySftpSession(await this.getDirectorySftpSession(endpoint.connection!, configResult.config));
			})();
		const session = lease.session;
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => this.abortDirectorySftpSessionAndWait(session));
		let succeeded = false;
		try {
			this.throwIfTransferCanceled(progressId);
			const result = await task(session.sftp);
			succeeded = true;
			return result;
		} finally {
			unregisterCancel();
			lease.release();
			if (!succeeded) {
				this.disposeTransferSession(session);
			}
		}
	}

	private async withDirectorySshClient<T>(endpoint: ITurboFileTransferEndpoint, task: (client: ISSHClient) => Promise<T>, progressId?: string): Promise<T> {
		if (!endpoint.connection) {
			throw new Error('SSH endpoint is missing connection options.');
		}

		const lease = progressId
			? await this.acquireTransferSession(endpoint, progressId)
			: await (async (): Promise<IRemoteDirectorySftpSessionLease> => {
				const configResult = await this.createConnectConfig(endpoint.connection!);
				if (!configResult.ok) {
					throw new Error(configResult.message);
				}
				return this.leaseDirectorySftpSession(await this.getDirectorySftpSession(endpoint.connection!, configResult.config));
			})();
		const session = lease.session;
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => this.abortDirectorySftpSessionAndWait(session));
		let succeeded = false;
		try {
			this.throwIfTransferCanceled(progressId);
			const result = await task(session.client);
			succeeded = true;
			return result;
		} finally {
			unregisterCancel();
			lease.release();
			if (!succeeded) {
				this.disposeTransferSession(session);
			}
		}
	}

	private async withOwnedRemoteProcess<T>(client: ISSHClient, progressId: string | undefined, task: (control: TurboFileRemoteProcessControl, beforeAbort: () => Promise<void>) => Promise<T>): Promise<T> {
		const control = new TurboFileRemoteProcessControl(randomUUID());
		const stop = () => control.cancel(command => this.execRemote(client, command, { timeoutMs: 3500 }));
		let guards = sshOwnedProcessAbortGuards.get(client);
		if (!guards) {
			guards = new Set();
			sshOwnedProcessAbortGuards.set(client, guards);
		}
		guards.add(stop);
		// The lease, exec and connection cancellation handlers all share the client barrier.
		// This handler additionally propagates an unconfirmed stop instead of claiming success.
		const unregisterCancel = this.registerTransferCancelHandler(progressId, async () => {
			await abortSshClientAndWait(client);
			await control.cancellation;
		});
		try {
			const result = await task(control, stop);
			control.complete();
			return result;
		} finally {
			try {
				await stop();
			} finally {
				unregisterCancel();
				guards.delete(stop);
				if (!guards.size) {
					sshOwnedProcessAbortGuards.delete(client);
				}
			}
		}
	}

	private async withSshClient<T>(endpoint: ITurboFileTransferEndpoint, task: (client: ISSHClient) => Promise<T>, progressId?: string): Promise<T> {
		if (!endpoint.connection) {
			throw new Error('SSH endpoint is missing connection options.');
		}

		const configResult = await this.createConnectConfig(endpoint.connection);
		if (!configResult.ok) {
			throw new Error(configResult.message);
		}

		const client = await this.connect(configResult.config, progressId);
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => abortSshClientAndWait(client));
		try {
			this.throwIfTransferCanceled(progressId);
			return await task(client);
		} finally {
			unregisterCancel();
			if (this.isTransferCanceled(progressId)) {
				await abortSshClientAndWait(client);
			} else {
				client.end();
			}
		}
	}

	private async copyLocalPath(sourcePath: string, targetPath: string, onDelta?: (delta: number) => void, progressId?: string): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		const stat = await fsp.stat(sourcePath);
		if (stat.isDirectory()) {
			if (platform() === 'win32' || looksLikeWindowsPath(sourcePath) || looksLikeWindowsPath(targetPath)) {
				await this.copyLocalDirectoryNativeWithProgress(sourcePath, targetPath, onDelta, progressId);
				return;
			}
			await ensureLocalDirectory(targetPath);
			const children = await fsp.readdir(sourcePath, { withFileTypes: true });
			await mapLimit(children, LOCAL_COPY_DIRECTORY_CONCURRENCY, async child => {
				this.throwIfTransferCanceled(progressId);
				await this.copyLocalPath(join(sourcePath, child.name), join(targetPath, child.name), onDelta, progressId);
			});
			return;
		}

		await ensureLocalParentDirectory(targetPath);
		await this.copyLocalFileWithProgress(sourcePath, targetPath, stat.size, onDelta, progressId);
	}

	private async copyLocalDirectoryNativeWithProgress(sourcePath: string, targetPath: string, onDelta?: (delta: number) => void, progressId?: string): Promise<void> {
		const created = targetPath && !isLocalFilesystemRoot(targetPath) && await fsp.mkdir(targetPath, { recursive: true });
		// A newly created directory is empty. A merge still needs its pre-copy baseline.
		let previousBytes = created ? 0 : await getLocalPathSize(targetPath).catch(() => 0);
		const constrained = availableParallelism() <= 4 || freemem() < 4 * 1024 ** 3;
		let pollDelay = 500;
		let completed = false;
		let wakeProgressPoll: (() => void) | undefined;
		const copy = this.runCancelableLocalCommand('robocopy.exe', [
			sourcePath,
			targetPath,
			'/E',
			`/MT:${localTransferWorkerLimit(32)}`,
			'/R:0',
			'/W:0',
			'/NFL',
			'/NDL',
			'/NJH',
			'/NJS',
			'/NP',
			'/NC',
			'/NS'
		], { successExitCodes: [0, 1, 2, 3, 4, 5, 6, 7] }, progressId).then(() => undefined, error => error instanceof Error ? error : new Error(String(error))).finally(() => {
			completed = true;
			wakeProgressPoll?.();
		});
		try {
			while (!completed) {
				// Completion wakes immediately; observation must not add a half-second tail.
				// Keep one waiter only, even for multi-hour copies (no accumulating Promise.race handlers).
				await new Promise<void>(resolve => {
					const timer = setTimeout(() => { wakeProgressPoll = undefined; resolve(); }, pollDelay);
					wakeProgressPoll = () => { clearTimeout(timer); wakeProgressPoll = undefined; resolve(); };
				});
				if (completed) {
					break;
				}
				this.throwIfTransferCanceled(progressId);
				const probeStart = Date.now();
				const currentBytes = await getLocalPathSize(targetPath).catch(() => previousBytes);
				pollDelay = turboFileDirectoryPollDelay(Date.now() - probeStart, constrained ? 1500 : 1000, constrained);
				if (currentBytes > previousBytes) {
					onDelta?.(currentBytes - previousBytes);
					previousBytes = currentBytes;
				}
			}
		} finally {
			const error = await copy;
			if (error) {
				throw error;
			}
		}

		const finalBytes = await getLocalPathSize(targetPath).catch(() => previousBytes);
		if (finalBytes > previousBytes) {
			onDelta?.(finalBytes - previousBytes);
		}
		this.throwIfTransferCanceled(progressId);
	}

	private async moveLocalPathNative(sourcePath: string, targetPath: string, progressId?: string, onDelta?: (delta: number) => void): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		if (platform() === 'win32' || looksLikeWindowsPath(sourcePath) || looksLikeWindowsPath(targetPath)) {
			await ensureLocalParentDirectory(targetPath);
			try {
				await fsp.rename(sourcePath, targetPath);
			} catch (error) {
				if (!isCrossDeviceMoveError(error)) {
					throw error;
				}
				const snapshots = await captureTurboFileLocalMoveSnapshots([sourcePath], () => this.throwIfTransferCanceled(progressId));
				await this.copyLocalPath(sourcePath, targetPath, onDelta, progressId);
				try {
					this.throwIfTransferCanceled(progressId);
					await this.deleteSftpMoveSources({ kind: 'local', path: sourcePath }, snapshots.get(sourcePath)!, progressId);
				} catch (deleteError) {
					// Source cleanup may already have removed some children. The completed copy is
					// now the only complete version, so rolling it back would lose those files.
					throw new Error(localize('turbofile.moveSourceCleanupFailed', 'The copy was completed and kept at {0}, but the source could not be fully removed: {1}', targetPath, formatTransferError(deleteError)));
				}
			}
			return;
		}
		await ensureLocalParentDirectory(targetPath);
		await this.runCancelableLocalCommand('mv', ['-f', sourcePath, targetPath], {}, progressId);
	}

	private async rollbackLocalMoves(completedMoves: readonly { readonly sourcePath: string; readonly targetPath: string }[]): Promise<void> {
		const failures: string[] = [];
		for (const move of [...completedMoves].reverse()) {
			try {
				await this.moveLocalPathNative(move.targetPath, move.sourcePath);
			} catch (error) {
				failures.push(`${move.targetPath}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		if (failures.length) {
			throw new Error(`Local move failed and rollback was incomplete: ${failures[0]}`);
		}
	}

	private async moveRemotePathNative(endpoint: ITurboFileTransferEndpoint, targetPath: string, progressId?: string, onDelta?: (delta: number) => void): Promise<void> {
		const windowsPath = looksLikeWindowsPath(endpoint.path) || looksLikeWindowsPath(targetPath);
		const progress = !windowsPath && progressId && onDelta ? new TurboFileMoveProgressParser(onDelta) : undefined;
		const command = windowsPath
			? buildWindowsMoveCommand(endpoint.path, targetPath)
			: `${progress ? `${buildPosixMoveProgressFunction(true)}; ` : ''}mkdir -p ${quotePosixShellArg(getRemoteParentPath(targetPath))} && ${progress ? 'tf_run_move ' : ''}mv -f ${quotePosixShellArg(endpoint.path)} ${quotePosixShellArg(targetPath)}`;
		try {
			await this.withSshClient(endpoint, client => {
				const run = (control?: TurboFileRemoteProcessControl, beforeAbort?: () => Promise<void>) => this.execRemote(client, control?.wrap(command) ?? command, {
					progressId: control ? undefined : progressId,
					onStderr: chunk => { control?.accept(chunk); progress?.accept(chunk); },
					onExit: () => control?.complete(), beforeAbort,
					filterStderr: output => control?.filterStderr(output) ?? output
				});
				return progress ? this.withOwnedRemoteProcess(client, progressId, run) : run();
			}, progressId);
		} finally {
			progress?.dispose();
		}
	}

	private async moveRemotePathWithFallback(endpoint: ITurboFileTransferEndpoint, targetPath: string, progressId?: string, onDelta?: (delta: number) => void): Promise<void> {
		await this.runRemoteMutationWithSftpFallback(
			endpoint,
			'move',
			progressId,
			() => this.moveRemotePathNative(endpoint, targetPath, progressId, onDelta),
			undefined,
			() => this.withDirectorySftp(endpoint, sftp => this.moveRemotePathWithSftp(sftp, endpoint.path, targetPath, progressId), progressId)
		);
	}

	private async moveRemotePathWithSftp(sftp: ISFTPWrapper, sourcePath: string, targetPath: string, progressId?: string): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		await this.ensureRemoteDirectory(sftp, getRemoteParentPath(targetPath));
		try {
			await this.renameRemote(sftp, sourcePath, targetPath);
		} catch (error) {
			const [sourceExists, targetExists] = await Promise.all([
				this.remotePathExists(sftp, sourcePath),
				this.remotePathExists(sftp, targetPath)
			]);
			if (!sourceExists && targetExists) {
				return;
			}
			throw error;
		}
	}

	private async readRemoteFileWithSftp(sftp: ISFTPWrapper, remotePath: string, size: number): Promise<Buffer> {
		const content = Buffer.alloc(Math.max(0, size));
		const handle = await this.openRemoteFile(sftp, remotePath, 'r');
		let readError: Error | undefined;
		try {
			if (content.length) {
				await this.readRemoteFileChunkExact(sftp, handle, content, content.length, 0, remotePath);
			}
		} catch (error) {
			readError = error instanceof Error ? error : new Error(String(error));
		} finally {
			try {
				await this.closeRemoteFile(sftp, handle);
			} catch (error) {
				readError ??= error instanceof Error ? error : new Error(String(error));
			}
		}
		if (readError) {
			throw readError;
		}
		return content;
	}

	private async copyRemotePathWithSftp(sftp: ISFTPWrapper, sourcePath: string, targetPath: string, onDelta?: (delta: number) => void, progressId?: string): Promise<number> {
		this.throwIfTransferCanceled(progressId);
		const stats = await this.remoteStat(sftp, sourcePath);
		if (stats.isDirectory()) {
			await this.ensureRemoteDirectory(sftp, targetPath);
			let copiedBytes = 0;
			const entries = await this.readRemoteDirectory(sftp, sourcePath);
			for (const entry of entries) {
				if (entry.filename === '.' || entry.filename === '..') {
					continue;
				}
				copiedBytes += await this.copyRemotePathWithSftp(
					sftp,
					joinRemotePath(sourcePath, entry.filename),
					joinRemotePath(targetPath, entry.filename),
					onDelta,
					progressId
				);
			}
			return copiedBytes;
		}

		await this.ensureRemoteDirectory(sftp, getRemoteParentPath(targetPath));
		await this.relayRemoteFileInParallel(sftp, sftp, sourcePath, targetPath, Math.max(0, stats.size), onDelta, progressId);
		return Math.max(0, stats.size);
	}

	private async runRemoteMutationWithSftpFallback<T>(endpoint: ITurboFileTransferEndpoint, capability: RemoteMutationShellCapability, progressId: string | undefined, nativeOperation: () => Promise<T>, portableOperation: (() => Promise<T>) | undefined, sftpFallback: () => Promise<T>): Promise<T> {
		const deviceKey = getFileOperationDeviceKey(endpoint);
		const capabilities = this.remoteMutationShellCapabilities.get(deviceKey);
		let nativeError: Error | undefined;
		if (capabilities?.get(capability) !== false) {
			try {
				const result = await nativeOperation();
				this.rememberRemoteMutationShellCapability(deviceKey, capability, true);
				return result;
			} catch (error) {
				if (error instanceof TurboFileRemoteCancellationError || error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId) || classifyTurboFileTransferFailure(error).category === 'conflict') {
					throw error;
				}
				nativeError = error instanceof Error ? error : new Error(String(error));
			}
		}

		let portableError: Error | undefined;
		const portableCapabilities = this.remotePortableMutationShellCapabilities.get(deviceKey);
		if (portableOperation && portableCapabilities?.get(capability) !== false) {
			try {
				const result = await portableOperation();
				this.rememberRemoteMutationShellCapability(deviceKey, capability, true, true);
				if (nativeError && isRemoteMutationShellCompatibilityError(nativeError)) {
					this.rememberRemoteMutationShellCapability(deviceKey, capability, false);
				}
				return result;
			} catch (error) {
				if (error instanceof TurboFileRemoteCancellationError || error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId) || classifyTurboFileTransferFailure(error).category === 'conflict') {
					throw error;
				}
				portableError = error instanceof Error ? error : new Error(String(error));
				if (isRemoteMutationShellCompatibilityError(portableError)) {
					this.rememberRemoteMutationShellCapability(deviceKey, capability, false, true);
				}
			}
		}

		try {
			const result = await sftpFallback();
			if (nativeError && isRemoteMutationShellCompatibilityError(nativeError)) {
				this.rememberRemoteMutationShellCapability(deviceKey, capability, false);
			}
			return result;
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
				throw error;
			}
			if (!nativeError) {
				throw error;
			}
			const fallbackMessage = error instanceof Error ? error.message : String(error);
			const portableMessage = portableError ? ` Portable command failed: ${portableError.message}.` : '';
			throw new Error(`Remote command failed: ${nativeError.message}.${portableMessage} SFTP fallback failed: ${fallbackMessage}`);
		}
	}

	private rememberRemoteMutationShellCapability(deviceKey: string, capability: RemoteMutationShellCapability, supported: boolean, portable = false): void {
		const cache = portable ? this.remotePortableMutationShellCapabilities : this.remoteMutationShellCapabilities;
		let capabilities = cache.get(deviceKey);
		if (!capabilities) {
			capabilities = new Map();
			cache.set(deviceKey, capabilities);
		}
		capabilities.set(capability, supported);
	}

	private async execRemoteCopyWithProgress(request: ITurboFileTransferRequest, command: string, bytes: number, sourceType: TurboFileFileType, reportsNativeProgress = false): Promise<number> {
		let acceptingProgress = true;
		let lastCopiedBytes = 0;
		let lastActivityAt = Date.now();
		let lastCounterAt = lastActivityAt;
		const handleNativeProgress = createRemoteCopyProgressReader(copiedBytes => {
			if (!acceptingProgress || copiedBytes <= lastCopiedBytes) {
				return;
			}
			lastCopiedBytes = copiedBytes;
			lastActivityAt = lastCounterAt = Date.now();
			this.fireTransferProgress(request, bytes > 0 ? Math.min(copiedBytes, bytes) : copiedBytes, bytes, 'transfer', 'Remote copy in progress.', false, { strategy: 'remote-copy' });
		});
		const pollInterval = sourceType === 'directory' ? 1000 : TRANSFER_PROGRESS_EVENT_INTERVAL_MS;
		const stop = this.beginTransferGrowthTiming(request.progressId,
			async () => reportsNativeProgress && Date.now() - lastCounterAt < 3 * TRANSFER_PROGRESS_EVENT_INTERVAL_MS
				? lastCopiedBytes
				: this.getRemotePathContentSizeByCommand(request.target, request.progressId), 0, bytes, copiedBytes => {
				if (copiedBytes > lastCopiedBytes) {
					lastCopiedBytes = copiedBytes;
					this.fireTransferProgress(request, copiedBytes, bytes, 'transfer', 'Remote copy in progress.', false, { strategy: 'remote-copy' });
				}
			}, pollInterval, TRANSFER_PROGRESS_EVENT_INTERVAL_MS, pollInterval, () => { lastActivityAt = Date.now(); }, sourceType === 'directory');
		try {
			await this.withDirectorySshClient(request.source, client => {
				const run = (control?: TurboFileRemoteProcessControl, beforeAbort?: () => Promise<void>) => this.execRemote(client, control?.wrap(command) ?? command, {
					progressId: control ? undefined : request.progressId,
					onStderr: chunk => { control?.accept(chunk); handleNativeProgress(chunk); },
					onExit: () => control?.complete(), beforeAbort,
					filterStderr: output => control?.filterStderr(output) ?? output,
					inactivityTimeoutMs: sourceType === 'directory' ? REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS : REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS,
					inactivityMessage: localize('turbofile.remoteCopyTimeout', 'Remote copy timed out without data progress.'),
					getActivityTime: () => lastActivityAt
				});
				const ownedPosixCopy = request.progressId && !looksLikeWindowsPath(request.source.path) && !looksLikeWindowsPath(request.target.path);
				return ownedPosixCopy ? this.withOwnedRemoteProcess(client, request.progressId, run) : run();
			}, request.progressId);
		} finally {
			acceptingProgress = false;
			stop();
		}
		return lastCopiedBytes;
	}

	private async copyLocalFileWithProgress(sourcePath: string, targetPath: string, size: number, onDelta?: (delta: number) => void, progressId?: string): Promise<void> {
		let canceled = false;
		const copy = copyTurboFileLocalFile(sourcePath, targetPath, size, () => {
			if (canceled) {
				throw new TurboFileTransferCanceledError();
			}
			this.throwIfTransferCanceled(progressId);
		}, onDelta);
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => {
			canceled = true;
			return withTurboFileTimeout(copy.catch(() => undefined), 3000, TRANSFER_CANCELED_MESSAGE);
		});
		try {
			await copy;
			this.throwIfTransferCanceled(progressId);
		} finally {
			unregisterCancel();
		}
	}

	private createSftpTransferOptions(onDelta?: (delta: number) => void, progressId?: string, bytes = 0, adaptive = true): ISFTPTransferOptions {
		const useLargeOptions = adaptive && bytes >= SFTP_LARGE_FILE_THRESHOLD;
		const options: { step?: (totalTransferred: number, chunk: number, total: number) => void; concurrency: number; chunkSize: number } = {
			concurrency: adaptive ? (useLargeOptions ? SFTP_LARGE_TRANSFER_CONCURRENCY : SFTP_TRANSFER_CONCURRENCY) : SFTP_COMPAT_TRANSFER_CONCURRENCY,
			chunkSize: adaptive ? (useLargeOptions ? SFTP_LARGE_TRANSFER_CHUNK_SIZE : SFTP_TRANSFER_CHUNK_SIZE) : SFTP_COMPAT_TRANSFER_CHUNK_SIZE
		};
		// ssh2 already shrinks its buffer to the file size for small files.
		if (!bytes || bytes > options.chunkSize * 2) {
			options.concurrency = turboFileSftpWindow(options.concurrency);
		}
		if (!onDelta) {
			return options;
		}
		let lastTransferred = 0;
		options.step = (totalTransferred: number, chunk: number) => {
			this.throwIfTransferCanceled(progressId);
			const nextTransferred = Number.isFinite(totalTransferred) ? totalTransferred : lastTransferred + Math.max(0, chunk || 0);
			const delta = Math.max(0, nextTransferred - lastTransferred);
			lastTransferred = nextTransferred;
			if (delta > 0) {
				onDelta(delta);
			}
		};
		return options;
	}

	private createTransferResult(ok: true, strategy: ITurboFileTransferResult['strategy'], bytes: number, message: string, startedAt: number, progressId?: string): ITurboFileTransferResult {
		const durationMs = this.getTransferDurationMs(progressId, startedAt);
		return {
			ok,
			strategy,
			bytes,
			message,
			durationMs,
			averageBytesPerSecond: Math.round(bytes / (durationMs / 1000))
		};
	}

	private createDirectTarProgressReporter(
		request: { readonly progressId?: string; readonly clientStartedAt?: number },
		expectedBytes: number,
		detail: string,
		extra: Partial<Omit<ITurboFileTransferProgressEvent, 'progressId' | 'transferredBytes' | 'totalBytes' | 'phase' | 'detail'>>,
		onActivity?: () => void
	): { readonly reportTarProgress: (chunk: string) => void; readonly getTransferredBytes: () => number } {
		let stderrBuffer = '';
		let transferredBytes = 0;
		return {
			reportTarProgress: chunk => {
				stderrBuffer = `${stderrBuffer}${chunk}`.slice(-8192);
				const parsedBytes = parseDirectTarProgressBytes(stderrBuffer);
				if (parsedBytes === undefined || parsedBytes <= transferredBytes) {
					return;
				}
				transferredBytes = parsedBytes;
				onActivity?.();
				const visibleBytes = expectedBytes > 0 ? Math.min(transferredBytes, expectedBytes) : transferredBytes;
				this.fireTransferProgress(request, visibleBytes, expectedBytes, 'transfer', detail, false, extra);
			},
			getTransferredBytes: () => transferredBytes
		};
	}

	private markTransferDataStarted(progressId: string | undefined): void {
		if (!progressId || this.transferDataStartTimes.has(progressId)) {
			return;
		}
		this.transferDataStartTimes.set(progressId, Date.now());
	}

	private clearTransferDataTiming(progressId: string | undefined): void {
		if (!progressId) {
			return;
		}
		this.transferDataStartTimes.delete(progressId);
		this.transferFirstPositiveProgressTimes.delete(progressId);
		this.transferGrowthMonitoredProgressIds.delete(progressId);
		this.rsyncTimingStates.delete(progressId);
	}

	private getRsyncTimingState(request: { readonly progressId?: string; readonly clientStartedAt?: number }): IRsyncTimingState | undefined {
		const progressId = request.progressId;
		if (!progressId) {
			return undefined;
		}
		const existing = this.rsyncTimingStates.get(progressId);
		if (existing) {
			return existing;
		}
		const now = Date.now();
		const state: IRsyncTimingState = {
			clientStartedAt: request.clientStartedAt,
			serviceStartedAt: now,
			lastMarkAt: request.clientStartedAt ?? now,
			firstProgressEventSeen: false,
			visibleTransferEventSeen: false,
			firstPositiveBytesSeen: false
		};
		this.rsyncTimingStates.set(progressId, state);
		return state;
	}

	private markRsyncTiming(request: { readonly progressId?: string; readonly clientStartedAt?: number }, state: IRsyncTimingState, stage: string, extra: Record<string, unknown> = {}): void {
		const progressId = request.progressId;
		if (!progressId) {
			return;
		}
		const now = Date.now();
		const payload = {
			time: new Date(now).toISOString(),
			progressId,
			stage,
			sinceClientMs: state.clientStartedAt !== undefined ? now - state.clientStartedAt : undefined,
			sinceServiceMs: now - state.serviceStartedAt,
			sincePreviousMs: now - state.lastMarkAt,
			...extra
		};
		state.lastMarkAt = now;
		const logPath = join(app.getPath('userData'), 'logs', 'turbofile-rsync-timing.log');
		void fsp.mkdir(dirname(logPath), { recursive: true })
			.then(() => fsp.appendFile(logPath, `${JSON.stringify(payload)}\n`, 'utf8'))
			.catch(() => undefined);
	}

	private createRsyncProgressReporter(request: { readonly progressId?: string; readonly clientStartedAt?: number }, totalBytes: number, phase: ITurboFileTransferProgressEvent['phase'], detail: string, extra: ITransferProgressEventExtra = {}, onAcceptedProgress?: () => void, transferredByteOffset = 0): IRsyncProgressReporter {
		// `knownTotalBytes` is the denominator the UI shows. rsync's --info=progress2 only emits a
		// transferred count once data starts flowing, which on a large tree can be 10s+ after the
		// process starts; publishing a concurrently-computed total here keeps the display showing the
		// size (and a real percentage) from the first second instead of a blank "preparing" state.
		let knownTotalBytes = Math.max(0, totalBytes);
		let lastBytes = Math.max(0, transferredByteOffset);
		let rsyncProgressBuffer = '';
		let lastActivityAt: number | undefined;
		let accepted = false;
		let lastToCheck: number | undefined;
		let lastTotalChecks: number | undefined;
		let lastTransferIndex: number | undefined;
		let lastSpeedBytesPerSecond: number | undefined;
		const reportProgress = (transferredBytes: number, force = false, toCheck?: number, totalChecks?: number, transferIndex?: number, _percent?: number, speedBytesPerSecond?: number): void => {
			if (!accepted) {
				accepted = true;
				onAcceptedProgress?.();
			}
			const normalizedTransferred = Math.max(0, transferredByteOffset + transferredBytes);
			const hasMetricChange =
				(toCheck !== undefined && toCheck !== lastToCheck)
				|| (totalChecks !== undefined && totalChecks !== lastTotalChecks)
				|| (transferIndex !== undefined && transferIndex !== lastTransferIndex);
			const hasSpeedChange = speedBytesPerSecond !== undefined && speedBytesPerSecond !== lastSpeedBytesPerSecond;
			if (!force && normalizedTransferred <= lastBytes && !hasMetricChange && !hasSpeedChange) {
				return;
			}
			lastBytes = normalizedTransferred;
			if (toCheck !== undefined) {
				lastToCheck = toCheck;
			}
			if (totalChecks !== undefined) {
				lastTotalChecks = totalChecks;
			}
			if (transferIndex !== undefined) {
				lastTransferIndex = transferIndex;
			}
			if (speedBytesPerSecond !== undefined) {
				lastSpeedBytesPerSecond = speedBytesPerSecond;
			}
			lastActivityAt = Date.now();
			// Never let an estimated total round down below what rsync has already moved, otherwise the
			// progress bar would jump backwards when the transferred count overtakes the estimate.
			const emittedTotal = knownTotalBytes > 0 ? Math.max(knownTotalBytes, normalizedTransferred) : 0;
			this.fireTransferProgress(request, normalizedTransferred, emittedTotal, phase, detail, force, {
				...extra,
				...(toCheck !== undefined ? { toCheck } : {}),
				...(totalChecks !== undefined ? { totalChecks } : {}),
				...(transferIndex !== undefined ? { transferIndex } : {}),
				...(speedBytesPerSecond !== undefined ? { speedBytesPerSecond } : {})
			});
		};
		return {
			handleOutput: chunk => {
				rsyncProgressBuffer = `${rsyncProgressBuffer}${chunk}`.slice(-2048);
				const snapshot = this.parseRsyncProgressSnapshot(rsyncProgressBuffer);
				if (!snapshot) {
					if (!accepted && onAcceptedProgress) {
						accepted = true;
						onAcceptedProgress();
					}
					return;
				}
				reportProgress(snapshot.bytes ?? Math.max(0, lastBytes - transferredByteOffset), false, snapshot.toCheck, snapshot.totalChecks, snapshot.transferIndex, snapshot.percent, snapshot.speedBytesPerSecond);
			},
			reportProgress,
			getLastBytes: () => lastBytes,
			getActivityTime: () => lastActivityAt,
			setTotalBytes: total => {
				const normalizedTotal = Math.max(0, total);
				if (normalizedTotal <= knownTotalBytes) {
					return;
				}
				knownTotalBytes = normalizedTotal;
				// Force one event so the size appears immediately, even before rsync moves a byte.
				reportProgress(lastBytes, true);
			}
		};
	}

	private createParallelRsyncProgressReporter(request: { readonly progressId?: string; readonly clientStartedAt?: number }, totalBytes: number, phase: ITurboFileTransferProgressEvent['phase'], detail: string, extra: ITransferProgressEventExtra = {}, onAcceptedProgress?: () => void): IRsyncProgressReporter {
		let knownTotalBytes = Math.max(0, totalBytes);
		const transferredByIndex = new Map<number, number>();
		const speedByIndex = new Map<number, number>();
		let aggregateTransferredBytes = 0;
		let aggregateSpeedBytesPerSecond = 0;
		let outputBuffer = '';
		let lastBytes = 0;
		let lastSpeedBytesPerSecond = 0;
		let lastActivityAt: number | undefined;
		let accepted = false;
		const report = (force = false): void => {
			if (!accepted) {
				accepted = true;
				onAcceptedProgress?.();
			}
			const transferredBytes = aggregateTransferredBytes;
			const speedBytesPerSecond = aggregateSpeedBytesPerSecond;
			const previousSpeedBytesPerSecond = lastSpeedBytesPerSecond;
			if (!force && transferredBytes <= lastBytes && speedBytesPerSecond === lastSpeedBytesPerSecond) {
				return;
			}
			lastBytes = transferredBytes;
			lastSpeedBytesPerSecond = speedBytesPerSecond;
			lastActivityAt = Date.now();
			const emittedTotal = knownTotalBytes > 0 ? Math.max(knownTotalBytes, transferredBytes) : 0;
			this.fireTransferProgress(request, transferredBytes, emittedTotal, phase, detail, force, {
				...extra,
				...(speedBytesPerSecond > 0 || previousSpeedBytesPerSecond > 0 ? { speedBytesPerSecond } : {})
			});
		};
		const parseLine = (line: string): void => {
			const tagged = line.match(/^__TURBOFILE_RSYNC_(\d+)__\s*(.*)$/);
			const index = tagged ? Number(tagged[1]) : 0;
			const content = tagged ? tagged[2] : line;
			if (!Number.isFinite(index)) {
				return;
			}
			const snapshot = this.parseRsyncProgressSnapshot(`\n${content}`);
			if (!snapshot) {
				if (!accepted) {
					accepted = true;
					lastActivityAt = Date.now();
					onAcceptedProgress?.();
				}
				return;
			}
			if (snapshot.bytes !== undefined) {
				const previousBytes = transferredByIndex.get(index) ?? 0;
				const nextBytes = Math.max(previousBytes, snapshot.bytes);
				if (nextBytes > previousBytes) {
					transferredByIndex.set(index, nextBytes);
					aggregateTransferredBytes += nextBytes - previousBytes;
				}
			}
			if (snapshot.speedBytesPerSecond !== undefined) {
				const previousSpeed = speedByIndex.get(index) ?? 0;
				if (snapshot.percent !== undefined && snapshot.percent >= 100) {
					speedByIndex.delete(index);
					aggregateSpeedBytesPerSecond -= previousSpeed;
				} else {
					speedByIndex.set(index, snapshot.speedBytesPerSecond);
					aggregateSpeedBytesPerSecond += snapshot.speedBytesPerSecond - previousSpeed;
				}
			}
			report(false);
		};
		return {
			handleOutput: chunk => {
				outputBuffer = `${outputBuffer}${chunk}`.slice(-8192);
				const lines = outputBuffer.split(/\r?\n/);
				outputBuffer = lines.pop() ?? '';
				for (const line of lines) {
					parseLine(line);
				}
			},
			reportProgress: transferredBytes => {
				const previousBytes = transferredByIndex.get(0) ?? 0;
				const nextBytes = Math.max(previousBytes, transferredBytes);
				if (nextBytes > previousBytes) {
					transferredByIndex.set(0, nextBytes);
					aggregateTransferredBytes += nextBytes - previousBytes;
				}
				report(true);
			},
			getLastBytes: () => lastBytes,
			getActivityTime: () => lastActivityAt,
			setTotalBytes: total => {
				const normalizedTotal = Math.max(0, total);
				if (normalizedTotal <= knownTotalBytes) {
					return;
				}
				knownTotalBytes = normalizedTotal;
				report(true);
			}
		};
	}

	private beginTransferGrowthTiming(progressId: string | undefined, probeSize: () => Promise<number>, baselineSize = 0, expectedBytes = 0, onProgress?: (transferredBytes: number) => void, pollIntervalMs = TRANSFER_PROGRESS_EVENT_INTERVAL_MS, initialDelayMs = 0, initialPollIntervalMs = TRANSFER_INITIAL_GROWTH_POLL_INTERVAL_MS, onActivity?: () => void, recursive = false): () => void {
		// Internal stall detection needs byte activity even without a UI progress subscription.
		if (!progressId && !onProgress && !onActivity) {
			return () => undefined;
		}

		let stopped = false;
		const constrained = recursive && (availableParallelism() <= 4 || freemem() < 4 * 1024 ** 3);
		let hasPositiveProgress = false;
		let failedProbes = 0;
		let previousSize: number | undefined;
		if (progressId) {
			this.transferGrowthMonitoredProgressIds.add(progressId);
		}
		const poll = async (): Promise<void> => {
			if (initialDelayMs > 0) {
				await delay(initialDelayMs);
			}
			if (stopped) {
				return;
			}
			while (!stopped) {
				const probeStart = recursive ? Date.now() : 0;
				try {
					const size = await probeSize();
					failedProbes = 0;
					if (stopped) {
						return;
					}
					// Overwrites can first expose the old target size, then truncate and grow again.
					// Observe real changes before applying the display baseline or expected-size cap.
					if (previousSize !== undefined && size !== previousSize) {
						onActivity?.();
					}
					previousSize = size;
					const transferredBytes = this.normalizeGrowthProgressBytes(size, baselineSize, expectedBytes);
					if (transferredBytes > 0) {
						hasPositiveProgress = true;
						this.markTransferDataStarted(progressId);
						onProgress?.(transferredBytes);
						if (!onProgress && !onActivity) {
							break;
						}
					}
				} catch {
					// Back off repeated failures instead of opening SSH sessions in a tight loop.
					failedProbes++;
				}
				// The first target-growth sample is user-visible startup feedback. Poll briefly at a
				// low-latency cadence until bytes appear, then return to the established coarse interval
				// so progress observation cannot compete with the transfer data path.
				if (stopped) { return; }
				const interval = onProgress || onActivity
					? hasPositiveProgress ? pollIntervalMs : Math.min(pollIntervalMs, initialPollIntervalMs)
					: 100;
				const backoff = failedProbes > 2 ? Math.min(2000, 250 * 2 ** Math.min(3, failedProbes - 3)) : 0;
				const cadence = recursive ? turboFileDirectoryPollDelay(Date.now() - probeStart, Math.max(interval, constrained ? 1500 : 1000), constrained) : interval;
				await delay(Math.max(cadence, backoff));
			}
		};
		void poll();
		return () => {
			stopped = true;
			if (progressId) {
				this.transferGrowthMonitoredProgressIds.delete(progressId);
			}
		};
	}

	private normalizeGrowthProgressBytes(currentSize: number, baselineSize: number, expectedBytes: number): number {
		const normalizedSize = Math.max(0, currentSize);
		const normalizedBaseline = Math.max(0, baselineSize);
		const transferredBytes = Math.max(0, normalizedSize - normalizedBaseline);
		const normalizedExpected = Math.max(0, expectedBytes);
		return normalizedExpected > 0 ? Math.min(transferredBytes, normalizedExpected) : transferredBytes;
	}

	private getTransferDurationMs(progressId: string | undefined, fallbackStartedAt: number): number {
		const startedAt = progressId
			? this.transferDataStartTimes.get(progressId) ?? this.transferFirstPositiveProgressTimes.get(progressId) ?? fallbackStartedAt
			: fallbackStartedAt;
		return Math.max(1, Date.now() - startedAt);
	}

	private beginRemoteFileGrowthTiming(progressId: string | undefined, connection: ITurboFileSshConnectionOptions, path: string, baselineSize = 0, expectedBytes = 0, onProgress?: (transferredBytes: number) => void, pollIntervalMs = TRANSFER_PROGRESS_EVENT_INTERVAL_MS, initialDelayMs = 0, onActivity?: () => void): () => void {
		let monitorClient: ISSHClient | undefined;
		let monitorSftp: ISFTPWrapper | undefined;
		let monitorLease: IRemoteDirectorySftpSessionLease | undefined;
		let usePrivateMonitor = false;
		let stopped = false;
		const closeOwnedMonitor = (client: ISSHClient, sftp?: ISFTPWrapper): void => {
			try {
				sftp?.end();
			} catch {
				// The probe's SFTP channel may already have closed with its transport.
			}
			void abortSshClientAndWait(client);
		};
		const releaseMonitor = (): void => {
			monitorLease?.release();
			if (monitorClient) {
				closeOwnedMonitor(monitorClient, monitorSftp);
			}
			monitorLease = undefined;
			monitorSftp = undefined;
			monitorClient = undefined;
		};
		const stopGrowthTiming = this.beginTransferGrowthTiming(progressId, async () => {
			if (stopped) {
				return 0;
			}
			if (!monitorSftp) {
				const candidateDirectorySession = usePrivateMonitor ? undefined : await this.getReusableDirectorySftpSession(connection);
				if (stopped) {
					if (candidateDirectorySession) {
						this.touchDirectorySftpSession(candidateDirectorySession.key, candidateDirectorySession.generation);
					}
					return 0;
				}
				if (candidateDirectorySession && !candidateDirectorySession.closed) {
					monitorLease = this.leaseDirectorySftpSession(candidateDirectorySession);
					monitorSftp = candidateDirectorySession.sftp;
				} else {
					const configResult = await this.createConnectConfig(connection);
					if (stopped || !configResult.ok) {
						return 0;
					}
					const client = await this.connect(configResult.config);
					if (stopped) {
						closeOwnedMonitor(client);
						return 0;
					}
					monitorClient = client;
					try {
						const sftp = await this.openSftp(client);
						if (stopped) {
							closeOwnedMonitor(client, sftp);
							return 0;
						}
						monitorSftp = sftp;
					} catch (error) {
						// A later poll must not overwrite an owned connection whose subsystem failed.
						if (monitorClient === client) {
							monitorClient = undefined;
						}
						closeOwnedMonitor(client);
						throw error;
					}
				}
			}
			try {
				return (await this.remoteStat(monitorSftp, path)).size;
			} catch (error) {
				// A missing file is expected before scp creates it. A broken probe must not
				// silence progress or trip the transfer watchdog for the rest of the copy.
				if (!stopped && !isRemotePathMissingError(error)) {
					usePrivateMonitor = true;
					releaseMonitor();
				}
				throw error;
			}
		}, baselineSize, expectedBytes, onProgress, pollIntervalMs, initialDelayMs, undefined, onActivity);
		return () => {
			stopped = true;
			stopGrowthTiming();
			releaseMonitor();
		};
	}

	private beginRemotePathGrowthTiming(progressId: string | undefined, endpoint: ITurboFileTransferEndpoint, baselineSize = 0, expectedBytes = 0, onProgress?: (transferredBytes: number) => void, pollIntervalMs = TRANSFER_PROGRESS_EVENT_INTERVAL_MS, initialDelayMs = 0, onActivity?: () => void): () => void {
		// A path probe can run `du` and fall back to a recursive SFTP walk for directories. Keep its
		// initial cadence coarse so progress observation never competes with data transfer on slow,
		// low-MaxSessions, or embedded SSH devices. Cheap file-stat probes retain the 50 ms cadence.
		return this.beginTransferGrowthTiming(progressId, () => this.getRemotePathSizeByCommand(endpoint), baselineSize, expectedBytes, onProgress, pollIntervalMs, initialDelayMs, pollIntervalMs, onActivity, true);
	}

	private isTransferCanceled(progressId: string | undefined): boolean {
		if (!progressId) {
			return false;
		}
		if (this.transferCancellationRequests.has(progressId)) {
			return true;
		}
		const expiresAt = this.recentlyCanceledTransfers.get(progressId);
		if (expiresAt !== undefined && expiresAt > Date.now()) {
			return true;
		}
		this.recentlyCanceledTransfers.delete(progressId);
		return false;
	}

	private throwIfTransferCanceled(progressId: string | undefined): void {
		if (this.isTransferCanceled(progressId)) {
			throw new TurboFileTransferCanceledError();
		}
	}

	private clearTaskCancellation(progressId: string | undefined): void {
		if (!progressId) {
			return;
		}
		this.transferCancellationRequests.delete(progressId);
		this.transferCancelHandlers.delete(progressId);
	}

	private registerTransferCancelHandler(progressId: string | undefined, handler: () => void | Promise<void>): () => void {
		if (!progressId) {
			return () => undefined;
		}

		let handlers = this.transferCancelHandlers.get(progressId);
		if (!handlers) {
			handlers = new Set();
			this.transferCancelHandlers.set(progressId, handlers);
		}
		handlers.add(handler);
		return () => {
			const currentHandlers = this.transferCancelHandlers.get(progressId);
			if (!currentHandlers) {
				return;
			}
			currentHandlers.delete(handler);
			if (!currentHandlers.size) {
				this.transferCancelHandlers.delete(progressId);
			}
		};
	}

	private runCancelableLocalCommand(command: string, args: string[], options: { readonly env?: NodeJS.ProcessEnv; readonly input?: Uint8Array; readonly onStdout?: (chunk: string) => void; readonly onStderr?: (chunk: string) => void; readonly inactivityTimeoutMs?: number; readonly inactivityMessage?: string; readonly getActivityTime?: () => number; readonly successExitCodes?: readonly number[] } = {}, progressId?: string): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		return new Promise((resolve, reject) => {
			let settled = false;
			let stderrTail = '';
			let unregisterCancel: () => void = () => undefined;
			let inactivityTimer: ReturnType<typeof setInterval> | undefined;
			let lastActivityAt = Date.now();
			const finish = (callback: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				if (inactivityTimer) {
					clearInterval(inactivityTimer);
				}
				unregisterCancel();
				callback();
			};
			const child = spawn(command, args, { windowsHide: true, env: options.env, stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
			child.stdout?.on('data', data => {
				lastActivityAt = Date.now();
				options.onStdout?.(data.toString());
			});
			child.stderr?.on('data', data => {
				lastActivityAt = Date.now();
				const chunk = data.toString();
				stderrTail = `${stderrTail}${chunk}`.slice(-64 * 1024);
				options.onStderr?.(chunk);
			});
			child.stdin?.on('error', error => {
				if (settled) {
					return;
				}
				void killLocalProcessTree(child);
				finish(() => {
					if (this.isTransferCanceled(progressId)) {
						reject(new TurboFileTransferCanceledError());
					} else {
						reject(new Error(formatLocalCommandError(stderrTail, error.message)));
					}
				});
			});
			if (options.inactivityTimeoutMs && options.inactivityTimeoutMs > 0) {
				inactivityTimer = setInterval(() => {
					if (settled || Date.now() - Math.max(lastActivityAt, options.getActivityTime?.() ?? 0) < options.inactivityTimeoutMs!) {
						return;
					}
					void killLocalProcessTree(child);
					finish(() => reject(new Error(options.inactivityMessage ?? `Local command timed out after ${options.inactivityTimeoutMs} ms without output.`)));
				}, DIRECT_TRANSFER_STALL_CHECK_INTERVAL_MS);
			}
			child.on('error', error => {
				finish(() => {
					if (this.isTransferCanceled(progressId)) {
						reject(new TurboFileTransferCanceledError());
					} else {
						reject(new Error(formatLocalCommandError(stderrTail, error.message)));
					}
				});
			});
			child.on('close', code => {
				finish(() => {
					const successExitCodes = options.successExitCodes ?? [0];
					if (code === null || !successExitCodes.includes(code)) {
						if (this.isTransferCanceled(progressId)) {
							reject(new TurboFileTransferCanceledError());
							return;
						}
						reject(new Error(formatLocalCommandError(stderrTail, `Local command failed with exit code ${code}.`)));
						return;
					}
					if (this.isTransferCanceled(progressId)) {
						reject(new TurboFileTransferCanceledError());
						return;
					}
					resolve();
				});
			});
			unregisterCancel = this.registerTransferCancelHandler(progressId, async () => {
				if (this.isTransferCanceled(progressId)) {
					await killLocalProcessTree(child);
					finish(() => reject(new TurboFileTransferCanceledError()));
				}
			});
			child.once('spawn', () => {
				if (!settled && this.isTransferCanceled(progressId)) {
					void killLocalProcessTree(child).finally(() => finish(() => reject(new TurboFileTransferCanceledError())));
				}
			});
			if (options.input) {
				child.stdin?.end(Buffer.from(options.input));
			}
		});
	}

	private reportTransferFallback(error: unknown, progressId: string | undefined, nextStrategy?: ITurboFileTransferResult['strategy']): void {
		const progress = this.transferProgressSnapshots.get(progressId ?? '');
		this.fireTransferProgress({ progressId }, progress?.lastBytes ?? 0, progress?.lastTotal ?? 0, 'prepare',
			localize('turbofile.compatibleFallbackCause', 'Transfer attempt failed; trying a compatible fallback: {0}', formatTransferError(error)), true,
			{ strategy: nextStrategy ?? progress?.strategy, state: 'fallback' });
	}

	private fireTransferProgress(request: { readonly progressId?: string; readonly clientStartedAt?: number }, transferredBytes: number, totalBytes: number, phase: ITurboFileTransferProgressEvent['phase'], detail: string, force = false, extra: Partial<Omit<ITurboFileTransferProgressEvent, 'progressId' | 'transferredBytes' | 'totalBytes' | 'phase' | 'detail'>> = {}): void {
		const progressId = request.progressId;
		if (!progressId) {
			return;
		}

		const now = Date.now();
		const previous = this.transferProgressSnapshots.get(progressId);
		// Coalesce high-frequency byte callbacks in place. Preserve first data, totals, route changes and terminal events.
		if (!force && previous && previous.lastBytes > 0 && transferredBytes > 0 && (totalBytes === 0 || transferredBytes < totalBytes)
			&& (phase === 'transfer' || phase === 'relay-download' || phase === 'relay-upload') && !extra.state && !extra.strategy?.startsWith('rsync') && now - previous.lastAt < TRANSFER_PROGRESS_EVENT_INTERVAL_MS) {
			const pending = this.pendingTransferProgress.get(progressId);
			if (pending && pending.phase === phase && pending.detail === detail && pending.extra.strategy === extra.strategy && pending.totalBytes === totalBytes) {
				pending.transferredBytes = transferredBytes;
				pending.extra = extra;
				pending.request = request;
				return;
			}
		}
		const normalizedTransferred = Math.max(0, transferredBytes);
		const normalizedTotal = Math.max(0, totalBytes);
		const isDataProgress = phase !== 'prepare' && phase !== 'complete';
		const strategy = typeof extra.strategy === 'string' ? extra.strategy : undefined;
		const isRsyncProgress = strategy?.startsWith('rsync') ?? false;
		const speedBytesPerSecond = typeof extra.speedBytesPerSecond === 'number' && Number.isFinite(extra.speedBytesPerSecond)
			? Math.max(0, extra.speedBytesPerSecond)
			: 0;
		const hasPositiveTransferProgress = normalizedTransferred > 0 || speedBytesPerSecond > 0;
		const isTerminalState = extra.state === 'failed' || extra.state === 'canceled' || extra.state === 'completed';
		const shouldStartDataTiming = !isTerminalState && isDataProgress && (!isRsyncProgress || hasPositiveTransferProgress);
		const rsyncTimingState = isRsyncProgress ? this.getRsyncTimingState(request) : undefined;
		if (rsyncTimingState && !rsyncTimingState.firstProgressEventSeen) {
			rsyncTimingState.firstProgressEventSeen = true;
			this.markRsyncTiming(request, rsyncTimingState, 'first-progress-event', {
				strategy,
				phase,
				detail,
				transferredBytes: normalizedTransferred,
				totalBytes: normalizedTotal
			});
		}
		if (rsyncTimingState && isDataProgress && !rsyncTimingState.visibleTransferEventSeen) {
			rsyncTimingState.visibleTransferEventSeen = true;
			this.markRsyncTiming(request, rsyncTimingState, 'visible-transfer-event', {
				strategy,
				phase,
				detail,
				transferredBytes: normalizedTransferred,
				totalBytes: normalizedTotal
			});
		}
		if (rsyncTimingState && hasPositiveTransferProgress && !rsyncTimingState.firstPositiveBytesSeen) {
			rsyncTimingState.firstPositiveBytesSeen = true;
			this.markRsyncTiming(request, rsyncTimingState, 'first-positive-bytes', {
				strategy,
				phase,
				detail,
				transferredBytes: normalizedTransferred,
				totalBytes: normalizedTotal,
				speedBytesPerSecond
			});
		}
		if (rsyncTimingState && phase === 'complete') {
			this.markRsyncTiming(request, rsyncTimingState, 'complete', {
				strategy,
				phase,
				detail,
				transferredBytes: normalizedTransferred,
				totalBytes: normalizedTotal,
				speedBytesPerSecond
			});
			this.rsyncTimingStates.delete(progressId);
		}
		const wasTransferStarted = this.transferDataStartTimes.has(progressId);
		if (shouldStartDataTiming && !wasTransferStarted) {
			this.transferDataStartTimes.set(progressId, now);
		}
		const isFirstPositiveProgress = normalizedTransferred > 0 && !this.transferFirstPositiveProgressTimes.has(progressId);
		if (isFirstPositiveProgress) {
			this.transferFirstPositiveProgressTimes.set(progressId, now);
		}
		const isGrowthMonitored = this.transferGrowthMonitoredProgressIds.has(progressId);
		const isFirstDataProgress = shouldStartDataTiming && hasPositiveTransferProgress && !isGrowthMonitored && !wasTransferStarted;
		if (isFirstDataProgress) {
			this.markTransferDataStarted(progressId);
		}
		// Throttle in-progress events to one per interval. The completion event (transferred reaches a
		// known total) always goes through immediately. NOTE: when the total is unknown (0) every
		// rsync stdout line would otherwise bypass the throttle (transferred is never < 0), flooding
		// the renderer with thousands of IPC events and starving the main-process event loop, which
		// slows the transfer itself — so an unknown total must still be throttled.
		const isCompletionEvent = normalizedTotal > 0 && normalizedTransferred >= normalizedTotal && (!previous || previous.lastBytes < normalizedTotal);
		if (!force && !isFirstDataProgress && !isFirstPositiveProgress && !isCompletionEvent && previous && now - previous.lastAt < TRANSFER_PROGRESS_EVENT_INTERVAL_MS) {
			this.pendingTransferProgress.set(progressId, { request, transferredBytes: normalizedTransferred, totalBytes: normalizedTotal, phase, detail, extra });
			if (!this.pendingTransferProgressTimers.has(progressId)) {
				const delayMs = Math.max(1, TRANSFER_PROGRESS_EVENT_INTERVAL_MS - (now - previous.lastAt));
				this.pendingTransferProgressTimers.set(progressId, setTimeout(() => {
					this.pendingTransferProgressTimers.delete(progressId);
					const pending = this.pendingTransferProgress.get(progressId);
					this.pendingTransferProgress.delete(progressId);
					if (pending) {
						this.fireTransferProgress(pending.request, pending.transferredBytes, pending.totalBytes, pending.phase, pending.detail, true, pending.extra);
					}
				}, delayMs));
			}
			return;
		}
		const pendingTimer = this.pendingTransferProgressTimers.get(progressId);
		if (pendingTimer) {
			clearTimeout(pendingTimer);
			this.pendingTransferProgressTimers.delete(progressId);
		}
		this.pendingTransferProgress.delete(progressId);

		this.transferProgressSnapshots.set(progressId, { complete: phase === 'complete', lastAt: now, lastBytes: normalizedTransferred, lastTotal: normalizedTotal,
			strategy: extra.strategy ?? previous?.strategy, completedItems: extra.completedItems ?? previous?.completedItems });
		const fallback = /fall(?:ing)? back|fallback/i.test(detail);
		const state = /waiting for .*queue/i.test(detail)
			? 'queued'
			: getTurboFileTransferProgressState(phase, fallback);
		const protocol = getTurboFileTransferProtocolName(strategy);
		this.getTransferProgressEmitter(progressId).fire({
			progressId,
			transferredBytes: normalizedTransferred,
			totalBytes: normalizedTotal,
			phase,
			detail,
			state,
			...(protocol ? { protocol } : {}),
			...extra
		});
	}

	private getTransferProgressEmitter(progressId: string): Emitter<ITurboFileTransferProgressEvent> {
		let emitter = this.transferProgressEmitters.get(progressId);
		if (!emitter) {
			emitter = new Emitter<ITurboFileTransferProgressEvent>();
			this.transferProgressEmitters.set(progressId, emitter);
		}
		return emitter;
	}

	private scheduleTransferProgressCleanup(progressId: string | undefined): void {
		if (!progressId) {
			return;
		}

		setTimeout(() => {
			const pendingTimer = this.pendingTransferProgressTimers.get(progressId);
			if (pendingTimer) {
				clearTimeout(pendingTimer);
				this.pendingTransferProgressTimers.delete(progressId);
			}
			this.pendingTransferProgress.delete(progressId);
			this.transferProgressSnapshots.delete(progressId);
			this.transferDataStartTimes.delete(progressId);
			this.transferFirstPositiveProgressTimes.delete(progressId);
			this.transferGrowthMonitoredProgressIds.delete(progressId);
			this.rsyncTimingStates.delete(progressId);
			const emitter = this.transferProgressEmitters.get(progressId);
			if (emitter) {
				this.transferProgressEmitters.delete(progressId);
				emitter.dispose();
			}
		}, 30000);
	}

	private async readLocalFileBuffer(path: string, maxBytes: number): Promise<Buffer> {
		const stat = await fsp.stat(path);
		if (stat.isDirectory()) {
			throw new Error('Cannot preview a directory.');
		}
		if (stat.size > maxBytes) {
			throw new Error(`File is too large to preview (${formatBytes(stat.size)}).`);
		}
		return fsp.readFile(path);
	}

	private async readRemoteFileBuffer(endpoint: ITurboFileTransferEndpoint, maxBytes: number): Promise<Buffer> {
		let tempRoot: string | undefined;
		try {
			return await this.withDirectorySftp(endpoint, async sftp => {
				const stat = await this.remoteStat(sftp, endpoint.path);
				if (stat.isDirectory()) {
					throw new Error('Cannot preview a directory.');
				}
				if (stat.size > maxBytes) {
					throw new Error(`File is too large to preview (${formatBytes(stat.size)}).`);
				}
				if (stat.size <= REMOTE_DIRECT_READ_MAX_BYTES) {
					return this.readRemoteFileBufferDirect(sftp, endpoint.path, stat.size);
				}

				tempRoot = join(tmpdir(), `turbofile-read-${randomUUID()}`);
				const tempPath = join(tempRoot, basename(endpoint.path) || 'content');
				await fsp.mkdir(tempRoot, { recursive: true });
				await this.fastGet(sftp, endpoint.path, tempPath);
				return await fsp.readFile(tempPath);
			});
		} finally {
			if (tempRoot) {
				await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}

	private async readRemoteFileBufferDirect(sftp: ISFTPWrapper, remotePath: string, size: number): Promise<Buffer> {
		if (size <= 0) {
			return Buffer.alloc(0);
		}
		if (sftp.createReadStream) {
			try {
				return await this.readRemoteFileBufferStream(sftp, remotePath, size);
			} catch {
				// Some embedded SFTP servers advertise streams but fail at runtime; keep the older
				// positioned-read path as a compatibility fallback.
			}
		}

		const handle = await this.openRemoteFile(sftp, remotePath, 'r');
		try {
			const buffer = Buffer.alloc(size);
			let position = 0;
			while (position < size) {
				const length = Math.min(REMOTE_DIRECT_READ_CHUNK_BYTES, size - position);
				const bytesRead = await this.readRemoteFileChunk(sftp, handle, buffer.subarray(position, position + length), length, position);
				if (bytesRead <= 0) {
					break;
				}
				position += bytesRead;
			}
			return position === size ? buffer : buffer.subarray(0, position);
		} finally {
			await this.closeRemoteFile(sftp, handle);
		}
	}

	private readRemoteFileBufferStream(sftp: ISFTPWrapper, remotePath: string, size: number): Promise<Buffer> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return new Promise((resolve, reject) => {
			const stream = sftp.createReadStream?.(remotePath, {
				highWaterMark: REMOTE_DIRECT_READ_CHUNK_BYTES
			});
			if (!stream) {
				reject(new Error('SFTP read stream is unavailable.'));
				return;
			}

			const chunks: Buffer[] = [];
			let total = 0;
			let settled = false;
			const finish = (callback: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				callback();
			};
			stream.on('data', chunk => {
				const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
				total += buffer.byteLength;
				if (total > size) {
					(stream as unknown as { destroy?: () => void }).destroy?.();
					finish(() => reject(new Error('Remote file stream exceeded expected size.')));
					return;
				}
				chunks.push(buffer);
			});
			stream.on('error', error => finish(() => reject(error)));
			stream.on('end', () => finish(() => resolve(Buffer.concat(chunks, total))));
		});
	}

	/**
	 * Acquires a slot from the SSH image-read concurrency limiter, awaiting a free slot when the cap
	 * is reached. Hand-off on release keeps the active count exact. Prevents the grid's burst of
	 * parallel <img> fetches from exhausting the SSH connection's channels ("Unable to exec").
	 */
	private async acquireImageReadSlot(): Promise<void> {
		if (this.imageReadActiveCount < SSH_IMAGE_READ_MAX_CONCURRENCY) {
			this.imageReadActiveCount++;
			return;
		}
		await new Promise<void>(resolve => this.imageReadWaiters.push(resolve));
	}

	private releaseImageReadSlot(): void {
		const next = this.imageReadWaiters.shift();
		if (next) {
			// Hand the slot directly to the next waiter; active count stays the same.
			next();
			return;
		}
		this.imageReadActiveCount = Math.max(0, this.imageReadActiveCount - 1);
	}

	private async readImageBuffer(endpoint: ITurboFileTransferEndpoint, options: ITurboFileReadImageOptions): Promise<IImageBufferResult> {
		// Only SSH reads contend for connection channels; local reads run unthrottled.
		if (endpoint.kind !== 'ssh') {
			return this.readImageBufferInner(endpoint, options);
		}
		await this.acquireImageReadSlot();
		try {
			return await this.readImageBufferInner(endpoint, options);
		} finally {
			this.releaseImageReadSlot();
		}
	}

	private async readImageBufferInner(endpoint: ITurboFileTransferEndpoint, options: ITurboFileReadImageOptions): Promise<IImageBufferResult> {
		const targetWidth = clampPositiveInt(options.width);
		const targetHeight = clampPositiveInt(options.height);
		const quality = clampQuality(options.quality);
		const format = options.format === 'png' ? 'png' : options.format === 'webp' ? 'webp' : 'jpeg';
		const interpolation = options.interpolation === 'lanczos' ? 'lanczos' : 'area';
		const forceOriginal = Boolean(options.forceOriginal || (!targetWidth && !targetHeight));
		const sourceMaxBytes = Math.max(options.maxBytes ?? DEFAULT_READ_LIMIT, DEFAULT_IMAGE_SOURCE_LIMIT);

		if (forceOriginal) {
			return this.readOriginalImageBuffer(endpoint, sourceMaxBytes);
		}

		const sourceFingerprint = this.getImageSourceFingerprintFromOptions(options)
			?? await this.getImageSourceFingerprint(endpoint).catch(() => undefined);
		const thumbnailCacheKey = sourceFingerprint
			? this.getImageThumbnailCacheKey(endpoint, sourceFingerprint, targetWidth, targetHeight, quality, format, interpolation)
			: undefined;
		if (thumbnailCacheKey) {
			const cached = await this.readCachedImageThumbnail(thumbnailCacheKey);
			if (cached) {
				return cached;
			}
		}

		const result = await this.readScaledImageBuffer(endpoint, sourceMaxBytes, targetWidth, targetHeight, quality, format, interpolation, sourceFingerprint);
		if (thumbnailCacheKey) {
			void this.writeCachedImageThumbnail(thumbnailCacheKey, result);
		}
		return result;
	}

	private async readOriginalImageBuffer(endpoint: ITurboFileTransferEndpoint, sourceMaxBytes: number): Promise<IImageBufferResult> {
		const buffer = endpoint.kind === 'local'
			? await this.readLocalFileBuffer(endpoint.path, sourceMaxBytes)
			: await this.readRemoteFileBuffer(endpoint, sourceMaxBytes);
		if (getMimeType(endpoint.path) === 'image/bmp') {
			const bmp = tryCreateBmpPngVariant(buffer, 0, 0);
			if (bmp) {
				return bmp;
			}
		}
		const size = getImageSize(buffer);
		return {
			buffer,
			mime: getMimeType(endpoint.path),
			width: size?.width,
			height: size?.height,
			originalWidth: size?.width,
			originalHeight: size?.height
		};
	}

	private async readScaledImageBuffer(endpoint: ITurboFileTransferEndpoint, sourceMaxBytes: number, targetWidth: number, targetHeight: number, quality: number, format: 'jpeg' | 'png' | 'webp', interpolation: 'area' | 'lanczos', sourceFingerprint: IImageSourceFingerprint | undefined): Promise<IImageBufferResult> {
		const shouldTryRemoteTransform = endpoint.kind === 'ssh'
			&& !looksLikeWindowsPath(endpoint.path)
			&& (!sourceFingerprint || sourceFingerprint.size > REMOTE_DIRECT_READ_MAX_BYTES);
		if (shouldTryRemoteTransform) {
			const thumbnail = await this.tryReadRemoteThumbnailViaImageMagick(endpoint, targetWidth, targetHeight, quality, format, interpolation);
			if (thumbnail) {
				return thumbnail;
			}
		}

		const sourceBuffer = endpoint.kind === 'local'
			? await this.readLocalFileBuffer(endpoint.path, sourceMaxBytes)
			: await this.readRemoteFileBuffer(endpoint, sourceMaxBytes);
		const bmpSize = getBmpImageSize(sourceBuffer);
		let decoded: Electron.NativeImage | undefined;
		let sourceSize = bmpSize;
		if (!sourceSize) {
			try {
				decoded = nativeImage.createFromBuffer(sourceBuffer);
				sourceSize = decoded.isEmpty() ? undefined : decoded.getSize();
			} catch {
				// Preserve the original-image fallback for unsupported formats.
			}
		}
		const sourceMime = getMimeType(endpoint.path);
		if (sourceMime === 'image/bmp') {
			const bmp = tryCreateBmpPngVariant(sourceBuffer, targetWidth, targetHeight);
			if (bmp) {
				return bmp;
			}
		}
		if (sourceMime === 'image/bmp' && sourceBuffer.byteLength <= RAW_BMP_FAST_PATH_BYTES && shouldKeepOriginalImageSize(sourceSize, targetWidth, targetHeight)) {
			return {
				buffer: sourceBuffer,
				mime: sourceMime,
				width: sourceSize?.width,
				height: sourceSize?.height,
				originalWidth: sourceSize?.width,
				originalHeight: sourceSize?.height
			};
		}
		if (sourceSize && sourceSize.width > 0 && sourceSize.height > 0 && sourceSize.width < SMALL_IMAGE_DIM_LIMIT && sourceSize.height < SMALL_IMAGE_DIM_LIMIT) {
			return {
				buffer: sourceBuffer,
				mime: sourceMime,
				width: sourceSize.width,
				height: sourceSize.height,
				originalWidth: sourceSize.width,
				originalHeight: sourceSize.height
			};
		}
		try {
			const transformed = this.transformImageBuffer(sourceBuffer, endpoint.path, targetWidth, targetHeight, quality, format, decoded);
			return transformed;
		} catch (error) {
			if (sourceMime.startsWith('image/')) {
				return {
					buffer: sourceBuffer,
					mime: sourceMime,
					width: sourceSize?.width,
					height: sourceSize?.height,
					originalWidth: sourceSize?.width,
					originalHeight: sourceSize?.height
				};
			}
			throw error;
		}
	}

	private getImageSourceFingerprintFromOptions(options: ITurboFileReadImageOptions): IImageSourceFingerprint | undefined {
		const size = Number(options.sourceSize);
		const modified = Number(options.sourceModified);
		if (!Number.isFinite(size) || size < 0 || !Number.isFinite(modified) || modified <= 0) {
			return undefined;
		}
		return { size, modified };
	}

	private async getImageSourceFingerprint(endpoint: ITurboFileTransferEndpoint): Promise<IImageSourceFingerprint | undefined> {
		if (endpoint.kind === 'local') {
			const stat = await fsp.stat(endpoint.path);
			if (!stat.isFile()) {
				return undefined;
			}
			return {
				size: stat.size,
				modified: Math.round(stat.mtimeMs)
			};
		}

		return this.withDirectorySftp(endpoint, async sftp => {
			const stat = await this.remoteStat(sftp, endpoint.path);
			if (!stat.isFile()) {
				return undefined;
			}
			return {
				size: stat.size,
				modified: stat.mtime * 1000
			};
		});
	}

	private getImageThumbnailCacheKey(endpoint: ITurboFileTransferEndpoint, sourceFingerprint: IImageSourceFingerprint, width: number, height: number, quality: number, format: 'jpeg' | 'png' | 'webp', interpolation: 'area' | 'lanczos'): string {
		const endpointKey = endpoint.kind === 'local'
			? { kind: endpoint.kind, path: endpoint.path }
			: {
				kind: endpoint.kind,
				host: endpoint.connection?.host ?? '',
				port: endpoint.connection?.port || 22,
				username: endpoint.connection?.username ?? '',
				path: endpoint.path
			};
		return createHash('sha256').update(JSON.stringify({
			version: IMAGE_THUMBNAIL_CACHE_VERSION,
			endpoint: endpointKey,
			source: sourceFingerprint,
			width,
			height,
			quality,
			format,
			interpolation
		})).digest('hex');
	}

	private async readCachedImageThumbnail(cacheKey: string): Promise<IImageBufferResult | undefined> {
		const paths = this.getImageThumbnailCachePaths(cacheKey);
		try {
			const [metadataContent, buffer] = await Promise.all([
				fsp.readFile(paths.metadataPath, 'utf8'),
				fsp.readFile(paths.dataPath)
			]);
			const metadata = JSON.parse(metadataContent) as Partial<IImageThumbnailCacheMetadata>;
			if (metadata.version !== IMAGE_THUMBNAIL_CACHE_VERSION || metadata.size !== buffer.byteLength || typeof metadata.mime !== 'string') {
				return undefined;
			}
			const now = new Date();
			void fsp.utimes(paths.dataPath, now, now).catch(() => undefined);
			return {
				buffer,
				mime: metadata.mime,
				width: typeof metadata.width === 'number' ? metadata.width : undefined,
				height: typeof metadata.height === 'number' ? metadata.height : undefined,
				originalWidth: typeof metadata.originalWidth === 'number' ? metadata.originalWidth : undefined,
				originalHeight: typeof metadata.originalHeight === 'number' ? metadata.originalHeight : undefined
			};
		} catch {
			return undefined;
		}
	}

	private async writeCachedImageThumbnail(cacheKey: string, result: IImageBufferResult): Promise<void> {
		if (!result.buffer.byteLength || result.buffer.byteLength > IMAGE_THUMBNAIL_CACHE_MAX_ENTRY_BYTES) {
			return;
		}

		const paths = this.getImageThumbnailCachePaths(cacheKey);
		const metadata: IImageThumbnailCacheMetadata = {
			version: IMAGE_THUMBNAIL_CACHE_VERSION,
			mime: result.mime,
			size: result.buffer.byteLength,
			width: result.width,
			height: result.height,
			originalWidth: result.originalWidth,
			originalHeight: result.originalHeight,
			createdAt: Date.now()
		};
		try {
			await fsp.mkdir(dirname(paths.dataPath), { recursive: true });
			await Promise.all([
				fsp.writeFile(paths.dataPath, result.buffer),
				fsp.writeFile(paths.metadataPath, JSON.stringify(metadata))
			]);
			this.scheduleTrimImageThumbnailCache();
		} catch {
			// Thumbnail cache is purely an acceleration layer; failed writes must never block image loading.
		}
	}

	private getImageThumbnailCachePaths(cacheKey: string): { readonly dataPath: string; readonly metadataPath: string } {
		const bucket = cacheKey.slice(0, 2) || '00';
		const root = this.getImageThumbnailCacheRoot();
		return {
			dataPath: join(root, bucket, `${cacheKey}.bin`),
			metadataPath: join(root, bucket, `${cacheKey}.json`)
		};
	}

	private getImageThumbnailCacheRoot(): string {
		try {
			return join(app.getPath('userData'), 'turbofile-image-cache', `v${IMAGE_THUMBNAIL_CACHE_VERSION}`);
		} catch {
			return join(tmpdir(), 'turbofile-image-cache', `v${IMAGE_THUMBNAIL_CACHE_VERSION}`);
		}
	}

	private scheduleTrimImageThumbnailCache(): void {
		if (this.imageThumbnailCacheTrimPromise) {
			return;
		}
		this.imageThumbnailCacheTrimPromise = this.trimImageThumbnailCache()
			.finally(() => {
				this.imageThumbnailCacheTrimPromise = undefined;
			});
	}

	private async trimImageThumbnailCache(): Promise<void> {
		const root = this.getImageThumbnailCacheRoot();
		const entries: Array<{ readonly dataPath: string; readonly metadataPath: string; readonly size: number; readonly mtimeMs: number }> = [];
		const visit = async (directory: string): Promise<void> => {
			let children: Array<{ readonly name: string; isDirectory(): boolean; isFile(): boolean }>;
			try {
				children = await fsp.readdir(directory, { withFileTypes: true });
			} catch {
				return;
			}
			for (const child of children) {
				const childPath = join(directory, child.name);
				if (child.isDirectory()) {
					await visit(childPath);
					continue;
				}
				if (!child.isFile() || !child.name.endsWith('.bin')) {
					continue;
				}
				const stat = await fsp.stat(childPath).catch(() => undefined);
				if (!stat) {
					continue;
				}
				entries.push({
					dataPath: childPath,
					metadataPath: join(directory, `${child.name.slice(0, -4)}.json`),
					size: stat.size,
					mtimeMs: stat.mtimeMs
				});
			}
		};

		await visit(root);
		let totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
		if (totalBytes <= IMAGE_THUMBNAIL_CACHE_MAX_BYTES) {
			return;
		}

		entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
		for (const entry of entries) {
			if (totalBytes <= IMAGE_THUMBNAIL_CACHE_MAX_BYTES) {
				break;
			}
			await Promise.all([
				fsp.rm(entry.dataPath, { force: true }).catch(() => undefined),
				fsp.rm(entry.metadataPath, { force: true }).catch(() => undefined)
			]);
			totalBytes -= entry.size;
		}
	}

	private async tryReadRemoteThumbnailViaImageMagick(endpoint: ITurboFileTransferEndpoint, width: number, height: number, quality: number, format: 'jpeg' | 'png' | 'webp', interpolation: 'area' | 'lanczos'): Promise<IImageBufferResult | undefined> {
		if (!endpoint.connection || (!width && !height)) {
			return undefined;
		}

		const tool = await this.getRemoteImageTool(endpoint);
		if (!tool) {
			return undefined;
		}

		const geometry = buildImageGeometry(width, height);
		if (!geometry) {
			return undefined;
		}

		// Always emit JPEG (or PNG when explicitly requested) from the remote transform, never WebP.
		// Some servers' ImageMagick WebP delegate produced byte streams that passed a shallow magic
		// check but that this build's Chromium <img> decoder rejected ("Failed to load image") for
		// certain sources (e.g. super-resolution PNGs), while small images that take the local
		// nativeImage path (JPEG/PNG output) always rendered. JPEG decodes universally and is
		// verifiable via nativeImage, so it removes that whole failure class.
		const effectiveFormat: 'jpeg' | 'png' = format === 'png' ? 'png' : 'jpeg';
		// `[0]` selects the first page of a multi-page TIFF; without it ImageMagick would stream every
		// page and produce an undecodable multi-frame JPEG.
		const lowerPath = endpoint.path.toLowerCase();
		const frame = lowerPath.endsWith('.tif') || lowerPath.endsWith('.tiff') ? '[0]' : '';
		const source = `${quotePosixShellArg(endpoint.path)}${frame}`;
		const thumbnail = ` -thumbnail ${quotePosixShellArg(geometry)}`;
		const filter = interpolation === 'lanczos' ? ' -filter Lanczos' : '';
		const qualityOption = effectiveFormat === 'png' ? '' : ` -quality ${quality}`;
		const outputFormat = effectiveFormat === 'png' ? 'png:-' : 'jpg:-';
		const mime = effectiveFormat === 'png' ? 'image/png' : 'image/jpeg';
		const command = `${tool} ${source}${thumbnail}${filter} -strip${qualityOption} ${outputFormat}`;

		try {
			const buffer = await this.withDirectorySshClient(endpoint, client => this.execRemoteBytes(client, command, { timeoutMs: REMOTE_IMAGE_THUMBNAIL_TIMEOUT_MS }));
			assertImageBuffer(buffer, mime);
			const size = getImageSize(buffer);
			if (!size) {
				// The header looked valid but nativeImage (same decoder family as the renderer's <img>)
				// could not actually decode the bytes — truncated output, a timeout cutting the stream
				// short, or an incompatible encoder. Reject so the caller falls back to the local
				// download + transform path, which is guaranteed renderable, instead of handing the
				// renderer an <img> source it cannot decode.
				throw new Error('Remote thumbnail produced an undecodable image.');
			}
			return {
				buffer,
				mime,
				width: size.width,
				height: size.height
			};
		} catch (error) {
			// A single corrupt/unsupported image should not disable thumbnail acceleration for
			// the entire SSH device; keep the tool cache intact and fall back for this image only.
			return undefined;
		}
	}

	private async getRemoteImageTool(endpoint: ITurboFileTransferEndpoint): Promise<'magick' | 'convert' | undefined> {
		if (!endpoint.connection) {
			return undefined;
		}

		const cacheKey = this.getRemoteImageToolCacheKey(endpoint.connection);
		const cached = this.remoteImageToolCache.get(cacheKey);
		const now = Date.now();
		if (cached && (now - cached.checkedAt) < REMOTE_IMAGE_TOOL_CACHE_TTL_MS) {
			return cached.tool;
		}
		const pending = this.remoteImageToolPending.get(cacheKey);
		if (pending) {
			return pending;
		}

		const probe = this.resolveRemoteImageTool(endpoint, cacheKey, now);
		this.remoteImageToolPending.set(cacheKey, probe);
		try {
			return await probe;
		} finally {
			if (this.remoteImageToolPending.get(cacheKey) === probe) {
				this.remoteImageToolPending.delete(cacheKey);
			}
		}
	}

	private async resolveRemoteImageTool(endpoint: ITurboFileTransferEndpoint, cacheKey: string, checkedAt: number): Promise<'magick' | 'convert' | undefined> {
		let output = '';
		try {
			await this.withDirectorySshClient(endpoint, client => this.execRemote(client, `command -v magick >/dev/null 2>&1 && printf magick || (command -v convert >/dev/null 2>&1 && printf convert)`, {
				onStdout: chunk => {
					output += chunk;
				}
			}));
			const normalized = output.trim() === 'convert' ? 'convert' : output.trim() === 'magick' ? 'magick' : undefined;
			this.remoteImageToolCache.set(cacheKey, { checkedAt, tool: normalized });
			return normalized;
		} catch {
			this.remoteImageToolCache.set(cacheKey, { checkedAt, tool: undefined });
			return undefined;
		}
	}

	private getRemoteImageToolCacheKey(options: ITurboFileSshConnectionOptions): string {
		return JSON.stringify({
			host: options.host,
			port: options.port || 22,
			username: options.username
		});
	}

	private openRemoteCommandStream(client: ISSHClient, command: string, context: string, drainStdout = false, progressId?: string, channelOpenTimeoutMs = REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS): Promise<{ readonly stream: ISSHExecStream; readonly close: Promise<void> }> {
		this.throwIfTransferCanceled(progressId);
		return new Promise((resolve, reject) => {
			let settled = false;
			let unregisterCancel: () => void = () => undefined;
			let channelTimeout: ReturnType<typeof setTimeout> | undefined;
			const finishOpen = (callback: () => void): boolean => {
				if (settled) {
					return false;
				}
				settled = true;
				if (channelTimeout) {
					clearTimeout(channelTimeout);
				}
				unregisterCancel();
				client.off('close', onClientClose);
				client.off('error', onClientError);
				callback();
				return true;
			};
			const onClientClose = (): void => { finishOpen(() => reject(this.isTransferCanceled(progressId) ? new TurboFileTransferCanceledError() : new Error(`${context}: SSH connection closed while opening the command channel.`))); };
			const onClientError = (error: Error): void => { finishOpen(() => reject(error)); };
			client.on('close', onClientClose);
			client.on('error', onClientError);
			unregisterCancel = this.registerTransferCancelHandler(progressId, async () => {
				await abortSshClientAndWait(client);
				finishOpen(() => reject(new TurboFileTransferCanceledError()));
			});
			if (this.isTransferCanceled(progressId)) {
				finishOpen(() => reject(new TurboFileTransferCanceledError()));
				return;
			}
			if (channelOpenTimeoutMs > 0) {
				channelTimeout = setTimeout(() => {
					finishOpen(() => reject(new Error(`${context} timed out while waiting for an SSH exec channel.`)));
				}, channelOpenTimeoutMs);
			}
			try {
				client.exec(command, (error, stream) => {
					if (settled) {
						if (stream) {
							try {
								stream.close?.();
							} catch {
								// Best-effort cleanup only.
							}
							try {
								if (typeof stream.destroy === 'function') {
									stream.destroy();
								}
							} catch {
								// Best-effort cleanup only.
							}
						}
						return;
					}
					finishOpen(() => {
						if (error) {
							reject(error);
							return;
						}

						let stderr = '';
						let closeSettled = false;
						const close = new Promise<void>((closeResolve, closeReject) => {
							const finish = (callback: () => void): void => {
								if (closeSettled) {
									return;
								}
								closeSettled = true;
								callback();
							};
							stream.stderr.on('data', data => {
								stderr += data.toString();
							});
							if (drainStdout) {
								stream.on('data', () => undefined);
							}
							stream.on('error', err => finish(() => closeReject(err)));
							stream.on('close', code => {
								if (code === 0) {
									finish(() => closeResolve());
									return;
								}
								finish(() => closeReject(new Error(formatTransferProcessFailure(context, code, stderr))));
							});
						});
						close.catch(() => undefined);
						resolve({ stream, close });
					});
				});
			} catch (error) {
				finishOpen(() => reject(error));
			}
		});
	}

	private async relayRemoteStreamsWithWatchdog(source: { readonly stream: ISSHExecStream; readonly close: Promise<void> }, target: { readonly stream: ISSHExecStream; readonly close: Promise<void> }, onDelta: (delta: number, downloadedBytes: number) => void, progressId?: string, input?: Uint8Array): Promise<void> {
		const abort = async (): Promise<void> => {
			await Promise.allSettled([abortSshExecStreamAndWait(source.stream), abortSshExecStreamAndWait(target.stream)]);
		};
		const watchdog = new TurboFileOperationWatchdog(() => void abort());
		const unregisterCancel = this.registerTransferCancelHandler(progressId, () => {
			watchdog.fail(new TurboFileTransferCanceledError());
			return abort();
		});
		try {
			this.throwIfTransferCanceled(progressId);
			await watchdog.run(async reportActivity => {
				const received = new TurboFileTarPayloadCounter();
				const forwarded = new TurboFileTarPayloadCounter();
				const meter = new Transform({
					highWaterMark: 4 * 1024 * 1024,
					transform(chunk: Buffer, _encoding, callback) {
						received.accept(chunk);
						reportActivity();
						callback(null, chunk);
					}
				});
				meter.on('data', (chunk: Buffer) => {
					const before = forwarded.bytes;
					forwarded.accept(chunk);
					if (forwarded.bytes > before) {
						onDelta(forwarded.bytes - before, received.bytes);
					}
				});
				const archivePipeline = pipeline(source.stream as unknown as NodeJS.ReadableStream, meter, target.stream as unknown as NodeJS.WritableStream);
				const inputWrite = input ? writeInputToWritableStream(source.stream, input, 'tar relay path list') : Promise.resolve();
				await Promise.all([archivePipeline, inputWrite, source.close, target.close]);
			}, REMOTE_DIRECTORY_TRANSFER_INACTIVITY_TIMEOUT_MS, localize('turbofile.tarRelayTimeout', 'Tar relay timed out without stream progress.'));
		} catch (error) {
			await abort();
			throw error;
		} finally {
			unregisterCancel();
			watchdog.fail(new Error(localize('turbofile.tarRelayClosed', 'Tar relay connection closed.')));
		}
	}

	private transformImageBuffer(buffer: Buffer, path: string, targetWidth: number, targetHeight: number, quality: number, format: 'jpeg' | 'png' | 'webp', decoded?: Electron.NativeImage): IImageBufferResult {
		const image = decoded ?? nativeImage.createFromBuffer(buffer);
		if (image.isEmpty()) {
			throw new Error('Unsupported image format.');
		}

		const sourceSize = image.getSize();
		if (!sourceSize.width || !sourceSize.height) {
			throw new Error('Unable to read image dimensions.');
		}

		const resized = this.resizeNativeImage(image, sourceSize, targetWidth, targetHeight);
		const outputFormat = format === 'png' ? 'png' : 'jpeg';
		const output = outputFormat === 'png'
			? resized.toPNG()
			: resized.toJPEG(quality);
		const outputSize = resized.getSize();
		return {
			buffer: output,
			mime: outputFormat === 'png' ? 'image/png' : 'image/jpeg',
			width: outputSize.width,
			height: outputSize.height,
			originalWidth: sourceSize.width,
			originalHeight: sourceSize.height
		};
	}

	private resizeNativeImage(image: Electron.NativeImage, sourceSize: Electron.Size, targetWidth: number, targetHeight: number): Electron.NativeImage {
		let width = targetWidth;
		let height = targetHeight;
		if (!width && !height) {
			return image;
		}
		if (!width) {
			width = Math.max(1, Math.round(sourceSize.width * (height / sourceSize.height)));
		}
		if (!height) {
			height = Math.max(1, Math.round(sourceSize.height * (width / sourceSize.width)));
		}

		const ratio = Math.min(width / sourceSize.width, height / sourceSize.height, 1);
		if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
			return image;
		}

		return image.resize({
			width: Math.max(1, Math.round(sourceSize.width * ratio)),
			height: Math.max(1, Math.round(sourceSize.height * ratio)),
			quality: 'best'
		});
	}

	private execRemote(client: ISSHClient, command: string, options: IRemoteExecOptions = {}): Promise<void> {
		this.throwIfTransferCanceled(options.progressId);
		if (options.token?.isCancellationRequested) {
			return Promise.reject(new Error('Remote command canceled.'));
		}
		return new Promise((resolve, reject) => {
			let settled = false;
			let totalTimeout: ReturnType<typeof setTimeout> | undefined;
			let channelTimeout: ReturnType<typeof setTimeout> | undefined;
			let inactivityTimer: ReturnType<typeof setInterval> | undefined;
			let streamRef: ISSHExecStream | undefined;
			let unregisterCancel: (() => void) | undefined;
			let tokenListener: IDisposable | undefined;
			let lastStreamActivityAt = Date.now();
			const finish = (callback: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				client.off('close', onClientClose);
				client.off('error', onClientError);
				unregisterCancel?.();
				tokenListener?.dispose();
				if (totalTimeout) {
					clearTimeout(totalTimeout);
					totalTimeout = undefined;
				}
				if (channelTimeout) {
					clearTimeout(channelTimeout);
					channelTimeout = undefined;
				}
				if (inactivityTimer) {
					clearInterval(inactivityTimer);
					inactivityTimer = undefined;
				}
				callback();
			};
			const onClientClose = (): void => finish(() => reject(this.isTransferCanceled(options.progressId) ? new TurboFileTransferCanceledError() : new Error(localize('turbofile.execConnectionClosed', 'SSH connection closed while waiting for the remote command.'))));
			const onClientError = (error: Error): void => finish(() => reject(error));
			client.on('close', onClientClose);
			client.on('error', onClientError);
			const closeStream = (): void => {
				try {
					streamRef?.close?.();
				} catch {
					// Best-effort cleanup only.
				}
				try {
					streamRef?.destroy?.();
				} catch {
					// Best-effort cleanup only.
				}
			};
			let aborting = false;
			const abort = (error: Error): void => {
				if (aborting || settled) {
					return;
				}
				aborting = true;
				if (options.beforeAbort) {
					void options.beforeAbort().then(() => {
						closeStream();
						finish(() => reject(error));
					}, failure => finish(() => reject(failure)));
				} else {
					closeStream();
					finish(() => reject(error));
				}
			};
			// Register before exec so cancellation during a pending channel grant also settles.
			// Owned native commands delegate cancellation to withOwnedRemoteProcess instead.
			if (options.progressId) {
				unregisterCancel = this.registerTransferCancelHandler(options.progressId, async () => {
					await Promise.allSettled([abortSshExecStreamAndWait(streamRef), abortSshClientAndWait(client)]);
					finish(() => reject(new TurboFileTransferCanceledError()));
				});
			}
			if (options.token) {
				tokenListener = options.token.onCancellationRequested(() => {
					closeStream();
					finish(() => reject(new Error('Remote command canceled.')));
				});
			}
			if (options.timeoutMs && options.timeoutMs > 0) {
				totalTimeout = setTimeout(() => {
					abort(new Error(`Remote command timed out after ${options.timeoutMs} ms.`));
				}, options.timeoutMs);
			}
			channelTimeout = setTimeout(() => {
				abort(new Error(`Remote command channel did not open within ${REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS} ms.`));
			}, Math.min(REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS, options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS));
			client.exec(command, (error, stream) => {
				if (error) {
					if (error.message === 'Unable to exec' || error.message === 'Channel is not open' || error.message === 'No free channels available' || error.message.startsWith('(SSH) Channel open failure:')) {
						options.onExit?.();
					}
					finish(() => reject(error));
					return;
				}
				if (settled) {
					try { stream.close?.(); } catch { /* Best-effort late-channel cleanup. */ }
					try { stream.destroy?.(); } catch { /* Best-effort late-channel cleanup. */ }
					return;
				}
				if (channelTimeout) {
					clearTimeout(channelTimeout);
					channelTimeout = undefined;
				}
				streamRef = stream;
				let stderr = '';
				if (options.inactivityTimeoutMs && options.inactivityTimeoutMs > 0) {
					inactivityTimer = setInterval(() => {
						const externalActivityAt = options.getActivityTime?.() ?? 0;
						const lastActivityAt = Math.max(lastStreamActivityAt, externalActivityAt);
						if (Date.now() - lastActivityAt <= options.inactivityTimeoutMs!) {
							return;
						}
						abort(new Error(options.inactivityMessage ?? `Remote command produced no progress for ${options.inactivityTimeoutMs} ms.`));
					}, DIRECT_TRANSFER_STALL_CHECK_INTERVAL_MS);
				}
				stream.on('data', data => {
					// Drain stdout so remote commands can finish reliably.
					if (settled) {
						return;
					}
					lastStreamActivityAt = Date.now();
					options.onStdout?.(data.toString());
				});
				stream.stderr.on('data', data => {
					if (settled) {
						return;
					}
					lastStreamActivityAt = Date.now();
					const chunk = data.toString();
					stderr += chunk;
					options.onStderr?.(chunk);
				});
				stream.on('error', error => {
					abort(this.isTransferCanceled(options.progressId) ? new TurboFileTransferCanceledError() : error);
				});
				stream.on('close', code => {
					if (typeof code === 'number') {
						options.onExit?.();
					}
					if (this.isTransferCanceled(options.progressId)) {
						finish(() => reject(new TurboFileTransferCanceledError()));
						return;
					}
					if (code === 0) {
						finish(() => resolve());
						return;
					}
					finish(() => reject(new Error((options.filterStderr?.(stderr) ?? stderr).trim() || `Remote command failed with exit code ${code ?? 'unknown'}.`)));
				});
				if (options.input) {
					stream.end(Buffer.from(options.input));
				}
			});
		});
	}

	private execRemoteBytes(client: ISSHClient, command: string, options: IRemoteExecOptions = {}): Promise<Buffer> {
		this.throwIfTransferCanceled(options.progressId);
		if (options.token?.isCancellationRequested) {
			return Promise.reject(new Error('Remote command canceled.'));
		}
		return new Promise((resolve, reject) => {
			let settled = false;
			let totalTimeout: ReturnType<typeof setTimeout> | undefined;
			let channelTimeout: ReturnType<typeof setTimeout> | undefined;
			let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
			let activeStream: ISSHExecStream | undefined;
			let unregisterCancel: (() => void) | undefined;
			let tokenListener: IDisposable | undefined;
			const clearTimers = () => {
				if (totalTimeout) {
					clearTimeout(totalTimeout);
					totalTimeout = undefined;
				}
				if (inactivityTimer) {
					clearTimeout(inactivityTimer);
					inactivityTimer = undefined;
				}
				if (channelTimeout) {
					clearTimeout(channelTimeout);
					channelTimeout = undefined;
				}
			};
			const finish = (callback: () => void) => {
				if (settled) {
					return;
				}
				settled = true;
				client.off('close', onClientClose);
				client.off('error', onClientError);
				clearTimers();
				unregisterCancel?.();
				tokenListener?.dispose();
				callback();
			};
			const onClientClose = (): void => finish(() => reject(this.isTransferCanceled(options.progressId) ? new TurboFileTransferCanceledError() : new Error(localize('turbofile.execConnectionClosed', 'SSH connection closed while waiting for the remote command.'))));
			const onClientError = (error: Error): void => finish(() => reject(error));
			client.on('close', onClientClose);
			client.on('error', onClientError);
			const abort = (message: string) => {
				const stream = activeStream;
				try {
					stream?.close?.();
				} catch {
					// Best-effort: older ssh2 channel typings may not expose close.
				}
				try {
					stream?.destroy?.();
				} catch {
					// Best-effort cleanup only.
				}
				finish(() => reject(new Error(message)));
			};
			if (options.progressId) {
				unregisterCancel = this.registerTransferCancelHandler(options.progressId, async () => {
					await Promise.allSettled([abortSshExecStreamAndWait(activeStream), abortSshClientAndWait(client)]);
					finish(() => reject(new TurboFileTransferCanceledError()));
				});
			}
			if (options.token) {
				tokenListener = options.token.onCancellationRequested(() => abort('Remote command canceled.'));
			}
			// An inactivity timeout (reset on every chunk) keeps a long but actively-streaming command
			// alive — a `find` listing a directory of tens of thousands of files streams output the whole
			// time and must not be killed by a fixed total-duration cap, which previously forced a fall
			// back to the much slower per-batch SFTP readdir and ultimately a "read timed out" failure.
			const armInactivity = () => {
				if (!options.inactivityTimeoutMs || options.inactivityTimeoutMs <= 0) {
					return;
				}
				if (inactivityTimer) {
					clearTimeout(inactivityTimer);
				}
				inactivityTimer = setTimeout(() => abort(options.inactivityMessage ?? `Remote command produced no output for ${options.inactivityTimeoutMs} ms.`), options.inactivityTimeoutMs);
			};
			// Arm the timeouts BEFORE calling exec so a stalled channel grant can never hang forever.
			// When the connection's MaxSessions pool is momentarily exhausted, ssh2 may not invoke the
			// exec callback at all — with the timers armed only inside that callback (as before) the
			// promise never settled, which left directory listings stuck waiting until the
			// window was reopened. Arming here bounds the whole operation, including the channel wait.
			if (options.timeoutMs && options.timeoutMs > 0) {
				totalTimeout = setTimeout(() => abort(`Remote command timed out after ${options.timeoutMs} ms.`), options.timeoutMs);
			}
			channelTimeout = setTimeout(() => abort(`Remote command channel did not open within ${REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS} ms.`), Math.min(REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS, options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS));
			client.exec(command, (error, stream) => {
				if (error) {
					finish(() => reject(error));
					return;
				}
				// If a timeout already aborted this operation, immediately release the channel that was
				// granted late instead of leaking it — a leaked channel would make MaxSessions exhaustion
				// (the very cause of the stall) progressively worse.
				if (settled) {
					try {
						stream.close?.();
					} catch {
						// Best-effort cleanup only.
					}
					try {
						stream.destroy?.();
					} catch {
						// Best-effort cleanup only.
					}
					return;
				}
				if (channelTimeout) {
					clearTimeout(channelTimeout);
					channelTimeout = undefined;
				}
				activeStream = stream;

				const chunks: Buffer[] = [];
				let stderr = '';
				// Reset the inactivity clock now that the channel is live and output can begin streaming.
				armInactivity();
				stream.on('data', data => {
					armInactivity();
					chunks.push(typeof data === 'string' ? Buffer.from(data) : data);
				});
				stream.stderr.on('data', data => {
					armInactivity();
					const chunk = data.toString();
					stderr += chunk;
					options.onStderr?.(chunk);
				});
				stream.on('error', error => abort(this.isTransferCanceled(options.progressId) ? TRANSFER_CANCELED_MESSAGE : error.message));
				stream.on('close', code => {
					if (this.isTransferCanceled(options.progressId)) {
						finish(() => reject(new TurboFileTransferCanceledError()));
						return;
					}
					if (code === 0) {
						finish(() => resolve(Buffer.concat(chunks)));
						return;
					}
					finish(() => reject(new TurboFileRemoteCommandExitError(stderr.trim() || `Remote command failed with exit code ${code ?? 'unknown'}.`)));
				});
			});
		});
	}

	/**
	 * Runs a remote command, writing `input` to its stdin in one shot. Used to feed a NUL-delimited
	 * path list to `xargs -0 rm` so deleting any number of files is a single SSH round trip — xargs
	 * batches the removals server-side, so it never hits the shell argument-length limit.
	 */
	private execRemoteWithInput(client: ISSHClient, command: string, input: Uint8Array, options: IRemoteExecOptions = {}): Promise<Buffer> {
		this.throwIfTransferCanceled(options.progressId);
		return new Promise((resolve, reject) => {
			let settled = false;
			let totalTimeout: ReturnType<typeof setTimeout> | undefined;
			let channelTimeout: ReturnType<typeof setTimeout> | undefined;
			let inactivityTimeout: ReturnType<typeof setTimeout> | undefined;
			let activeStream: ISSHExecStream | undefined;
			let unregisterCancel: (() => void) | undefined;
			const finish = (callback: () => void) => {
				if (settled) {
					return;
				}
				settled = true;
				client.off('close', onClientClose);
				client.off('error', onClientError);
				if (totalTimeout) {
					clearTimeout(totalTimeout);
					totalTimeout = undefined;
				}
				if (channelTimeout) {
					clearTimeout(channelTimeout);
					channelTimeout = undefined;
				}
				if (inactivityTimeout) {
					clearTimeout(inactivityTimeout);
					inactivityTimeout = undefined;
				}
				unregisterCancel?.();
				callback();
			};
			const onClientClose = (): void => finish(() => reject(this.isTransferCanceled(options.progressId) ? new TurboFileTransferCanceledError() : new Error(localize('turbofile.execConnectionClosed', 'SSH connection closed while waiting for the remote command.'))));
			const onClientError = (error: Error): void => finish(() => reject(error));
			client.on('close', onClientClose);
			client.on('error', onClientError);
			const closeStream = (): void => {
				try { activeStream?.close?.(); } catch { /* Best-effort cleanup only. */ }
				try { activeStream?.destroy?.(); } catch { /* Best-effort cleanup only. */ }
			};
			let aborting = false;
			const abort = (error: Error): void => {
				if (aborting || settled) {
					return;
				}
				aborting = true;
				if (options.beforeAbort) {
					void options.beforeAbort().then(() => {
						closeStream();
						finish(() => reject(error));
					}, failure => finish(() => reject(failure)));
				} else {
					closeStream();
					finish(() => reject(error));
				}
			};
			if (options.progressId) {
				unregisterCancel = this.registerTransferCancelHandler(options.progressId, async () => {
					await Promise.allSettled([abortSshExecStreamAndWait(activeStream), abortSshClientAndWait(client)]);
					finish(() => reject(new TurboFileTransferCanceledError()));
				});
			}
			if (options.timeoutMs && options.timeoutMs > 0) {
				totalTimeout = setTimeout(() => {
					abort(new Error(`Remote command timed out after ${options.timeoutMs} ms.`));
				}, options.timeoutMs);
			}
			channelTimeout = setTimeout(() => {
				abort(new Error(`Remote command channel did not open within ${REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS} ms.`));
			}, Math.min(REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS, options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : REMOTE_EXEC_CHANNEL_OPEN_TIMEOUT_MS));
			client.exec(command, (error, stream) => {
				if (error) {
					if (error.message === 'Unable to exec' || error.message === 'Channel is not open' || error.message === 'No free channels available' || error.message.startsWith('(SSH) Channel open failure:')) {
						options.onExit?.();
					}
					finish(() => reject(error));
					return;
				}
				if (settled) {
					try { stream.close?.(); } catch { /* Best-effort late-channel cleanup. */ }
					try { stream.destroy?.(); } catch { /* Best-effort late-channel cleanup. */ }
					return;
				}
				if (channelTimeout) {
					clearTimeout(channelTimeout);
					channelTimeout = undefined;
				}
				activeStream = stream;
				const chunks: Buffer[] = [];
				let stderr = '';
				let lastActivityAt = Date.now();
				const armInactivityTimeout = (): void => {
					if (!options.inactivityTimeoutMs || options.inactivityTimeoutMs <= 0 || settled) {
						return;
					}
					if (inactivityTimeout) {
						clearTimeout(inactivityTimeout);
					}
					lastActivityAt = Date.now();
					const checkActivity = (): void => {
						if (settled) {
							return;
						}
						const remaining = options.inactivityTimeoutMs! - (Date.now() - Math.max(lastActivityAt, options.getActivityTime?.() ?? 0));
						if (remaining > 0) {
							inactivityTimeout = setTimeout(checkActivity, remaining);
							return;
						}
						abort(new Error(options.inactivityMessage ?? `Remote command produced no output for ${options.inactivityTimeoutMs} ms.`));
					};
					inactivityTimeout = setTimeout(checkActivity, options.inactivityTimeoutMs);
				};
				armInactivityTimeout();
				stream.on('data', data => {
					if (settled) {
						return;
					}
					armInactivityTimeout();
					chunks.push(typeof data === 'string' ? Buffer.from(data) : data);
					try {
						options.onStdout?.(data.toString());
					} catch (error) {
						abort(error instanceof Error ? error : new Error(String(error)));
					}
				});
				stream.stderr.on('data', data => {
					if (settled) {
						return;
					}
					armInactivityTimeout();
					const chunk = data.toString();
					stderr += chunk;
					try {
						options.onStderr?.(chunk);
					} catch (error) {
						abort(error instanceof Error ? error : new Error(String(error)));
					}
				});
				stream.on('error', error => {
					abort(this.isTransferCanceled(options.progressId) ? new TurboFileTransferCanceledError() : error);
				});
				stream.on('close', code => {
					if (typeof code === 'number') {
						options.onExit?.();
					}
					if (this.isTransferCanceled(options.progressId)) {
						finish(() => reject(new TurboFileTransferCanceledError()));
						return;
					}
					if (code === 0) {
						finish(() => resolve(Buffer.concat(chunks)));
						return;
					}
					finish(() => reject(new Error((options.filterStderr?.(stderr) ?? stderr).trim() || `Remote command failed with exit code ${code ?? 'unknown'}.`)));
				});
				stream.end(Buffer.from(input));
			});
		});
	}

	private parseRsyncProgressSnapshot(chunk: string): IRsyncProgressSnapshot | undefined {
		let parsed: IRsyncProgressSnapshot | undefined;
		const progressPattern = /(?:^|[\r\n])\s*([0-9][0-9., ]*)\s+([0-9]{1,3})%/g;
		const speedPattern = /([0-9]+(?:[.,][0-9]+)?)\s*([kmgtpe]?)(?:i?B|bytes?)\/s/gi;
		const toCheckPattern = /(?:to-(?:check|chk)|ir-chk)=(\d+)\/(\d+)/g;
		const transferIndexPattern = /xfr#(\d+)/g;
		let hasParsedMetric = false;
		let match: RegExpExecArray | null;
		while ((match = progressPattern.exec(chunk)) !== null) {
			const bytes = Number(match[1].replace(/[^0-9]/g, ''));
			const percent = Number(match[2]);
			if (Number.isFinite(bytes)) {
				hasParsedMetric = true;
				parsed = {
					bytes,
					...(Number.isFinite(percent) ? { percent } : {})
				};
			}
		}
		let speedMatch: RegExpExecArray | null;
		while ((speedMatch = speedPattern.exec(chunk)) !== null) {
			const speedBytesPerSecond = parseRsyncSpeedBytesPerSecond(speedMatch[1], speedMatch[2]);
			if (speedBytesPerSecond !== undefined) {
				hasParsedMetric = true;
				parsed = parsed ?? {};
				parsed = {
					...parsed,
					speedBytesPerSecond
				};
			}
		}
		let toCheckMatch: RegExpExecArray | null;
		while ((toCheckMatch = toCheckPattern.exec(chunk)) !== null) {
			const toCheck = Number(toCheckMatch[1]);
			const totalChecks = Number(toCheckMatch[2]);
			if (Number.isFinite(toCheck) && Number.isFinite(totalChecks)) {
				hasParsedMetric = true;
				parsed = parsed ?? { bytes: 0 };
				parsed = {
					...parsed,
					toCheck,
					totalChecks
				};
			}
		}
		let transferIndexMatch: RegExpExecArray | null;
		while ((transferIndexMatch = transferIndexPattern.exec(chunk)) !== null) {
			const transferIndex = Number(transferIndexMatch[1]);
			if (Number.isFinite(transferIndex)) {
				hasParsedMetric = true;
				parsed = parsed ?? { bytes: 0 };
				parsed = {
					...parsed,
					transferIndex
				};
			}
		}
		return hasParsedMetric ? parsed : undefined;
	}

	private async readRemoteDirectoryWithFallback(sftp: ISFTPWrapper, client: ISSHClient, options: ITurboFileSshConnectionOptions, remotePath: string, namesOnly = false): Promise<IRemoteDirectoryReadResult> {
		if (isTurboFileSftpHome(options, remotePath)) {
			return { path: remotePath, entries: await this.readRemoteDirectory(sftp, remotePath) };
		}
		try {
			return { path: remotePath, entries: await this.readRemoteDirectoryFast(client, sftp, remotePath, namesOnly) };
		} catch (firstError) {
			for (const fallbackPath of getRemoteDirectoryFallbackPaths(options, remotePath)) {
				try {
					return { path: fallbackPath, entries: await this.readRemoteDirectory(sftp, fallbackPath) };
				} catch {
					// Try the next SFTP-visible spelling for devices with chrooted home paths.
				}
			}
			throw firstError;
		}
	}

	private async readRemoteDirectoryFastCommand(client: ISSHClient, remotePath: string, namesOnly = false): Promise<ISFTPFileEntry[]> {
		// Bound by inactivity, not total duration: a `find` over a directory with tens of thousands
		// of entries streams output for many seconds and must be allowed to finish. Only callers decide
		// whether to fall back to slow SFTP readdir.
		const command = namesOnly ? buildPosixNamesAndTypesListCommand(remotePath) : buildPosixFastDirectoryListCommand(remotePath);
		return this.parseFastRemoteDirectoryEntries(await this.execRemoteBytes(client, command, {
			inactivityTimeoutMs: REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS,
			inactivityMessage: `Remote directory read produced no output for ${REMOTE_DIRECTORY_READ_INACTIVITY_TIMEOUT_MS} ms: ${remotePath}`,
			timeoutMs: REMOTE_DIRECTORY_READ_MAX_TIMEOUT_MS
		}), namesOnly);
	}

	private async readRemoteDirectoryFast(client: ISSHClient, sftp: ISFTPWrapper, remotePath: string, namesOnly = false): Promise<ISFTPFileEntry[]> {
		try {
			return await this.readRemoteDirectoryFastCommand(client, remotePath, namesOnly);
		} catch {
			return this.readRemoteDirectory(sftp, remotePath);
		}
	}

	private parseFastRemoteDirectoryEntries(output: Buffer, namesOnly = false): ISFTPFileEntry[] {
		const text = output.toString('utf8');
		if (!text) {
			return [];
		}

		const parts = text.split('\0');
		const entries: ISFTPFileEntry[] = [];
		const stride = namesOnly ? 2 : 4;
		for (let index = 0; index + stride - 1 < parts.length; index += stride) {
			const filename = parts[index];
			if (!filename || filename === '.' || filename === '..') {
				continue;
			}
			const kind = parts[index + 1];
			const size = namesOnly ? 0 : Number(parts[index + 2]);
			const modifiedSeconds = namesOnly ? 0 : Number(parts[index + 3]);
			const type: TurboFileFileType = kind === 'd' ? 'directory' : kind === 'f' ? 'file' : kind === 'l' ? 'symlink' : 'unknown';
			entries.push({
				filename,
				longname: type === 'directory' ? 'd' : type === 'symlink' ? 'l' : '-',
				attrs: createFastDirectoryEntryStats(type, Number.isFinite(size) ? size : 0, Number.isFinite(modifiedSeconds) ? Math.floor(modifiedSeconds) : 0)
			});
		}
		return entries;
	}

	private readRemoteDirectory(sftp: ISFTPWrapper, remotePath: string): Promise<ISFTPFileEntry[]> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.readdir(remotePath, (error, list) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(list);
			});
		}), REMOTE_DIRECTORY_READ_TIMEOUT_MS, `Remote directory read timed out after ${REMOTE_DIRECTORY_READ_TIMEOUT_MS} ms: ${remotePath}`);
	}

	private async getRemotePathSize(sftp: ISFTPWrapper, remotePath: string, progressId?: string, onEntry?: (bytes: number) => void): Promise<number> {
		this.throwIfTransferCanceled(progressId);
		const stats = await this.remoteStat(sftp, remotePath);
		this.throwIfTransferCanceled(progressId);
		if (!stats.isDirectory()) {
			onEntry?.(stats.size);
			return stats.size;
		}

		onEntry?.(0);
		let total = 0;
		const entries = await this.readRemoteDirectory(sftp, remotePath);
		this.throwIfTransferCanceled(progressId);
		for (const entry of entries) {
			this.throwIfTransferCanceled(progressId);
			if (entry.filename === '.' || entry.filename === '..') {
				continue;
			}
			// READDIR already returned the size of regular files. Avoid one serial
			// network round trip per file when the remote size command is unavailable.
			if (entry.attrs.isFile() && Number.isSafeInteger(entry.attrs.size) && entry.attrs.size >= 0) {
				total += entry.attrs.size;
				onEntry?.(entry.attrs.size);
			} else if (entry.attrs.isDirectory() || entry.attrs.isFile()) {
				total += await this.getRemotePathSize(sftp, joinRemotePath(remotePath, entry.filename), progressId, onEntry);
				this.throwIfTransferCanceled(progressId);
			}
		}
		return total;
	}

	private async getRemotePathSizeByCommand(endpoint: ITurboFileTransferEndpoint, progressId?: string, fileOnly = false): Promise<number> {
		this.throwIfTransferCanceled(progressId);
		if (endpoint.kind !== 'ssh') {
			return getLocalPathSize(endpoint.path);
		}

		try {
			if (looksLikeWindowsPath(endpoint.path)) {
				return await this.withDirectorySshClient(endpoint, async client => {
					const command = fileOnly
						? buildPowerShellCommand(withPowerShellDefaults(`$item=Get-Item -LiteralPath ${quotePowerShellLiteral(endpoint.path)}; if ($item.PSIsContainer) { throw 'Target is a directory' }; [Int64]$item.Length`))
						: buildWindowsSizeCommand(endpoint.path);
					const output = await this.execRemoteBytes(client, command, { progressId });
					this.throwIfTransferCanceled(progressId);
					return parseSizeCommandOutput(output.toString());
				}, progressId);
			}

			return await this.withDirectorySshClient(endpoint, async client => {
				const command = fileOnly
					? `p=${quotePosixShellArg(endpoint.path)}; if [ -d "$p" ]; then echo 'Target is a directory' >&2; exit 1; fi; stat -c '%s' -- "$p"`
					: buildPosixSizeCommand(endpoint.path);
				const output = await this.execRemoteBytes(client, command, { progressId });
				this.throwIfTransferCanceled(progressId);
				return parseSizeCommandOutput(output.toString());
			}, progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError || (fileOnly && !shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error)))) {
				throw error;
			}
			this.throwIfTransferCanceled(progressId);
			return this.withDirectorySftp(endpoint, async sftp => {
				if (!fileOnly) {
					return this.getRemotePathSize(sftp, endpoint.path, progressId);
				}
				const stat = await this.remoteStat(sftp, endpoint.path);
				if (stat.isDirectory()) {
					throw new Error(localize('turbofile.uploadTargetDirectoryConflict', 'Cannot verify file upload: target is a directory: {0}', endpoint.path));
				}
				return stat.size;
			}, progressId);
		}
	}

	private async getRemotePathContentSizeByCommand(endpoint: ITurboFileTransferEndpoint, progressId?: string): Promise<number> {
		this.throwIfTransferCanceled(progressId);
		if (endpoint.kind !== 'ssh' || looksLikeWindowsPath(endpoint.path)) {
			return this.getRemotePathSizeByCommand(endpoint, progressId);
		}
		try {
			return await this.withDirectorySshClient(endpoint, async client => {
				const output = await this.execRemoteBytes(client, buildPosixContentSizeCommand(endpoint.path), { progressId });
				this.throwIfTransferCanceled(progressId);
				return parseSizeCommandOutput(output.toString());
			}, progressId);
		} catch (error) {
			if (error instanceof TurboFileTransferCanceledError) {
				throw error;
			}
			this.throwIfTransferCanceled(progressId);
			return this.withDirectorySftp(endpoint, sftp => this.getRemotePathSize(sftp, endpoint.path, progressId), progressId);
		}
	}

	private async getPathHumanSize(endpoint: ITurboFileTransferEndpoint, size: number): Promise<string> {
		if (endpoint.kind === 'ssh' && !looksLikeWindowsPath(endpoint.path)) {
			try {
				return await this.withDirectorySshClient(endpoint, async client => {
					const output = await this.execRemoteBytes(client, buildPosixHumanSizeCommand(endpoint.path));
					const humanSize = output.toString().trim().split(/\r?\n/)[0]?.trim();
					if (!humanSize) {
						throw new Error('Empty human size output.');
					}
					return humanSize;
				});
			} catch {
				// Keep the exact byte count usable even when the display-only du command is unavailable.
			}
		}

		return formatHumanSize(size);
	}

	private remoteStat(sftp: ISFTPWrapper, remotePath: string): Promise<ISFTPStats> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.stat(remotePath, (error, stats) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(stats);
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpStatTimeout', 'SFTP timed out while reading remote file attributes.'));
	}

	private remoteLstat(sftp: ISFTPWrapper, remotePath: string): Promise<ISFTPStats> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.lstat(remotePath, (error, stats) => error ? reject(error) : resolve(stats));
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpStatTimeout', 'SFTP timed out while reading remote file attributes.'));
	}

	private chmodRemote(sftp: ISFTPWrapper, remotePath: string, mode: number): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.chmod(remotePath, mode, error => error ? reject(error) : resolve());
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpChmodTimeout', 'SFTP timed out while preserving file permissions.'));
	}

	private mkdirRemote(sftp: ISFTPWrapper, remotePath: string): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.mkdir(remotePath, error => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpMkdirTimeout', 'SFTP timed out while creating remote directory.'));
	}

	private rmdirRemote(sftp: ISFTPWrapper, remotePath: string): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.rmdir(remotePath, error => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpRmdirTimeout', 'SFTP timed out while removing remote directory.'));
	}

	private unlinkRemote(sftp: ISFTPWrapper, remotePath: string): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.unlink(remotePath, error => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpUnlinkTimeout', 'SFTP timed out while removing remote file.'));
	}

	private realpathRemote(sftp: ISFTPWrapper, remotePath: string): Promise<string> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.realpath(remotePath, (error, resolvedPath) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(resolvedPath);
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpRealpathTimeout', 'SFTP timed out while resolving remote path.'));
	}

	private async writeRemoteBuffer(sftp: ISFTPWrapper, remotePath: string, content: Buffer, onCreated?: () => void): Promise<void> {
		const handle = await this.openRemoteFile(sftp, remotePath, 'wx');
		onCreated?.();
		let writeError: Error | undefined;
		try {
			let position = 0;
			while (position < content.length) {
				const length = Math.min(SFTP_RELAY_CHUNK_SIZE, content.length - position);
				await this.writeRemoteFileChunk(sftp, handle, content.subarray(position, position + length), length, position);
				position += length;
			}
		} catch (error) {
			writeError = error instanceof Error ? error : new Error(String(error));
		} finally {
			try {
				await this.closeRemoteFile(sftp, handle);
			} catch (error) {
				writeError ??= error instanceof Error ? error : new Error(String(error));
			}
		}
		if (writeError) {
			throw writeError;
		}
	}

	private renameRemote(sftp: ISFTPWrapper, sourcePath: string, targetPath: string): Promise<void> {
		sourcePath = sftp.mapHomePath?.(sourcePath) ?? sourcePath;
		targetPath = sftp.mapHomePath?.(targetPath) ?? targetPath;
		return this.getSftpOperationWatchdog(sftp).run(() => new Promise((resolve, reject) => {
			sftp.rename(sourcePath, targetPath, error => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpRenameTimeout', 'SFTP timed out while renaming remote file.'));
	}

	private async fastGet(sftp: ISFTPWrapper, remotePath: string, localPath: string, options?: ISFTPTransferOptions, progressId?: string): Promise<void> {
		const source = await this.remoteStat(sftp, remotePath);
		const receipt = this.sftpMoveReceipts.get(progressId ?? '');
		const temporaryPath = join(dirname(localPath), `.turbofile-${randomUUID()}.part`);
		const original = await fsp.lstat(localPath).catch(error => {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
			throw error;
		});
		if (original?.isSymbolicLink()) {
			throw new Error(localize('turbofile.sftpTargetSymlink', 'The destination is a symbolic link and was preserved: {0}', localPath));
		}
		const reservation = await fsp.open(temporaryPath, 'wx', original?.isFile() ? original.mode & 0o666 : 0o666);
		try {
			await reservation.close();
			await this.fastGetRaw(sftp, remotePath, temporaryPath, options);
			this.throwIfTransferCanceled(progressId);
			const actual = await fsp.stat(temporaryPath);
			if (actual.size !== source.size) {
				throw new Error(`SFTP download size mismatch: expected ${source.size}, got ${actual.size}.`);
			}
			const previous = await fsp.lstat(localPath).catch(error => {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
				throw error;
			});
			const mode = previous?.isFile() ? previous.mode : undefined;
			if (previous?.isSymbolicLink()) {
				throw new Error(localize('turbofile.sftpTargetSymlink', 'The destination is a symbolic link and was preserved: {0}', localPath));
			}
			if (mode !== undefined) { await fsp.chmod(temporaryPath, mode & 0o777); }
			if (receipt?.sourceKind === 'ssh') {
				const current = await this.remoteStat(sftp, remotePath);
				if (current.size !== source.size || current.mtime !== source.mtime) {
					throw new Error(localize('turbofile.sftpSourceChanged', 'SFTP source changed during transfer: {0}', remotePath));
				}
			}
			await fsp.rename(temporaryPath, localPath);
			if (receipt?.sourceKind === 'ssh') {
				receipt.files.push({ path: remotePath, size: source.size, mtime: source.mtime });
			}
		} finally {
			await reservation.close().catch(() => undefined);
			await fsp.rm(temporaryPath, { force: true }).catch(() => undefined);
		}
	}

	private async fastPut(sftp: ISFTPWrapper, localPath: string, remotePath: string, options?: ISFTPTransferOptions, progressId?: string): Promise<void> {
		const [source, previous] = await Promise.all([fsp.stat(localPath), this.getRemoteFileForReplacement(sftp, remotePath)]);
		const receipt = this.sftpMoveReceipts.get(progressId ?? '');
		const temporaryPath = joinRemotePath(getRemoteParentPath(remotePath), `.turbofile-${randomUUID()}.part`);
		let created = false;
		let committed = false;
		let acknowledgedBytes = 0;
		try {
			await this.fastPutRaw(sftp, localPath, temporaryPath, {
				...options,
				step: (totalTransferred, chunk, total) => {
					acknowledgedBytes = totalTransferred;
					options?.step?.(totalTransferred, chunk, total);
				}
			}, { mode: previous?.mode === undefined ? 0o666 : previous.mode & 0o666, onCreated: () => { created = true; } });
			this.throwIfTransferCanceled(progressId);
			// fastPut reports bytes only after the server acknowledges WRITE, and resolves
			// only after CLOSE succeeds. Re-statting every small file adds a needless round trip.
			if (acknowledgedBytes !== source.size) {
				throw new Error(`SFTP upload size mismatch: expected ${source.size}, got ${acknowledgedBytes}.`);
			}
			if (receipt?.sourceKind === 'local') {
				const current = await fsp.stat(localPath);
				if (current.size !== source.size || current.mtimeMs !== source.mtimeMs || current.ctimeMs !== source.ctimeMs || current.ino !== source.ino) {
					throw new Error(localize('turbofile.sftpSourceChanged', 'SFTP source changed during transfer: {0}', localPath));
				}
			}
			await this.replaceRemoteFile(sftp, temporaryPath, remotePath, progressId);
			committed = true;
			if (receipt?.sourceKind === 'local') {
				receipt.files.push({ path: localPath, size: source.size, mtime: source.mtimeMs, ctime: source.ctimeMs, ino: source.ino });
			}
		} finally {
			if (created && !committed) { await this.cleanupRemoteOwnedTemporary(sftp, temporaryPath); }
		}
	}

	/** Commit a verified sibling temporary file without deleting an existing user file. */
	private async replaceRemoteFile(sftp: ISFTPWrapper, temporaryPath: string, targetPath: string, progressId?: string): Promise<void> {
		temporaryPath = sftp.mapHomePath?.(temporaryPath) ?? temporaryPath;
		targetPath = sftp.mapHomePath?.(targetPath) ?? targetPath;
		this.throwIfTransferCanceled(progressId);
		const previous = await this.getRemoteFileForReplacement(sftp, targetPath);
		if (previous?.isFile() && previous.mode !== undefined) {
			await this.chmodRemote(sftp, temporaryPath, previous.mode & 0o777);
		}
		if (sftp.ext_openssh_rename) {
			try {
				await this.getSftpOperationWatchdog(sftp).run(() => new Promise<void>((resolve, reject) => {
					sftp.ext_openssh_rename!(temporaryPath, targetPath, error => error ? reject(error) : resolve());
				}), SFTP_REQUEST_TIMEOUT_MS, localize('turbofile.sftpRenameTimeout', 'SFTP timed out while renaming remote file.'));
				return;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== '8' && (error as { code?: number }).code !== 8 && !/unsupported|not support/i.test(formatTransferError(error))) {
					throw error;
				}
			}
		}
		try {
			await this.renameRemote(sftp, temporaryPath, targetPath);
			return;
		} catch (error) {
			// SFTP v3 implementations (including some NAS servers) reject overwrite rename.
			// Only use the reversible compatibility sequence when a regular target exists.
			if (!previous?.isFile()) {
				throw error;
			}
		}
		this.throwIfTransferCanceled(progressId);
		const backupPath = joinRemotePath(getRemoteParentPath(targetPath), `.turbofile-${randomUUID()}.backup`);
		try {
			await this.renameRemote(sftp, targetPath, backupPath);
			// Finish or restore this small commit even if cancellation arrives meanwhile.
			await this.renameRemote(sftp, temporaryPath, targetPath);
		} catch (error) {
			try {
				const backup = await this.remoteLstat(sftp, backupPath).catch(statError => {
					if (isRemotePathMissingError(statError)) { return undefined; }
					throw statError;
				});
				if (!backup) { throw error; }
				const target = await this.remoteLstat(sftp, targetPath).catch(statError => {
					if (isRemotePathMissingError(statError)) { return undefined; }
					throw statError;
				});
				// A commit acknowledgement may have been lost, or another task may have created
				// the target. Do not overwrite it while recovering the original.
				if (target) { throw error; }
				await this.renameRemote(sftp, backupPath, targetPath);
			} catch (restoreError) {
				throw new Error(localize('turbofile.sftpRestoreFailed', 'Could not confirm replacement of {0}. The original file may be at {0} or the recovery path {1}; both were preserved. Recovery error: {2}', targetPath, backupPath, formatTransferError(restoreError)));
			}
			throw error;
		}
		await this.unlinkRemoteBestEffort(sftp, backupPath);
	}

	private async getRemoteFileForReplacement(sftp: ISFTPWrapper, targetPath: string): Promise<ISFTPStats | undefined> {
		const previous = await this.remoteLstat(sftp, targetPath).catch(error => {
			if (isRemotePathMissingError(error)) { return undefined; }
			throw error;
		});
		if (previous?.isSymbolicLink()) {
			throw new Error(localize('turbofile.sftpTargetSymlink', 'The destination is a symbolic link and was preserved: {0}', targetPath));
		}
		return previous;
	}

	private fastGetRaw(sftp: ISFTPWrapper, remotePath: string, localPath: string, options?: ISFTPTransferOptions): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(reportActivity => new Promise((resolve, reject) => {
			const callback = (error: Error | undefined): void => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			};
			const monitoredOptions: ISFTPTransferOptions = {
				...options,
				step: (totalTransferred, chunk, total) => {
					if (chunk > 0) {
						reportActivity();
					}
					try {
						options?.step?.(totalTransferred, chunk, total);
					} catch (error) {
						reject(error);
					}
				}
			};
			sftp.fastGet(remotePath, localPath, monitoredOptions, callback);
		}), REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS, localize('turbofile.sftpTransferTimeout', 'SFTP file transfer timed out without data progress.'));
	}

	private fastPutRaw(sftp: ISFTPWrapper, localPath: string, remotePath: string, options?: ISFTPTransferOptions, exclusive?: { readonly mode: number; readonly onCreated: () => void }): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		return this.getSftpOperationWatchdog(sftp).run(reportActivity => new Promise((resolve, reject) => {
			let remoteCloseError: Error | undefined;
			const callback = (error: Error | undefined): void => {
				const failure = error ?? remoteCloseError;
				if (failure) {
					reject(failure);
					return;
				}
				resolve();
			};
			const monitoredOptions: ISFTPTransferOptions = {
				...options,
				step: (totalTransferred, chunk, total) => {
					if (chunk > 0) {
						reportActivity();
					}
					try {
						options?.step?.(totalTransferred, chunk, total);
					} catch (error) {
						reject(error);
					}
				}
			};
			if (!exclusive) {
				sftp.fastPut(localPath, remotePath, monitoredOptions, callback);
				return;
			}
			// Keep ssh2's parallel transfer implementation. Adapt only this call's destination
			// OPEN to exclusive creation, instead of OPEN/CLOSE followed by a second OPEN.
			// Other methods stay bound to the real channel so request IDs and flow control are shared.
			const methods = new Map<PropertyKey, unknown>();
			const destination = new Proxy(sftp, {
				get: (target, property) => {
					if (property === 'close') {
						return (handle: Buffer, closed: (error: Error | undefined) => void): void => target.close(handle, error => {
							// ssh2's empty-file completion path discards CLOSE errors. Preserve them
							// so even a zero-byte stage cannot be committed after a failed close.
							remoteCloseError ??= error;
							closed(error);
						});
					}
					if (property === 'open') {
						return (requestedPath: string, flags: string, opened: (error: Error | undefined, handle: Buffer) => void): void => {
							if (requestedPath !== remotePath || flags !== 'w') {
								opened(new Error('Unexpected SFTP upload open request.'), Buffer.alloc(0));
								return;
							}
							target.open(requestedPath, 'wx', { mode: exclusive.mode }, (error, handle) => {
								if (!error) { exclusive.onCreated(); }
								opened(error, handle);
							});
						};
					}
					const value: unknown = Reflect.get(target, property, target);
					if (typeof value !== 'function') { return value; }
					if (!methods.has(property)) { methods.set(property, value.bind(target)); }
					return methods.get(property);
				}
			});
			const upload = sftp.fastPut as (local: string, remote: string, settings: ISFTPTransferOptions, completed: (error: Error | undefined) => void) => void;
			upload.call(destination, localPath, remotePath, monitoredOptions, callback);
		}), REMOTE_FILE_TRANSFER_INACTIVITY_TIMEOUT_MS, localize('turbofile.sftpTransferTimeout', 'SFTP file transfer timed out without data progress.'));
	}

	private async fastGetWithFallback(sftp: ISFTPWrapper, remotePath: string, localPath: string, bytes: number, onDelta?: (delta: number) => void, progressId?: string): Promise<void> {
		await this.fastTransferWithFallback(
			bytes,
			onDelta,
			progressId,
			report => this.fastGet(sftp, remotePath, localPath, this.createSftpTransferOptions(report, progressId, bytes, true), progressId),
			report => this.fastGet(sftp, remotePath, localPath, this.createSftpTransferOptions(report, progressId, bytes, false), progressId)
		);
	}

	private async fastPutWithFallback(sftp: ISFTPWrapper, localPath: string, remotePath: string, bytes: number, onDelta?: (delta: number) => void, progressId?: string): Promise<void> {
		await this.fastTransferWithFallback(
			bytes,
			onDelta,
			progressId,
			report => this.fastPut(sftp, localPath, remotePath, this.createSftpTransferOptions(report, progressId, bytes, true), progressId),
			report => this.fastPut(sftp, localPath, remotePath, this.createSftpTransferOptions(report, progressId, bytes, false), progressId)
		);
	}

	private async fastTransferWithFallback(bytes: number, onDelta: ((delta: number) => void) | undefined, progressId: string | undefined, primary: (report: (delta: number) => void) => Promise<void>, fallback: (report: (delta: number) => void) => Promise<void>): Promise<void> {
		const useLargeOptions = bytes >= SFTP_LARGE_FILE_THRESHOLD;
		let reportedBytes = 0;
		const createAttemptReporter = (): ((delta: number) => void) => {
			let attemptBytes = 0;
			return (delta: number): void => {
				attemptBytes += delta;
				if (attemptBytes > reportedBytes) {
					const nextDelta = attemptBytes - reportedBytes;
					reportedBytes = attemptBytes;
					onDelta?.(nextDelta);
				}
			};
		};

		try {
			await primary(createAttemptReporter());
		} catch (error) {
			if (!useLargeOptions || error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId) || !shouldContinueTurboFileTransferPlan(classifyTurboFileTransferFailure(error))) {
				throw error;
			}
			this.reportTransferFallback(error, progressId);
			await fallback(createAttemptReporter());
		}
	}

	private async ensureRemoteDirectory(sftp: ISFTPWrapper, remotePath: string): Promise<void> {
		remotePath = sftp.mapHomePath?.(remotePath) ?? remotePath;
		const normalized = remotePath.replace(/\\/g, '/');
		if (!normalized || normalized === '/' || normalized === '.') {
			return;
		}
		// Existing target parents are overwhelmingly the common case. Probe the complete path once
		// before walking ancestors, otherwise /home/user/deep/path costs one serialized STAT per level.
		const existing = await this.remoteStat(sftp, normalized).catch(() => undefined);
		if (existing) {
			if (!existing.isDirectory()) {
				throw new Error(`Remote path is not a directory: ${normalized}`);
			}
			return;
		}

		const drive = /^[A-Za-z]:/.exec(normalized)?.[0];
		const isAbsolute = normalized.startsWith('/');
		let current = isAbsolute ? '/' : drive ?? '';
		const rest = drive ? normalized.substring(drive.length).replace(/^\/+/, '') : normalized.replace(/^\/+/, '');
		for (const segment of rest.split('/').filter(Boolean)) {
			current = current ? joinRemotePath(current, segment) : segment;
			let stats: ISFTPStats | undefined;
			try {
				stats = await this.remoteStat(sftp, current);
			} catch {
				try {
					await this.mkdirRemote(sftp, current);
				} catch (mkdirError) {
					// Some NAS SFTP servers return SSH_FX_FAILURE (instead of ENOENT/EEXIST)
					// for STAT on an existing directory. Verify the parent listing before
					// surfacing the mkdir error so real permission failures are preserved.
					const parentEntries = isRemotePathAlreadyExistsError(mkdirError) || isRemotePathGenericFailure(mkdirError)
						? await this.readRemoteDirectory(sftp, getRemoteParentPath(current)).catch(() => undefined)
						: undefined;
					const entry = parentEntries?.find(candidate => candidate.filename === getTransferName(current));
					if (!entry) {
						throw mkdirError;
					}
					stats = entry.attrs;
				}
				if (!stats) {
					stats = await this.remoteStat(sftp, current).catch(() => undefined);
				}
			}
			if (stats && !stats.isDirectory()) {
				throw new Error(`Remote path is not a directory: ${current}`);
			}
		}
	}

	private async uploadDirectoryConcurrent(endpoint: ITurboFileTransferEndpoint, localPath: string, remotePath: string, onTotal?: (totalBytes: number) => void, onDelta?: (delta: number) => void, progressId?: string, sizeGroupId?: string): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		const pendingPlan = this.collectLocalDirectoryTransferPlan(localPath, remotePath, progressId);
		if (sizeGroupId) {
			this.progressScans.observe(sizeGroupId, localPath, pendingPlan);
		}
		const plan = await pendingPlan;
		// Reuse the existing metadata plan. Tiny files use tiny ssh2 buffers, so three
		// tasks can hide metadata latency on one channel without opening more SSH connections.
		// Mixed directories and large files keep their original single-task-per-channel path.
		const workerSlots = plan.files.every(file => file.size <= 64 * 1024) ? 3 : 1;
		onTotal?.(plan.totalBytes);
		await this.withSftpPool(endpoint, this.getDirectorySftpConnectionCount(plan.files.length, plan.totalBytes), progressId, async pool => {
			this.throwIfTransferCanceled(progressId);
			await this.ensureRemoteDirectoriesForUpload(endpoint, pool.primary, plan.directories, progressId);
			await this.runSftpWorkers(pool, plan.files, progressId, async (sftp, file) => {
				this.throwIfTransferCanceled(progressId);
				await this.fastPutWithFallback(sftp, file.localPath, file.remotePath, file.size, onDelta, progressId);
			}, workerSlots);
		});
	}

	private async downloadDirectoryConcurrent(endpoint: ITurboFileTransferEndpoint, remotePath: string, localPath: string, onTotal?: (totalBytes: number) => void, onDelta?: (delta: number) => void, progressId?: string, sizeGroupId?: string): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		const pendingPlan = this.withSftp(endpoint, sftp => this.collectRemoteDirectoryTransferPlan(sftp, remotePath, localPath, progressId), progressId);
		if (sizeGroupId) {
			this.progressScans.observe(sizeGroupId, remotePath, pendingPlan);
		}
		const plan = await pendingPlan;
		onTotal?.(plan.totalBytes);
		await mapLimit(plan.directories, LOCAL_DIRECTORY_STAT_CONCURRENCY, directory => fsp.mkdir(directory, { recursive: true }));
		await this.withSftpPool(endpoint, this.getDirectorySftpConnectionCount(plan.files.length, plan.totalBytes), progressId, async pool => {
			await this.runSftpWorkers(pool, plan.files, progressId, async (sftp, file) => {
				this.throwIfTransferCanceled(progressId);
				await fsp.mkdir(dirname(file.localPath), { recursive: true });
				await this.fastGetWithFallback(sftp, file.remotePath, file.localPath, file.size, onDelta, progressId);
			});
		});
	}

	private getDirectorySftpConnectionCount(fileCount: number, totalBytes: number): number {
		if (fileCount <= 1) {
			return 1;
		}
		if (fileCount < 16 && totalBytes < SFTP_LARGE_FILE_THRESHOLD) {
			return Math.min(4, fileCount);
		}
		if (fileCount >= 256 || totalBytes >= SFTP_LARGE_FILE_THRESHOLD) {
			return Math.min(SFTP_DIRECTORY_TRANSFER_CONNECTIONS, fileCount);
		}
		return Math.min(8, fileCount);
	}

	private async collectLocalDirectoryTransferPlan(localPath: string, remotePath: string, progressId?: string): Promise<ILocalDirectoryTransferPlan> {
		const directories: string[] = [];
		const files: ILocalDirectoryTransferFile[] = [];
		let totalBytes = 0;
		let paddedBytes = 0;

		const receipt = this.sftpMoveReceipts.get(progressId ?? '');
		// Moves require a receipt per source directory. Only publish it after a complete scan.
		const sources = receipt?.sourceKind === 'local' ? [localPath] : undefined;
		directories.push(remotePath);
		if (await this.scanUploadTree(localPath, progressId, (relative, type, size) => {
			const source = join(localPath, relative);
			const target = joinRemotePath(remotePath, remotePath.includes('\\') && !remotePath.includes('/') ? relative.replaceAll('/', '\\') : relative);
			if (type === 'F') {
				files.push({ localPath: source, remotePath: target, size });
				totalBytes += size;
				paddedBytes += Math.ceil(size / 512) * 512;
			} else {
				directories.push(target);
				sources?.push(source);
			}
		})) {
			if (sources && receipt) {
				for (const source of sources) { receipt.directories.add(source); }
			}
			return { directories, files, totalBytes, tarBytes: paddedBytes + (directories.length + files.length) * 512 };
		}
		files.length = 0;
		directories.length = 0;
		totalBytes = 0;
		paddedBytes = 0;
		const walk = async (currentLocalPath: string, currentRemotePath: string, slots: number): Promise<void> => {
			this.throwIfTransferCanceled(progressId);
			const receipt = this.sftpMoveReceipts.get(progressId ?? '');
			if (receipt?.sourceKind === 'local') { receipt.directories.add(currentLocalPath); }
			directories.push(currentRemotePath);
			const entries = await fsp.readdir(currentLocalPath, { withFileTypes: true });
			const workers = Math.max(1, Math.min(entries.length, slots));
			await mapLimit(entries, workers, async entry => {
				this.throwIfTransferCanceled(progressId);
				const childLocalPath = join(currentLocalPath, entry.name);
				const childRemotePath = joinRemotePath(currentRemotePath, entry.name);
				if (entry.isDirectory()) {
					await walk(childLocalPath, childRemotePath, Math.floor(slots / workers));
					return;
				}
				if (!entry.isFile()) {
					return;
				}
				const stat = await fsp.stat(childLocalPath);
				totalBytes += stat.size;
				paddedBytes += Math.ceil(stat.size / 512) * 512;
				files.push({
					localPath: childLocalPath,
					remotePath: childRemotePath,
					size: stat.size
				});
			});
		};

		await walk(localPath, remotePath, localTransferWorkerLimit(SFTP_DIRECTORY_DISCOVERY_CONCURRENCY, availableParallelism(), freemem(), true));
		return { directories, files, totalBytes, tarBytes: paddedBytes + (directories.length + files.length) * 512 };
	}

	private async collectRemoteDirectoryTransferPlan(sftp: ISFTPWrapper, remotePath: string, localPath: string, progressId?: string): Promise<IRemoteDirectoryTransferPlan> {
		const directories: string[] = [];
		const files: IRemoteDirectoryTransferFile[] = [];
		let totalBytes = 0;
		let paddedBytes = 0;

		const walk = async (currentRemotePath: string, currentLocalPath: string, slots: number): Promise<void> => {
			this.throwIfTransferCanceled(progressId);
			const receipt = this.sftpMoveReceipts.get(progressId ?? '');
			if (receipt?.sourceKind === 'ssh') { receipt.directories.add(currentRemotePath); }
			directories.push(currentLocalPath);
			const entries = await this.readRemoteDirectory(sftp, currentRemotePath);
			const workers = Math.max(1, Math.min(entries.length, slots));
			await mapLimit(entries, workers, async entry => {
				this.throwIfTransferCanceled(progressId);
				if (entry.filename === '.' || entry.filename === '..') {
					return;
				}
				const childRemotePath = joinRemotePath(currentRemotePath, entry.filename);
				const childLocalPath = join(currentLocalPath, entry.filename);
				if (entry.attrs.isDirectory()) {
					await walk(childRemotePath, childLocalPath, Math.floor(slots / workers));
					return;
				}
				if (!entry.attrs.isFile() && !entry.attrs.isSymbolicLink()) {
					return;
				}
				totalBytes += entry.attrs.size;
				paddedBytes += Math.ceil(entry.attrs.size / 512) * 512;
				files.push({
					remotePath: childRemotePath,
					localPath: childLocalPath,
					size: entry.attrs.size
				});
			});
		};

		await walk(remotePath, localPath, localTransferWorkerLimit(SFTP_DIRECTORY_DISCOVERY_CONCURRENCY, availableParallelism(), freemem(), true));
		return { directories, files, totalBytes, tarBytes: paddedBytes + (directories.length + files.length) * 512 };
	}

	private async ensureRemoteDirectoriesForUpload(endpoint: ITurboFileTransferEndpoint, fallbackSftp: ISFTPWrapper, directories: readonly string[], progressId?: string): Promise<void> {
		const uniqueDirectories = [...new Set(directories)].filter(directory => !!directory && directory !== '.' && directory !== '/');
		if (!uniqueDirectories.length) {
			return;
		}
		if (endpoint.kind === 'ssh' && endpoint.connection && !isTurboFileSftpHome(endpoint.connection, endpoint.path) && !uniqueDirectories.some(looksLikeWindowsPath)) {
			try {
				await this.withDirectorySshClient(endpoint, async client => {
					for (let index = 0; index < uniqueDirectories.length; index += SFTP_DIRECTORY_MKDIR_BATCH_SIZE) {
						this.throwIfTransferCanceled(progressId);
						const chunk = uniqueDirectories.slice(index, index + SFTP_DIRECTORY_MKDIR_BATCH_SIZE);
						await this.execRemote(client, `mkdir -p -- ${chunk.map(directory => quotePosixShellArg(directory)).join(' ')}`, { progressId });
					}
				});
				return;
			} catch (error) {
				if (error instanceof TurboFileTransferCanceledError || this.isTransferCanceled(progressId)) {
					throw new TurboFileTransferCanceledError();
				}
				// Some devices expose SFTP but not a POSIX shell; fall back to SFTP mkdir.
			}
		}
		await mapLimit(uniqueDirectories, SFTP_DIRECTORY_ENTRY_CONCURRENCY, directory => this.ensureRemoteDirectory(fallbackSftp, directory));
	}

	private async withSftpPool<T>(endpoint: ITurboFileTransferEndpoint, requestedConnections: number, progressId: string | undefined, task: (pool: ISftpWorkerPool) => Promise<T>): Promise<T> {
		if (!endpoint.connection) {
			throw new Error('SSH endpoint is missing connection options.');
		}
		this.throwIfTransferCanceled(progressId);

		// SFTP workers mostly wait for remote file operations. Allow two per CPU
		// while retaining the same free-memory ceiling as native processes.
		const desiredConnections = localTransferWorkerLimit(Math.min(requestedConnections, SFTP_DIRECTORY_TRANSFER_CONNECTIONS), availableParallelism(), freemem(), true);
		const reusableLease = await this.acquireTransferSession(endpoint, progressId);
		const configResultPromise = desiredConnections > 1 ? this.createConnectConfig(endpoint.connection) : undefined;
		const clients: ISSHClient[] = [];
		const freshSftps: ISFTPWrapper[] = [];
		let poolClosed = false;
		let expansionFailed = false;
		const closeFreshConnections = (): void => {
			for (const sftp of freshSftps) {
				this.sftpOperationWatchdogs.get(sftp)?.fail(new Error(localize('turbofile.sftpPoolClosed', 'SFTP worker connection closed.')));
				try {
					sftp.end();
				} catch {
					// Best-effort cleanup.
				}
			}
			for (const client of clients) {
				try {
					client.end();
				} catch {
					// Best-effort cleanup.
				}
			}
		};
		const abortAll = async (): Promise<void> => {
			poolClosed = true;
			const reusableAbort = this.abortDirectorySftpSessionAndWait(reusableLease.session);
			for (const sftp of freshSftps) {
				this.sftpOperationWatchdogs.get(sftp)?.fail(new TurboFileTransferCanceledError());
			}
			closeFreshConnections();
			await Promise.allSettled([reusableAbort, ...clients.map(client => abortSshClientAndWait(client))]);
		};
		const unregisterCancel = this.registerTransferCancelHandler(progressId, abortAll);
		let succeeded = false;
		try {
			const openFreshConnection = async (index: number): Promise<ISFTPWrapper | undefined> => {
				await delay((index < SFTP_POOL_MAX_PENDING_CONNECTIONS ? index + 1 : 1) * SFTP_POOL_CONNECTION_STAGGER_MS);
				if (poolClosed || expansionFailed) {
					return undefined;
				}
				this.throwIfTransferCanceled(progressId);
				const configResult = await configResultPromise!;
				if (!configResult.ok) {
					expansionFailed = true;
					return undefined;
				}
				if (poolClosed || expansionFailed) {
					return undefined;
				}
				const client = await this.connect(
					configResult.config,
					progressId,
					created => clients.push(created),
					() => poolClosed || expansionFailed
				);
				if (poolClosed) {
					client.end();
					return undefined;
				}
				try {
					const sftp = await this.openSftp(client);
					if (poolClosed) {
						sftp.end();
						client.end();
						return undefined;
					}
					freshSftps.push(sftp);
					return sftp;
				} catch (error) {
					client.end();
					throw error;
				}
			};
			const expansionSlotCount = Math.min(SFTP_POOL_MAX_PENDING_CONNECTIONS, desiredConnections - 1);
			const expansionSlots = Array.from({ length: expansionSlotCount }, () => Promise.resolve());
			const additional = Array.from({ length: desiredConnections - 1 }, (_, index) => {
				const slot = index % expansionSlotCount;
				const connection = expansionSlots[slot].then(() => openFreshConnection(index)).catch(() => {
					if (!poolClosed && !this.isTransferCanceled(progressId)) {
						expansionFailed = true;
					}
					return undefined;
				});
				expansionSlots[slot] = connection.then(() => undefined);
				return connection;
			});
			const result = await task({ primary: reusableLease.session.sftp, additional });
			succeeded = true;
			return result;
		} finally {
			poolClosed = true;
			unregisterCancel();
			closeFreshConnections();
			reusableLease.release();
			if (!succeeded) {
				this.disposeTransferSession(reusableLease.session);
			}
		}
	}

	private async runSftpWorkers<T>(pool: ISftpWorkerPool, items: readonly T[], progressId: string | undefined, worker: (sftp: ISFTPWrapper, item: T, index: number) => Promise<void>, workerSlotsPerConnection = 1): Promise<void> {
		if (!items.length) {
			return;
		}
		await new Promise<void>((resolve, reject) => {
			let nextIndex = 0;
			let activeWorkers = 0;
			let settled = false;
			let failed = false;
			let firstError: unknown;
			const completeIfIdle = (): void => {
				if (failed && activeWorkers === 0) {
					reject(firstError);
					return;
				}
				if (!settled && nextIndex >= items.length && activeWorkers === 0) {
					settled = true;
					resolve();
				}
			};
			const startWorker = (sftp: ISFTPWrapper): void => {
				if (settled || nextIndex >= items.length) {
					completeIfIdle();
					return;
				}
				activeWorkers++;
				void (async () => {
					while (!settled) {
						this.throwIfTransferCanceled(progressId);
						const index = nextIndex;
						if (index >= items.length) {
							return;
						}
						nextIndex = index + 1;
						await worker(sftp, items[index], index);
					}
				})().then(() => {
					activeWorkers--;
					completeIfIdle();
				}, error => {
					activeWorkers--;
					if (!failed) {
						failed = true;
						firstError = error;
						settled = true;
					}
					// Keep the pool alive until every started worker has committed or cleaned up
					// its own temporary file. Otherwise cancellation can return before cleanup.
					completeIfIdle();
				});
			};

			const startConnection = (sftp: ISFTPWrapper): void => {
				for (let slot = 0; slot < Math.max(1, Math.min(3, workerSlotsPerConnection)); slot++) { startWorker(sftp); }
			};
			startConnection(pool.primary);
			for (const connection of pool.additional) {
				void connection.then(sftp => {
					if (sftp && !settled && nextIndex < items.length) {
						startConnection(sftp);
					}
				});
			}
		});
	}

	private async unlinkRemoteBestEffort(sftp: ISFTPWrapper, remotePath: string, timeoutMs = 2000): Promise<boolean> {
		try {
			await withTurboFileTimeout(this.unlinkRemote(sftp, remotePath), timeoutMs, `Timed out deleting remote temporary file: ${remotePath}`);
			return true;
		} catch (error) {
			return isRemotePathMissingError(error);
		}
	}

	/** Cancellation closes the transfer connection first; retry only this task's owned file on a short-lived connection. */
	private async cleanupRemoteOwnedTemporary(sftp: ISFTPWrapper, temporaryPath: string): Promise<void> {
		if (await this.unlinkRemoteBestEffort(sftp, temporaryPath)) { return; }
		const config = this.sftpConnectionConfigs.get(sftp);
		if (!config) { return; }
		let client: ISSHClient | undefined;
		let stopped = false;
		try {
			await withTurboFileTimeout((async () => {
				const connected = await this.connect({ ...config, readyTimeout: 4000 }, undefined, created => { client = created; }, () => stopped);
				if (stopped) { return; }
				const cleanupSftp = await this.openSftp(connected, 2000);
				if (!stopped) { await this.unlinkRemoteBestEffort(cleanupSftp, temporaryPath, 2000); }
			})(), 5000, `Timed out cleaning owned SFTP temporary file: ${temporaryPath}`);
		} catch {
			// An unavailable device can leave this uniquely named partial file, never a user file.
		} finally {
			stopped = true;
			try { client?.end(); } catch { /* The cleanup transport may already be closed. */ }
			try { client?.destroy?.(); } catch { /* Bound cleanup even if the server stops responding. */ }
		}
	}

	private async uploadDirectory(sftp: ISFTPWrapper, localPath: string, remotePath: string, onDelta?: (delta: number) => void, progressId?: string, slots = localTransferWorkerLimit(SFTP_DIRECTORY_ENTRY_CONCURRENCY)): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		const receipt = this.sftpMoveReceipts.get(progressId ?? '');
		if (receipt?.sourceKind === 'local') { receipt.directories.add(localPath); }
		await this.ensureRemoteDirectory(sftp, remotePath);
		const entries = await fsp.readdir(localPath, { withFileTypes: true });
		const workers = Math.max(1, Math.min(entries.length, slots));
		await mapLimit(entries, workers, async entry => {
			this.throwIfTransferCanceled(progressId);
			const localChild = join(localPath, entry.name);
			const remoteChild = joinRemotePath(remotePath, entry.name);
			if (entry.isDirectory()) {
				await this.uploadDirectory(sftp, localChild, remoteChild, onDelta, progressId, Math.floor(slots / workers));
			} else if (entry.isFile()) {
				await this.fastPut(sftp, localChild, remoteChild, this.createSftpTransferOptions(onDelta, progressId), progressId);
			}
		});
	}

	private async downloadDirectory(sftp: ISFTPWrapper, remotePath: string, localPath: string, onDelta?: (delta: number) => void, progressId?: string, slots = localTransferWorkerLimit(SFTP_DIRECTORY_ENTRY_CONCURRENCY)): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		const receipt = this.sftpMoveReceipts.get(progressId ?? '');
		if (receipt?.sourceKind === 'ssh') { receipt.directories.add(remotePath); }
		await fsp.mkdir(localPath, { recursive: true });
		const entries = await this.readRemoteDirectory(sftp, remotePath);
		const workers = Math.max(1, Math.min(entries.length, slots));
		await mapLimit(entries, workers, async entry => {
			this.throwIfTransferCanceled(progressId);
			if (entry.filename === '.' || entry.filename === '..') {
				return;
			}
			const remoteChild = joinRemotePath(remotePath, entry.filename);
			const localChild = join(localPath, entry.filename);
			if (entry.attrs.isDirectory()) {
				await this.downloadDirectory(sftp, remoteChild, localChild, onDelta, progressId, Math.floor(slots / workers));
			} else if (entry.attrs.isFile() || entry.attrs.isSymbolicLink()) {
				await fsp.mkdir(dirname(localChild), { recursive: true });
				await this.fastGet(sftp, remoteChild, localChild, this.createSftpTransferOptions(onDelta, progressId), progressId);
			}
		});
	}

	private async downloadRemotePathWithSftp(sftp: ISFTPWrapper, remotePath: string, localPath: string, progressId?: string): Promise<void> {
		const stats = await this.remoteStat(sftp, remotePath);
		if (stats.isDirectory()) {
			await this.downloadDirectory(sftp, remotePath, localPath, undefined, progressId);
			return;
		}
		await fsp.mkdir(dirname(localPath), { recursive: true });
		await this.fastGetWithFallback(sftp, remotePath, localPath, Math.max(0, stats.size), undefined, progressId);
	}

	private async deleteRemoteDirectory(sftp: ISFTPWrapper, remotePath: string): Promise<void> {
		const entries = await this.readRemoteDirectory(sftp, remotePath);
		for (const entry of entries) {
			if (entry.filename === '.' || entry.filename === '..') {
				continue;
			}
			const childPath = joinRemotePath(remotePath, entry.filename);
			if (entry.attrs.isDirectory()) {
				await this.deleteRemoteDirectory(sftp, childPath);
			} else {
				await this.unlinkRemote(sftp, childPath);
			}
		}
		await this.rmdirRemote(sftp, remotePath);
	}

	private async deleteRemotePathWithSftp(sftp: ISFTPWrapper, remotePath: string, progressId?: string): Promise<void> {
		this.throwIfTransferCanceled(progressId);
		let stats: ISFTPStats;
		try {
			stats = await this.remoteStat(sftp, remotePath);
		} catch (error) {
			if (isRemotePathMissingError(error)) {
				return;
			}
			throw error;
		}
		if (stats.isDirectory()) {
			await this.deleteRemoteDirectory(sftp, remotePath);
		} else {
			await this.unlinkRemote(sftp, remotePath);
		}
	}

	private toRemoteEntry(parentPath: string, entry: ISFTPFileEntry): ITurboFileFileEntry {
		const type = getFileTypeFromStats(entry.attrs);
		return {
			name: entry.filename,
			path: joinRemotePath(parentPath, entry.filename),
			type,
			size: entry.attrs.size,
			modified: entry.attrs.mtime * 1000,
			permissions: entry.longname.split(/\s+/)[0]
		};
	}

	private async getNativeRequire(): Promise<NodeRequire> {
		if (!this.nativeRequire) {
			const nodeModule = await import('node:module');
			this.nativeRequire = nodeModule.createRequire(import.meta.url);
		}
		return this.nativeRequire;
	}
}

async function readWindowsClipboardFilePaths(): Promise<IWindowsClipboardSelection> {
	const dropList = platform() === 'win32' ? await readWindowsClipboardDropList().catch(() => Buffer.alloc(0)) : Buffer.alloc(0);
	return readWindowsClipboardSelection(dropList, () => clipboard.readBuffer('FileNameW'), () => clipboard.readText('clipboard'));
}

async function readWindowsClipboardDropList(): Promise<Buffer> {
	const script = withPowerShellDefaults(`
Add-Type -AssemblyName System.Windows.Forms
$data = [System.Windows.Forms.Clipboard]::GetDataObject()
if ($null -eq $data) { return }
$items = $data.GetData([System.Windows.Forms.DataFormats]::FileDrop, $false)
if (!$items) { return }
$operation = 'copy'
$effect = $data.GetData('Preferred DropEffect', $false)
if ($effect -is [System.IO.MemoryStream] -and $effect.Length -ge 4 -and [BitConverter]::ToUInt32($effect.ToArray(), 0) -eq 2) {
	$operation = 'move'
}
[Console]::Out.WriteLine($operation)
foreach ($item in $items) {
	if ([string]::IsNullOrWhiteSpace($item)) { continue }
	[Console]::Out.WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($item)))
}
`);
	return runLocalPowerShellStaScriptBuffer(script, 16 * 1024 * 1024);
}

function resolveLocalWindowsRealPath(path: string): Promise<string> {
	const realpath = fsp.realpath as typeof fsp.realpath & { native?: (path: string) => Promise<string> };
	return realpath.native ? realpath.native(path) : fsp.realpath(path);
}

// Match WinSCP's SCP path: run remote "scp -t/-f" and speak the SCP wire protocol over the SSH channel.
class ScpProtocolReader {
	private readonly chunks: Buffer[] = [];
	private readonly waiters: Array<() => void> = [];
	private closed = false;
	private streamError: Error | undefined;

	private bufferedBytes = 0;
	private paused = false;

	private readonly stream: ISSHExecStream;

	constructor(stream: ISSHExecStream, onData?: () => void) {
		this.stream = stream;
		stream.on('data', data => {
			const chunk = typeof data === 'string' ? Buffer.from(data) : data;
			this.chunks.push(chunk);
			this.bufferedBytes += chunk.byteLength;
			// Bound the SSH receive queue when local disk writes lag behind the network.
			if (!this.paused && this.bufferedBytes >= 4 * 1024 * 1024) {
				this.paused = true;
				stream.pause();
			}
			if (chunk.byteLength > 0) {
				onData?.();
			}
			this.flushWaiters();
		});
		stream.on('error', error => {
			this.streamError = error;
			this.flushWaiters();
		});
		stream.on('close', code => {
			const stderr = SCP_EXEC_DIAGNOSTICS.get(stream)?.stderr.trim();
			if (code !== 0 && stderr) {
				this.streamError = new Error(stderr);
			}
			this.closed = true;
			this.flushWaiters();
		});
	}

	async readByte(): Promise<number> {
		const buffer = await this.readBytes(1);
		return buffer[0];
	}

	async readLine(): Promise<string> {
		const parts: Buffer[] = [];
		let length = 0;
		for (;;) {
			await this.waitForData();
			const chunk = this.chunks[0];
			const newlineIndex = chunk.indexOf(10);
			length += newlineIndex < 0 ? chunk.byteLength : newlineIndex;
			if (length > 64 * 1024) {
				throw new Error('SCP control line exceeds 64 KiB.');
			}
			if (newlineIndex >= 0) {
				parts.push(this.takeFromFirstChunk(newlineIndex + 1));
				return Buffer.concat(parts).toString('utf8').replace(/\n$/, '').replace(/\r$/, '');
			}
			parts.push(this.takeFromFirstChunk(chunk.byteLength));
		}
	}

	async readBytes(byteLength: number): Promise<Buffer> {
		const parts: Buffer[] = [];
		let remaining = byteLength;
		while (remaining > 0) {
			await this.waitForData();
			const chunk = this.takeFromFirstChunk(Math.min(remaining, this.chunks[0].byteLength));
			parts.push(chunk);
			remaining -= chunk.byteLength;
		}
		return Buffer.concat(parts, byteLength);
	}

	private async waitForData(): Promise<void> {
		if (this.streamError) {
			throw this.streamError;
		}
		if (this.chunks.length) {
			return;
		}
		if (this.closed) {
			throw new Error('SCP stream closed unexpectedly.');
		}
		await new Promise<void>(resolve => this.waiters.push(resolve));
		if (this.streamError) {
			throw this.streamError;
		}
		if (!this.chunks.length && this.closed) {
			throw new Error('SCP stream closed unexpectedly.');
		}
	}

	private takeFromFirstChunk(byteLength: number): Buffer {
		const chunk = this.chunks[0];
		const head = chunk.subarray(0, byteLength);
		if (byteLength >= chunk.byteLength) {
			this.chunks.shift();
		} else {
			this.chunks[0] = chunk.subarray(byteLength);
		}
		this.bufferedBytes -= head.byteLength;
		if (this.paused && this.bufferedBytes <= 1024 * 1024 && !this.closed) {
			this.paused = false;
			this.stream.resume();
		}
		return head;
	}

	private flushWaiters(): void {
		const waiters = this.waiters.splice(0);
		for (const waiter of waiters) {
			waiter();
		}
	}
}

async function readScpResponse(reader: ScpProtocolReader, context: string): Promise<void> {
	const code = await reader.readByte();
	if (code === 0) {
		return;
	}
	const message = (await reader.readLine()).trim();
	if (code === 1 || code === 2) {
		throw new Error(message || `SCP failed during ${context}.`);
	}
	throw new Error(`Unexpected SCP response ${code} during ${context}${message ? `: ${message}` : ''}.`);
}

async function readScpFileHeader(reader: ScpProtocolReader, stream: ISSHExecStream): Promise<{ size: number; name: string }> {
	for (;;) {
		const marker = await reader.readByte();
		if (marker === 1 || marker === 2) {
			const message = (await reader.readLine()).trim();
			throw new Error(message || 'SCP download failed.');
		}
		const line = await reader.readLine();
		if (marker === 84 /* T */) {
			await writeScpData(stream, Buffer.from([0]));
			continue;
		}
		if (marker !== 67 /* C */) {
			throw new Error(`Unexpected SCP file header: ${String.fromCharCode(marker)}${line}`);
		}
		const match = line.match(/^[0-7]{4}\s+(\d+)\s+(.+)$/);
		if (!match) {
			throw new Error(`Invalid SCP file header: C${line}`);
		}
		const size = Number(match[1]);
		if (!Number.isFinite(size) || size < 0) {
			throw new Error(`Invalid SCP file size: ${match[1]}`);
		}
		return { size, name: match[2] };
	}
}

function writeScpData(stream: ISSHExecStream, data: Buffer | string): Promise<void> {
	return new Promise((resolve, reject) => {
		try {
			if (stream.write(data)) {
				resolve();
				return;
			}
			const cleanup = (): void => {
				stream.off('close', onClose);
				stream.off('drain', onDrain);
				stream.off('error', onError);
			};
			const onClose = (): void => {
				cleanup();
				reject(new Error('SCP stream closed while waiting for write backpressure.'));
			};
			const onDrain = (): void => {
				cleanup();
				resolve();
			};
			const onError = (error: Error): void => {
				cleanup();
				reject(error);
			};
			stream.once('close', onClose);
			stream.once('drain', onDrain);
			stream.once('error', onError);
		} catch (error) {
			reject(error);
		}
	});
}
function waitForScpClose(stream: ISSHExecStream): Promise<void> {
	return new Promise((resolve, reject) => {
		stream.on('close', code => {
			const stderr = SCP_EXEC_DIAGNOSTICS.get(stream)?.stderr.trim();
			SCP_EXEC_DIAGNOSTICS.delete(stream);
			if (code === 0 || (code === null && !stderr)) {
				resolve();
				return;
			}
			reject(new Error(stderr || `SCP command failed with exit code ${code}.`));
		});
		stream.on('error', error => {
			SCP_EXEC_DIAGNOSTICS.delete(stream);
			reject(error);
		});
	});
}

function formatScpMode(mode: number): string {
	return (mode & 0o777).toString(8).padStart(4, '0');
}

function sanitizeScpFileName(name: string): string {
	return name.replace(/[\r\n]/g, '_') || 'payload';
}

function getTransferStrategy(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint): ITurboFileTransferResult['strategy'] {
	if (source.kind === 'local' && target.kind === 'local') {
		return 'local-copy';
	}
	if (source.kind === 'local') {
		if (target.preferredProtocol === 'tar') {
			return 'tar-upload';
		}
		if (target.preferredProtocol !== 'sftp') {
			return 'scp-upload';
		}
		return 'sftp-upload';
	}
	if (target.kind === 'local') {
		if (source.preferredProtocol === 'tar') {
			return 'tar-download';
		}
		if (source.preferredProtocol !== 'sftp') {
			return 'scp-download';
		}
		return 'sftp-download';
	}
	if (source.connection && target.connection && isSameSshConnection(source.connection, target.connection)) {
		return 'remote-copy';
	}
	return transferAttemptToStrategy(resolveTransferPlan({ source, target, itemCount: 1 }).attempts[0]);
}

function getPreparedDirectRouteProtocol(attempt: ITurboFileTransferAttempt | undefined): DirectRouteProbeProtocol {
	return attempt?.protocol ?? 'scp';
}

function isPreparedDirectRouteProtocolSupported(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, protocol: DirectRouteProbeProtocol): boolean {
	if (protocol === 'tar') {
		return source.supportsTar !== false && target.supportsTar !== false;
	}
	if (protocol === 'rsync') {
		return source.supportsRsync === true && target.supportsRsync === true;
	}
	return true;
}

function getPreparedDirectRouteProtocols(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint): DirectRouteProbeProtocol[] {
	if (looksLikeWindowsPath(source.path) || looksLikeWindowsPath(target.path)) {
		return [];
	}
	const protocols = new Set<DirectRouteProbeProtocol>();
	for (const shape of [{ sourceType: 'file' as const, itemCount: 1 }, { sourceType: 'file' as const, itemCount: 2 }]) {
		for (const attempt of resolveTransferPlan({ source, target, ...shape }).attempts) {
			if (attempt.route !== 'direct') {
				continue;
			}
			if (!isPreparedDirectRouteProtocolSupported(source, target, attempt.protocol)) {
				continue;
			}
			protocols.add(attempt.protocol);
		}
	}
	return [...protocols];
}

function transferAttemptToStrategy(attempt: ITurboFileTransferAttempt | undefined): ITurboFileTransferResult['strategy'] {
	if (!attempt) {
		return 'scp-direct';
	}
	if (attempt.route === 'direct') {
		switch (attempt.protocol) {
			case 'rsync':
				return 'rsync-direct';
			case 'tar':
				return 'tar-direct';
			case 'sftp':
				return 'sftp-direct';
			case 'scp':
				return 'scp-direct';
		}
	}
	if (attempt.route === 'relay') {
		switch (attempt.protocol) {
			case 'rsync':
				return 'rsync-relay';
			case 'tar':
				return 'tar-relay';
			case 'sftp':
				return 'sftp-relay';
			case 'scp':
				return 'scp-relay';
		}
	}
	switch (attempt.protocol) {
		case 'rsync':
			return 'rsync-upload';
		case 'tar':
			return 'tar-upload';
		case 'sftp':
			return 'sftp-upload';
		case 'scp':
			return 'scp-upload';
	}
}

function transferAttemptToDirectionalStrategy(source: ITurboFileTransferEndpoint, target: ITurboFileTransferEndpoint, attempt: ITurboFileTransferAttempt | undefined): ITurboFileTransferResult['strategy'] {
	if (!attempt || attempt.route !== 'local' || target.kind !== 'local') {
		return transferAttemptToStrategy(attempt);
	}
	switch (attempt.protocol) {
		case 'rsync':
			return 'rsync-download';
		case 'tar':
			return 'tar-download';
		case 'sftp':
			return 'sftp-download';
		case 'scp':
			return source.kind === 'ssh' ? 'scp-download' : 'scp-upload';
	}
}

function getLocalCommandProtocolsFromPlan(attempts: readonly ITurboFileTransferAttempt[]): Array<'scp' | 'rsync'> {
	return attempts
		.filter((attempt): attempt is ITurboFileTransferAttempt & { readonly protocol: 'scp' | 'rsync' } => attempt.route === 'local' && (attempt.protocol === 'scp' || attempt.protocol === 'rsync'))
		.map(attempt => attempt.protocol);
}

function getSshToSshTransferProtocol(source: ITurboFileTransferEndpoint): TurboFileTransferProtocol {
	return source.preferredProtocol ?? 'auto-fast';
}

function formatTransferStrategyName(strategy: ITurboFileTransferResult['strategy']): string {
	return strategy.replace(/-/g, ' ');
}

function getDirectFallbackProgress(error: unknown): { readonly detail: string; readonly directFallbackReason: NonNullable<ITurboFileTransferProgressEvent['directFallbackReason']> } | undefined {
	if (error instanceof TurboFileDirectUnavailableError) {
		return { detail: '直连不可用，正在中转。', directFallbackReason: 'unavailable' };
	}
	if (error instanceof TurboFileDirectDataError) {
		return { detail: '直连传输失败，正在中转。', directFallbackReason: 'data-failure' };
	}
	return undefined;
}

function shouldInvalidatePreparedDirectRoute(error: unknown): boolean {
	if (error instanceof TurboFileDirectUnavailableError) {
		return true;
	}
	const transferCause = error instanceof TurboFileDirectDataError ? error.transferCause : error;
	const category = classifyTurboFileTransferFailure(transferCause).category;
	return category === 'authentication'
		|| category === 'protocol-unavailable'
		|| category === 'direct-unavailable'
		|| category === 'network-transient';
}

function formatTransferError(error: unknown): string {
	return getTurboFileTransferErrorMessage(error);
}

function canBatchRsyncPreserveTargetNames(items: readonly ITurboFileBatchTransferItem[]): boolean {
	return items.every(item => item.targetName === getTransferName(item.sourcePath));
}

function shouldPreferTarForMultiItemTransfer(preferredProtocol: TurboFileTransferProtocol | undefined): boolean {
	return preferredProtocol === undefined || preferredProtocol === 'auto-fast' || preferredProtocol === 'tar';
}

function forceBatchTransferProtocol(request: ITurboFileBatchTransferRequest, preferredProtocol: TurboFileTransferAttemptProtocol): ITurboFileBatchTransferRequest {
	return {
		...request,
		source: request.source.kind === 'ssh' ? { ...request.source, preferredProtocol } : request.source,
		targetDirectory: request.targetDirectory.kind === 'ssh' ? { ...request.targetDirectory, preferredProtocol } : request.targetDirectory,
		attemptProtocol: preferredProtocol
	};
}

function canUseNativeOpenSshScpCommand(connection: ITurboFileSshConnectionOptions | undefined): boolean {
	if (!connection) {
		return false;
	}
	return !!connection.password || !!connection.privateKeyPath || !!connection.privateKey || !connection.passphrase;
}

async function withNativeOpenSshArgs<T>(connection: ITurboFileSshConnectionOptions, tool: ILocalSshTool, remoteCommand: string, task: (args: string[], env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
	let tempPrivateKeyPath: string | undefined;
	let tempPasswordPath: string | undefined;
	let tempAskPassPath: string | undefined;
	const args = [
		'-T',
		'-o', 'StrictHostKeyChecking=accept-new',
		'-o', 'UserKnownHostsFile=/dev/null',
		'-o', 'Compression=no',
		'-o', 'IPQoS=throughput',
		'-o', 'RekeyLimit=16G',
		'-o', 'ConnectTimeout=5',
		'-o', 'ConnectionAttempts=1',
		'-o', 'ServerAliveInterval=15',
		'-o', 'ServerAliveCountMax=2',
		'-o', 'LogLevel=ERROR'
	];
	let env: NodeJS.ProcessEnv = tool.env;
	const askPassSecret = connection.password ?? connection.passphrase;
	if (askPassSecret) {
		tempPasswordPath = join(tmpdir(), `turbofile-native-ssh-${randomUUID()}.secret`);
		tempAskPassPath = join(tmpdir(), `turbofile-native-ssh-${randomUUID()}.cmd`);
		await fsp.writeFile(tempPasswordPath, askPassSecret, { mode: 0o600 });
		await fsp.writeFile(tempAskPassPath, `@echo off\r\ntype "${tempPasswordPath.replace(/"/g, '""')}"\r\n`, { mode: 0o700 });
		env = {
			...tool.env,
			SSH_ASKPASS: tempAskPassPath,
			SSH_ASKPASS_REQUIRE: 'force',
			DISPLAY: 'turbofile'
		};
		args.push('-o', 'NumberOfPasswordPrompts=1');
		args.push('-o', 'PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		args.push('-o', 'BatchMode=yes');
	}
	if (connection.port && connection.port !== 22) {
		args.push('-p', String(connection.port));
	}
	if (connection.privateKeyPath) {
		args.push('-i', toOpenSshLocalPath(connection.privateKeyPath));
	} else if (connection.privateKey) {
		tempPrivateKeyPath = join(tmpdir(), `turbofile-native-ssh-${randomUUID()}.key`);
		await fsp.writeFile(tempPrivateKeyPath, connection.privateKey, { mode: 0o600 });
		args.push('-i', toOpenSshLocalPath(tempPrivateKeyPath));
	}
	args.push(`${connection.username}@${connection.host}`, remoteCommand);

	try {
		return await task(args, env);
	} finally {
		await Promise.all([
			tempPrivateKeyPath ? fsp.rm(tempPrivateKeyPath, { force: true }).catch(() => undefined) : undefined,
			tempPasswordPath ? fsp.rm(tempPasswordPath, { force: true }).catch(() => undefined) : undefined,
			tempAskPassPath ? fsp.rm(tempAskPassPath, { force: true }).catch(() => undefined) : undefined
		]);
	}
}

async function withNativeOpenSshScpBaseArgs<T>(connection: ITurboFileSshConnectionOptions, task: (args: string[], env?: NodeJS.ProcessEnv) => Promise<T>, legacyProtocol = false): Promise<T> {
	let tempPrivateKeyPath: string | undefined;
	let tempPasswordPath: string | undefined;
	let tempAskPassPath: string | undefined;
	// Use scp's default (SFTP-based) protocol — measured ~12% faster and more consistent for a
	// single large file than the legacy rcp protocol (`-O`), which is also unsupported on older
	// scp.exe builds. RekeyLimit=16G avoids mid-transfer key renegotiation stalls on large files.
	// NAS-style non-standard SCP ports use legacy scp because their SFTP subsystem can reject
	// shell-valid absolute paths even though the SCP wire protocol accepts them.
	const args = [
		...(legacyProtocol ? ['-O'] : []),
		'-q',
		'-o', 'StrictHostKeyChecking=accept-new',
		'-o', 'UserKnownHostsFile=/dev/null',
		'-o', 'Compression=no',
		'-o', 'IPQoS=throughput',
		'-o', 'RekeyLimit=16G',
		'-o', 'LogLevel=ERROR'
	];
	let env: NodeJS.ProcessEnv | undefined;
	const askPassSecret = connection.password ?? connection.passphrase;
	if (askPassSecret) {
		tempPasswordPath = join(tmpdir(), `turbofile-native-scp-${randomUUID()}.secret`);
		tempAskPassPath = join(tmpdir(), `turbofile-native-scp-${randomUUID()}.cmd`);
		await fsp.writeFile(tempPasswordPath, askPassSecret, { mode: 0o600 });
		await fsp.writeFile(tempAskPassPath, `@echo off\r\ntype "${tempPasswordPath.replace(/"/g, '""')}"\r\n`, { mode: 0o700 });
		env = {
			...process.env,
			SSH_ASKPASS: tempAskPassPath,
			SSH_ASKPASS_REQUIRE: 'force',
			DISPLAY: 'turbofile'
		};
		args.push('-o', 'NumberOfPasswordPrompts=1');
	} else {
		args.push('-o', 'BatchMode=yes');
	}
	if (connection.port && connection.port !== 22) {
		args.push('-P', String(connection.port));
	}
	if (connection.privateKeyPath) {
		args.push('-i', toOpenSshLocalPath(connection.privateKeyPath));
	} else if (connection.privateKey) {
		tempPrivateKeyPath = join(tmpdir(), `turbofile-native-scp-${randomUUID()}.key`);
		await fsp.writeFile(tempPrivateKeyPath, connection.privateKey, { mode: 0o600 });
		args.push('-i', toOpenSshLocalPath(tempPrivateKeyPath));
	}

	try {
		return await task(args, env);
	} finally {
		await Promise.all([
			tempPrivateKeyPath ? fsp.rm(tempPrivateKeyPath, { force: true }).catch(() => undefined) : undefined,
			tempPasswordPath ? fsp.rm(tempPasswordPath, { force: true }).catch(() => undefined) : undefined,
			tempAskPassPath ? fsp.rm(tempAskPassPath, { force: true }).catch(() => undefined) : undefined
		]);
	}
}

function formatNativeScpRemoteSpec(connection: ITurboFileSshConnectionOptions, remotePath: string): string {
	return `${connection.username}@${connection.host}:${remotePath}`;
}

function getNativeScpLocalDirectoryContentsPath(localPath: string): string {
	const trimmed = localPath.replace(/[\\/]+$/g, '');
	const separator = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';
	return `${trimmed}${separator}.`;
}

function getRemoteDirectoryContentsPath(remotePath: string): string {
	return `${ensureTrailingRemoteSlash(trimTrailingRemoteSlash(remotePath))}.`;
}

let localSshToolPromise: Promise<ILocalSshTool> | undefined;
let localZstdToolPromise: Promise<ILocalZstdTool> | undefined;
let localRsyncToolPromise: Promise<ILocalRsyncTool> | undefined;

function resolveLocalSshTool(): Promise<ILocalSshTool> {
	localSshToolPromise ??= doResolveLocalSshTool();
	return localSshToolPromise;
}

async function doResolveLocalSshTool(): Promise<ILocalSshTool> {
	if (platform() !== 'win32') {
		return createLocalSshTool('ssh');
	}
	for (const candidate of getBundledLocalSshCandidates()) {
		if (await localPathExists(candidate)) {
			return createLocalSshTool(candidate);
		}
	}
	return createLocalSshTool('ssh.exe');
}

function createLocalSshTool(executable: string): ILocalSshTool {
	const executableDirectory = /[\\/]/.test(executable) ? dirname(executable) : undefined;
	const env = createLocalToolEnvironment(executableDirectory);
	return { executable, env };
}

function resolveLocalZstdTool(): Promise<ILocalZstdTool> {
	localZstdToolPromise ??= doResolveLocalZstdTool();
	return localZstdToolPromise;
}

async function doResolveLocalZstdTool(): Promise<ILocalZstdTool> {
	if (platform() !== 'win32') {
		return createLocalZstdTool('zstd');
	}
	const whereOutput = await runLocalCommandBuffer('where.exe', ['zstd.exe'], 1024 * 1024);
	const executable = whereOutput.toString().split(/\r?\n/).map(line => line.trim()).find(line => !!line) ?? 'zstd.exe';
	return createLocalZstdTool(executable);
}

function createLocalZstdTool(executable: string): ILocalZstdTool {
	const executableDirectory = /[\\/]/.test(executable) ? dirname(executable) : undefined;
	const env = createLocalToolEnvironment(executableDirectory);
	return { executable, env };
}

function resolveLocalRsyncTool(): Promise<ILocalRsyncTool> {
	localRsyncToolPromise ??= doResolveLocalRsyncTool();
	return localRsyncToolPromise;
}

async function doResolveLocalRsyncTool(): Promise<ILocalRsyncTool> {
	if (platform() !== 'win32') {
		return createLocalRsyncTool('rsync', 'posix');
	}
	for (const candidate of getBundledLocalRsyncCandidates()) {
		if (await localPathExists(candidate)) {
			return createLocalRsyncTool(candidate, 'cygwin');
		}
	}
	throw new Error('No such file: bundled TurboFile rsync.exe was not found.');
}

async function createLocalRsyncTool(executable: string, pathFlavor: ILocalRsyncTool['pathFlavor']): Promise<ILocalRsyncTool> {
	const executableDirectory = /[\\/]/.test(executable) ? dirname(executable) : undefined;
	const sshCandidate = executableDirectory ? join(executableDirectory, 'ssh.exe') : undefined;
	const sshExecutable = sshCandidate && await localPathExists(sshCandidate) ? sshCandidate : undefined;
	const env = createLocalToolEnvironment(executableDirectory);
	if (executableDirectory) {
		env.CWRSYNCHOME ??= executableDirectory;
	}
	return { executable, sshExecutable, pathFlavor, env };
}

function createLocalToolEnvironment(executableDirectory: string | undefined): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	const isWindowsHost = platform() === 'win32';
	if (isWindowsHost) {
		// Spreading process.env loses Windows' case-insensitive lookup. Keep the inherited Path
		// before adding our tools, and avoid giving Node competing PATH and Path entries.
		const inheritedPathKey = Object.keys(env).find(key => key.toLowerCase() === 'path');
		const inheritedPath = process.env.PATH ?? (inheritedPathKey ? env[inheritedPathKey] : undefined);
		for (const key of Object.keys(env)) {
			if (key.toLowerCase() === 'path') {
				delete env[key];
			}
		}
		if (inheritedPath !== undefined) {
			env.PATH = inheritedPath;
		}
	}
	if (executableDirectory) {
		const pathDelimiter = isWindowsHost ? ';' : ':';
		env.PATH = [executableDirectory, env.PATH].filter((value): value is string => !!value).join(pathDelimiter);
	}
	if (isWindowsHost && env.USERPROFILE) {
		env.HOME = env.USERPROFILE;
	}
	env.LC_ALL ??= 'C';
	env.LANG ??= 'C';
	return env;
}

function getBundledLocalRsyncCandidates(): string[] {
	const relativePath = join('resources', 'turbofile', 'rsync', 'win32', 'rsync.exe');
	const appPath = safeGetElectronAppPath();
	const cwd = process.cwd();
	const roots = [
		appPath,
		join(appPath, 'out'),
		dirname(appPath),
		process.resourcesPath,
		process.resourcesPath ? join(process.resourcesPath, 'app') : undefined,
		cwd,
		join(cwd, 'out'),
		dirname(cwd)
	].filter((value): value is string => !!value);
	return [...new Set(roots.map(root => join(root, relativePath)))];
}

function getBundledLocalSshCandidates(): string[] {
	return getBundledLocalRsyncCandidates().map(candidate => join(dirname(candidate), 'ssh.exe'));
}

function safeGetElectronAppPath(): string {
	try {
		return app.getAppPath();
	} catch {
		return process.cwd();
	}
}

async function localPathExists(path: string): Promise<boolean> {
	try {
		await fsp.access(path);
		return true;
	} catch {
		return false;
	}
}

async function withLocalRsyncSshEnvironment<T>(connection: ITurboFileSshConnectionOptions, tool: ILocalRsyncTool, task: (env: NodeJS.ProcessEnv, identityPath?: string) => Promise<T>): Promise<T> {
	const askPassSecret = connection.password ?? connection.passphrase;
	let tempPrivateKeyPath: string | undefined;
	let tempPasswordPath: string | undefined;
	let tempAskPassPath: string | undefined;
	try {
		if (connection.privateKey && !connection.privateKeyPath) {
			tempPrivateKeyPath = join(tmpdir(), `turbofile-rsync-${randomUUID()}.key`);
			await fsp.writeFile(tempPrivateKeyPath, connection.privateKey.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n?$/, '\n'), { mode: 0o600 });
			await fsp.chmod(tempPrivateKeyPath, 0o600).catch(() => undefined);
		}

		if (!askPassSecret) {
			return await task(tool.env, tempPrivateKeyPath);
		}

		const isWindowsHost = platform() === 'win32';
		tempPasswordPath = join(tmpdir(), `turbofile-rsync-${randomUUID()}.secret`);
		tempAskPassPath = join(tmpdir(), `turbofile-rsync-${randomUUID()}${isWindowsHost ? '.cmd' : '.sh'}`);
		await fsp.writeFile(tempPasswordPath, askPassSecret, { mode: 0o600 });
		if (isWindowsHost) {
			// Keep SSH_ASKPASS as a native Windows path. The bundled rsync still needs cygwin-style
			// file paths, but MSYS2 ssh.exe can exec a .cmd askpass only when it receives C:\... here.
			await fsp.writeFile(tempAskPassPath, `@echo off\r\ntype "${tempPasswordPath.replace(/"/g, '""')}"\r\n`, { mode: 0o700 });
		} else {
			await fsp.writeFile(tempAskPassPath, `#!/bin/sh\ncat ${quotePosixShellArg(tempPasswordPath)}\n`, { mode: 0o700 });
		}
		await fsp.chmod(tempAskPassPath, 0o700).catch(() => undefined);
		return await task({
			...tool.env,
			SSH_ASKPASS: isWindowsHost ? tempAskPassPath : toRsyncLocalPath(tempAskPassPath, tool.pathFlavor),
			SSH_ASKPASS_REQUIRE: 'force',
			DISPLAY: 'turbofile'
		}, tempPrivateKeyPath);
	} finally {
		await Promise.all([
			tempPrivateKeyPath ? fsp.rm(tempPrivateKeyPath, { force: true }).catch(() => undefined) : undefined,
			tempPasswordPath ? fsp.rm(tempPasswordPath, { force: true }).catch(() => undefined) : undefined,
			tempAskPassPath ? fsp.rm(tempAskPassPath, { force: true }).catch(() => undefined) : undefined
		]);
	}
}

function buildLocalRsyncSshTransport(connection: ITurboFileSshConnectionOptions, sshExecutable?: string, identityPathOverride?: string): string {
	const hasAskPassSecret = !!(connection.password ?? connection.passphrase);
	const parts = [
		formatLocalRsyncCommand(sshExecutable ?? 'ssh'),
		'-T',
		'-F /dev/null',
		'-o StrictHostKeyChecking=accept-new',
		'-o UserKnownHostsFile=/dev/null',
		'-o Compression=no',
		'-o LogLevel=ERROR',
		'-o ConnectTimeout=8',
		'-o ConnectionAttempts=1',
		'-o ServerAliveInterval=15',
		'-o ServerAliveCountMax=2'
	];
	if (hasAskPassSecret) {
		parts.push('-o BatchMode=no');
		parts.push('-o NumberOfPasswordPrompts=1');
		parts.push('-o PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		parts.push('-o BatchMode=yes');
	}
	const identityPath = identityPathOverride ?? connection.privateKeyPath;
	if (identityPath) {
		const formattedIdentityPath = sshExecutable ? toRsyncLocalPath(identityPath) : toOpenSshLocalPath(identityPath);
		parts.push(`-i ${quoteLocalShellArg(formattedIdentityPath)}`);
	}
	if (connection.port && connection.port !== 22) {
		parts.push(`-p ${connection.port}`);
	}
	return parts.join(' ');
}

function formatLocalRsyncCommand(command: string): string {
	return /[\\/]/.test(command) ? quoteLocalShellArg(toRsyncLocalPath(command)) : command;
}

function formatRsyncRemoteSpec(connection: ITurboFileSshConnectionOptions, remotePath: string): string {
	return `${connection.username}@${connection.host}:${remotePath}`;
}

function toRsyncLocalPath(path: string, flavor: ILocalRsyncTool['pathFlavor'] = 'cygwin'): string {
	const normalized = path.replace(/\\/g, '/');
	const driveMatch = normalized.match(/^([A-Za-z]):\/(.*)$/);
	if (driveMatch) {
		if (flavor === 'posix') {
			return normalized;
		}
		const drive = driveMatch[1].toLowerCase();
		return `/cygdrive/${drive}/${driveMatch[2]}`;
	}
	return normalized;
}

function toOpenSshLocalPath(path: string): string {
	return path.replace(/\\/g, '/');
}

function normalizeTarListPath(path: string): string {
	return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

function quoteLocalShellArg(value: string): string {
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

function getDirectSshRouteCacheKey(source: ITurboFileSshConnectionOptions, target: ITurboFileSshConnectionOptions): string {
	return `${getSshConnectionRouteKey(source)}=>${getSshConnectionRouteKey(target)}`;
}

function invertDirectSshRoute(route: TurboFileDirectSshRoute): TurboFileDirectSshRoute {
	return route === 'source-push' ? 'target-pull' : 'source-push';
}

function getDirectScpProbePairKey(source: ITurboFileSshConnectionOptions, target: ITurboFileSshConnectionOptions, protocol: DirectRouteProbeProtocol): string {
	const pair = [getDirectScpProbeConnectionKey(source), getDirectScpProbeConnectionKey(target)].sort();
	return `${pair[0]}<=>${pair[1]}:${protocol}`;
}

function getDirectScpProbeConnectionKey(connection: ITurboFileSshConnectionOptions): string {
	const credentialFingerprint = createHash('sha256')
		.update([connection.password ?? '', connection.privateKey ?? '', connection.privateKeyPath ?? '', connection.passphrase ?? ''].join('\0'))
		.digest('hex');
	return `${getSshConnectionRouteKey(connection)}:${credentialFingerprint}`;
}

function isPersistedDirectRoute(entry: IPersistedDirectRoute): boolean {
	return !!entry
		&& typeof entry.sourceKey === 'string'
		&& typeof entry.targetKey === 'string'
		&& (entry.protocol === 'scp' || entry.protocol === 'sftp' || entry.protocol === 'tar' || entry.protocol === 'rsync')
		&& (entry.route === 'source-push' || entry.route === 'target-pull')
		&& Number.isFinite(entry.preparedAt);
}

function normalizePersistedDirectRoute(sourceKey: string, targetKey: string, protocol: DirectRouteProbeProtocol, route: TurboFileDirectSshRoute, preparedAt: number): IPersistedDirectRoute {
	return sourceKey <= targetKey
		? { sourceKey, targetKey, protocol, route, preparedAt }
		: { sourceKey: targetKey, targetKey: sourceKey, protocol, route: invertDirectSshRoute(route), preparedAt };
}

function getPersistedDirectRouteKey(sourceKey: string, targetKey: string, protocol: DirectRouteProbeProtocol): string {
	return `${sourceKey}<=>${targetKey}:${protocol}`;
}

function getSshConnectionRouteKey(connection: ITurboFileSshConnectionOptions): string {
	const auth = connection.password ? 'password' : connection.privateKeyPath || connection.privateKey ? 'privateKey' : 'agent';
	return `${connection.username}@${connection.host}:${connection.port || 22}:${auth}`;
}

function getFileTypeFromStats(stats: ISFTPStats): TurboFileFileType {
	return stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : stats.isSymbolicLink() ? 'symlink' : 'unknown';
}

function joinRemotePath(parentPath: string, name: string): string {
	if (!parentPath || parentPath === '/') {
		return `/${name}`;
	}
	const separator = parentPath.includes('\\') && !parentPath.includes('/') ? '\\' : '/';
	return parentPath.endsWith('/') || parentPath.endsWith('\\') ? `${parentPath}${name}` : `${parentPath}${separator}${name}`;
}

function getRemoteParentPath(path: string): string {
	const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
	if (!normalized || normalized === '/') {
		return '/';
	}
	const index = normalized.lastIndexOf('/');
	if (index < 0) {
		return '.';
	}
	if (index === 0) {
		return '/';
	}
	return normalized.substring(0, index);
}

function replaceTrashItemOriginalName(path: string, name: string): string {
	const windowsPath = looksLikeWindowsPath(path);
	const normalized = path.replace(/[\\/]+$/, '');
	const separatorIndex = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
	if (separatorIndex < 0) {
		return name;
	}
	const parent = normalized.slice(0, separatorIndex);
	const separator = windowsPath ? '\\' : '/';
	return parent ? `${parent}${separator}${name}` : `${separator}${name}`;
}

function buildShellBootstrapCommand(cwd: string): string {
	const commands = [
		'stty echo',
		'printf "\\033[H\\033[2J\\033[3J"',
		cwd ? `cd ${quotePosixShellArg(cwd)} 2>/dev/null || true` : undefined,
		`printf "\\n${SSH_TERMINAL_READY_MARKER}\\n"`
	].filter((command): command is string => !!command);

	return `${commands.join('; ')}\n`;
}

function ensureTrailingRemoteSlash(path: string): string {
	return path.endsWith('/') || path.endsWith('\\') ? path : `${path}/`;
}

function trimTrailingRemoteSlash(path: string): string {
	const trimmed = path.replace(/[\\/]+$/g, '');
	return trimmed || '/';
}

async function mapLimit<T, R>(items: readonly T[], limit: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workerCount = Math.max(1, Math.min(limit, items.length));
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (nextIndex < items.length) {
			const currentIndex = nextIndex++;
			results[currentIndex] = await mapper(items[currentIndex], currentIndex);
		}
	}));
	return results;
}

function getTransferName(path: string): string {
	const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
	if (slash >= 0) {
		return path.substring(slash + 1);
	}
	return basename(path);
}

function quotePosixShellArg(value: string): string {
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

function isRemotePathMissingError(error: unknown): boolean {
	const candidate = error as { readonly code?: string | number; readonly message?: string } | undefined;
	return candidate?.code === 2
		|| candidate?.code === 'ENOENT'
		|| /no such file|not found/i.test(candidate?.message ?? '');
}

function isRemotePathAlreadyExistsError(error: unknown): boolean {
	const candidate = error as { readonly code?: string | number; readonly message?: string } | undefined;
	return candidate?.code === 'EEXIST'
		|| /already exists|file exists|directory exists/i.test(candidate?.message ?? '');
}

function isRemotePathGenericFailure(error: unknown): boolean {
	const candidate = error as { readonly code?: string | number; readonly message?: string } | undefined;
	return candidate?.code === 4
		|| /^(?:failure|operation failed)$/i.test((candidate?.message ?? '').trim());
}

function isRemotePermissionError(error: unknown): boolean {
	const candidate = error as { readonly code?: string | number; readonly message?: string } | undefined;
	return candidate?.code === 'EACCES'
		|| candidate?.code === 'EPERM'
		|| candidate?.code === 3
		|| /permission denied|operation not permitted|access denied|权限不足|拒绝访问/i.test(candidate?.message ?? '');
}

function isCrossDeviceMoveError(error: unknown): boolean {
	const candidate = error as NodeJS.ErrnoException | undefined;
	return candidate?.code === 'EXDEV';
}

function isRemoteMutationShellCompatibilityError(error: Error): boolean {
	return /(?:bash|sh|xargs|mkdir|mv|cp|rm|python3|powershell(?:\.exe)?): (?:command )?not found|command not found|not recognized as (?:an internal|the name of)|unknown option|unrecognized option|illegal option|invalid option|bad option|not an applet|syntax error|unexpected operator|read: illegal option/i.test(error.message);
}

function quotePortablePosixOperand(value: string): string {
	return quotePosixShellArg(value.startsWith('-') ? `./${value}` : value);
}

function buildPortablePosixMkdir(path: string): string {
	return `mkdir -p ${quotePortablePosixOperand(path)}`;
}

function buildPortablePosixRm(path: string, recursive: boolean): string {
	return `rm ${recursive ? '-rf' : '-f'} ${quotePortablePosixOperand(path)}`;
}

function buildPortablePosixRmMany(paths: readonly string[], recursive: boolean): string {
	return `rm ${recursive ? '-rf' : '-f'} ${paths.map(quotePortablePosixOperand).join(' ')}`;
}

function normalizeTransferDependencies(packages: readonly TurboFileTransferDependency[]): TurboFileTransferDependency[] {
	const allowed = new Set<TurboFileTransferDependency>(['rsync', 'sshpass']);
	const normalized: TurboFileTransferDependency[] = [];
	for (const pkg of packages) {
		if (allowed.has(pkg) && !normalized.includes(pkg)) {
			normalized.push(pkg);
		}
	}
	return normalized;
}

function getMissingTransferDependencies(packages: readonly TurboFileTransferDependency[], capabilities: ITurboFileRemoteCapabilities): TurboFileTransferDependency[] {
	return packages.filter(pkg => pkg === 'rsync' ? !capabilities.rsync : !capabilities.sshpass);
}

function buildTransferDependencyInstallCommand(packages: readonly TurboFileTransferDependency[], options: ITurboFileSshConnectionOptions): string {
	const packageArgs = packages.map(pkg => quotePosixShellArg(pkg)).join(' ');
	const installScript = [
		'set -e',
		`packages="${packages.join(' ')}"`,
		'if command -v apt-get >/dev/null 2>&1; then export DEBIAN_FRONTEND=noninteractive; apt-get update && apt-get install -y "$@"',
		'elif command -v dnf >/dev/null 2>&1; then dnf install -y "$@"',
		'elif command -v yum >/dev/null 2>&1; then yum install -y "$@"',
		'elif command -v pacman >/dev/null 2>&1; then pacman -Sy --noconfirm "$@"',
		'elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install "$@"',
		'elif command -v apk >/dev/null 2>&1; then apk add --no-cache "$@"',
		'else echo "未找到支持的包管理器，请手动安装 rsync 和 sshpass。" >&2; exit 42',
		'fi'
	].join('; ');
	const installViaRoot = `sh -c ${quotePosixShellArg(installScript)} sh ${packageArgs}`;
	const installViaPasswordSudo = options.password
		? ` || (printf %s ${quotePosixShellArg(`${options.password}\n`)} | sudo -S -p '' sh -c ${quotePosixShellArg(installScript)} sh ${packageArgs})`
		: '';
	// Prefer root or passwordless sudo; password sudo is only attempted when the SSH password is available.
	return [
		'if [ "$(id -u)" -eq 0 ]; then',
		installViaRoot,
		'; elif command -v sudo >/dev/null 2>&1; then',
		`(sudo -n sh -c ${quotePosixShellArg(installScript)} sh ${packageArgs})${installViaPasswordSudo}`,
		'; else echo "当前用户不是 root，且远端没有 sudo，无法自动安装。" >&2; exit 43; fi'
	].join(' ');
}

function buildTarCreateFromDirectoryCommand(path: string): string {
	return `command -v tar >/dev/null 2>&1 && tar -cf - -C ${quotePosixShellArg(path)} .`;
}

function buildTarCreateFromItemsCommand(parentPath: string, names: readonly string[]): string {
	const itemArgs = names.map(name => quotePosixShellArg(name)).join(' ');
	return `command -v tar >/dev/null 2>&1 && tar -cf - -C ${quotePosixShellArg(parentPath)} -- ${itemArgs}`;
}

function buildTarExtractToExactDirectoryCommand(path: string): string {
	const target = quotePosixShellArg(path);
	return `command -v tar >/dev/null 2>&1 && ${buildPortablePosixRm(path, true)} && ${buildPortablePosixMkdir(path)} && tar -xf - -C ${target}`;
}

function buildPrepareTarExtractToExactDirectoryCommand(path: string): string {
	return `command -v tar >/dev/null 2>&1 && ${buildPortablePosixRm(path, true)} && ${buildPortablePosixMkdir(path)}`;
}

function buildTarExtractStreamToDirectoryCommand(path: string): string {
	const target = quotePosixShellArg(path);
	return `command -v tar >/dev/null 2>&1 && tar -xf - -C ${target}`;
}

function buildPrepareTarZstdExtractToExactDirectoryCommand(path: string): string {
	return `command -v tar >/dev/null 2>&1 && command -v zstd >/dev/null 2>&1 && ${buildPortablePosixRm(path, true)} && ${buildPortablePosixMkdir(path)}`;
}

function buildTarZstdExtractToDirectoryCommand(path: string): string {
	const target = quotePosixShellArg(path);
	return `command -v tar >/dev/null 2>&1 && command -v zstd >/dev/null 2>&1 && zstd -d -c | tar -xf - -C ${target}`;
}

function buildTarExtractToDirectoryCommand(targetDirectory: string, targetNames: readonly string[]): string {
	const target = quotePosixShellArg(targetDirectory);
	const cleanupPaths = targetNames.map(name => joinRemotePath(targetDirectory, name));
	const cleanup = cleanupPaths.length ? `${buildPortablePosixRmMany(cleanupPaths, true)} && ` : '';
	return `command -v tar >/dev/null 2>&1 && ${buildPortablePosixMkdir(targetDirectory)} && ${cleanup}tar -xf - -C ${target}`;
}

function buildPrepareTarExtractToDirectoryFromListCommand(targetDirectory: string, requireZstd: boolean): string {
	const commands = [
		'set -e',
		'command -v tar >/dev/null 2>&1',
		requireZstd ? 'command -v zstd >/dev/null 2>&1' : undefined,
		buildPortablePosixMkdir(targetDirectory),
		'LC_ALL=C xargs -0 -r rm -rf'
	].filter((command): command is string => !!command);
	return `sh -c ${quotePosixShellArg(commands.join('; '))}`;
}

function buildTarSourcePushCommand(sourcePath: string, targetPath: string, targetUserHost: string, sshCommand: string, sshpassPrefix: string): string {
	const prepareTarget = `${buildPortablePosixRm(targetPath, true)} && ${buildPortablePosixMkdir(targetPath)} && command -v tar >/dev/null 2>&1`;
	const extractTarget = `${prepareTarget} && tar -xf - -C ${quotePosixShellArg(targetPath)}`;
	const remoteShell = `${sshpassPrefix}${sshCommand} ${quotePosixShellArg(targetUserHost)}`;
	return buildPipefailBashCommand(`command -v tar >/dev/null 2>&1 && ${buildDirectTarProgressPrerequisiteCommand()} && tar -cf - -C ${quotePosixShellArg(sourcePath)} . | ${buildDirectTarProgressPipeCommand()} | ${remoteShell} ${quotePosixShellArg(extractTarget)}`);
}

function buildTarItemsSourcePushCommand(parentPath: string, names: readonly string[], targetDirectory: string, targetNames: readonly string[], targetUserHost: string, sshCommand: string, sshpassPrefix: string): string {
	const target = quotePosixShellArg(targetDirectory);
	const cleanupPaths = targetNames.map(name => joinRemotePath(targetDirectory, name));
	const cleanup = cleanupPaths.length ? `${buildPortablePosixRmMany(cleanupPaths, true)} && ` : '';
	const prepareTarget = `command -v tar >/dev/null 2>&1 && ${buildPortablePosixMkdir(targetDirectory)} && ${cleanup}true`;
	const extractTarget = `${prepareTarget} && tar -xf - -C ${target}`;
	const remoteShell = `${sshpassPrefix}${sshCommand} ${quotePosixShellArg(targetUserHost)}`;
	return buildPipefailBashCommand(`${buildDirectTarProgressPrerequisiteCommand()} && ${buildTarCreateFromItemsCommand(parentPath, names)} | ${buildDirectTarProgressPipeCommand()} | ${remoteShell} ${quotePosixShellArg(extractTarget)}`);
}

function buildPreparedTarItemsSourcePushCommand(sourceCommand: string, targetDirectory: string, targetUserHost: string, sshCommand: string, sshpassPrefix: string): string {
	const remoteShell = `${sshpassPrefix}${sshCommand} ${quotePosixShellArg(targetUserHost)}`;
	const extractTarget = `command -v tar >/dev/null 2>&1 && tar -xf - -C ${quotePosixShellArg(targetDirectory)}`;
	return buildPipefailBashCommand(`${buildDirectTarProgressPrerequisiteCommand()} && ${sourceCommand} | ${buildDirectTarProgressPipeCommand()} | ${remoteShell} ${quotePosixShellArg(extractTarget)}`);
}

function buildTarTargetPullCommand(sourcePath: string, targetPath: string, sourceUserHost: string, sshCommand: string, sshpassPrefix: string): string {
	const createSource = `command -v tar >/dev/null 2>&1 && tar -cf - -C ${quotePosixShellArg(sourcePath)} .`;
	return buildPipefailBashCommand(`command -v tar >/dev/null 2>&1 && ${buildDirectTarProgressPrerequisiteCommand()} && ${buildPortablePosixRm(targetPath, true)} && ${buildPortablePosixMkdir(targetPath)} && ${sshpassPrefix}${sshCommand} ${quotePosixShellArg(sourceUserHost)} ${quotePosixShellArg(createSource)} | ${buildDirectTarProgressPipeCommand()} | tar -xf - -C ${quotePosixShellArg(targetPath)}`);
}

function buildTarItemsTargetPullCommand(parentPath: string, names: readonly string[], targetDirectory: string, targetNames: readonly string[], sourceUserHost: string, sshCommand: string, sshpassPrefix: string): string {
	const target = quotePosixShellArg(targetDirectory);
	const cleanupPaths = targetNames.map(name => joinRemotePath(targetDirectory, name));
	const cleanup = cleanupPaths.length ? `${buildPortablePosixRmMany(cleanupPaths, true)} && ` : '';
	const createSource = buildTarCreateFromItemsCommand(parentPath, names);
	return buildPipefailBashCommand(`command -v tar >/dev/null 2>&1 && ${buildDirectTarProgressPrerequisiteCommand()} && ${buildPortablePosixMkdir(targetDirectory)} && ${cleanup}${sshpassPrefix}${sshCommand} ${quotePosixShellArg(sourceUserHost)} ${quotePosixShellArg(createSource)} | ${buildDirectTarProgressPipeCommand()} | tar -xf - -C ${target}`);
}

function buildPreparedTarItemsTargetPullCommand(sourceCommand: string, targetDirectory: string, sourceUserHost: string, sshCommand: string, sshpassPrefix: string): string {
	const target = quotePosixShellArg(targetDirectory);
	return buildPipefailBashCommand(`command -v tar >/dev/null 2>&1 && ${buildDirectTarProgressPrerequisiteCommand()} && ${sshpassPrefix}${sshCommand} ${quotePosixShellArg(sourceUserHost)} ${quotePosixShellArg(sourceCommand)} | ${buildDirectTarProgressPipeCommand()} | tar -xf - -C ${target}`);
}

function buildPipefailBashCommand(command: string): string {
	// These commands already use absolute/standard POSIX tools verified by the direct-tar probe.
	// A login shell is both unnecessary and surprisingly expensive on hosts whose profile starts
	// Conda, npm or other interactive tooling (hundreds of milliseconds for every tiny transfer).
	// Also neutralize BASH_ENV so a non-interactive hook cannot reintroduce the same startup tail.
	return `BASH_ENV=/dev/null bash --noprofile --norc -c ${quotePosixShellArg(`set -o pipefail\n${command}`)}`;
}

function buildDirectTarProgressPipeCommand(): string {
	return 'LC_ALL=C dd bs=4M status=progress';
}

function buildDirectTarProgressPrerequisiteCommand(): string {
	return 'command -v dd >/dev/null 2>&1 && dd if=/dev/null of=/dev/null status=progress 2>/dev/null';
}

function writeInputToWritableStream(stream: { on(event: 'error', listener: (error: Error) => void): unknown; end(data: Buffer, callback?: () => void): void }, input: Uint8Array, context: string): Promise<void> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (callback: () => void): void => {
			if (settled) {
				return;
			}
			settled = true;
			callback();
		};
		// Keep this listener attached after the write callback as a defensive sink for a late EPIPE.
		// A closed SSH/process stdin must become a normal rejected operation, never an uncaught main-
		// process exception dialog.
		stream.on('error', error => finish(() => reject(new Error(`${context}: ${error.message}`))));
		try {
			stream.end(Buffer.from(input), () => finish(resolve));
		} catch (error) {
			finish(() => reject(error instanceof Error ? error : new Error(String(error))));
		}
	});
}

function waitForLocalProcessClose(child: ReturnType<typeof spawn>, context: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const maxDiagnosticBytes = 64 * 1024;
		const separator = Buffer.from('\n[...]\n');
		const retainedSegmentBytes = Math.floor((maxDiagnosticBytes - separator.length) / 2);
		let stderr = Buffer.alloc(0);
		child.stderr?.on('data', data => {
			const output = Buffer.concat([stderr, Buffer.isBuffer(data) ? data : Buffer.from(data)]);
			stderr = output.length <= maxDiagnosticBytes ? output : Buffer.concat([
				output.subarray(0, retainedSegmentBytes), separator, output.subarray(-retainedSegmentBytes)
			]);
		});
		child.on('error', reject);
		child.on('close', async code => {
			if (code === 0) {
				resolve();
				return;
			}
			reject(new Error(formatTransferProcessFailure(context, code, await decodeLocalProcessOutput(stderr))));
		});
	});
}

/** Keeps the failed process stage alongside its original diagnostic for logs and classification. */
function formatTransferProcessFailure(context: string, code: number | null, diagnostics: string): string {
	return diagnostics.trim()
		? localize('turbofile.transferProcessFailureDetails', "{0} failed with exit code {1}.\n{2}", context, code ?? 'unknown', diagnostics.trim())
		: localize('turbofile.transferProcessFailure', "{0} failed with exit code {1}.", context, code ?? 'unknown');
}

/** SSH output is UTF-8, but its Windows askpass helper can add diagnostics in the console code page. */
async function decodeLocalProcessOutput(output: Buffer): Promise<string> {
	const utf8 = new TextDecoder('utf-8', { fatal: true });
	try {
		return utf8.decode(output);
	} catch {
		if (platform() !== 'win32') {
			return output.toString('utf8');
		}
	}
	try {
		const encoding = await resolveTerminalEncoding();
		const iconv = await import('@vscode/iconv-lite-umd');
		// Decode complete lines after process exit so chunk boundaries cannot split characters.
		return output.toString('latin1').split('\n').map(rawLine => {
			const line = Buffer.from(rawLine, 'latin1');
			try {
				return utf8.decode(line);
			} catch {
				return iconv.default.decode(line, encoding);
			}
		}).join('\n');
	} catch {
		return output.toString('utf8');
	}
}

function createProgressPassThrough(onDelta?: (delta: number) => void): PassThrough {
	const stream = new PassThrough({ highWaterMark: 4 * 1024 * 1024 });
	if (onDelta) {
		stream.on('data', chunk => {
			try {
				onDelta(Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk)));
			} catch (error) {
				stream.destroy(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}
	return stream;
}

function runLocalCommand(command: string, args: string[], options: { readonly env?: NodeJS.ProcessEnv } = {}): Promise<void> {
	return new Promise((resolve, reject) => {
		execFile(command, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024, env: options.env }, (error, _stdout, stderr) => {
			if (error) {
				reject(new Error(formatLocalCommandError(stderr, error.message)));
				return;
			}
			resolve();
		});
	});
}

async function killLocalProcessTree(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return;
	}
	const terminated = waitForLocalProcessTermination(child);
	if (child.pid && platform() === 'win32') {
		await new Promise<void>(resolve => {
			execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 3000 }, () => resolve());
		});
	} else {
		try {
			child.kill('SIGTERM');
		} catch {
			// The process may have exited between the state check and the signal.
		}
	}
	await terminated;
}

function waitForLocalProcessTermination(child: ChildProcess, timeoutMs = 3000): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve();
	}
	return new Promise(resolve => {
		let settled = false;
		const finish = (): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(finish, timeoutMs);
		child.once('close', finish);
		child.once('error', finish);
	});
}

const sshClientAbortPromises = new WeakMap<ISSHClient, Promise<void>>();
const sshExecStreamAbortPromises = new WeakMap<ISSHExecStream, Promise<void>>();
const sshOwnedProcessAbortGuards = new WeakMap<ISSHClient, Set<() => Promise<void>>>();

async function abortSshClientAndWait(client: ISSHClient, timeoutMs = 3000): Promise<void> {
	const existing = sshClientAbortPromises.get(client);
	if (existing) {
		return existing;
	}
	const aborted = Promise.resolve().then(async () => {
		const guards = sshOwnedProcessAbortGuards.get(client);
		if (guards?.size) {
			// Do not sever the channel carrying a late ownership marker or race its kill command.
			// A failed confirmation leaves the connection available for a later cancel attempt.
			await Promise.all([...guards].map(guard => guard()));
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const closed = new Promise<void>(resolve => {
			let settled = false;
			const finish = (): void => {
				if (settled) {
					return;
				}
				settled = true;
				if (timer) {
					clearTimeout(timer);
				}
				client.off('close', finish);
				resolve();
			};
			client.on('close', finish);
			timer = setTimeout(finish, timeoutMs);
		});
		try { client.end(); } catch { /* The SSH transport may already be closed. */ }
		try { client.destroy?.(); } catch { /* Best-effort transport cleanup. */ }
		await closed;
	});
	sshClientAbortPromises.set(client, aborted);
	try {
		await aborted;
	} catch (error) {
		if (sshClientAbortPromises.get(client) === aborted) {
			sshClientAbortPromises.delete(client);
		}
		throw error;
	}
}

function abortSshExecStreamAndWait(stream: ISSHExecStream | undefined, timeoutMs = 3000): Promise<void> {
	if (!stream) {
		return Promise.resolve();
	}
	const existing = sshExecStreamAbortPromises.get(stream);
	if (existing) {
		return existing;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const closed = new Promise<void>(resolve => {
		let settled = false;
		const finish = (): void => {
			if (settled) {
				return;
			}
			settled = true;
			if (timer) {
				clearTimeout(timer);
			}
			stream.off('close', finish);
			stream.off('error', finish);
			resolve();
		};
		stream.once('close', finish);
		stream.once('error', finish);
		timer = setTimeout(finish, timeoutMs);
	});
	sshExecStreamAbortPromises.set(stream, closed);
	try {
		stream.close?.();
	} catch {
		// The channel may already be closed.
	}
	try {
		stream.destroy?.();
	} catch {
		// The channel may already be destroyed.
	}
	return closed;
}

function runLocalCommandBuffer(command: string, args: string[], maxBuffer = 10 * 1024 * 1024): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		execFile(command, args, { windowsHide: true, maxBuffer, encoding: 'buffer' }, (error, stdout, stderr) => {
			if (error) {
				reject(new Error(formatLocalCommandError(stderr?.toString(), error.message)));
				return;
			}
			resolve(stdout);
		});
	});
}

function formatLocalCommandError(stderr: string | undefined, fallback: string): string {
	const message = (stderr ?? '').trim();
	if (!message) {
		return fallback;
	}
	if (message.startsWith('#< CLIXML')) {
		return decodePowerShellCliXmlError(message) ?? fallback;
	}
	return message;
}

function decodePowerShellCliXmlError(message: string): string | undefined {
	const values = [...message.matchAll(/<S\s+S="Error">([\s\S]*?)<\/S>/g)]
		.map(match => decodePowerShellCliXmlText(match[1]).trim())
		.filter(Boolean);
	return values.length ? [...new Set(values)].join('\n') : undefined;
}

function decodePowerShellCliXmlText(value: string): string {
	return value
		.replace(/_x([0-9a-fA-F]{4})_/g, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
		.replace(/&#x([0-9a-fA-F]+);/g, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
		.replace(/&#([0-9]+);/g, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

function runLocalPowerShellScript(script: string): Promise<void> {
	return runLocalCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShellCommand(script)]);
}

function runLocalPowerShellStaScriptBuffer(script: string, maxBuffer = 10 * 1024 * 1024): Promise<Buffer> {
	return runLocalCommandBuffer('powershell.exe', ['-NoProfile', '-STA', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShellCommand(script)], maxBuffer);
}

function createWindowsDragIcon(): Electron.NativeImage {
	const icon = nativeImage.createFromDataURL(WINDOWS_DRAG_ICON_DATA_URL);
	return icon.isEmpty() ? nativeImage.createEmpty() : icon;
}

async function getWindowsExplorerVisibleLocalNames(path: string): Promise<Set<string> | undefined> {
	if (platform() !== 'win32') {
		return undefined;
	}

	try {
		const stdout = await runLocalCommandBuffer('cmd.exe', ['/d', '/u', '/c', 'dir', '/b', '/a:-h-s', path], 64 * 1024 * 1024);
		return new Set(stdout.toString('utf16le').replace(/^\uFEFF/, '').split(/\r?\n/).filter(name => !!name));
	} catch {
		return undefined;
	}
}

async function ensureLocalParentDirectory(path: string): Promise<void> {
	const parent = dirname(path);
	await ensureLocalDirectory(parent);
}

async function ensureLocalDirectory(path: string): Promise<void> {
	if (!path || isLocalFilesystemRoot(path)) {
		return;
	}
	await fsp.mkdir(path, { recursive: true });
}

function isLocalFilesystemRoot(path: string): boolean {
	const normalized = path.replace(/[\\/]+$/, '');
	return !normalized || normalized === '/' || normalized === '\\' || /^[A-Za-z]:$/.test(normalized) || /^\\\\[^\\]+\\[^\\]+$/.test(normalized);
}

function delay(milliseconds: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function isSameSshConnection(left: ITurboFileSshConnectionOptions, right: ITurboFileSshConnectionOptions): boolean {
	return left.host === right.host
		&& (left.port || 22) === (right.port || 22)
		&& left.username === right.username;
}

function appendDirectSshControlOptions(parts: string[], controlPath: string | undefined): void {
	if (!controlPath) {
		return;
	}
	parts.push('-o ControlMaster=auto');
	parts.push('-o ControlPersist=300');
	parts.push(`-o ControlPath=${quotePosixShellArg(controlPath)}`);
}

function buildOptimizedRsyncSshCommand(port: number, hasPassword = false, sshBinary = 'ssh', identityPath?: string, controlPath?: string, connectTimeoutSeconds = 5): string {
	const parts = [
		sshBinary,
		'-T',
		'-o Compression=no',
		'-o Ciphers=aes128-ctr',
		`-o ConnectTimeout=${connectTimeoutSeconds}`,
		'-o ConnectionAttempts=1',
		'-o NumberOfPasswordPrompts=1',
		'-o ServerAliveInterval=15',
		'-o ServerAliveCountMax=2',
		'-o StrictHostKeyChecking=no',
		'-o UserKnownHostsFile=/dev/null',
		'-o LogLevel=ERROR',
		'-o MACs=umac-64@openssh.com'
	];
	appendDirectSshControlOptions(parts, controlPath);
	if (hasPassword) {
		parts.push('-o BatchMode=no');
		parts.push('-o PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		parts.push('-o BatchMode=yes');
	}
	if (identityPath) {
		parts.push(`-i ${quotePosixShellArg(identityPath)}`);
	}
	if (port && port !== 22) {
		parts.push(`-p ${port}`);
	}
	return parts.join(' ');
}

function buildOptimizedSftpCommand(port: number, hasPassword = false, identityPath?: string, controlPath?: string, connectTimeoutSeconds = 5): string {
	const parts = [
		'sftp',
		'-q',
		'-b -',
		'-o Compression=no',
		`-o ConnectTimeout=${connectTimeoutSeconds}`,
		'-o ConnectionAttempts=1',
		'-o NumberOfPasswordPrompts=1',
		'-o ServerAliveInterval=15',
		'-o ServerAliveCountMax=2',
		'-o StrictHostKeyChecking=no',
		'-o UserKnownHostsFile=/dev/null',
		'-o LogLevel=ERROR'
	];
	appendDirectSshControlOptions(parts, controlPath);
	if (hasPassword) {
		parts.push('-o BatchMode=no');
		parts.push('-o PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		parts.push('-o BatchMode=yes');
	}
	if (identityPath) {
		parts.push(`-i ${quotePosixShellArg(identityPath)}`);
	}
	if (port && port !== 22) {
		parts.push(`-P ${port}`);
	}
	return parts.join(' ');
}

function shouldPreferLegacyScpMode(connection: ITurboFileSshConnectionOptions): boolean {
	return (!!connection.port && connection.port !== 22) || isTurboFileSftpHome(connection, '/home');
}

function escapeLegacyScpRemotePath(path: string): string {
	// Backslash escaping is understood both by the remote shell and SCP's fnmatch checks.
	return path.replace(/([\\\s"'`$&;|<>()*?\[\]{}!#~])/g, '\\$1');
}

function buildDirectScpCommand(port: number, hasPassword = false, identityPath?: string, recursive = false, controlPath?: string, connectTimeoutSeconds = 5, legacyProtocol = false): string {
	const parts = [
		'scp',
		'-q',
		'-o Compression=no',
		'-o IPQoS=throughput',
		'-o RekeyLimit=16G',
		`-o ConnectTimeout=${connectTimeoutSeconds}`,
		'-o ConnectionAttempts=1',
		'-o NumberOfPasswordPrompts=1',
		'-o ServerAliveInterval=15',
		'-o ServerAliveCountMax=2',
		'-o StrictHostKeyChecking=no',
		'-o UserKnownHostsFile=/dev/null',
		'-o LogLevel=ERROR'
	];
	appendDirectSshControlOptions(parts, controlPath);
	if (legacyProtocol) {
		parts.push('-O');
	}
	if (hasPassword) {
		parts.push('-o BatchMode=no');
		parts.push('-o PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		parts.push('-o BatchMode=yes');
	}
	if (identityPath) {
		parts.push(`-i ${quotePosixShellArg(identityPath)}`);
	}
	if (recursive) {
		parts.push('-r');
	}
	if (port && port !== 22) {
		parts.push(`-P ${port}`);
	}
	return parts.join(' ');
}

function wrapRemoteCredentialCommand(command: string, cleanupCommand: string | undefined, activePath?: string, retainCredential = false): string {
	if (!cleanupCommand) {
		return command;
	}
	const releaseCommand = retainCredential && activePath
		? buildPortablePosixRm(activePath, false)
		: cleanupCommand;
	const markActive = activePath
		? `umask 077; printf '%s\\n' "$$" > ${quotePosixShellArg(activePath)} || exit $?; `
		: '';
	const signalCleanup = (exitCode: number) => quotePosixShellArg(`trap - 0 HUP INT TERM; ${releaseCommand}; exit ${exitCode}`);
	return `${markActive}trap ${quotePosixShellArg(releaseCommand)} 0; trap ${signalCleanup(129)} HUP; trap ${signalCleanup(130)} INT; trap ${signalCleanup(143)} TERM; ${command}`;
}

function buildDirectScpProbeCommand(
	remote: ITurboFileSshConnectionOptions,
	identityPath: string | undefined,
	route: TurboFileDirectSshRoute,
	sourceProbePath: string,
	sourcePushTargetPath: string,
	targetPullTargetPath: string,
	marker: string,
	controlPath?: string
): string {
	const remoteUserHost = `${remote.username}@${remote.host}`;
	const sourceArg = route === 'source-push' ? sourceProbePath : `${remoteUserHost}:${sourceProbePath}`;
	const targetArg = route === 'source-push' ? `${remoteUserHost}:${sourcePushTargetPath}` : targetPullTargetPath;
	const command = `${buildSshpassPrefix(remote.password)}${buildDirectScpCommand(remote.port || 22, !!remote.password, identityPath, false, controlPath, DIRECT_ROUTE_PROBE_CONNECT_TIMEOUT_SECONDS)} ${quotePosixShellArg(sourceArg)} ${quotePosixShellArg(targetArg)}`;
	return `${command} && printf %s ${quotePosixShellArg(marker)}`;
}

function buildDirectTarProbeCommand(remote: ITurboFileSshConnectionOptions, identityPath: string | undefined, marker: string, controlPath?: string): string {
	const remoteUserHost = `${remote.username}@${remote.host}`;
	const remotePrerequisites = 'command -v tar >/dev/null 2>&1';
	const remoteShell = `${buildSshpassPrefix(remote.password)}${buildDirectScpSshCommand(remote.port || 22, !!remote.password, identityPath, controlPath, DIRECT_ROUTE_PROBE_CONNECT_TIMEOUT_SECONDS)} ${quotePosixShellArg(remoteUserHost)}`;
	const localPrerequisites = [
		'command -v bash >/dev/null 2>&1',
		`${buildPipefailBashCommand('true')} >/dev/null 2>&1`,
		'command -v tar >/dev/null 2>&1',
		'command -v dd >/dev/null 2>&1',
		'command -v ssh >/dev/null 2>&1',
		'command -v rm >/dev/null 2>&1',
		'command -v mkdir >/dev/null 2>&1',
		buildDirectTarProgressPrerequisiteCommand()
	].join(' && ');
	return `${localPrerequisites} && ${remoteShell} ${quotePosixShellArg(remotePrerequisites)} && printf %s ${quotePosixShellArg(marker)}`;
}

function buildDirectRsyncProbeCommand(remote: ITurboFileSshConnectionOptions, identityPath: string | undefined, marker: string, controlPath?: string): string {
	const remoteUserHost = `${remote.username}@${remote.host}`;
	const remotePrerequisites = 'command -v rsync >/dev/null 2>&1';
	const remoteShell = `${buildSshpassPrefix(remote.password)}${buildDirectScpSshCommand(remote.port || 22, !!remote.password, identityPath, controlPath, DIRECT_ROUTE_PROBE_CONNECT_TIMEOUT_SECONDS)} ${quotePosixShellArg(remoteUserHost)}`;
	return `command -v rsync >/dev/null 2>&1 && command -v ssh >/dev/null 2>&1 && ${remoteShell} ${quotePosixShellArg(remotePrerequisites)} && printf %s ${quotePosixShellArg(marker)}`;
}

function buildDirectSftpProbeCommand(remote: ITurboFileSshConnectionOptions, identityPath: string | undefined, marker: string, controlPath?: string): string {
	const remoteUserHost = `${remote.username}@${remote.host}`;
	const sftp = `${buildSshpassPrefix(remote.password)}${buildOptimizedSftpCommand(remote.port || 22, !!remote.password, identityPath, controlPath, DIRECT_ROUTE_PROBE_CONNECT_TIMEOUT_SECONDS)} ${quotePosixShellArg(remoteUserHost)}`;
	return `command -v sftp >/dev/null 2>&1 && printf 'quit\\n' | ${sftp} >/dev/null 2>&1 && printf %s ${quotePosixShellArg(marker)}`;
}

function buildDirectScpSshCommand(port: number, hasPassword = false, identityPath?: string, controlPath?: string, connectTimeoutSeconds = 5): string {
	const parts = [
		'ssh',
		'-o Compression=no',
		'-o IPQoS=throughput',
		'-o RekeyLimit=16G',
		`-o ConnectTimeout=${connectTimeoutSeconds}`,
		'-o ConnectionAttempts=1',
		'-o NumberOfPasswordPrompts=1',
		'-o ServerAliveInterval=15',
		'-o ServerAliveCountMax=2',
		'-o StrictHostKeyChecking=no',
		'-o UserKnownHostsFile=/dev/null',
		'-o LogLevel=ERROR'
	];
	appendDirectSshControlOptions(parts, controlPath);
	if (hasPassword) {
		parts.push('-o BatchMode=no');
		parts.push('-o PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		parts.push('-o BatchMode=yes');
	}
	if (identityPath) {
		parts.push(`-i ${quotePosixShellArg(identityPath)}`);
	}
	if (port && port !== 22) {
		parts.push(`-p ${port}`);
	}
	return parts.join(' ');
}

function buildDirectSshControlCheckCommand(port: number, controlPath: string, remoteUserHost: string): string {
	const parts = [
		'ssh',
		'-o BatchMode=yes',
		'-o LogLevel=ERROR',
		`-S ${quotePosixShellArg(controlPath)}`,
		'-O check'
	];
	if (port && port !== 22) {
		parts.push(`-p ${port}`);
	}
	parts.push(quotePosixShellArg(remoteUserHost));
	return parts.join(' ');
}

function buildCompatibleSshCommand(port: number, hasPassword = false, identityPath?: string, controlPath?: string): string {
	const parts = [
		'ssh',
		'-o Compression=no',
		'-o ConnectTimeout=5',
		'-o ConnectionAttempts=1',
		'-o NumberOfPasswordPrompts=1',
		'-o ServerAliveInterval=15',
		'-o ServerAliveCountMax=2',
		'-o StrictHostKeyChecking=no',
		'-o UserKnownHostsFile=/dev/null',
		'-o LogLevel=ERROR'
	];
	appendDirectSshControlOptions(parts, controlPath);
	if (hasPassword) {
		parts.push('-o BatchMode=no');
		parts.push('-o PreferredAuthentications=password,keyboard-interactive,publickey');
	} else {
		parts.push('-o BatchMode=yes');
	}
	if (identityPath) {
		parts.push(`-i ${quotePosixShellArg(identityPath)}`);
	}
	if (port && port !== 22) {
		parts.push(`-p ${port}`);
	}
	return parts.join(' ');
}

function buildSshpassPrefix(password: string | undefined): string {
	return password ? `sshpass -p ${quotePosixShellArg(password)} ` : '';
}

function quoteSftpBatchPath(value: string): string {
	return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

function quotePowerShellLiteral(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

function encodePowerShellCommand(script: string): string {
	return Buffer.from(script, 'utf16le').toString('base64');
}

function buildPowerShellCommand(script: string): string {
	return `powershell -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(script)}`;
}

function withPowerShellDefaults(script: string): string {
	return `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${script}`;
}

function buildPowerShellUtf8JsonInput(variableName: string): string[] {
	return [
		'$inputStream=[Console]::OpenStandardInput()',
		'$inputBuffer=New-Object System.IO.MemoryStream',
		'$inputStream.CopyTo($inputBuffer)',
		`$${variableName}=[System.Text.Encoding]::UTF8.GetString($inputBuffer.ToArray()) | ConvertFrom-Json`
	];
}

function buildWindowsMappedBatchFromInputScript(operation: 'copy' | 'move'): string {
	return withPowerShellDefaults([
		...buildPowerShellUtf8JsonInput('items'),
		'$completed=0',
		'foreach ($item in $items) {',
		'  $src=[string]$item.sourcePath',
		'  $dst=[string]$item.targetPath',
		...(operation === 'copy' ? ['  if ([System.IO.File]::Exists($dst) -or [System.IO.Directory]::Exists($dst)) { throw "Target already exists: $dst" }'] : []),
		'  $parent=[System.IO.Path]::GetDirectoryName($dst)',
		'  if ($parent -and -not [System.IO.Directory]::Exists($parent)) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }',
		...(operation === 'move'
			? [
				'  if ([string]$item.sourceType -eq "directory") { [System.IO.Directory]::Move($src, $dst) }',
				'  elseif ([string]$item.sourceType -eq "file") { [System.IO.File]::Move($src, $dst) }',
				'  elseif ([System.IO.Directory]::Exists($src)) { [System.IO.Directory]::Move($src, $dst) }',
				'  else { [System.IO.File]::Move($src, $dst) }'
			]
			: [
				'  if ([System.IO.Directory]::Exists($src)) { Copy-Item -LiteralPath $src -Destination $dst -Recurse }',
				'  else { [System.IO.File]::Copy($src, $dst, $false) }'
			]),
		'  $completed++',
		'  if (($completed % 64) -eq 0) { [Console]::Out.WriteLine($completed) }',
		'}',
		'[Console]::Out.WriteLine($completed)'
	].join('\n'));
}

function buildWindowsCopyCommand(sourcePath: string, targetPath: string): string {
	const source = quotePowerShellLiteral(sourcePath);
	const target = quotePowerShellLiteral(targetPath);
	return buildPowerShellCommand(withPowerShellDefaults(`$src=${source}; $dst=${target}; $parent=[System.IO.Path]::GetDirectoryName($dst); if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }; Copy-Item -LiteralPath $src -Destination $dst -Force -Recurse`));
}

function buildWindowsMoveCommand(sourcePath: string, targetPath: string): string {
	const source = quotePowerShellLiteral(sourcePath);
	const target = quotePowerShellLiteral(targetPath);
	return buildPowerShellCommand(withPowerShellDefaults(`$src=${source}; $dst=${target}; $parent=[System.IO.Path]::GetDirectoryName($dst); if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }; Move-Item -LiteralPath $src -Destination $dst -Force`));
}

function buildPosixCopyCommand(sourcePath: string, targetPath: string, reportProgress = false): string {
	const source = quotePosixShellArg(sourcePath);
	const target = quotePosixShellArg(targetPath);
	const parent = quotePosixShellArg(getRemoteParentPath(targetPath));
	const copy = 'cp -a --reflink=auto --sparse=always "$1" "$2" 2>/dev/null || cp -a "$1" "$2"';
	const plain = `sh -c ${quotePosixShellArg(copy)} _ ${source} ${target}`;
	if (!reportProgress) {
		return `mkdir -p ${parent} && ${plain}`;
	}
	const tracked = `${buildPosixHeartbeatFunction('copy')}\ntf_copy() { ${copy}; }\nrun_with_heartbeat tf_copy "$1" "$2"`;
	return `mkdir -p ${parent} && if [ -r /proc/self/io ] && command -v bash >/dev/null 2>&1; then BASH_ENV=/dev/null bash --noprofile --norc -c ${quotePosixShellArg(tracked)} _ ${source} ${target}; else ${plain}; fi`;
}

function buildBatchTargetSizeProbe(paths: string[]): { command: string; input: Uint8Array } {
	if (paths.some(looksLikeWindowsPath)) {
		const script = [
			...buildPowerShellUtf8JsonInput('paths'),
			'[Int64]$size=0',
			'foreach ($p in $paths) {',
			'  if ([IO.File]::Exists($p)) { $size+=(Get-Item -Force -LiteralPath $p).Length }',
			'  elseif ([IO.Directory]::Exists($p)) { Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | ForEach-Object { $size+=$_.Length } }',
			'}',
			'$size'
		].join('\n');
		return { command: buildPowerShellCommand(withPowerShellDefaults(script)), input: Buffer.from(JSON.stringify(paths)) };
	}
	// Missing paths are normal while the command is working through its manifest.
	const find = `if find /dev/null -printf '' 2>/dev/null; then find "$@" -type f -printf '%s\\n'; else find "$@" -type f -print0 | xargs -0 -r stat -c %s; fi`;
	const command = `LC_ALL=C xargs -0 -r sh -c ${quotePosixShellArg(find)} _ 2>/dev/null | awk '{s+=$1} END {printf "%.0f\\n", s+0}'`;
	return { command, input: Buffer.from(paths.map(p => p.startsWith('/') ? p : `./${p}`).join('\0') + '\0') };
}

function createRemoteCopyProgressReader(report: (bytes: number) => void): (chunk: string) => void {
	let fragment = '';
	return chunk => {
		const output = fragment + chunk;
		const end = output.lastIndexOf('\n') + 1;
		fragment = output.slice(end).slice(-4096);
		const bytes = parseRemoteCopyProgressBytes(output.slice(0, end));
		if (bytes > 0) {
			report(bytes);
		}
	};
}

function parseRemoteCopyProgressBytes(output: string): number {
	let bytes = 0;
	for (const match of output.matchAll(/(?:^|\n)TURBOFILE_COPY_BYTES=(\d+)(?=\r?\n)/g)) {
		const value = Number(match[1]);
		if (Number.isSafeInteger(value)) {
			bytes = Math.max(bytes, value);
		}
	}
	return bytes;
}

function buildWindowsMappedBatchFromInputCommand(operation: 'copy' | 'move'): string {
	return buildPowerShellCommand(buildWindowsMappedBatchFromInputScript(operation));
}

function buildLocalWindowsReverseParallelRsyncCommand(sourceConnection: ITurboFileSshConnectionOptions, sshTransport: string): string {
	const rsyncOptions = [...buildLocalRsyncOptionArgs(true), '--iconv=UTF-8,UTF-8'].join(' ');
	const sshpassPrefix = buildSshpassPrefix(sourceConnection.password);
	const sourceUserHost = `${sourceConnection.username}@${sourceConnection.host}`;
	const script = [
		'set -o pipefail',
		'set -e',
		'command -v rsync >/dev/null 2>&1',
		'command -v sshpass >/dev/null 2>&1',
		'work=$(mktemp -d) || exit 1',
		'manifest="$work/manifest"',
		'direct_manifest="$work/direct"',
		'trap \'rm -rf -- "$work"\' EXIT HUP INT TERM',
		'cat > "$manifest"',
		'cleanup_count=0',
		'saw_end=0',
		'while IFS= read -r -d \'\' kind && IFS= read -r -d \'\' group_id && IFS= read -r -d \'\' source_path && IFS= read -r -d \'\' target_path && IFS= read -r -d \'\' value && IFS= read -r -d \'\' item_index; do',
		'  if [ "$kind" = Z ]; then saw_end=1; break; fi',
		'  if [ "$kind" = C ]; then rm -rf -- "$target_path" || exit 1; cleanup_count=$((cleanup_count + 1)); if [ $((cleanup_count % 64)) -eq 0 ]; then printf "." >&2; fi; continue; fi',
		'  if [ "$kind" = G ]; then list="$work/group-$group_id.list"; meta="$work/group-$group_id.meta"; if [ ! -e "$meta" ]; then printf "%s\\0%s\\0%s\\0" "$source_path" "$target_path" "$item_index" > "$meta"; fi; printf "%s\\0" "$value" >> "$list"; continue; fi',
		'  if [ "$kind" = D ]; then printf "%s\\0%s\\0%s\\0%s\\0" "$source_path" "$target_path" "$value" "$item_index" >> "$direct_manifest"; fi',
		'done < "$manifest"',
		'[ "$saw_end" -eq 1 ] || exit 1',
		'run_group() {',
		'  source_path=$1; target_path=$2; list_path=$3; item_index=$4',
		'  source_path=${source_path%/}/; destination=${target_path%/}/',
		`  source_spec=${quotePosixShellArg(`${sourceUserHost}:`)}$source_path`,
		`  mkdir -p -- "$target_path" && ${sshpassPrefix}rsync ${rsyncOptions} --files-from="$list_path" --from0 -r -e ${quotePosixShellArg(sshTransport)} "$source_spec" "$destination" 2>&1 | tr '\\r' '\\n' | awk -v tag="__TURBOFILE_RSYNC_${'$'}{item_index}__ " ${quotePosixShellArg('$0 ~ /%/ { now=systime(); if (now != last || $0 ~ /100%/) { print tag $0; fflush(); last=now } }')}`,
		'}',
		'run_direct() {',
		'  source_path=$1; target_path=$2; directory=$3; item_index=$4',
		'  staging_path=',
		'  if [ "$directory" = 1 ]; then source_path=${source_path%/}/; destination=${target_path%/}/; mkdir_path=${target_path%/}; else mkdir_path=$(dirname -- "$target_path"); mkdir -p -- "$mkdir_path" || return 1; staging_path=$(mktemp -d -- "$mkdir_path/.turbofile-rsync.XXXXXX") || return 1; destination=${staging_path%/}/; fi',
		`  source_spec=${quotePosixShellArg(`${sourceUserHost}:`)}$source_path`,
		`  if mkdir -p -- "$mkdir_path" && ${sshpassPrefix}rsync ${rsyncOptions} -e ${quotePosixShellArg(sshTransport)} "$source_spec" "$destination" 2>&1 | tr '\\r' '\\n' | awk -v tag="__TURBOFILE_RSYNC_${'$'}{item_index}__ " ${quotePosixShellArg('$0 ~ /%/ { now=systime(); if (now != last || $0 ~ /100%/) { print tag $0; fflush(); last=now } }')}; then status=0; if [ "$directory" != 1 ]; then source_name=${'$'}{source_path##*/}; staged_source="$staging_path/$source_name"; mv -n -- "$staged_source" "$target_path" || status=$?; if [ "$status" -eq 0 ] && { [ -e "$staged_source" ] || [ -L "$staged_source" ]; }; then status=74; fi; fi; else status=$?; fi`,
		'  if [ -n "$staging_path" ]; then rm -rf -- "$staging_path"; fi',
		'  return "$status"',
		'}',
		'pids=()',
		'failed=0',
		'track_pid() { pids+=("$1"); if [ "${#pids[@]}" -ge ' + TURBOFILE_REVERSE_RSYNC_WORKERS + ' ]; then if ! wait "${pids[0]}"; then failed=1; fi; pids=("${pids[@]:1}"); fi; }',
		'shopt -s nullglob',
		'for meta in "$work"/group-*.meta; do exec 3< "$meta"; IFS= read -r -d \'\' source_path <&3; IFS= read -r -d \'\' target_path <&3; IFS= read -r -d \'\' item_index <&3; exec 3<&-; list_path=${meta%.meta}.list; run_group "$source_path" "$target_path" "$list_path" "$item_index" & track_pid "$!"; done',
		'if [ -f "$direct_manifest" ]; then while IFS= read -r -d \'\' source_path && IFS= read -r -d \'\' target_path && IFS= read -r -d \'\' directory && IFS= read -r -d \'\' item_index; do run_direct "$source_path" "$target_path" "$directory" "$item_index" & track_pid "$!"; done < "$direct_manifest"; fi',
		'for pid in "${pids[@]}"; do if ! wait "$pid"; then failed=1; fi; done',
		'if [ "$failed" -ne 0 ]; then exit 1; fi'
	];
	return `bash -lc ${quotePosixShellArg(script.join('\n'))}`;
}

function buildLocalWindowsReverseParallelRsyncInput(items: readonly ILocalWindowsReverseRsyncItem[], cleanupTargets: readonly string[]): Uint8Array {
	const records: string[] = [];
	for (const cleanupTarget of new Set(cleanupTargets.map(target => trimTrailingRemoteSlash(target)).filter(target => target && target !== '/'))) {
		records.push('C', '', '', cleanupTarget, '', '');
	}
	const mappings = items.map(item => ({ sourcePath: item.sourcePath, targetPath: item.targetPath }));
	const plan = createTurboFileRsyncMappedGroups(mappings);
	for (const [groupIndex, group] of plan.groups.entries()) {
		for (const relativePath of group.relativePaths) {
			records.push('G', String(groupIndex), group.sourceBase, group.targetBase, relativePath, String(items.length + groupIndex));
		}
	}
	const directMetadata = new Map<string, Array<{ readonly directory: boolean; readonly index: number }>>();
	for (const [index, item] of items.entries()) {
		const key = `${item.sourcePath}\0${item.targetPath}`;
		const values = directMetadata.get(key) ?? [];
		values.push({ directory: item.directory, index });
		directMetadata.set(key, values);
	}
	for (const item of plan.direct) {
		const metadata = directMetadata.get(`${item.sourcePath}\0${item.targetPath}`)?.shift();
		records.push('D', '', item.sourcePath, item.targetPath, metadata?.directory ? '1' : '0', String(metadata?.index ?? 0));
	}
	records.push('Z', '', '', '', '', '');
	return createTarNullListBuffer(records);
}

function getLocalWindowsRsyncConfigPaths(): string[] {
	const candidates = [
		process.env.TURBOFILE_LOCAL_WINDOWS_CONFIG,
		process.env.TURBOFILE_WEB_CONFIG,
		join(process.cwd(), '..', 'TurboFile-web', 'data', 'config.json'),
		join(app.getAppPath(), '..', 'TurboFile-web', 'data', 'config.json')
	].filter((value): value is string => !!value);
	return Array.from(new Set(candidates));
}

function getLocalIpv4Addresses(): Set<string> {
	const addresses = new Set<string>();
	for (const entries of Object.values(networkInterfaces())) {
		for (const entry of entries ?? []) {
			if (entry.family === 'IPv4' && !entry.internal) {
				addresses.add(entry.address);
			}
		}
	}
	return addresses;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function readStringProperty(source: Record<string, unknown>, key: string): string | undefined {
	const value = source[key];
	return typeof value === 'string' && value ? value : undefined;
}

function readNumberProperty(source: Record<string, unknown>, key: string): number | undefined {
	const value = source[key];
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value;
	}
	if (typeof value === 'string' && value.trim()) {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

function buildRsyncOptions(includeProgress: boolean): string {
	return buildLocalRsyncOptionArgs(includeProgress).join(' ');
}

function parseRsyncSpeedBytesPerSecond(value: string, unit: string): number | undefined {
	const parsed = Number(value.replace(',', '.'));
	if (!Number.isFinite(parsed) || parsed < 0) {
		return undefined;
	}
	const normalizedUnit = unit.toUpperCase();
	const multiplier = normalizedUnit === 'P'
		? 1024 ** 5
		: normalizedUnit === 'T'
			? 1024 ** 4
			: normalizedUnit === 'G'
				? 1024 ** 3
				: normalizedUnit === 'M'
					? 1024 ** 2
					: normalizedUnit === 'K'
						? 1024
						: 1;
	return Math.max(0, Math.round(parsed * multiplier));
}

function buildLocalRsyncOptionArgs(includeProgress: boolean): string[] {
	const options = [
		'-a',
		'--inplace',
		'--whole-file',
		'--no-compress',
		'--numeric-ids',
		'--timeout=600',
		'-s',
		'--no-perms',
		'--no-owner',
		'--no-group',
		'--omit-dir-times'
	];
	if (includeProgress) {
		options.push('--info=progress2', '--outbuf=N');
	}
	return options;
}

function buildRsyncPathWithMkdirOption(remoteDirectory: string): string {
	return `--rsync-path=mkdir -p ${quotePosixShellArg(remoteDirectory)} && rsync`;
}

function buildRsyncPathWithMkdirShellOption(remoteDirectory: string): string {
	return `--rsync-path=${quotePosixShellArg(`mkdir -p ${quotePosixShellArg(remoteDirectory)} && rsync`)}`;
}

function buildWindowsDeleteCommand(path: string, recursive: boolean): string {
	const literalPath = path.replace(/'/g, "''");
	const recurseFlag = recursive ? ' -Recurse' : '';
	return `powershell -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $path='${literalPath}'; if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force${recurseFlag} }"`;
}

function trashPathsEqual(left: string, right: string, windowsPath: boolean): boolean {
	const normalize = (value: string) => {
		const normalized = windowsPath ? value.replace(/\//g, '\\') : value.replace(/\\/g, '/');
		const withoutTrailingSeparators = normalized.replace(windowsPath ? /\\+$/ : /\/+$/, '');
		return windowsPath ? withoutTrailingSeparators.toLowerCase() : withoutTrailingSeparators;
	};
	return normalize(left) === normalize(right);
}

function isTrashChildPath(rootPath: string, candidatePath: string, windowsPath: boolean): boolean {
	const separator = windowsPath ? '\\' : '/';
	const normalize = (value: string) => {
		const normalized = windowsPath ? value.replace(/\//g, '\\') : value.replace(/\\/g, '/');
		const withoutTrailingSeparators = normalized.replace(windowsPath ? /\\+$/ : /\/+$/, '');
		return windowsPath ? withoutTrailingSeparators.toLocaleLowerCase() : withoutTrailingSeparators;
	};
	const root = normalize(rootPath);
	return normalize(candidatePath).startsWith(`${root}${separator}`);
}

function buildPosixTrashRootInvocations(functionName: string, rememberedRoots: readonly string[]): string {
	const remembered = rememberedRoots.map(root => `${functionName} ${quotePosixShellArg(root)}`).join('; ');
	return [
		remembered,
		`${functionName} "$HOME/.local/share/Trash/turbofile"`,
		'uid="$(id -u)"',
		`(findmnt -rn -o TARGET 2>/dev/null || df -P | awk 'NR>1 {print $6}') | while IFS= read -r mount_point; do [ -n "$mount_point" ] && ${functionName} "$mount_point/.Trash-$uid/turbofile"; done`
	].filter(Boolean).join('; ');
}

function buildPosixTrashListCommand(rememberedRoots: readonly string[]): string {
	const pythonScript = [
		'import os',
		'import sys',
		'roots = sys.stdin.buffer.read().split(b"\\0")',
		'seen_roots = set()',
		'output = sys.stdout.buffer',
		'emitted = 0',
		'for root in roots:',
		'    if not root or root in seen_roots:',
		'        continue',
		'    seen_roots.add(root)',
		'    info = os.path.join(root, b"info")',
		'    try:',
		'        entries = os.scandir(info)',
		'    except OSError:',
		'        continue',
		'    with entries:',
		'        for entry in entries:',
		'            try:',
		'                if not entry.name.endswith(b".json") or not entry.is_file(follow_symlinks=False):',
		'                    continue',
		'                with open(entry.path, "rb") as metadata_file:',
		'                    metadata = metadata_file.read()',
		'                output.write(entry.path + b"\\0" + metadata + b"\\0")',
		'                emitted += 1',
		'                if emitted % 64 == 0:',
		'                    output.flush()',
		'            except OSError:',
		'                continue',
		'output.flush()'
	].join('\n');
	const emitRootPath = 'emit_trash_root_path() { [ -n "$1" ] && printf "%s\\0" "$1"; }';
	const rootInput = buildPosixTrashRootInvocations('emit_trash_root_path', rememberedRoots);
	const emitRoot = 'emit_trash_root() { info="$1/info"; [ -d "$info" ] || return 0; find "$info" -maxdepth 1 -type f -name "*.json" -exec sh -c \'for metadata do printf "%s\\0" "$metadata"; cat -- "$metadata" || true; printf "\\0"; done\' sh {} +; }';
	return `${emitRootPath}; ${emitRoot}; if command -v python3 >/dev/null 2>&1; then { ${rootInput}; } | python3 -c ${quotePosixShellArg(pythonScript)}; else ${buildPosixTrashRootInvocations('emit_trash_root', rememberedRoots)}; fi`;
}

function buildWindowsTrashListCommand(deviceIdentity: string, rememberedRoots: readonly string[]): string {
	const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
	const remembered = rememberedRoots.map(quotePowerShellLiteral).join(',');
	const script = withPowerShellDefaults([
		'$roots=[System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)',
		`foreach ($root in @(${remembered})) { if ($root) { [void]$roots.Add([string]$root) } }`,
		`Get-PSDrive -PSProvider FileSystem | ForEach-Object { [void]$roots.Add(([string]$_.Root).TrimEnd('\\') + '\\.turbofile-trash-${userKey}\\turbofile') }`,
		'$records=[System.Collections.Generic.List[object]]::new()',
		'foreach ($root in $roots) {',
		'  $info=Join-Path $root "info"',
		'  if (-not [System.IO.Directory]::Exists($info)) { continue }',
		'  foreach ($metadata in [System.IO.Directory]::EnumerateFiles($info, "*.json", [System.IO.SearchOption]::TopDirectoryOnly)) {',
		'    try { $records.Add([pscustomobject]@{ metadataPath=$metadata; metadata=[System.IO.File]::ReadAllText($metadata) }) } catch { }',
		'  }',
		'}',
		'[Console]::Out.Write((ConvertTo-Json -InputObject ([object[]]$records.ToArray()) -Compress -Depth 10))'
	].join('; '));
	return buildPowerShellCommand(script);
}

function parseRemoteTrashMetadataRecords(output: Buffer, windowsPath: boolean): IRemoteTrashMetadataRecord[] {
	if (windowsPath) {
		const text = output.toString('utf8').trim();
		if (!text) {
			return [];
		}
		const parsed = JSON.parse(text);
		const values = Array.isArray(parsed) ? parsed : [parsed];
		return values
			.filter(value => value && typeof value.metadataPath === 'string' && typeof value.metadata === 'string')
			.map(value => ({ metadataPath: value.metadataPath, metadata: value.metadata }));
	}
	const frames = output.toString('utf8').split('\0');
	const records: IRemoteTrashMetadataRecord[] = [];
	for (let index = 0; index + 1 < frames.length; index += 2) {
		if (frames[index]) {
			records.push({ metadataPath: frames[index], metadata: frames[index + 1] });
		}
	}
	return records;
}

function buildPosixTrashPendingRecoveryCommand(): string {
	return 'LC_ALL=C xargs -0 -r -n 5 sh -c \'id=$1; src=$2; payload=$3; pending=$4; metadata=$5; if { [ -e "$payload" ] || [ -L "$payload" ]; } && ! { [ -e "$src" ] || [ -L "$src" ]; }; then if mv -- "$pending" "$metadata"; then printf "%s\\t1\\t\\n" "$id"; else printf "%s\\t0\\trecovery failed\\n" "$id"; fi; elif { [ -e "$src" ] || [ -L "$src" ]; } && ! { [ -e "$payload" ] || [ -L "$payload" ]; }; then rm -f -- "$pending"; printf "%s\\t0\\tdiscarded\\n" "$id"; else printf "%s\\t0\\tunresolved\\n" "$id"; fi\' _';
}

function buildWindowsTrashPendingRecoveryCommand(): string {
	const script = withPowerShellDefaults([
		...buildPowerShellUtf8JsonInput('items'),
		'$results=[System.Collections.Generic.List[object]]::new()',
		'foreach ($item in $items) {',
		'  try {',
		'    $sourceExists=[System.IO.File]::Exists([string]$item.sourcePath) -or [System.IO.Directory]::Exists([string]$item.sourcePath)',
		'    $payloadExists=[System.IO.File]::Exists([string]$item.payloadPath) -or [System.IO.Directory]::Exists([string]$item.payloadPath)',
		'    if ($payloadExists -and -not $sourceExists) { [System.IO.File]::Move([string]$item.pendingPath, [string]$item.metadataPath); [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$true; message="" }) }',
		'    elseif ($sourceExists -and -not $payloadExists) { [System.IO.File]::Delete([string]$item.pendingPath); [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$false; message="discarded" }) }',
		'    else { [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$false; message="unresolved" }) }',
		'  } catch { [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$false; message=$_.Exception.Message }) }',
		'}',
		'$results | ConvertTo-Json -Compress'
	].join('; '));
	return buildPowerShellCommand(script);
}

function buildPosixTrashDeleteBatchCommand(): string {
	const script = [
		buildPosixHeartbeatFunction(),
		'ids=(); payloads=(); metadatas=()',
		"while IFS= read -r -d '' id && IFS= read -r -d '' payload && IFS= read -r -d '' metadata; do ids+=(\"$id\"); payloads+=(\"$payload\"); metadatas+=(\"$metadata\"); done",
		'delete_all() {',
		'  local total=${#ids[@]} start end index status args',
		'  for ((start=0; start<total; start+=64)); do',
		'    end=$((start + 64)); if [ "$end" -gt "$total" ]; then end=$total; fi',
		'    args=(); for ((index=start; index<end; index++)); do args+=("${payloads[index]}" "${metadatas[index]}"); done',
		'    status=1; if rm -rf -- "${args[@]}"; then status=0; fi',
		'    for ((index=start; index<end; index++)); do if [ "$status" -eq 0 ]; then printf "%s\\t1\\t\\n" "${ids[index]}"; else printf "%s\\t0\\tdelete failed\\n" "${ids[index]}"; fi; done',
		'  done',
		'}',
		'run_with_heartbeat delete_all'
	].join('\n');
	return `bash -lc ${quotePosixShellArg(script)}`;
}

function buildWindowsTrashDeleteBatchCommand(): string {
	const script = withPowerShellDefaults([
		...buildPowerShellUtf8JsonInput('items'),
		'$results=[System.Collections.Generic.List[object]]::new()',
		'$completed=0',
		'foreach ($item in $items) {',
		'  try {',
		'    $payload=[string]$item.payloadPath',
		'    if ([System.IO.Directory]::Exists($payload)) { [System.IO.Directory]::Delete($payload, $true) } elseif ([System.IO.File]::Exists($payload)) { [System.IO.File]::Delete($payload) }',
		'    if ([System.IO.File]::Exists([string]$item.metadataPath)) { [System.IO.File]::Delete([string]$item.metadataPath) }',
		'    [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$true; message="" })',
		'  } catch { [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$false; message=$_.Exception.Message }) }',
		'  $completed++',
		'  if (($completed % 64) -eq 0) { [Console]::Error.WriteLine([string]$completed) }',
		'}',
		'[Console]::Error.WriteLine([string]$completed)',
		'$results | ConvertTo-Json -Compress'
	].join('\n'));
	return buildPowerShellCommand(script);
}

function buildPosixTrashHasItemsCommand(rememberedRoots: readonly string[]): string {
	const hasRoot = 'find_trash_item() { info="$1/info"; [ -d "$info" ] || return 0; find "$info" -maxdepth 1 -type f -name "*.json" -print -quit 2>/dev/null; }';
	const invocations = buildPosixTrashRootInvocations('find_trash_item', rememberedRoots);
	return `${hasRoot}; if [ -n "$({ ${invocations}; } | head -n 1)" ]; then printf 1; else printf 0; fi`;
}

function buildWindowsTrashHasItemsCommand(deviceIdentity: string, rememberedRoots: readonly string[]): string {
	const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
	const remembered = rememberedRoots.map(quotePowerShellLiteral).join(',');
	const script = withPowerShellDefaults([
		'$roots=[System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)',
		`foreach ($root in @(${remembered})) { if ($root) { [void]$roots.Add([string]$root) } }`,
		`Get-PSDrive -PSProvider FileSystem | ForEach-Object { [void]$roots.Add(([string]$_.Root).TrimEnd('\\') + '\\.turbofile-trash-${userKey}\\turbofile') }`,
		'$found=$false',
		'foreach ($root in $roots) {',
		'  $info=Join-Path $root "info"',
		'  if (-not [System.IO.Directory]::Exists($info)) { continue }',
		'  $enumerator=[System.IO.Directory]::EnumerateFiles($info, "*.json", [System.IO.SearchOption]::TopDirectoryOnly).GetEnumerator()',
		'  try { if ($enumerator.MoveNext()) { $found=$true; break } } finally { $enumerator.Dispose() }',
		'}',
		'[Console]::Out.Write($(if ($found) { "1" } else { "0" }))'
	].join('; '));
	return buildPowerShellCommand(script);
}

function buildPosixTrashEmptyCommand(rememberedRoots: readonly string[]): string {
	const heartbeat = buildPosixHeartbeatFunction();
	const emptyRoot = 'empty_trash_root() { root=$1; info="$root/info"; count=0; if [ -d "$info" ]; then count=$(find "$info" -maxdepth 1 -type f -name "*.json" -printf "." 2>/dev/null | wc -c); fi; run_with_heartbeat rm -rf -- "$root/files" "$root/info"; total=$((total + count)); }';
	const remembered = rememberedRoots.map(root => `empty_trash_root ${quotePosixShellArg(root)}`).join('; ');
	const script = [
		'set -e',
		'set -o pipefail',
		heartbeat,
		'total=0',
		emptyRoot,
		remembered,
		'empty_trash_root "$HOME/.local/share/Trash/turbofile"',
		'uid="$(id -u)"',
		'while IFS= read -r mount_point; do if [ -n "$mount_point" ]; then empty_trash_root "$mount_point/.Trash-$uid/turbofile"; fi; done < <(findmnt -rn -o TARGET 2>/dev/null || df -P | awk \'NR>1 {print $6}\')',
		'printf "%s\\n" "$total"'
	].filter(Boolean).join('\n');
	return `bash -lc ${quotePosixShellArg(script)}`;
}

function buildWindowsTrashEmptyCommand(deviceIdentity: string, rememberedRoots: readonly string[]): string {
	const userKey = createHash('sha256').update(deviceIdentity).digest('hex').slice(0, 12);
	const remembered = rememberedRoots.map(quotePowerShellLiteral).join(',');
	const script = withPowerShellDefaults([
		'$roots=[System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)',
		`foreach ($root in @(${remembered})) { if ($root) { [void]$roots.Add([string]$root) } }`,
		`Get-PSDrive -PSProvider FileSystem | ForEach-Object { [void]$roots.Add(([string]$_.Root).TrimEnd('\\') + '\\.turbofile-trash-${userKey}\\turbofile') }`,
		'$count=0',
		'foreach ($root in $roots) {',
		'  $info=Join-Path $root "info"',
		'  if ([System.IO.Directory]::Exists($info)) { $count += @([System.IO.Directory]::EnumerateFiles($info, "*.json", [System.IO.SearchOption]::TopDirectoryOnly)).Count }',
		'  $files=Join-Path $root "files"',
		'  if ([System.IO.Directory]::Exists($files)) { [System.IO.Directory]::Delete($files, $true) }',
		'  if ([System.IO.Directory]::Exists($info)) { [System.IO.Directory]::Delete($info, $true) }',
		'}',
		'[Console]::Out.Write([string]$count)'
	].join('; '));
	return buildPowerShellCommand(script);
}

function buildPosixTrashRootBatchCommand(): string {
	const script = [
		'home_point="$(findmnt -T "$HOME" -n -o TARGET 2>/dev/null || df -P "$HOME" | awk \'NR==2 { print $6 }\')"',
		'uid="$(id -u)"',
		"while IFS= read -r -d '' probe; do",
		'mount_point="$(findmnt -T "$probe" -n -o TARGET 2>/dev/null || df -P "$probe" | awk \'NR==2 { print $6 }\')"',
		'if [ -z "$mount_point" ]; then continue; fi',
		'if [ "$mount_point" = "$home_point" ]; then trash_root="$HOME/.local/share/Trash/turbofile"; else trash_root="$mount_point/.Trash-$uid/turbofile"; fi',
		'printf "%s\\0%s\\0%s\\0" "$probe" "$mount_point" "$trash_root"',
		'done'
	].join('\n');
	return `bash -lc ${quotePosixShellArg(script)}`;
}

function buildPosixTrashMoveBatchCommand(): string {
	const pythonRenameProbe = 'import ctypes; libc = ctypes.CDLL(None); raise SystemExit(0 if hasattr(libc, "renameat2") else 1)';
	const pythonScript = [
		'import ctypes',
		'import os',
		'import sys',
		'AT_FDCWD = -100',
		'RENAME_NOREPLACE = 1',
		'libc = ctypes.CDLL(None, use_errno=True)',
		'renameat2 = libc.renameat2',
		'renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]',
		'renameat2.restype = ctypes.c_int',
		'def rename_noreplace(src, dst):',
		'    ctypes.set_errno(0)',
		'    if renameat2(AT_FDCWD, src, AT_FDCWD, dst, RENAME_NOREPLACE) != 0:',
		'        error_number = ctypes.get_errno()',
		'        raise OSError(error_number, os.strerror(error_number), os.fsdecode(src))',
		'fields = sys.stdin.buffer.read().split(b"\\0")',
		'if fields and not fields[-1]:',
		'    fields.pop()',
		'if len(fields) % 6 != 0:',
		'    raise SystemExit("Invalid recycle-bin batch input.")',
		'created_directories = set()',
		'output = sys.stdout.buffer',
		'for offset in range(0, len(fields), 6):',
		'    item_id, src, dst, pending, final, metadata = fields[offset:offset + 6]',
		'    pending_created = False',
		'    try:',
		'        for directory in (os.path.dirname(dst), os.path.dirname(pending)):',
		'            if directory not in created_directories:',
		'                os.makedirs(directory, exist_ok=True)',
		'                created_directories.add(directory)',
		'        if any(os.path.lexists(path) for path in (dst, pending, final)):',
		'            raise FileExistsError("Recycle-bin target already exists.")',
		'        descriptor = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)',
		'        pending_created = True',
		'        try:',
		'            view = memoryview(metadata)',
		'            while view:',
		'                written = os.write(descriptor, view)',
		'                if written <= 0:',
		'                    raise OSError("Unable to write recycle-bin metadata.")',
		'                view = view[written:]',
		'        finally:',
		'            os.close(descriptor)',
		'        rename_noreplace(src, dst)',
		'        rename_noreplace(pending, final)',
		'        output.write(item_id + b"\\t1\\t\\n")',
		'    except Exception as error:',
		'        if pending_created and os.path.lexists(src):',
		'            try:',
		'                os.unlink(pending)',
		'            except (FileNotFoundError, OSError):',
		'                pass',
		'        message = str(error).encode("utf-8", "replace").replace(b"\\t", b" ").replace(b"\\r", b" ").replace(b"\\n", b" ")',
		'        output.write(item_id + b"\\t0\\t" + message + b"\\n")',
		'    if (offset // 6 + 1) % 64 == 0:',
		'        output.flush()',
		'output.flush()'
	].join('\n');
	const script = [
		buildPosixHeartbeatFunction(),
		'path_exists() { [ -e "$1" ] || [ -L "$1" ]; }',
		'process_trash_moves() {',
		"while IFS= read -r -d '' id && IFS= read -r -d '' src && IFS= read -r -d '' dst && IFS= read -r -d '' pending && IFS= read -r -d '' final && IFS= read -r -d '' metadata; do",
		'dst_parent=${dst%/*}',
		'info_parent=${pending%/*}',
		'pending_created=0',
		'if path_exists "$dst" || path_exists "$pending" || path_exists "$final"; then',
		'printf "%s\\t0\\tmove failed\\n" "$id"',
		'continue',
		'fi',
		'if ! { [ -d "$dst_parent" ] || mkdir -p -- "$dst_parent"; } || ! { [ -d "$info_parent" ] || mkdir -p -- "$info_parent"; }; then',
		'printf "%s\\t0\\tmove failed\\n" "$id"',
		'continue',
		'fi',
		'if ! (umask 077; set -C; printf "%s" "$metadata" > "$pending"); then',
		'printf "%s\\t0\\tmove failed\\n" "$id"',
		'continue',
		'fi',
		'pending_created=1',
		'if mv -n -- "$src" "$dst" && ! path_exists "$src" && mv -n -- "$pending" "$final" && ! path_exists "$pending"; then',
		'printf "%s\\t1\\t\\n" "$id"',
		'else',
		'if [ "$pending_created" -eq 1 ] && path_exists "$src"; then rm -f -- "$pending"; fi',
		'printf "%s\\t0\\tmove failed\\n" "$id"',
		'fi',
		'done',
		'}',
		`if command -v python3 >/dev/null 2>&1 && python3 -c ${quotePosixShellArg(pythonRenameProbe)}; then run_with_heartbeat python3 -c ${quotePosixShellArg(pythonScript)}; else run_with_heartbeat process_trash_moves; fi`
	].join('\n');
	return `bash -lc ${quotePosixShellArg(script)}`;
}

function buildWindowsTrashMoveBatchCommand(): string {
	const script = withPowerShellDefaults([
		...buildPowerShellUtf8JsonInput('items'),
		'$results=[System.Collections.Generic.List[object]]::new()',
		'$completed=0',
		'$pathExists={ param([string]$path) try { [void][System.IO.File]::GetAttributes($path); return $true } catch { $errorValue=$_.Exception; while ($errorValue.InnerException) { $errorValue=$errorValue.InnerException }; if ($errorValue -is [System.IO.FileNotFoundException] -or $errorValue -is [System.IO.DirectoryNotFoundException]) { return $false }; throw } }',
		'foreach ($item in $items) {',
		'  $pendingCreated=$false',
		'  try {',
		'    $parent=[System.IO.Path]::GetDirectoryName([string]$item.payloadPath)',
		'    $infoParent=[System.IO.Path]::GetDirectoryName([string]$item.pendingPath)',
		'    if ($parent -and -not [System.IO.Directory]::Exists($parent)) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }',
		'    if ($infoParent -and -not [System.IO.Directory]::Exists($infoParent)) { [System.IO.Directory]::CreateDirectory($infoParent) | Out-Null }',
		'    $trashRoot=[System.IO.Path]::GetDirectoryName($parent)',
		'    $trashContainer=[System.IO.Path]::GetDirectoryName($trashRoot)',
		'    if ($trashContainer -and [System.IO.Path]::GetFileName($trashContainer) -like ".turbofile-trash-*") { try { $attributes=[System.IO.File]::GetAttributes($trashContainer); [System.IO.File]::SetAttributes($trashContainer, $attributes -bor [System.IO.FileAttributes]::Hidden -bor [System.IO.FileAttributes]::System) } catch {} }',
		'    if (& $pathExists ([string]$item.metadataPath)) { throw [System.IO.IOException]::new("Recycle-bin metadata target already exists.") }',
		'    $metadataBytes=[System.Text.UTF8Encoding]::new($false).GetBytes([string]$item.metadata)',
		'    $metadataStream=[System.IO.File]::Open([string]$item.pendingPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)',
		'    $pendingCreated=$true',
		'    try { $metadataStream.Write($metadataBytes, 0, $metadataBytes.Length) } finally { $metadataStream.Dispose() }',
		'    if ([System.IO.Directory]::Exists([string]$item.sourcePath)) { [System.IO.Directory]::Move([string]$item.sourcePath, [string]$item.payloadPath) }',
		'    else { [System.IO.File]::Move([string]$item.sourcePath, [string]$item.payloadPath) }',
		'    [System.IO.File]::Move([string]$item.pendingPath, [string]$item.metadataPath)',
		'    [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$true; message="" })',
		'  } catch {',
		'    $moveError=$_.Exception.Message',
		'    $sourcePath=[string]$item.sourcePath; $payloadPath=[string]$item.payloadPath',
		'    $sourceExists=$false; $payloadExists=$false',
		'    try { $sourceExists=& $pathExists $sourcePath } catch {}',
		'    try { $payloadExists=& $pathExists $payloadPath } catch {}',
		'    if ($pendingCreated -and -not $sourceExists -and $payloadExists) {',
		'      try {',
		'        $payloadAttributes=[System.IO.File]::GetAttributes($payloadPath)',
		'        if (($payloadAttributes -band [System.IO.FileAttributes]::Directory) -ne 0) { [System.IO.Directory]::Move($payloadPath, $sourcePath) } else { [System.IO.File]::Move($payloadPath, $sourcePath) }',
		'        $sourceExists=$true; $payloadExists=$false',
		'      } catch {}',
		'    }',
		'    if ($pendingCreated -and $sourceExists -and -not $payloadExists) { try { [System.IO.File]::Delete([string]$item.pendingPath) } catch {} }',
		'    [void]$results.Add([pscustomobject]@{ id=[string]$item.id; ok=$false; message=$moveError })',
		'  }',
		'  $completed++',
		'  if (($completed % 64) -eq 0) { [Console]::Error.WriteLine([string]$completed) }',
		'}',
		'[Console]::Error.WriteLine([string]$completed)',
		'$results | ConvertTo-Json -Compress'
	].join('\n'));
	return buildPowerShellCommand(script);
}

function parseRemoteTrashMoveResults(output: Buffer, windowsPath: boolean): IRemoteTrashMoveResult[] {
	const text = output.toString('utf8').trim();
	if (!text) {
		return [];
	}
	if (windowsPath) {
		const parsed = JSON.parse(text);
		const values = Array.isArray(parsed) ? parsed : [parsed];
		return values
			.filter(value => value && typeof value.id === 'string' && typeof value.ok === 'boolean')
			.map(value => ({ id: value.id, ok: value.ok, message: typeof value.message === 'string' ? value.message : undefined }));
	}
	return text.split(/\r?\n/)
		.map(line => line.split('\t'))
		.filter(parts => parts.length >= 2 && !!parts[0])
		.map(parts => ({ id: parts[0], ok: parts[1] === '1', message: parts[2] || undefined }));
}

function buildWindowsDeleteManyFromInputCommand(recursive: boolean): string {
	const script = withPowerShellDefaults([
		...buildPowerShellUtf8JsonInput('paths'),
		'$completed=0',
		'foreach ($path in $paths) {',
		'  $value=[string]$path',
		'  if ([System.IO.Directory]::Exists($value)) {',
			recursive
				? '    [System.IO.Directory]::Delete($value, $true)'
				: '    [System.IO.Directory]::Delete($value)',
		'  } elseif ([System.IO.File]::Exists($value)) {',
		'    [System.IO.File]::Delete($value)',
		'  }',
		'  $completed++',
		'  if (($completed % 64) -eq 0) { [Console]::Out.WriteLine([string]$completed) }',
		'}',
		'[Console]::Out.WriteLine([string]$completed)'
	].join('\n'));
	return buildPowerShellCommand(script);
}

function buildPosixDeleteManyFromInputCommand(recursive: boolean): string {
	const removeFlag = recursive ? '-rf' : '-f';
	const script = `${buildPosixHeartbeatFunction()}; status=0; run_with_heartbeat rm ${removeFlag} -- "$@" || status=$?; [ "$status" -eq 0 ] && printf "." >&2; exit "$status"`;
	return `LC_ALL=C xargs -0 -r -n 128 bash -c ${quotePosixShellArg(script)} _`;
}

function buildPosixMoveManyIntoDirectoryFromInputCommand(targetDirectory: string, reportProgress = false): string {
	const target = quotePosixShellArg(targetDirectory);
	const runMove = 'run_with_heartbeat mv -n -- "$@" "$0"';
	const script = `${buildPosixHeartbeatFunction(reportProgress ? 'move' : undefined)}; status=0; ${runMove} || status=$?; if [ "$status" -eq 0 ]; then for source in "$@"; do if [ -e "$source" ] || [ -L "$source" ]; then status=74; break; fi; done; fi; [ "$status" -eq 0 ] && printf "." >&2; exit "$status"`;
	return `mkdir -p -- ${target} && LC_ALL=C xargs -0 -r -n 128 bash -c ${quotePosixShellArg(script)} ${target}`;
}

function buildWindowsSizeCommand(path: string): string {
	const target = quotePowerShellLiteral(path);
	return buildPowerShellCommand(withPowerShellDefaults(`$path=${target}; if (Test-Path -LiteralPath $path -PathType Container) { $dest=Join-Path ([System.IO.Path]::GetTempPath()) 'turbofile-size-probe'; $output=& robocopy $path $dest /L /E /BYTES /R:0 /W:0 /NFL /NDL /NJH /NP /NC /NS /XJ 2>&1; if ($LASTEXITCODE -gt 7) { throw (($output | Out-String).Trim()) }; $match=[regex]::Match(($output | Out-String), '(?im)^\\s*Bytes\\s*:\\s*([0-9][0-9,\\.]*)'); if (-not $match.Success) { throw 'Unable to parse robocopy size output.' }; [Int64]($match.Groups[1].Value -replace '[^0-9]', '') } elseif (Test-Path -LiteralPath $path -PathType Leaf) { [Int64](Get-Item -LiteralPath $path).Length } else { throw 'Path not found' }`));
}

function buildPosixSizeCommand(path: string): string {
	const quotedPath = quotePosixShellArg(path);
	return `p=${quotedPath}; if [ -d "$p" ]; then size=''; if command -v du >/dev/null 2>&1; then size=$(du -sb -- "$p" 2>/dev/null | awk 'NR==1 {print $1; exit}'); if [ -z "$size" ]; then size=$(du -sk -- "$p" 2>/dev/null | awk 'NR==1 {printf "%.0f\\n", $1 * 1024; exit}'); fi; fi; if [ -z "$size" ]; then size=$(find "$p" -type f -printf '%s\\n' 2>/dev/null | awk '{s += $1} END {printf "%.0f\\n", s + 0}'); fi; printf '%s\\n' "$size"; elif [ -f "$p" ] || [ -L "$p" ]; then stat -c '%s' -- "$p"; else echo 'Path not found' >&2; exit 2; fi`;
}

function buildPosixContentSizeCommand(path: string): string {
	const quotedPath = quotePosixShellArg(path);
	return `p=${quotedPath}; if [ -d "$p" ]; then (find "$p" -type f -printf '%s\\n' && echo END) | awk '$1=="END" {done=1; next} {s += $1} END {if (!done) exit 1; printf "%.0f\\n", s + 0}'; elif [ -f "$p" ] || [ -L "$p" ]; then stat -c '%s' -- "$p"; else echo 'Path not found' >&2; exit 2; fi`;
}

function buildPosixHumanSizeCommand(path: string): string {
	const quotedPath = quotePosixShellArg(path);
	return `du -sh -- ${quotedPath} 2>/dev/null | awk 'NR==1 {print $1; exit}'`;
}

// Follow only the requested root. Reject dangling links and files instead of caching an empty listing.
function buildPosixFastDirectoryListCommand(path: string): string {
	const quotedPath = quotePosixShellArg(path);
	return `[ -d ${quotedPath} ] && LC_ALL=C find -H ${quotedPath} -mindepth 1 -maxdepth 1 -printf '%f\\0%y\\0%s\\0%T@\\0'`;
}

// Names + type only. `%y` is resolved from the directory entry's d_type on common filesystems, so
// this avoids a stat() per file and returns instantly even for directories with hundreds of
// thousands of entries. Size and modified time are filled in lazily for visible rows afterwards.
function buildPosixNamesAndTypesListCommand(path: string): string {
	const quotedPath = quotePosixShellArg(path);
	return `[ -d ${quotedPath} ] && LC_ALL=C find -H ${quotedPath} -mindepth 1 -maxdepth 1 -printf '%f\\0%y\\0'`;
}

// Size + modified time for specific entries in one round trip. Names are passed relative to the
// directory (via `cd`) so `%n` echoes them back exactly, letting the caller map results by name.
function buildPosixStatEntriesCommand(directoryPath: string, names: readonly string[]): string {
	return buildRemotePosixStatEntriesCommand(directoryPath, names);
}

function parseRemoteStatEntries(text: string): ITurboFileEntryStat[] {
	if (!text) {
		return [];
	}
	const parts = text.split('\0');
	const stats: ITurboFileEntryStat[] = [];
	for (let index = 0; index + 2 < parts.length; index += 3) {
		const rawName = parts[index];
		if (!rawName) {
			continue;
		}
		// `stat` echoes the argument exactly, i.e. with the leading "./" we passed; strip it back off.
		const name = rawName.replace(/^\.\//, '').replace(/\r?\n$/, '');
		if (!name) {
			continue;
		}
		const size = Number(parts[index + 1]);
		const modifiedSeconds = Number(parts[index + 2]);
		stats.push({
			name,
			size: Number.isFinite(size) ? size : 0,
			// `%Y` is epoch seconds; the rest of the app (see toRemoteEntry) carries modified time in
			// milliseconds and formatDate expects ms, so convert here — otherwise every row renders 1970.
			modified: Number.isFinite(modifiedSeconds) ? Math.floor(modifiedSeconds) * 1000 : 0
		});
	}
	return stats;
}

function parseSizeCommandOutput(output: string): number {
	const match = output.trim().match(/\d+/);
	if (!match) {
		throw new Error(`Unable to parse path size: ${output.trim() || 'empty output'}`);
	}
	const size = Number(match[0]);
	if (!Number.isFinite(size)) {
		throw new Error(`Invalid path size: ${match[0]}`);
	}
	return size;
}

// Streams each file as "<path>\n<size>\n<bytes>" in one round trip. Small originals (<= the raw
// passthrough size) stream as-is. Larger ones are downscaled to a small JPEG by a remote tool when
// present (vipsthumbnail — very fast and light on ARM boards — else ImageMagick magick/convert); this
// shrinks the transfer dramatically so big images load almost as fast as small ones. With no tool,
// files within `maxBytes` stream raw and larger ones report size -1 (caller falls back per-image).
// All of this is pure shell + an optional resize; nothing depends on the client.
function chunkImageMetadataPaths(paths: readonly string[]): string[][] {
	const chunks: string[][] = [];
	let current: string[] = [];
	let currentChars = 0;
	for (const path of paths) {
		const pathChars = Math.max(quotePosixShellArg(path).length, quotePowerShellLiteral(path).length) + 2;
		if (current.length && (current.length >= IMAGE_METADATA_PATHS_PER_CHUNK || currentChars + pathChars > IMAGE_METADATA_COMMAND_MAX_CHARS)) {
			chunks.push(current);
			current = [];
			currentChars = 0;
		}
		current.push(path);
		currentChars += pathChars;
	}
	if (current.length) {
		chunks.push(current);
	}
	return chunks;
}

function buildPosixReadImageMetadataBatchCommand(paths: readonly string[], headerBytes: number): string {
	const list = paths.map(quotePosixShellArg).join(' ');
	return [
		`if command -v vipsheader >/dev/null 2>&1; then T=vips; elif command -v magick >/dev/null 2>&1; then T=magick; elif command -v identify >/dev/null 2>&1; then T=identify; elif command -v convert >/dev/null 2>&1; then T=convert; else T=; fi`,
		`tmp=$(mktemp 2>/dev/null) || exit 1`,
		`: > "$tmp" || exit 1`,
		`trap 'rm -f "$tmp"' 0 1 2 15`,
		`for f in ${list}; do`,
		`[ -f "$f" ] || continue`,
		`sz=$(stat -c %s -- "$f" 2>/dev/null) || continue`,
		`mt=$(stat -c %Y -- "$f" 2>/dev/null) || continue`,
		`w=; h=`,
		`case "$T" in vips) w=$(vipsheader -f width "$f" 2>/dev/null); h=$(vipsheader -f height "$f" 2>/dev/null);; magick) d=$(magick identify -ping -format '%w %h' "$f[0]" 2>/dev/null | head -n 1); set -- $d; w=$1; h=$2;; identify) d=$(identify -ping -format '%w %h' "$f[0]" 2>/dev/null | head -n 1); set -- $d; w=$1; h=$2;; convert) d=$(convert -ping "$f[0]" -format '%w %h' info: 2>/dev/null | head -n 1); set -- $d; w=$1; h=$2;; esac`,
		`case "$w:$h" in *[!0-9:]*|:*|*:) w=; h=;; esac`,
		`if [ -n "$w" ] && [ "$w" -gt 0 ] && [ "$h" -gt 0 ]; then n=0; else w=0; h=0; if head -c ${headerBytes} -- "$f" > "$tmp" 2>/dev/null; then n=$(wc -c < "$tmp" | tr -d ' \\t\\n'); else : > "$tmp"; n=0; fi; fi`,
		`printf '%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0' "$f" "$sz" "$mt" "$w" "$h" "$n"`,
		`[ "$n" -eq 0 ] || cat "$tmp"`,
		`done`,
		`rm -f "$tmp"`,
		`trap - 0 1 2 15`,
		`:`
	].join('\n');
}

function buildWindowsReadImageMetadataBatchCommand(paths: readonly string[], headerBytes: number): string {
	const list = paths.map(quotePowerShellLiteral).join(',');
	return buildPowerShellCommand(withPowerShellDefaults(`$paths=@(${list}); $result=@(); foreach ($path in $paths) { try { if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }; $item=Get-Item -LiteralPath $path; [int]$length=[Math]::Min([long]$item.Length,${headerBytes}); $buffer=New-Object byte[] $length; $stream=[System.IO.File]::OpenRead($path); try { $total=0; while ($total -lt $length) { $read=$stream.Read($buffer,$total,$length-$total); if ($read -le 0) { break }; $total+=$read }; if ($total -lt $length) { $partial=New-Object byte[] $total; [Array]::Copy($buffer,$partial,$total); $buffer=$partial } } finally { $stream.Dispose() }; $result+=[pscustomobject]@{ path=$path; size=[long]$item.Length; modified=[DateTimeOffset]::new($item.LastWriteTimeUtc).ToUnixTimeMilliseconds(); header=[Convert]::ToBase64String($buffer) } } catch { continue } }; @($result) | ConvertTo-Json -Compress`));
}

function parseWindowsImageMetadataBatchOutput(output: Buffer): ITurboFileImageMetadataEntry[] {
	const text = output.toString('utf8').replace(/^\uFEFF/, '').trim();
	if (!text) {
		return [];
	}
	const parsed: unknown = JSON.parse(text);
	const values = Array.isArray(parsed) ? parsed : [parsed];
	const result: ITurboFileImageMetadataEntry[] = [];
	for (const value of values) {
		if (!value || typeof value !== 'object') {
			continue;
		}
		const candidate = value as Record<string, unknown>;
		if (typeof candidate.path !== 'string' || typeof candidate.size !== 'number' || typeof candidate.modified !== 'number') {
			continue;
		}
		const header = typeof candidate.header === 'string' ? Buffer.from(candidate.header, 'base64') : Buffer.alloc(0);
		const dimensions = readTurboFileImageDimensions(candidate.path, header);
		result.push({ path: candidate.path, size: candidate.size, modified: candidate.modified, ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}) });
	}
	return result;
}

function buildPosixReadImagesBatchCommand(paths: readonly string[], maxBytes: number, maxWidth: number): string {
	const list = paths.map(path => quotePosixShellArg(path)).join(' ');
	// maxWidth <= 0 means "raw original, no downscale" (used by the single-image preview). Otherwise we
	// downscale large originals to a thumbnail when a remote tool exists. The fallback uses shell +
	// `cat` (and an optional resize), so it works on minimal busybox shells and never depends on SFTP —
	// boards/NAS where SFTP is flaky or no image tool exists still stream the raw bytes for the client
	// to decode. A trailing `:` guarantees a zero exit so a single unreadable file never fails the batch.
	const forceRaw = !maxWidth || maxWidth <= 0;
	const width = Math.max(96, Math.floor(maxWidth) || 480);
	const rawPassthrough = 768 * 1024;
	// TIFF has no in-browser decoder, so it must be transcoded to JPEG by a remote tool regardless of
	// size: full resolution for the single-image preview (forceRaw), the thumbnail width otherwise.
	const tiffWidth = forceRaw ? 0 : width;
	const lines: string[] = [];
	lines.push(`set -- ${list}`);
	if (paths.length >= 4 && !paths.some(path => /\.tiff?$/i.test(path))) {
		// No installation, pycache or temporary files. Large files and hosts without Python use
		// the same per-file reader as before. This also works when the panel has no sizes yet.
		lines.push(`if command -v python3 >/dev/null 2>&1 && python3 -ISB -c ${quotePosixShellArg(turboFileReadSmallImages)} ${Math.min(maxBytes, rawPassthrough)} "$@" 2>/dev/null; then exit 0; fi`);
	}
	// Always probe for an image tool: it downscales large originals AND is the only way to render TIFF.
	// Probing is just a couple of `command -v` calls, so it stays cheap even on weak boards.
	lines.push(`if command -v vipsthumbnail >/dev/null 2>&1; then T=vips`);
	lines.push(`elif command -v magick >/dev/null 2>&1; then T=magick`);
	lines.push(`elif command -v convert >/dev/null 2>&1; then T=convert`);
	lines.push(`else T=; fi`);
	lines.push(`emit(){ originalWidth=\${3:-0}; originalHeight=\${4:-0}; if [ "$2" -le ${maxBytes} ]; then printf '%s\\n%s\\n%s\\n%s\\n' "$1" "$2" "$originalWidth" "$originalHeight"; cat "$1"; else printf '%s\\n-1\\n0\\n0\\n' "$1"; fi; }`);
	// Read dimensions only for sources that are about to be transformed. This stays inside the same
	// SSH command and avoids the directory-wide metadata pre-scan that previously delayed the grid.
	lines.push(`dimensions(){ originalWidth=0; originalHeight=0; case "$T" in vips) originalWidth=$(vipsheader -f width "$1" 2>/dev/null); originalHeight=$(vipsheader -f height "$1" 2>/dev/null);; magick) d=$(magick identify -ping -format '%w %h' "$1[0]" 2>/dev/null | head -n 1); set -- $d; originalWidth=$1; originalHeight=$2;; convert) d=$(identify -ping -format '%w %h' "$1[0]" 2>/dev/null | head -n 1); [ -n "$d" ] || d=$(convert -ping "$1[0]" -format '%w %h' info: 2>/dev/null | head -n 1); set -- $d; originalWidth=$1; originalHeight=$2;; esac; case "$originalWidth:$originalHeight" in *[!0-9:]*|:*|*:) originalWidth=0; originalHeight=0;; esac; [ "$originalWidth" -gt 0 ] 2>/dev/null && [ "$originalHeight" -gt 0 ] 2>/dev/null; }`);
	// Transcode $1 to JPEG file $2. $3>0 downscales to that width; $3=0 keeps the native resolution.
	// `[0]` takes the first page of a multi-page TIFF for ImageMagick; vips reads page 0 by default.
	lines.push(`mkjpg(){ if [ "$3" -gt 0 ]; then case "$T" in vips) vipsthumbnail "$1" --size "$3x" -o "$2[Q=82,strip]" >/dev/null 2>&1;; magick|convert) "$T" "$1[0]" -resize "$3x" -strip -quality 82 jpg:"$2" >/dev/null 2>&1;; *) return 1;; esac; else case "$T" in vips) vipsthumbnail "$1" --size 30000x30000 -o "$2[Q=88,strip]" >/dev/null 2>&1;; magick|convert) "$T" "$1[0]" -strip -quality 88 jpg:"$2" >/dev/null 2>&1;; *) return 1;; esac; fi }`);
	// Emit a transcoded JPEG (length-framed); returns non-zero without emitting if transcoding fails.
	lines.push(`tojpg(){ o=$(mktemp 2>/dev/null) || o=/tmp/tfthumb.$$; oj="$o.jpg"; if dimensions "$1" && mkjpg "$1" "$oj" "$3" && [ -s "$oj" ]; then tz=$(wc -c < "$oj" 2>/dev/null | tr -d ' \\t\\n'); if [ -n "$tz" ] && [ "$tz" -le ${maxBytes} ]; then printf '%s\\n%s\\n%s\\n%s\\n' "$1" "$tz" "$originalWidth" "$originalHeight"; cat "$oj"; rm -f "$o" "$oj" 2>/dev/null; return 0; fi; fi; rm -f "$o" "$oj" 2>/dev/null; return 1; }`);
	lines.push(`for f in "$@"; do`);
	lines.push(`[ -f "$f" ] || continue`);
	lines.push(`set -- $(wc -c < "$f" 2>/dev/null); sz=$1; [ -n "$sz" ] || continue`);
	// TIFF can never stream raw (browsers can't decode it): always transcode, or report -1 if no tool.
	lines.push(`case "$f" in *.[tT][iI][fF]|*.[tT][iI][fF][fF]) if [ -n "$T" ] && tojpg "$f" "$sz" ${tiffWidth}; then :; else printf '%s\\n-1\\n0\\n0\\n' "$f"; fi; continue;; esac`);
	if (forceRaw) {
		lines.push(`emit "$f" "$sz"`);
	} else {
		lines.push(`if [ "$sz" -le ${rawPassthrough} ] || [ -z "$T" ]; then emit "$f" "$sz"; continue; fi`);
		lines.push(`if tojpg "$f" "$sz" ${width}; then :; else emit "$f" "$sz"; fi`);
	}
	lines.push(`done`);
	lines.push(`:`);
	return lines.join('\n');
}

function parseImageBatchOutput(buffer: Buffer, binary: boolean): TurboFileImageBatchPacket[] {
	const entries: TurboFileImageBatchPacket[] = [];
	let position = 0;
	while (position < buffer.length) {
		const pathEnd = buffer.indexOf(0x0a, position);
		if (pathEnd < 0) {
			break;
		}
		const path = buffer.toString('utf8', position, pathEnd);
		position = pathEnd + 1;
		const sizeEnd = buffer.indexOf(0x0a, position);
		if (sizeEnd < 0) {
			break;
		}
		const size = parseInt(buffer.toString('utf8', position, sizeEnd), 10);
		position = sizeEnd + 1;
		if (!path) {
			break;
		}
		const originalWidthEnd = buffer.indexOf(0x0a, position);
		if (originalWidthEnd < 0) {
			break;
		}
		const originalWidth = parseInt(buffer.toString('utf8', position, originalWidthEnd), 10);
		position = originalWidthEnd + 1;
		const originalHeightEnd = buffer.indexOf(0x0a, position);
		if (originalHeightEnd < 0) {
			break;
		}
		const originalHeight = parseInt(buffer.toString('utf8', position, originalHeightEnd), 10);
		position = originalHeightEnd + 1;
		if (!Number.isFinite(size) || size < 0) {
			entries.push({ path, ok: false, oversized: true });
			continue;
		}
		if (position + size > buffer.length) {
			entries.push({ path, ok: false, message: 'Truncated image batch stream.', transient: true });
			break;
		}
		const bytes = buffer.subarray(position, position + size);
		position += size;
		// TIFF is always returned transcoded to JPEG (browsers can't decode TIFF), so tag the bytes as
		// JPEG rather than by the source extension.
		const lowerPath = path.toLowerCase();
		const mime = lowerPath.endsWith('.tif') || lowerPath.endsWith('.tiff') ? 'image/jpeg' : getMimeType(path);
		const metadata: ITurboFileImageBatchEntry = {
			path,
			ok: true,
			mime,
			...(Number.isFinite(originalWidth) && originalWidth > 0 && Number.isFinite(originalHeight) && originalHeight > 0 ? { originalWidth, originalHeight } : {})
		};
		entries.push(binary && size > 48 * 1024 ? [metadata, VSBuffer.wrap(bytes)] : { ...metadata, content: bytes.toString('base64') });
	}
	return entries;
}

function buildPosixDeleteCommand(path: string, recursive: boolean): string {
	const quotedPath = quotePosixShellArg(path);
	const command = recursive ? `rm -rf -- ${quotedPath}` : `rm -f -- ${quotedPath}`;
	return `if [ -e ${quotedPath} ] || [ -L ${quotedPath} ]; then ${command}; fi`;
}

function getMimeType(path: string): string {
	const lower = path.toLowerCase();
	if (lower.endsWith('.png')) {
		return 'image/png';
	}
	if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
		return 'image/jpeg';
	}
	if (lower.endsWith('.gif')) {
		return 'image/gif';
	}
	if (lower.endsWith('.webp')) {
		return 'image/webp';
	}
	if (lower.endsWith('.bmp')) {
		return 'image/bmp';
	}
	if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
		return 'image/tiff';
	}
	if (lower.endsWith('.svg')) {
		return 'image/svg+xml';
	}
	if (lower.endsWith('.json')) {
		return 'application/json';
	}
	if (lower.endsWith('.html') || lower.endsWith('.htm')) {
		return 'text/html';
	}
	if (lower.endsWith('.md') || lower.endsWith('.txt') || lower.endsWith('.log') || lower.endsWith('.csv') || lower.endsWith('.xml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) {
		return 'text/plain';
	}
	return 'application/octet-stream';
}

function clampPositiveInt(value: number | undefined): number {
	if (!Number.isFinite(value) || !value || value < 0) {
		return 0;
	}
	return Math.max(0, Math.round(value));
}

function clampQuality(value: number | undefined): number {
	if (!Number.isFinite(value) || !value) {
		return 82;
	}
	return Math.min(95, Math.max(1, Math.round(value)));
}

function shouldKeepOriginalImageSize(size: IImageSize | undefined, targetWidth: number, targetHeight: number): boolean {
	if (!targetWidth && !targetHeight) {
		return true;
	}
	if (!size?.width || !size.height) {
		return false;
	}
	const widthRatio = targetWidth ? targetWidth / size.width : 1;
	const heightRatio = targetHeight ? targetHeight / size.height : 1;
	const ratio = Math.min(widthRatio, heightRatio, 1);
	return Number.isFinite(ratio) && ratio >= 1;
}

function buildImageGeometry(width: number, height: number): string {
	if (width > 0 && height > 0) {
		return `${width}x${height}>`;
	}
	if (width > 0) {
		return `${width}x${width}>`;
	}
	if (height > 0) {
		return `${height}x${height}>`;
	}
	return '';
}

function looksLikeWindowsPath(path: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]+\\[^\\]+(?:\\|$)/.test(path);
}

function getImageSize(buffer: Buffer): IImageSize | undefined {
	const bmpSize = getBmpImageSize(buffer);
	if (bmpSize) {
		return bmpSize;
	}
	try {
		const image = nativeImage.createFromBuffer(buffer);
		if (image.isEmpty()) {
			return undefined;
		}
		const size = image.getSize();
		if (!size.width || !size.height) {
			return undefined;
		}
		return {
			width: size.width,
			height: size.height
		};
	} catch {
		return undefined;
	}
}

function getBmpImageSize(buffer: Buffer): IImageSize | undefined {
	if (buffer.length < 30 || buffer[0] !== 0x42 || buffer[1] !== 0x4d) {
		return undefined;
	}
	const headerSize = buffer.readUInt32LE(14);
	if (headerSize < 12) {
		return undefined;
	}
	try {
		if (headerSize === 12) {
			const width = buffer.readUInt16LE(18);
			const height = buffer.readUInt16LE(20);
			return width && height ? { width, height } : undefined;
		}
		if (buffer.length < 26) {
			return undefined;
		}
		const width = Math.abs(buffer.readInt32LE(18));
		const height = Math.abs(buffer.readInt32LE(22));
		return width && height ? { width, height } : undefined;
	} catch {
		return undefined;
	}
}

function tryCreateBmpPngVariant(buffer: Buffer, targetWidth: number, targetHeight: number): IImageBufferResult | undefined {
	const decoded = decodeBmpPixels(buffer);
	if (!decoded) {
		return undefined;
	}

	const outputSize = getResizedImageSize(decoded.width, decoded.height, targetWidth, targetHeight);
	const png = encodeBmpPixelsToPng(decoded, outputSize.width, outputSize.height);
	return {
		buffer: png,
		mime: 'image/png',
		width: outputSize.width,
		height: outputSize.height,
		originalWidth: decoded.width,
		originalHeight: decoded.height
	};
}

function getResizedImageSize(sourceWidth: number, sourceHeight: number, targetWidth: number, targetHeight: number): IImageSize {
	if (!targetWidth && !targetHeight) {
		return { width: sourceWidth, height: sourceHeight };
	}

	let width = targetWidth;
	let height = targetHeight;
	if (!width) {
		width = Math.max(1, Math.round(sourceWidth * (height / sourceHeight)));
	}
	if (!height) {
		height = Math.max(1, Math.round(sourceHeight * (width / sourceWidth)));
	}

	const ratio = Math.min(width / sourceWidth, height / sourceHeight, 1);
	if (!Number.isFinite(ratio) || ratio <= 0) {
		return { width: sourceWidth, height: sourceHeight };
	}
	return {
		width: Math.max(1, Math.round(sourceWidth * ratio)),
		height: Math.max(1, Math.round(sourceHeight * ratio))
	};
}

interface IBmpDecodedImage {
	readonly buffer: Buffer;
	readonly pixelOffset: number;
	readonly width: number;
	readonly height: number;
	readonly bytesPerPixel: number;
	readonly rowStride: number;
	readonly topDown: boolean;
}

function decodeBmpPixels(buffer: Buffer): IBmpDecodedImage | undefined {
	if (buffer.length < 54 || buffer[0] !== 0x42 || buffer[1] !== 0x4d) {
		return undefined;
	}

	const pixelOffset = buffer.readUInt32LE(10);
	const headerSize = buffer.readUInt32LE(14);
	if (headerSize < 40 || pixelOffset >= buffer.length) {
		return undefined;
	}

	const rawWidth = buffer.readInt32LE(18);
	const rawHeight = buffer.readInt32LE(22);
	const planes = buffer.readUInt16LE(26);
	const bitsPerPixel = buffer.readUInt16LE(28);
	const compression = buffer.readUInt32LE(30);
	if (planes !== 1 || compression !== 0 || (bitsPerPixel !== 24 && bitsPerPixel !== 32)) {
		return undefined;
	}

	const width = Math.abs(rawWidth);
	const height = Math.abs(rawHeight);
	if (!width || !height) {
		return undefined;
	}

	const bytesPerPixel = bitsPerPixel / 8;
	const rowStride = Math.floor((bitsPerPixel * width + 31) / 32) * 4;
	if (pixelOffset + rowStride * height > buffer.length) {
		return undefined;
	}

	return {
		buffer,
		pixelOffset,
		width,
		height,
		bytesPerPixel,
		rowStride,
		topDown: rawHeight < 0
	};
}

function encodeBmpPixelsToPng(image: IBmpDecodedImage, outputWidth: number, outputHeight: number): Buffer {
	const bytesPerRow = outputWidth * 3;
	const raw = Buffer.alloc((bytesPerRow + 1) * outputHeight);
	for (let y = 0; y < outputHeight; y++) {
		const rowStart = y * (bytesPerRow + 1);
		raw[rowStart] = 0;
		const sourceY = Math.min(image.height - 1, Math.floor((y + 0.5) * image.height / outputHeight));
		const bmpY = image.topDown ? sourceY : image.height - 1 - sourceY;
		const bmpRowStart = image.pixelOffset + bmpY * image.rowStride;
		for (let x = 0; x < outputWidth; x++) {
			const sourceX = Math.min(image.width - 1, Math.floor((x + 0.5) * image.width / outputWidth));
			const bmpPixel = bmpRowStart + sourceX * image.bytesPerPixel;
			const outputPixel = rowStart + 1 + x * 3;
			raw[outputPixel] = image.buffer[bmpPixel + 2];
			raw[outputPixel + 1] = image.buffer[bmpPixel + 1];
			raw[outputPixel + 2] = image.buffer[bmpPixel];
		}
	}

	return encodePngRgb(outputWidth, outputHeight, raw);
}

function encodePngRgb(width: number, height: number, rawRgbRows: Buffer): Buffer {
	const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	return Buffer.concat([
		signature,
		createPngChunk('IHDR', ihdr),
		createPngChunk('IDAT', deflateSync(rawRgbRows, { level: 1 })),
		createPngChunk('IEND', Buffer.alloc(0))
	]);
}

function createPngChunk(type: string, data: Buffer): Buffer {
	const typeBuffer = Buffer.from(type, 'ascii');
	const chunk = Buffer.alloc(12 + data.length);
	chunk.writeUInt32BE(data.length, 0);
	typeBuffer.copy(chunk, 4);
	data.copy(chunk, 8);
	const crc = pngCrc32(Buffer.concat([typeBuffer, data]));
	chunk.writeUInt32BE(crc, 8 + data.length);
	return chunk;
}

let pngCrcTable: Uint32Array | undefined;

function pngCrc32(buffer: Buffer): number {
	const table = getPngCrcTable();
	let crc = 0xffffffff;
	for (const byte of buffer) {
		crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function getPngCrcTable(): Uint32Array {
	if (pngCrcTable) {
		return pngCrcTable;
	}
	const table = new Uint32Array(256);
	for (let index = 0; index < table.length; index++) {
		let value = index;
		for (let bit = 0; bit < 8; bit++) {
			value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		}
		table[index] = value >>> 0;
	}
	pngCrcTable = table;
	return table;
}

function assertImageBuffer(buffer: Buffer, mime: string): void {
	if (!buffer.byteLength) {
		throw new Error('Remote thumbnail command returned empty output.');
	}
	if (isProbablyImageBuffer(buffer, mime)) {
		return;
	}
	throw new Error('Remote thumbnail command did not return a decodable image.');
}

function isProbablyImageBuffer(buffer: Buffer, mime: string): boolean {
	if (mime === 'image/jpeg') {
		return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
	}
	if (mime === 'image/png') {
		return buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
	}
	if (mime === 'image/webp') {
		return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
	}
	if (mime === 'image/gif') {
		return buffer.length >= 6 && (buffer.toString('ascii', 0, 6) === 'GIF87a' || buffer.toString('ascii', 0, 6) === 'GIF89a');
	}
	return !!getImageSize(buffer);
}

function buildRemoteCompressCommand(path: string, archive: string): string {
	const parent = getRemoteParentPath(archive);
	const directory = getRemoteParentPath(path);
	const name = getTransferName(path);
	if (!/\.zip$/i.test(archive)) {
		return `${buildPortablePosixMkdir(parent)} && tar -czf ${quotePortablePosixOperand(archive)} -C ${quotePosixShellArg(directory)} -- ${quotePosixShellArg(name)}`;
	}
	const temporary = joinRemotePath(parent, `.turbofile-${randomUUID()}.zip`);
	if (looksLikeWindowsPath(path)) {
		return buildPowerShellCommand(withPowerShellDefaults([
			`$dst=${quotePowerShellLiteral(archive)}`,
			`$tmp=${quotePowerShellLiteral(temporary)}`,
			'[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst)) | Out-Null',
			`try { tar.exe --options hdrcharset=UTF-8 -a -cf $tmp -C ${quotePowerShellLiteral(dirname(path))} -- ${quotePowerShellLiteral('./' + name)}`,
			'if ($LASTEXITCODE -ne 0) { throw "ZIP creation failed" }',
			'if ([IO.File]::Exists($dst)) { [IO.File]::Replace($tmp,$dst,[System.Management.Automation.Language.NullString]::Value) } else { [IO.File]::Move($tmp,$dst) }',
			'} finally { [IO.File]::Delete($tmp) }'
		].join('; ')));
	}
	return buildTurboFileRemoteZipCommand(directory, name, archive, temporary);
}

function getDefaultExtractDirectory(path: string): string {
	const name = getTransferName(stripArchiveExtension(path)) || 'archive';
	return joinRemotePath(getRemoteParentPath(path), name);
}

function stripArchiveExtension(path: string): string {
	const lower = path.toLowerCase();
	for (const extension of ['.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.tar.zst', '.tzst', '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz']) {
		if (lower.endsWith(extension)) {
			return path.substring(0, path.length - extension.length);
		}
	}
	return path;
}

function formatBytes(size: number): string {
	if (size < 1024) {
		return `${size} B`;
	}
	const kb = size / 1024;
	if (kb < 1024) {
		return `${kb.toFixed(1)} KB`;
	}
	const mb = kb / 1024;
	if (mb < 1024) {
		return `${mb.toFixed(1)} MB`;
	}
	return `${(mb / 1024).toFixed(1)} GB`;
}

function formatHumanSize(size: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
	let value = Number(size);
	if (!Number.isFinite(value)) {
		return `${size} bytes`;
	}
	let unitIndex = 0;
	while (value >= 1024 && unitIndex < units.length - 1) {
		value /= 1024;
		unitIndex++;
	}
	return `${value.toFixed(2)} ${units[unitIndex]}`;
}

async function getAvailableLocalDirectory(path: string): Promise<string> {
	let candidate = path;
	for (let index = 0; index < 100; index++) {
		try {
			const stat = await fsp.stat(candidate);
			if (stat.isDirectory()) {
				return candidate;
			}
			candidate = `${path}_extracted${index ? index : ''}`;
		} catch {
			return candidate;
		}
	}
	return `${path}_extracted`;
}

async function getLocalPathSize(path: string): Promise<number> {
	const stat = await fsp.stat(path);
	if (!stat.isDirectory()) {
		return stat.size;
	}

	return await tryMeasureTurboFileWindowsDirectory(app?.getAppPath(), path) ?? measureTurboFileDirectory(path);
}

function buildWindowsDirectorySizeRobocopyArgs(sourcePath: string, destinationPath: string): string[] {
	return [
		sourcePath,
		destinationPath,
		'/L',
		'/E',
		'/BYTES',
		'/R:0',
		'/W:0',
		'/NFL',
		'/NDL',
		'/NJH',
		'/NP',
		'/NC',
		'/NS',
		'/XJ'
	];
}

function parseWindowsRobocopySizeOutput(output: string): number {
	const line = output.split(/\r?\n/).find(candidate => /^\s*Bytes\s*:/i.test(candidate));
	if (!line) {
		throw new Error(`Unable to parse robocopy size output: ${output.trim() || 'empty output'}`);
	}

	const firstToken = line.slice(line.indexOf(':') + 1).trim().split(/\s+/)[0] ?? '';
	const digits = firstToken.replace(/[^\d]/g, '');
	if (!digits) {
		throw new Error(`Invalid robocopy size output: ${line.trim()}`);
	}

	const size = Number(digits);
	if (!Number.isFinite(size)) {
		throw new Error(`Invalid robocopy size: ${digits}`);
	}

	return size;
}

function compareFileEntries(a: ITurboFileFileEntry, b: ITurboFileFileEntry): number {
	if (a.type === 'directory' && b.type !== 'directory') {
		return -1;
	}
	if (a.type !== 'directory' && b.type === 'directory') {
		return 1;
	}
	return FILE_ENTRY_NAME_COLLATOR.compare(a.name, b.name);
}

function createFastDirectoryEntryStats(type: TurboFileFileType, size: number, mtime: number): ISFTPStats {
	return {
		size,
		mtime,
		isDirectory: () => type === 'directory',
		isFile: () => type === 'file',
		isSymbolicLink: () => type === 'symlink'
	};
}
