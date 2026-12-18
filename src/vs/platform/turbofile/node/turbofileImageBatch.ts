/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// One short-lived, isolated interpreter replaces two or more subprocesses per file. The caller
// supplies the limit and paths as separate arguments. Do not emit anything before ALL files have
// passed validation: non-zero exit selects the legacy shell path, including its resize logic.
export const turboFileReadSmallImages = String.raw`import os, stat, sys
limit = int(sys.argv[1])
remaining = 4 * 1024 * 1024
frames = []
for path in sys.argv[2:]:
    name = os.fsencode(path)
    if b'\n' in name or not os.path.isfile(path):
        sys.exit(1)
    with open(path, 'rb') as f:
        info = os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > min(remaining, limit):
            sys.exit(1)
        data = f.read(info.st_size)
        if len(data) != info.st_size:
            sys.exit(1)
    remaining -= len(data)
    frames.extend((name, b'\n%d\n0\n0\n' % len(data), data))
sys.stdout.buffer.writelines(frames)`;
