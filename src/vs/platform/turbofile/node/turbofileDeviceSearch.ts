/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { isAbsolute, join, posix, win32 } from '../../../base/common/path.js';
import type { ITurboFileDeviceSearchHit, ITurboFileDeviceSearchUpdate } from '../common/turbofile.js';
import { rankTurboFileName, turboFileSearchQuery } from '../common/turbofileNameMatch.js';

const resultLimit = 1000;
const virtualRoots = new Set(['/proc', '/sys', '/dev', '/run']);

// A single SSH channel avoids one network round trip per directory. All user data
// arrives on stdin. ASCII JSON lines survive arbitrary SSH packet boundaries.
export const turboFilePosixSearchScript = String.raw`
import json, os, sys, time
words, hidden, limit, current, skip = json.loads(sys.stdin.buffer.read().decode("utf-8"))
try:
    os.nice(10)
except OSError:
    pass
def matches(name):
    text = name.lower()
    for word in words:
        if word in text:
            continue
        pos = 0
        for char in word:
            pos = text.find(char, pos)
            if pos < 0:
                return False
            pos += 1
    return True
stack = [current]
skipped = False
scanned = 0
beat = time.monotonic()
while stack and limit:
    parent = stack.pop()
    if time.monotonic() - beat > 0.3:
        print("!scan:", scanned, sep="")
        beat = time.monotonic()
    try:
        with os.scandir(parent) as entries:
            for entry in entries:
                name = entry.name
                if not hidden and name.startswith("."):
                    continue
                if name == "turbofile" and os.path.basename(parent).split("-")[0] in ("Trash", ".Trash"):
                    continue
                if name.startswith(".turbofile-trash-") or entry.path in skip:
                    continue
                scanned += 1
                if scanned % 2048 == 0 and time.monotonic() - beat > 0.3:
                    print("!scan:", scanned, sep="")
                    beat = time.monotonic()
                if matches(name):
                    print(json.dumps(entry.path))
                    limit -= 1
                    if not limit:
                        break
                if entry.is_dir(follow_symlinks=False):
                    stack.append(entry.path)
    except OSError:
        if parent == current:
            raise
        skipped = True
print("!scan:", scanned, sep="")
print(json.dumps(skipped))
`;

interface ISearchEntry {
	readonly name: string;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}

export type TurboFileSearchReader = (directory: string) => Promise<readonly ISearchEntry[]>;

export function readLocalSearchDirectory(directory: string): Promise<readonly ISearchEntry[]> {
	return fs.readdir(directory, { withFileTypes: true });
}

/** Stream only matches to the renderer. Keep a stable arrival order while a result is selected. */
export class TurboFileDeviceSearch {
	private readonly words: string[];
	private pending: ITurboFileDeviceSearchHit[] = [];
	private count = 0;
	private scanned: number | undefined;
	private publishedScan = 0;
	private lastFlush = 0;
	private skipped = false;
	private readonly nativeHits = new Set<string>();

	constructor(query: string, private readonly showHidden: boolean, readonly signal: AbortSignal, private readonly publish: (event: ITurboFileDeviceSearchUpdate) => void) {
		this.words = turboFileSearchQuery(query).split(' ').filter(Boolean);
	}

	get stopped(): boolean {
		return this.signal.aborted || !this.words.length || this.count >= resultLimit;
	}

	/** Run the bundled reader, never a command from PATH or the searched device.
	 * On early failure the caller rescans with Node, excluding already published hits.
	 */
	async tryWindows(appRoot: string | undefined, current: string): Promise<boolean> {
		if (this.stopped) {
			return true;
		}
		if (process.platform !== 'win32' || process.arch !== 'x64' || !appRoot || !win32.isAbsolute(appRoot)
			|| !/^[a-z]:[\\/]/i.test(current)) {
			return false;
		}
		const query = this.words.join(' ');
		if (current.includes('\0') || query.includes('\0') || !query.isWellFormed()) {
			return false;
		}
		const root = win32.normalize(current);
		const prefix = root.endsWith('\\') ? root : root + '\\';
		const input = [resultLimit, Number(this.showHidden), query].join('\0');
		if (Buffer.byteLength(input) >= 1024 * 1024) {
			return false;
		}
		const executable = win32.join(appRoot, 'resources', 'turbofile', 'dirList-x64.exe');
		return new Promise<boolean>(resolve => {
			const child = spawn(executable, ['--search', root], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
			let header = false;
			let tail = '';
			let done = false;
			const stop = () => child.kill();
			this.signal.addEventListener('abort', stop, { once: true });
			let failed = false;
			child.on('error', () => { failed = true; });
			child.stdin.on('error', stop);
			child.stdout.on('error', stop);
			child.stdout.setEncoding('utf8');
			child.stdout.on('data', (chunk: string) => {
				const frames = (tail + chunk).split('\0');
				tail = frames.pop()!;
				if (tail.length > 32768) {
					stop();
					return;
				}
				for (const frame of frames) {
					if (!header && frame === 'TFS1') {
						header = true;
					} else if (!header || done) {
						stop();
						return;
					} else if (this.readProgress(frame)) {
						continue;
					} else if (frame === '!done:' + this.nativeHits.size || frame === '!partial:' + this.nativeHits.size) {
						this.skipped = frame.startsWith('!partial:');
						done = true;
					} else if (frame.startsWith(prefix) && win32.normalize(frame) === frame && win32.basename(frame)) {
						this.visit(win32.dirname(frame), win32.basename(frame));
						this.nativeHits.add(frame);
					} else {
						stop();
						return;
					}
				}
			});
			child.once('close', code => {
				this.signal.removeEventListener('abort', stop);
				resolve(this.stopped || (!failed && code === 0 && done && !tail && this.count === this.nativeHits.size));
			});
			child.stdin.end(input);
		}).catch(() => false);
	}

	/** Send a static musl reader and its request in one channel. No persistent remote installation. */
	async tryLinux(appRoot: string | undefined, current: string, execute: (command: string, input: Buffer, output: (chunk: string) => void) => Promise<void>): Promise<boolean> {
		if (this.stopped) {
			return true;
		}
		const query = this.words.join(' ');
		if (!appRoot || !isAbsolute(appRoot) || !posix.isAbsolute(current) || current.includes('\0') || query.includes('\0') || !current.isWellFormed() || !query.isWellFormed()) {
			return false;
		}
		const root = posix.normalize(current);
		const request = Buffer.from([root, resultLimit, Number(this.showHidden), query].join('\0'));
		if (request.length >= 1024 * 1024) {
			return false;
		}
		const binary = await fs.readFile(join(appRoot, 'resources', 'turbofile', 'search-linux-x64.gz')).catch(() => undefined);
		if (!binary || this.stopped) {
			return this.stopped;
		}
		// Only the packaged binary length and digest enter shell syntax. Keep all paths and keywords on stdin.
		const digest = createHash('sha256').update(binary).digest('hex');
		const command = `set -e
[ "$(uname -sm)" = "Linux x86_64" ] || exit 1
umask 077
d=$(mktemp -d /tmp/turbofile-search.XXXXXXXXXX)
trap 'rm -f "$d/reader.gz" "$d/reader"; rmdir "$d"' EXIT
trap 'exit 1' HUP INT TERM
head -c ${binary.length} > "$d/reader.gz"
echo "${digest}  $d/reader.gz" | sha256sum -c - >/dev/null
gzip -dc "$d/reader.gz" > "$d/reader"
chmod 700 "$d/reader"
nice -n 10 "$d/reader"`;
		return this.readPosixResults(root, output => execute(command, Buffer.concat([binary, request]), output));
	}

	/** Fall back to SFTP only before any results have been delivered. */
	async tryPosix(current: string, execute: (input: Buffer, output: (chunk: string) => void) => Promise<void>): Promise<boolean> {
		if (this.stopped) {
			return true;
		}
		if (!posix.isAbsolute(current) || current.includes('\0')) {
			return false;
		}
		const root = posix.normalize(current);
		const input = Buffer.from(JSON.stringify([this.words, this.showHidden, resultLimit, root, [...virtualRoots]]));
		return this.readPosixResults(root, output => execute(input, output));
	}

	private async readPosixResults(root: string, execute: (output: (chunk: string) => void) => Promise<void>): Promise<boolean> {
		const prefix = root.endsWith('/') ? root : root + '/';
		let tail = '';
		let complete = false;
		try {
			await execute(chunk => {
				const lines = (tail + chunk).split('\n');
				tail = lines.pop()!;
				if (tail.length > 65536) {
					tail = '';
				}
				for (const line of lines) {
					if (!line || this.readProgress(line) || this.stopped) {
						continue;
					}
					let value: unknown;
					try {
						value = JSON.parse(line);
					} catch {
						continue; // Login banners are not results.
					}
					if (typeof value === 'boolean') {
						this.skipped = value;
						complete = true;
					} else if (typeof value === 'string' && value.startsWith(prefix) && value.length > prefix.length && !value.includes('\0') && posix.normalize(value) === value) {
						this.visit(posix.dirname(value), posix.basename(value));
					}
				}
			});
		} catch (error) {
			if (this.count && !this.stopped) {
				throw error;
			}
		}
		if (this.count && !complete) {
			this.skipped = true;
		}
		return complete || this.stopped || this.count > 0;
	}

	private readProgress(frame: string): boolean {
		if (!frame.startsWith('!scan:')) {
			return false;
		}
		const scanned = Number(frame.slice(6));
		if (Number.isSafeInteger(scanned) && scanned >= 0) {
			this.scanned = Math.max(this.scanned ?? 0, scanned);
		}
		return true;
	}

	visit(parent: string, name: string): void {
		if (this.stopped || rankTurboFileName(name.toLowerCase(), this.words) >= 4 || (this.nativeHits.size && this.nativeHits.has(win32.join(parent, name)))) {
			return;
		}
		this.pending.push({ parent, name });
		this.count++;
		if (this.count === 1 || this.pending.length >= 100 || Date.now() - this.lastFlush >= 120) {
			this.flush();
		}
	}

	flush(done = false, error?: string): void {
		// Hits can arrive before the reader's first counter. Never infer scanned names from hits.
		const scanned = this.scanned !== undefined && this.scanned >= this.count ? this.scanned : undefined;
		if (!this.signal.aborted && (done || this.pending.length || (scanned !== undefined && scanned > this.publishedScan))) {
			this.publishedScan = scanned ?? this.publishedScan;
			this.publish({ hits: this.pending, scanned, done, limited: this.count >= resultLimit, skipped: this.skipped, error });
			this.lastFlush = Date.now();
			this.pending = [];
		}
	}

	/** Walk only the pane's folder and its descendants without following links. */
	async walk(current: string, windows: boolean, read: TurboFileSearchReader, concurrency: number, checkConnection?: () => void): Promise<void> {
		const path = windows && !current.startsWith('/') ? win32 : posix;
		if (!path.isAbsolute(current) || current.includes('\0')) {
			throw new Error('Invalid search folder');
		}
		const root = path.normalize(current);
		const stack = [root];
		this.scanned = 0;
		const scan = async (directory: string) => {
			let entries: readonly ISearchEntry[];
			try {
				entries = await read(directory);
			} catch (error) {
				checkConnection?.();
				if (directory === root) {
					throw error;
				}
				this.skipped = true;
				return;
			}
			let index = 0;
			for (const entry of entries) {
				if (this.stopped) {
					return;
				}
				if (++index % 2048 === 0) {
					await new Promise<void>(resolve => setImmediate(resolve));
					if (this.stopped) {
						return;
					}
				}
				const name = entry.name;
				if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0') || (windows && /[\\:]/.test(name))) {
					continue;
				}
				if ((!this.showHidden && name.startsWith('.')) || /^(?:\.turbofile-trash(?:-|$)|\$recycle\.bin$|system volume information$)/i.test(name)) {
					continue;
				}
				if ((name === 'turbofile' && /(?:^|\/)\.?Trash(?:-\d+)?$/.test(directory)) || (windows && name === 'RecycleBin' && /[\\/]TurboFile$/i.test(directory))) {
					continue;
				}
				if (!windows && directory === '/' && virtualRoots.has('/' + name)) {
					continue;
				}
				this.scanned = (this.scanned ?? 0) + 1;
				this.visit(directory, name);
				if (!entry.isDirectory() || entry.isSymbolicLink()) {
					continue;
				}
				stack.push(path.join(directory, name));
			}
		};
		while (stack.length && !this.stopped) {
			await Promise.all(stack.splice(-concurrency).map(scan));
		}
	}
}
