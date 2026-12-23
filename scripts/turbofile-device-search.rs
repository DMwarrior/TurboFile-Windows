/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Read-only Windows search, built as part of turbofile-directory.rs.
//! --search takes one absolute folder. The query arrives over stdin.

use std::io::{self, Read, Write};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::thread;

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
	let mut args = std::env::args_os().skip(2);
	let root = PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?);
	if !root.is_absolute() || args.next().is_some() {
		return Err(io::ErrorKind::InvalidInput.into());
	}
	let mut input = String::new();
	io::stdin().take(1024 * 1024).read_to_string(&mut input)?;
	let mut fields = input.split('\0');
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

	let search = Search {
		words,
		hidden,
		limit,
		queue: Mutex::new(Queue { stack: vec![root], busy: 0 }),
		ready: Condvar::new(),
		stopped: AtomicBool::new(false),
		opened: AtomicBool::new(false),
		skipped: AtomicBool::new(false),
		output: Mutex::new((0, io::BufWriter::with_capacity(16 * 1024, io::stdout()))),
	};
	// Leave room for the renderer and transfers. Never use more than four readers.
	let workers = thread::available_parallelism().map_or(1, |n| n.get().saturating_sub(1).clamp(1, 4));
	io::stdout().write_all(b"TFS1\0")?;
	thread::scope(|scope| {
		for _ in 1..workers {
			scope.spawn(|| search.worker());
		}
		search.worker();
	});
	if !search.opened.load(Ordering::Relaxed) {
		return Err(io::ErrorKind::NotFound.into());
	}
	let status = if search.skipped.load(Ordering::Relaxed) {
		"partial"
	} else {
		"done"
	};
	let (hits, mut out) = search.output.into_inner().unwrap();
	write!(out, "!{status}:{hits}\0")?;
	out.flush()
}

struct Queue {
	stack: Vec<PathBuf>,
	busy: usize,
}

struct Search<'a> {
	words: Vec<&'a str>,
	hidden: bool,
	limit: usize,
	queue: Mutex<Queue>,
	ready: Condvar,
	stopped: AtomicBool,
	opened: AtomicBool,
	skipped: AtomicBool,
	output: Mutex<(usize, io::BufWriter<io::Stdout>)>,
}

impl Search<'_> {
	fn worker(&self) {
		let mut children = Vec::new();
		let mut queue = self.queue.lock().unwrap();
		loop {
			if self.stopped.load(Ordering::Relaxed) {
				return;
			}
			let Some(parent) = queue.stack.pop() else {
				if queue.busy == 0 {
					return;
				}
				queue = self.ready.wait(queue).unwrap();
				continue;
			};
			queue.busy += 1;
			drop(queue);
			// Do not serialize disk reads or individual filename comparisons.
			if self.scan(&parent, &mut children).is_err() {
				self.skipped.store(true, Ordering::Relaxed);
			}
			queue = self.queue.lock().unwrap();
			queue.busy -= 1;
			queue.stack.append(&mut children);
			if queue.busy == 0 || !queue.stack.is_empty() || self.stopped.load(Ordering::Relaxed) {
				self.ready.notify_all();
			}
		}
	}

	fn scan(&self, parent: &Path, children: &mut Vec<PathBuf>) -> io::Result<()> {
		let entries = std::fs::read_dir(parent)?;
		let mut matched = 0usize;
		self.opened.store(true, Ordering::Relaxed);
		for entry in entries {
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
			if matches_name(&name, &self.words) {
				let path = parent.join(&name);
				let mut output = self.output.lock().unwrap();
				let (hits, out) = &mut *output;
				if *hits >= self.limit {
					break;
				}
				out.write_all(path.to_str().ok_or(io::ErrorKind::InvalidData)?.as_bytes())?;
				out.write_all(&[0])?;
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
			let Ok(meta) = entry.metadata() else {
				self.skipped.store(true, Ordering::Relaxed);
				continue;
			};
			if meta.is_dir() && meta.file_attributes() & super::REPARSE_POINT == 0 {
				children.push(parent.join(name));
			}
		}
		if matched > 1 && matched % 32 != 0 {
			self.output.lock().unwrap().1.flush()?;
		}
		Ok(())
	}
}
