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

fn rank(name: &[u16], query: &[u16]) -> u8 {
    let mut best = 0;
    for word in query.split(|&c| c == 32) {
        if word.is_empty() { continue; }
        if word.len() > name.len() { return MISS; }
        let mut matched = 0;
        let mut score = MISS;
        for (i, &c) in name.iter().enumerate() {
            if c == word[0] && name[i..].starts_with(word) {
                score = if i > 0 { 2 } else if word.len() == name.len() { 0 } else { 1 };
                break;
            }
            if matched < word.len() && c == word[matched] {
                matched += 1;
                if matched == word.len() { score = 3; }
            }
        }
        if score == MISS { return MISS; }
        best = best.max(score);
    }
    best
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
    let target = mask(query) & !1;
    for i in 0..count {
        if len != 0 && masks[i] & target != target {
            ranks[i] = MISS;
            continue;
        }
        let name = &text[offsets[i] as usize..offsets[i+1] as usize];
        if len == 0 {
            masks[i] = mask(name);
        } else {
            ranks[i] = rank(name, query);
        }
    }
}
