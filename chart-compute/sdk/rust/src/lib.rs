//! Write indicator modules for Bathy in Rust.
//!
//! A module is a WebAssembly binary implementing the bathy-compute ABI (version 2):
//! a JSON `meta` describing its indicators, and a compute entry point. This crate
//! writes the exports; a module lists its indicators and hands them to
//! [`export_module!`]:
//!
//! ```
//! use bathy_indicator::{Columns, Indicator, Series, export_module};
//!
//! const META: &str = r##"{ "abi": 2, "module": "example", "version": "0.1.0", "indicators": [{
//!   "id": "range", "name": "Bar range", "short": "Range", "category": "volatility",
//!   "placement": "pane", "inputs": ["high", "low"], "params": [],
//!   "outputs": [{ "key": "value", "label": "Range", "style": "histogram", "color": "#5b9cf6" }] }] }"##;
//!
//! fn range(_params: &[f64], c: &Columns) -> Vec<Series> {
//!     let (high, low) = (c.get(0), c.get(1));
//!     vec![(0..c.len()).map(|i| high[i] - low[i]).collect()]
//! }
//!
//! static INDICATORS: &[Indicator] = &[Indicator { id: "range", inputs: 2, outputs: 1, compute: range }];
//! export_module!(META, INDICATORS);
//! ```
//!
//! Build with `cargo build --release --target wasm32-unknown-unknown` and `crate-type =
//! ["cdylib"]`. The host validates `meta`, passes each indicator the columns its `inputs`
//! list (in that order) and checks every output; NaN means "no value at this bar". A module
//! gets no imports: no network, no clock, no randomness, no state between calls.

use std::alloc::{Layout, alloc, dealloc};

/// The ABI version these exports implement.
pub const ABI_VERSION: u32 = 2;
/// Status codes of `cc_compute` (≥ 0 is the number of outputs written).
pub const ERR_UNKNOWN_ID: i32 = -1;
pub const ERR_OUTPUT_COUNT: i32 = -2;
pub const ERR_ARGUMENT: i32 = -3;

/// One output: a value per bar, NaN where there is none.
pub type Series = Vec<f64>;

/// The input columns of one call, in the order of the indicator's `inputs`.
pub struct Columns<'a> {
    columns: Vec<&'a [f64]>,
    len: usize,
}

impl<'a> Columns<'a> {
    /// Columns over `data`: `count` columns of `len` values back to back.
    pub fn new(data: &'a [f64], count: usize, len: usize) -> Option<Self> {
        if data.len() != count.checked_mul(len)? {
            return None;
        }
        let columns = (0..count).map(|k| &data[k * len..(k + 1) * len]).collect();
        Some(Self { columns, len })
    }
    /// Column `k` (the k-th name in `inputs`). Panics past the declared inputs.
    pub fn get(&self, k: usize) -> &'a [f64] {
        self.columns[k]
    }
    /// Number of bars.
    pub fn len(&self) -> usize {
        self.len
    }
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

/// One indicator of a module. `inputs` and `outputs` are the lengths of its `inputs` and
/// `outputs` in `meta`; `compute` gets the parameter values in `meta` order (a `source`
/// parameter as its index in `meta.sources`) and returns one series per output, each
/// `columns.len()` long.
pub struct Indicator {
    pub id: &'static str,
    pub inputs: usize,
    pub outputs: usize,
    pub compute: fn(params: &[f64], columns: &Columns) -> Vec<Series>,
}

/// Run indicator `id`: the safe core of the generated `cc_compute`, also handy in tests.
pub fn run(
    indicators: &[Indicator],
    id: &str,
    params: &[f64],
    input: &[f64],
    len: usize,
) -> Result<Vec<Series>, i32> {
    let indicator = indicators
        .iter()
        .find(|i| i.id == id)
        .ok_or(ERR_UNKNOWN_ID)?;
    let columns = Columns::new(input, indicator.inputs, len).ok_or(ERR_ARGUMENT)?;
    let outputs = (indicator.compute)(params, &columns);
    if outputs.len() != indicator.outputs || outputs.iter().any(|s| s.len() != len) {
        return Err(ERR_OUTPUT_COUNT);
    }
    Ok(outputs)
}

#[doc(hidden)]
pub fn alloc_buffer(bytes: usize) -> *mut u8 {
    match Layout::from_size_align(bytes.max(8), 8) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// # Safety
/// `ptr` must come from `alloc_buffer(bytes)` and not have been freed.
#[doc(hidden)]
pub unsafe fn free_buffer(ptr: *mut u8, bytes: usize) {
    if ptr.is_null() {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(bytes.max(8), 8) {
        // SAFETY: guaranteed by the caller.
        unsafe { dealloc(ptr, layout) }
    }
}

/// # Safety
/// The pointers must reference buffers of the stated sizes; the host guarantees this.
#[doc(hidden)]
#[allow(clippy::too_many_arguments)]
pub unsafe fn compute_export(
    indicators: &[Indicator],
    id_ptr: *const u8,
    id_len: usize,
    params: *const f64,
    n_params: usize,
    input: *const f64,
    len: usize,
    output: *mut f64,
    n_outputs: usize,
) -> i32 {
    if id_ptr.is_null() || (n_params > 0 && params.is_null()) || (len > 0 && output.is_null()) {
        return ERR_ARGUMENT;
    }
    // SAFETY: sizes guaranteed by the caller.
    let id = unsafe { std::slice::from_raw_parts(id_ptr, id_len) };
    let Ok(id) = std::str::from_utf8(id) else {
        return ERR_ARGUMENT;
    };
    let Some(indicator) = indicators.iter().find(|i| i.id == id) else {
        return ERR_UNKNOWN_ID;
    };
    let count = indicator.inputs * len;
    if count > 0 && input.is_null() {
        return ERR_ARGUMENT;
    }
    // SAFETY: the host passes the indicator's inputs × len values.
    let (params, input) = unsafe {
        (
            if n_params == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(params, n_params)
            },
            if count == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(input, count)
            },
        )
    };
    match run(indicators, id, params, input, len) {
        Ok(outputs) if outputs.len() == n_outputs => {
            // SAFETY: output holds n_outputs × len f64.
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

/// Write the module's WebAssembly exports for `meta` (a `&'static str` of JSON) and
/// `indicators` (a `&'static [Indicator]`). Use it once, at the crate root.
#[macro_export]
macro_rules! export_module {
    ($meta:expr, $indicators:expr) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn cc_abi_version() -> u32 {
            $crate::ABI_VERSION
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn cc_alloc(bytes: usize) -> *mut u8 {
            $crate::alloc_buffer(bytes)
        }
        /// # Safety
        /// `ptr` must come from `cc_alloc(bytes)`.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn cc_free(ptr: *mut u8, bytes: usize) {
            unsafe { $crate::free_buffer(ptr, bytes) }
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn cc_meta_ptr() -> *const u8 {
            $meta.as_ptr()
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn cc_meta_len() -> usize {
            $meta.len()
        }
        /// # Safety
        /// Called by the host with buffers of the stated sizes.
        #[unsafe(no_mangle)]
        #[allow(clippy::too_many_arguments)]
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
            unsafe {
                $crate::compute_export(
                    $indicators,
                    id_ptr,
                    id_len,
                    params,
                    n_params,
                    input,
                    len,
                    output,
                    n_outputs,
                )
            }
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sum(_: &[f64], c: &Columns) -> Vec<Series> {
        vec![(0..c.len()).map(|i| c.get(0)[i] + c.get(1)[i]).collect()]
    }
    fn wrong(_: &[f64], _: &Columns) -> Vec<Series> {
        vec![]
    }
    static LIST: &[Indicator] = &[
        Indicator {
            id: "sum",
            inputs: 2,
            outputs: 1,
            compute: sum,
        },
        Indicator {
            id: "wrong",
            inputs: 1,
            outputs: 1,
            compute: wrong,
        },
    ];

    #[test]
    fn runs_by_id_and_checks_shapes() {
        assert_eq!(
            run(LIST, "sum", &[], &[1.0, 2.0, 10.0, 20.0], 2),
            Ok(vec![vec![11.0, 22.0]])
        );
        assert_eq!(run(LIST, "nope", &[], &[], 0), Err(ERR_UNKNOWN_ID));
        assert_eq!(
            run(LIST, "sum", &[], &[1.0, 2.0, 3.0], 2),
            Err(ERR_ARGUMENT)
        );
        assert_eq!(run(LIST, "wrong", &[], &[1.0], 1), Err(ERR_OUTPUT_COUNT));
    }

    #[test]
    fn buffers_are_aligned_for_f64() {
        let p = alloc_buffer(24);
        assert_eq!(p as usize % 8, 0);
        unsafe { free_buffer(p, 24) };
    }
}
