/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Read-only Windows directory enumerator. Rebuild from the repository root:
//! rustc --edition 2024 --target x86_64-pc-windows-msvc -C opt-level=3 -C lto -C panic=abort -C strip=symbols -C target-feature=+crt-static -C link-arg=/DEBUG:NONE -C link-arg=/Brepro scripts/turbofile-directory.rs -o resources/turbofile/dirList-x64.exe
//! The default mode reads one directory. --search walks the supplied folder and its subfolders.
//! --transfer streams a directory plan for uploads. --size returns only the total for progress probes.
//! --tar-budget checks whether a directory can use one existing SSH channel.
//! No mode opens file contents or requires third-party dependencies.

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

enum TransferScan {
	Entries,
	Size,
	ProgressSize,
	TarBudget(u64),
}

// This helper has a dedicated process. Lower CPU and I/O priority for optional
// size walks only; never change the priority of listing, search or transfer planning.
fn background_size_walk() {
	#[link(name = "kernel32")]
	unsafe extern "system" {
		fn GetCurrentProcess() -> *mut std::ffi::c_void;
		fn SetPriorityClass(process: *mut std::ffi::c_void, priority: u32) -> i32;
	}
	const PROCESS_MODE_BACKGROUND_BEGIN: u32 = 0x00100000;
	// SAFETY: Windows accepts the current-process pseudo-handle without ownership transfer.
	// A denied priority change is harmless. The scan still returns its normal result.
	unsafe { SetPriorityClass(GetCurrentProcess(), PROCESS_MODE_BACKGROUND_BEGIN); }
}

// Emit one record at a time, including hidden files and empty directories. Holding
// only the current chain of iterators bounds memory independently of tree width.
fn transfer(mode: TransferScan) -> io::Result<()> {
	if matches!(mode, TransferScan::Size | TransferScan::ProgressSize) {
		background_size_walk();
	}
	let root = std::path::PathBuf::from(std::env::args_os().nth(2).ok_or(io::ErrorKind::InvalidInput)?);
	if !root.is_absolute() {
		return Err(io::ErrorKind::InvalidInput.into());
	}
	let mut out = io::BufWriter::with_capacity(64 * 1024, io::stdout().lock());
	if matches!(mode, TransferScan::Entries) {
		out.write_all(b"TFT1\0")?;
	}
	let mut bytes = 0u64;
	// The root and each entry use one header. Tar rounds each file to 512 bytes.
	let mut tar_bytes = 512u64;
	let mut directories = 1;
	let mut stack = vec![std::fs::read_dir(&root)?.peekable()];
	let mut count = 0u64;
	while let Some(dir) = stack.last_mut() {
		let Some(entry) = dir.next() else {
			stack.pop();
			continue;
		};
		let entry = entry?;
		let meta = entry.metadata()?;
		if meta.file_attributes() & REPARSE_POINT != 0 || !(meta.is_dir() || meta.is_file()) {
			return Err(io::ErrorKind::Unsupported.into());
		}
		if !matches!(mode, TransferScan::Entries) {
			if matches!(mode, TransferScan::ProgressSize) {
				let size = if meta.is_file() { meta.file_size() } else { 0 };
				// Windows bsdtar writes a PAX path record for non-ASCII names.
				let path = entry.path();
				let name = path.strip_prefix(&root).map_err(|_| io::ErrorKind::InvalidData)?.as_os_str().as_encoded_bytes();
				let pax = if name.is_ascii() { 0 } else { 512 + (name.len() as u64 + 16).next_multiple_of(512) };
				tar_bytes = tar_bytes.checked_add(512 + pax).and_then(|n| n.checked_add(size.checked_next_multiple_of(512)?))
					.ok_or(io::ErrorKind::InvalidData)?;
			}
			if let TransferScan::TarBudget(_) = mode {
				count += 1;
				directories += usize::from(meta.is_dir());
				if count > 512 || directories > 64 {
					return out.write_all(b"large");
				}
			}
			if meta.is_dir() {
				stack.push(std::fs::read_dir(entry.path())?.peekable());
			} else {
				bytes = bytes.checked_add(meta.file_size()).ok_or(io::ErrorKind::InvalidData)?;
				if matches!(mode, TransferScan::TarBudget(limit) if bytes >= limit) {
					return out.write_all(b"large");
				}
			}
			continue;
		}
		let path = entry.path();
		let relative = path.strip_prefix(&root).map_err(|_| io::ErrorKind::InvalidData)?
			.to_str().ok_or(io::ErrorKind::InvalidData)?;
		if meta.is_dir() {
			let mut children = std::fs::read_dir(&path)?.peekable();
			let kind = if children.peek().is_some() { stack.push(children); 'D' } else { 'E' };
			write!(out, "{kind}{relative}\0")?;
		} else {
			write!(out, "F{}\t{relative}\0", meta.file_size())?;
		}
		count += 1;
	}
	match mode {
		TransferScan::TarBudget(_) => out.write_all(b"small")?,
		TransferScan::ProgressSize => {
			out.write_all(b"TFPS")?;
			out.write_all(&bytes.to_le_bytes())?;
			out.write_all(&tar_bytes.to_le_bytes())?;
		}
		TransferScan::Size => {
			out.write_all(b"TFSZ")?;
			out.write_all(&bytes.to_le_bytes())?;
		}
		TransferScan::Entries => write!(out, "!{count}\0")?,
	}
	out.flush()
}

fn main() -> ExitCode {
	let result = if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--search")) {
		device_search::run()
	} else if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--transfer")) {
		transfer(TransferScan::Entries)
	} else if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--size")) {
		transfer(TransferScan::Size)
	} else if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--progress-size")) {
		transfer(TransferScan::ProgressSize)
	} else if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--tar-budget")) {
		let Some(limit) = std::env::args_os().nth(3).and_then(|n| n.to_str()?.parse().ok()) else {
			return ExitCode::FAILURE;
		};
		transfer(TransferScan::TarBudget(limit))
	} else {
		list()
	};
	if result.is_ok() {
		ExitCode::SUCCESS
	} else {
		ExitCode::FAILURE
	}
}
