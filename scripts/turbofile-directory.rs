/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Read-only Windows directory enumerator. Rebuild from the repository root:
//! rustc --edition 2024 --target x86_64-pc-windows-msvc -C opt-level=3 -C lto -C panic=abort -C strip=symbols -C target-feature=+crt-static -C link-arg=/DEBUG:NONE -C link-arg=/Brepro scripts/turbofile-directory.rs -o resources/turbofile/dirList-x64.exe
//! The default mode reads one directory. --search walks the supplied folder and its subfolders.
//! Neither mode opens file contents or requires third-party dependencies.

#[path = "turbofile-device-search.rs"]
mod device_search;

use std::io::{self, Write};
use std::os::windows::fs::MetadataExt;
use std::process::ExitCode;

const HIDDEN: u32 = 0x2;
const SYSTEM: u32 = 0x4;
const REPARSE_POINT: u32 = 0x400;
const UNIX_EPOCH_TICKS: i128 = 116_444_736_000_000_000;

fn timestamp_ms(ticks: u64) -> f64 {
	// Match fs.Stats.mtimeMs without rounding the 100 ns FILETIME before subtracting the epoch.
	let delta = i128::from(ticks) - UNIX_EPOCH_TICKS;
	(delta / 10_000) as f64 + (delta % 10_000) as f64 / 10_000.0
}

fn list() -> io::Result<()> {
	let path = std::env::args_os()
		.nth(1)
		.ok_or(io::ErrorKind::InvalidInput)?;
	let mut out = io::BufWriter::with_capacity(64 * 1024, io::stdout().lock());
	out.write_all(b"TFD1")?;
	let mut count = 0u32;
	for entry in std::fs::read_dir(path)? {
		let entry = entry?;
		// On Windows DirEntry::metadata reads the already returned directory record.
		let meta = entry.metadata()?;
		let flags = meta.file_attributes();
		if flags & (HIDDEN | SYSTEM) != 0 {
			continue;
		}
		// Leave junctions, cloud placeholders and symbolic links to the original lstat path.
		if flags & REPARSE_POINT != 0 || !(meta.is_dir() || meta.is_file()) {
			return Err(io::ErrorKind::Unsupported.into());
		}
		let name = entry
			.file_name()
			.into_string()
			.map_err(|_| io::ErrorKind::InvalidData)?;
		let len = u16::try_from(name.len()).map_err(|_| io::ErrorKind::InvalidData)?;
		out.write_all(&len.to_le_bytes())?;
		out.write_all(&[u8::from(meta.is_dir())])?;
		out.write_all(&(meta.file_size() as f64).to_le_bytes())?;
		out.write_all(&timestamp_ms(meta.last_write_time()).to_le_bytes())?;
		out.write_all(name.as_bytes())?;
		count += 1;
	}
	out.write_all(&count.to_le_bytes())?;
	out.flush()
}

fn main() -> ExitCode {
	let result = if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--search")) {
		device_search::run()
	} else {
		list()
	};
	if result.is_ok() {
		ExitCode::SUCCESS
	} else {
		ExitCode::FAILURE
	}
}
