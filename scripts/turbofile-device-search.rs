/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Windows: part of turbofile-directory.rs. Linux: standalone SSH reader.
//! rustc --edition 2024 --target x86_64-unknown-linux-musl -C linker=rust-lld -C opt-level=3 -C lto -C panic=abort -C strip=symbols -C codegen-units=1 scripts/turbofile-device-search.rs -o .build/search-linux
//! node -e "const fs=require('fs');fs.writeFileSync('resources/turbofile/search-linux-x64.gz',require('zlib').gzipSync(fs.readFileSync('.build/search-linux'),{level:9}))"

use std::collections::VecDeque;
use std::io::{self, Read, Write};
#[cfg(windows)]
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::Instant;

fn matches_name(name: &str, words: &[&str]) -> bool {
	// A substring is also an ordered subsequence. Ranking is only needed in the pane.
	// Queries are normalized once by the caller. Scan ASCII dataset names in
	// place so a first traversal does not allocate a lowercase copy per file.
	if name.is_ascii() {
		return words.iter().all(|word| {
			let mut bytes = name.bytes();
			word.len() <= name.len()
				&& word.bytes().all(|needle| bytes.any(|b| b.to_ascii_lowercase() == needle))
		});
	}
	let lower = name.to_lowercase();
	words.iter().all(|word| {
		let mut chars = lower.chars();
		word.chars().all(|needle| chars.any(|c| c == needle))
	})
}

#[cfg(target_os = "linux")]
fn main() -> io::Result<()> {
	run()
}

#[cfg(target_os = "linux")]
fn reserved(parent: &Path, name: &str) -> bool {
	name.starts_with(".turbofile-trash-")
		|| (matches!(name, "proc" | "sys" | "dev" | "run") && parent == Path::new("/"))
		|| (name == "turbofile" && parent.file_name().and_then(|n| n.to_str())
			.is_some_and(|n| matches!(n.split('-').next(), Some("Trash" | ".Trash"))))
}

// Use ASCII JSON lines like the Python reader, even across split UTF-8 SSH packets.
#[cfg(target_os = "linux")]
fn write_path(out: &mut impl Write, path: &str) -> io::Result<()> {
	out.write_all(b"\"")?;
	for unit in path.encode_utf16() {
		match unit {
			32..=126 if unit != 34 && unit != 92 => out.write_all(&[unit as u8])?,
			_ => write!(out, "\\u{unit:04x}")?,
		}
	}
	out.write_all(b"\"\n")
}

#[cfg(windows)]
fn reserved(parent: &Path, name: &str) -> bool {
	const TRASH_PREFIX: &str = ".turbofile-trash-";
	name.eq_ignore_ascii_case("$Recycle.Bin")
		|| name.eq_ignore_ascii_case("System Volume Information")
		|| name.eq_ignore_ascii_case(".turbofile-trash")
		|| name
			.get(..TRASH_PREFIX.len())
			.is_some_and(|prefix| prefix.eq_ignore_ascii_case(TRASH_PREFIX))
		|| (name == "RecycleBin" && parent.file_name().is_some_and(|n| n.eq_ignore_ascii_case("TurboFile")))
}

pub fn run() -> io::Result<()> {
	let mut input = String::new();
	io::stdin().take(1024 * 1024).read_to_string(&mut input)?;
	let mut fields = input.split('\0');
	#[cfg(windows)]
	let root = {
		let mut args = std::env::args_os().skip(2);
		let path = PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?);
		if args.next().is_some() {
			return Err(io::ErrorKind::InvalidInput.into());
		}
		path
	};
	#[cfg(target_os = "linux")]
	let root = PathBuf::from(fields.next().ok_or(io::ErrorKind::InvalidInput)?);
	if !root.is_absolute() {
		return Err(io::ErrorKind::InvalidInput.into());
	}
	let limit = fields
		.next()
		.and_then(|s| s.parse::<usize>().ok())
		.filter(|n| *n > 0)
		.ok_or(io::ErrorKind::InvalidInput)?;
	let hidden = fields.next() == Some("1");
	let words: Vec<&str> = fields
		.next()
		.ok_or(io::ErrorKind::InvalidInput)?
		.split(' ')
		.filter(|w| !w.is_empty())
		.collect();
	if words.is_empty() || fields.next().is_some() {
		return Err(io::ErrorKind::InvalidInput.into());
	}

	// Leave room for the renderer and transfers. Never use more than four readers.
	let workers = thread::available_parallelism().map_or(1, |n| n.get().saturating_sub(1).clamp(1, 4));
	// Keep the Windows reader's existing single-stack order.
	let lanes = if cfg!(windows) { 1 } else { workers };
	let search = Search {
		words,
		hidden,
		limit,
		scanned: AtomicUsize::new(0),
		queue: Mutex::new(Queue::new(root, lanes)),
		ready: Condvar::new(),
		stopped: AtomicBool::new(false),
		opened: AtomicBool::new(false),
		skipped: AtomicBool::new(false),
		output: Mutex::new((0, io::BufWriter::with_capacity(16 * 1024, io::stdout()))),
	};
	#[cfg(windows)]
	io::stdout().write_all(b"TFS1\0")?;
	thread::scope(|scope| {
		for id in 1..workers {
			let search = &search;
			scope.spawn(move || search.worker(id % lanes));
		}
		search.worker(0);
	});
	if !search.opened.load(Ordering::Relaxed) {
		return Err(io::ErrorKind::NotFound.into());
	}
	let skipped = search.skipped.load(Ordering::Relaxed);
	let (_hits, mut out) = search.output.into_inner().unwrap();
	write_progress(&mut out, search.scanned.into_inner())?;
	#[cfg(windows)]
	write!(out, "!{}:{_hits}\0", if skipped { "partial" } else { "done" })?;
	#[cfg(target_os = "linux")]
	writeln!(out, "{skipped}")?;
	out.flush()
}

// Keep per-entry accounting local. Only merge counters when sending a heartbeat
// or finishing a worker, including searches that find no matches at all.
struct ScanProgress {
	pending: usize,
	last: Instant,
}

fn write_progress(out: &mut impl Write, count: usize) -> io::Result<()> {
	write!(out, "!scan:{count}{}", if cfg!(windows) { '\0' } else { '\n' })
}

struct Queue {
	stacks: Vec<VecDeque<PathBuf>>,
	busy: usize,
}

impl Queue {
	fn new(root: PathBuf, lanes: usize) -> Self {
		let mut stacks = vec![VecDeque::new(); lanes];
		stacks[0].push_back(root);
		Self { stacks, busy: 0 }
	}

	// Continue the current subtree depth first. An idle reader takes only the
	// oldest pending sibling, so a large unrelated tree cannot bury nearby hits.
	fn next(&mut self, lane: usize) -> Option<PathBuf> {
		self.stacks[lane].pop_back().or_else(|| {
			self.stacks.iter_mut().max_by_key(|stack| stack.len())?.pop_front()
		})
	}
}

struct Search<'a> {
	words: Vec<&'a str>,
	hidden: bool,
	limit: usize,
	scanned: AtomicUsize,
	queue: Mutex<Queue>,
	ready: Condvar,
	stopped: AtomicBool,
	opened: AtomicBool,
	skipped: AtomicBool,
	output: Mutex<(usize, io::BufWriter<io::Stdout>)>,
}

impl Search<'_> {
	fn worker(&self, lane: usize) {
		let mut children = Vec::new();
		let mut progress = ScanProgress { pending: 0, last: Instant::now() };
		let mut queue = self.queue.lock().unwrap();
		loop {
			if self.stopped.load(Ordering::Relaxed) {
				break;
			}
			let Some(parent) = queue.next(lane) else {
				if queue.busy == 0 {
					break;
				}
				queue = self.ready.wait(queue).unwrap();
				continue;
			};
			queue.busy += 1;
			drop(queue);
			// Do not serialize disk reads or individual filename comparisons.
			if let Err(error) = self.scan(&parent, &mut children, &mut progress) {
				if error.kind() == io::ErrorKind::BrokenPipe {
					self.stopped.store(true, Ordering::Relaxed);
				}
				self.skipped.store(true, Ordering::Relaxed);
			}
			queue = self.queue.lock().unwrap();
			queue.busy -= 1;
			let found_children = !children.is_empty();
			queue.stacks[lane].extend(children.drain(..));
			if queue.busy == 0 || found_children || self.stopped.load(Ordering::Relaxed) {
				self.ready.notify_all();
			}
		}
		self.scanned.fetch_add(progress.pending, Ordering::Relaxed);
	}

	fn scan(&self, parent: &Path, children: &mut Vec<PathBuf>, progress: &mut ScanProgress) -> io::Result<()> {
		let entries = std::fs::read_dir(parent)?;
		let mut matched = 0usize;
		self.opened.store(true, Ordering::Relaxed);
		for (index, entry) in entries.enumerate() {
			if index % 2048 == 0 && progress.last.elapsed().as_millis() >= 300 {
				let mut output = self.output.lock().unwrap();
				let delta = std::mem::take(&mut progress.pending);
				let total = self.scanned.fetch_add(delta, Ordering::Relaxed) + delta;
				write_progress(&mut output.1, total)?;
				output.1.flush()?;
				progress.last = Instant::now();
			}
			if self.stopped.load(Ordering::Relaxed) {
				break;
			}
			let Ok(entry) = entry else {
				self.skipped.store(true, Ordering::Relaxed);
				continue;
			};
			let Ok(name) = entry.file_name().into_string() else {
				self.skipped.store(true, Ordering::Relaxed);
				continue;
			};
			if (!self.hidden && name.starts_with('.')) || reserved(parent, &name) {
				continue;
			}
			progress.pending += 1;
			if matches_name(&name, &self.words) {
				let path = parent.join(&name);
				let mut output = self.output.lock().unwrap();
				let (hits, out) = &mut *output;
				if *hits >= self.limit {
					break;
				}
				let path = path.to_str().ok_or(io::ErrorKind::InvalidData)?;
				#[cfg(windows)]
				{
					out.write_all(path.as_bytes())?;
					out.write_all(&[0])?;
				}
				#[cfg(target_os = "linux")]
				write_path(out, path)?;
				*hits += 1;
				matched += 1;
				// Flush the first hit in each folder immediately. Coalesce dense results into bounded pipe writes.
				if matched == 1 || matched % 32 == 0 {
					out.flush()?;
				}
				if *hits == self.limit {
					self.stopped.store(true, Ordering::Relaxed);
					break;
				}
			}
			// On Windows this uses the directory record, not a per-file stat.
			#[cfg(windows)]
			let directory = entry.metadata().map(|meta| meta.is_dir() && meta.file_attributes() & super::REPARSE_POINT == 0);
			#[cfg(target_os = "linux")]
			let directory = entry.file_type().map(|kind| kind.is_dir());
			let Ok(directory) = directory else {
				self.skipped.store(true, Ordering::Relaxed);
				continue;
			};
			if directory {
				children.push(parent.join(name));
			}
		}
		if matched > 1 && matched % 32 != 0 {
			self.output.lock().unwrap().1.flush()?;
		}
		Ok(())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn unrelated_subtrees_do_not_delay_the_active_branch() {
		let mut queue = Queue::new("root".into(), 3);
		assert_eq!(queue.next(0), Some("root".into()));
		queue.stacks[0].extend(["unrelated", "runs", "data"].map(PathBuf::from));
		assert_eq!(queue.next(0), Some("data".into()));
		assert_eq!(queue.next(1), Some("unrelated".into()));
		// A different worker finishes a large directory while the first scans data.
		queue.stacks[1].extend((0..1000).map(|i| PathBuf::from(i.to_string())));
		assert_eq!(queue.next(0), Some("runs".into()));
		assert_eq!(queue.next(2), Some("0".into()));
		assert_eq!(queue.next(1), Some("999".into()));
		for i in 1..999 {
			assert_eq!(queue.next(0), Some(PathBuf::from(i.to_string())));
		}
		assert!(queue.next(1).is_none());
	}
}
