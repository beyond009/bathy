//! chart-compute: indicator computation for the Bathy chart engine.
//!
//! # ABI v2 (the contract third-party indicator modules implement too)
//!
//! A module is a WebAssembly instance exporting `memory` and:
//!
//! | export | signature | meaning |
//! |---|---|---|
//! | `cc_abi_version` | `() -> u32` | `2` (`1` for modules without named inputs) |
//! | `cc_alloc` | `(bytes: usize) -> *mut u8` | 8-byte aligned buffer owned by the caller |
//! | `cc_free` | `(ptr: *mut u8, bytes: usize)` | release a `cc_alloc` buffer |
//! | `cc_meta_ptr` / `cc_meta_len` | `() -> *const u8` / `() -> usize` | UTF-8 JSON describing the module |
//! | `cc_compute` | see [`cc_compute`] | run one indicator over columnar input |
//!
//! Input is one f64 column per entry of the indicator's `inputs` in `meta`, each
//! `len` long, concatenated in that order. Without `inputs` (and always in ABI 1)
//! the columns are the classic six: time (µs), open, high, low, close, volume.
//! Names such as `buy_volume` or `open_interest` are conventions the host
//! documents (bathy-compute's `STANDARD_INPUTS`); the host runs an indicator only
//! when it has every column it asks for. Output is `n_outputs` columns of the
//! same length in `meta` order; NaN means "no value at this bar".
//! Modules are pure: no imports, no state between calls.

pub mod catalog;
pub mod ta;

use std::alloc::{Layout, alloc, dealloc};

pub const ABI_VERSION: u32 = 2;
/// Columns the built-in indicators read: the classic six (they declare no `inputs`).
pub const INPUT_COLUMNS: usize = 6;

/// Status codes returned by `cc_compute` (≥ 0 is the number of outputs written).
pub const ERR_UNKNOWN_ID: i32 = -1;
pub const ERR_OUTPUT_COUNT: i32 = -2;
pub const ERR_ARGUMENT: i32 = -3;

#[unsafe(no_mangle)]
pub extern "C" fn cc_abi_version() -> u32 {
    ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn cc_alloc(bytes: usize) -> *mut u8 {
    match Layout::from_size_align(bytes.max(8), 8) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// # Safety
/// `ptr` must come from `cc_alloc(bytes)` and not have been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cc_free(ptr: *mut u8, bytes: usize) {
    if ptr.is_null() {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(bytes.max(8), 8) {
        // SAFETY: guaranteed by the caller contract above.
        unsafe { dealloc(ptr, layout) }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn cc_meta_ptr() -> *const u8 {
    catalog::META.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn cc_meta_len() -> usize {
    catalog::META.len()
}

/// Run indicator `id` (UTF-8 at `id_ptr`, `id_len` bytes) with `n_params` f64
/// parameters over `len` bars of input (6 × `len` f64 at `input`), writing
/// `n_outputs` × `len` f64 to `output`. Returns the number of outputs written,
/// or a negative `ERR_*` code.
///
/// # Safety
/// All pointers must reference buffers of the stated sizes inside this module's memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cc_compute(
    id_ptr: *const u8,
    id_len: usize,
    params: *const f64,
    n_params: usize,
    input: *const f64,
    len: usize,
    output: *mut f64,
    n_outputs: usize,
) -> i32 {
    if id_ptr.is_null()
        || (n_params > 0 && params.is_null())
        || (len > 0 && (input.is_null() || output.is_null()))
    {
        return ERR_ARGUMENT;
    }
    // SAFETY: sizes and validity guaranteed by the caller contract above.
    let (id, params, input) = unsafe {
        (
            std::slice::from_raw_parts(id_ptr, id_len),
            if n_params == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(params, n_params)
            },
            if len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(input, INPUT_COLUMNS * len)
            },
        )
    };
    let Ok(id) = std::str::from_utf8(id) else {
        return ERR_ARGUMENT;
    };
    match run(id, params, input, len) {
        Ok(outputs) if outputs.len() == n_outputs => {
            // SAFETY: output holds n_outputs × len f64 per the contract.
            let out = unsafe { std::slice::from_raw_parts_mut(output, n_outputs * len) };
            for (k, series) in outputs.iter().enumerate() {
                out[k * len..(k + 1) * len].copy_from_slice(series);
            }
            n_outputs as i32
        }
        Ok(_) => ERR_OUTPUT_COUNT,
        Err(code) => code,
    }
}

/// Safe core of `cc_compute`, shared with native callers and tests.
pub fn run(id: &str, params: &[f64], input: &[f64], len: usize) -> Result<Vec<ta::Series>, i32> {
    if input.len() != INPUT_COLUMNS * len {
        return Err(ERR_ARGUMENT);
    }
    let col = |k: usize| &input[k * len..(k + 1) * len];
    let columns = catalog::Columns {
        time: col(0),
        open: col(1),
        high: col(2),
        low: col(3),
        close: col(4),
        volume: col(5),
    };
    catalog::compute(id, params, &columns).ok_or(ERR_UNKNOWN_ID)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abi_round_trip() {
        let len = 30;
        let mut input = vec![0.0; INPUT_COLUMNS * len];
        for i in 0..len {
            for k in 1..5 {
                input[k * len + i] = 100.0 + i as f64;
            }
            input[5 * len + i] = 1.0;
        }
        let id = "sma";
        let params = [0.0, 5.0];
        let mut output = vec![0.0; len];
        let written = unsafe {
            cc_compute(
                id.as_ptr(),
                id.len(),
                params.as_ptr(),
                2,
                input.as_ptr(),
                len,
                output.as_mut_ptr(),
                1,
            )
        };
        assert_eq!(written, 1);
        assert!(output[3].is_nan());
        assert_eq!(output[4], 102.0);
        let wrong = unsafe {
            cc_compute(
                id.as_ptr(),
                id.len(),
                params.as_ptr(),
                2,
                input.as_ptr(),
                len,
                output.as_mut_ptr(),
                2,
            )
        };
        assert_eq!(wrong, ERR_OUTPUT_COUNT);
        let unknown = unsafe {
            cc_compute(
                "x".as_ptr(),
                1,
                params.as_ptr(),
                2,
                input.as_ptr(),
                len,
                output.as_mut_ptr(),
                1,
            )
        };
        assert_eq!(unknown, ERR_UNKNOWN_ID);
    }

    #[test]
    fn alloc_is_aligned_for_f64() {
        let p = cc_alloc(24);
        assert_eq!(p as usize % 8, 0);
        unsafe { cc_free(p, 24) };
    }
}
