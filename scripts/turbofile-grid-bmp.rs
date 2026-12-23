/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Thumbnail-only reader for uncompressed 24/32-bit BMP. Unsupported files stay on
//! the existing decoder. No image libraries, shell commands or intermediate files.

//! rustc --target wasm32-unknown-unknown --crate-type cdylib --edition 2024 -C opt-level=3 -C panic=abort -C strip=symbols -C link-arg=--export=__heap_base scripts/turbofile-grid-bmp.rs -o resources/turbofile/gridBmp.wasm
#![no_std]

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
	core::arch::wasm32::unreachable()
}

const MAX_OUTPUT: usize = 1024 * 1024;
const MAX_WIDTH: usize = 640;

// SAFETY: the trusted host reserves disjoint input and output buffers above
// __heap_base for one synchronous call. No address survives a memory grow.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn thumbnail(input: *const u8, length: usize, target: usize, output: *mut u8) -> usize {
	let source = unsafe { core::slice::from_raw_parts(input, length) };
	let dest = unsafe { core::slice::from_raw_parts_mut(output, MAX_OUTPUT) };
	scale(source, target, dest).unwrap_or(0)
}

fn scale(source: &[u8], target: usize, dest: &mut [u8]) -> Option<usize> {
	if !(64..=MAX_WIDTH).contains(&target) || source.len() > 8 * 1024 * 1024 {
		return None;
	}
	if source.len() < 54 || &source[..2] != b"BM" {
		return None;
	}
	let field = |i: usize| u32::from_le_bytes(source[i..i + 4].try_into().unwrap());
	let start = field(10) as usize;
	let width = field(18) as usize;
	let raw_height = field(22) as i32;
	let height = raw_height.unsigned_abs() as usize;
	let bpp = match field(26) {
		0x00180001 => 3,
		0x00200001 => 4,
		_ => return None,
	};
	if width > source.len() / 3
		|| field(14) as usize > source.len()
		|| field(14) < 40
		|| start < 14 + field(14) as usize
		|| field(30) != 0
		|| width <= target
		|| height == 0
	{
		return None;
	}
	let stride = (width * bpp + 3) & !3;
	if start.checked_add(stride.checked_mul(height)?)? > source.len() {
		return None;
	}
	// Match getResizedImageSize and encodeBmpPixelsToPng, including the second
	// rounding step for very wide strips. Output BGR24 avoids a PNG encode.
	let ratio = target as f64 / width as f64;
	let h = ((height as f64 * ratio + 0.5) as usize).max(1) as f64;
	let scale = ratio.min(h / height as f64);
	let w = ((width as f64 * scale + 0.5) as usize).max(1);
	let h = ((height as f64 * scale + 0.5) as usize).max(1);
	let row = (w * 3 + 3) & !3;
	let len = 54usize.checked_add(row.checked_mul(h)?)?;
	if len > MAX_OUTPUT || (w <= 100 && h <= 100) {
		return None;
	}
	let bmp = &mut dest[..len];
	bmp.fill(0);
	bmp[..2].copy_from_slice(b"BM");
	for (i, value) in [
		(2, len),
		(10, 54),
		(14, 40),
		(18, w),
		(22, h),
		(26, 0x00180001),
		(34, len - 54),
	] {
		bmp[i..i + 4].copy_from_slice(&(value as u32).to_le_bytes());
	}
	// Every scanline uses the same pixel centres. Compute the byte offsets
	// once per image instead of dividing once per output pixel.
	let mut columns = [0usize; MAX_WIDTH];
	let columns = columns.get_mut(..w)?;
	for (x, offset) in columns.iter_mut().enumerate() {
		*offset = ((2 * x + 1) * width / (2 * w)) * bpp;
	}
	for y in 0..h {
		let sy = (2 * y + 1) * height / (2 * h);
		let from = start + (if raw_height < 0 { sy } else { height - sy - 1 }) * stride;
		let to = 54 + (h - y - 1) * row;
		let pixels = bmp[to..to + 3 * w].chunks_exact_mut(3);
		for (pixel, &column) in pixels.zip(columns.iter()) {
			let offset = from + column;
			pixel.copy_from_slice(&source[offset..offset + 3]);
		}
	}
	Some(len)
}
