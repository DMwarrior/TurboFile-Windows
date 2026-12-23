/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Rebuild from the repository root (rustup target add wasm32-unknown-unknown):
//! rustc --target wasm32-unknown-unknown --crate-type cdylib --edition 2024 -C opt-level=3 -C panic=abort -C strip=symbols -C link-arg=--export=__heap_base scripts/turbofile-pane-search.rs -o resources/turbofile/paneSearch.wasm
//! One instance per picker. No imports, file access, allocator or UTF-8 conversion.
#![no_std]

use core::slice;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MISS: u8 = 255;

// Compact rejection filter. Collisions only cost an extra string comparison.
fn mask(text: &[u16]) -> u32 {
    text.iter().fold(0, |bits, &c| bits | 1u32.wrapping_shl(c as u32))
}

fn rank_word(name: &[u16], word: &[u16]) -> u8 {
    if word.len() > name.len() { return MISS; }
    let Some(start) = name.iter().position(|&c| c == word[0]) else { return MISS };
    if name[start..].starts_with(word) {
        return if start > 0 { 2 } else { u8::from(word.len() != name.len()) };
    }
    // An earlier scattered match must not hide a later contiguous match.
    let tail = &name[start + 1..];
    let mut chars = tail.iter();
    if !word[1..].iter().all(|needle| chars.any(|c| c == needle)) {
        return MISS;
    }
    if tail.windows(word.len()).any(|part| part[0] == word[0] && part == word) { 2 } else { 3 }
}

// SAFETY: the private host builds aligned, disjoint arrays above __heap_base.
// Offsets are UTF-16 code-unit positions, with a sentinel following the last row.
// A zero-length query initializes the masks once. Subsequent calls write one
// score per row. No pointer survives a call or a memory.grow.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn search(
    offsets: *const u32, count: usize, text: *const u16, masks: *mut u32,
    ranks: *mut u8, query: *const u16, len: usize,
) {
    let offsets = unsafe { slice::from_raw_parts(offsets, count + 1) };
    let text = unsafe { slice::from_raw_parts(text, offsets[count] as usize) };
    let masks = unsafe { slice::from_raw_parts_mut(masks, count) };
    let ranks = unsafe { slice::from_raw_parts_mut(ranks, count) };
    let query = unsafe { slice::from_raw_parts(query, len) };
    if len == 0 {
        for i in 0..count {
            masks[i] = mask(&text[offsets[i] as usize..offsets[i+1] as usize]);
        }
        return;
    }
    // The picker passes at most 1024 UTF-16 units. Split once per keystroke,
    // keeping borrowed slices in a bounded stack buffer.
    let mut words: [&[u16]; 512] = [&[]; 512];
    let mut n = 0;
    for word in query.split(|&c| c == 32).filter(|w| !w.is_empty()) {
        words[n] = word;
        n += 1;
    }
    let target = mask(query) & !1;
    for i in 0..count {
        if masks[i] & target != target {
            ranks[i] = MISS;
            continue;
        }
        let name = &text[offsets[i] as usize..offsets[i+1] as usize];
        let mut best = 0;
        for word in &words[..n] {
            best = best.max(rank_word(name, word));
            if best == MISS { break; }
        }
        ranks[i] = best;
    }
}
