//! An example indicator module for Bathy, written with the `bathy-indicator` SDK.
//!
//! It reads order-flow columns the classic six do not have: volume split by the side that
//! started each trade, and open interest. Build it with
//! `cargo build --release --target wasm32-unknown-unknown`; the `.wasm` it writes loads
//! into bathy-compute like the built-in module (see the guide in `WRITING_INDICATORS.md`).

use bathy_indicator::{Columns, Indicator, Series, export_module};

/// What the module offers. The host reads it to build settings, legends and chart layers,
/// and passes each indicator the columns its `inputs` name, in that order.
const META: &str = r##"{
  "abi": 2,
  "module": "orderflow",
  "version": "0.1.0",
  "indicators": [
    {
      "id": "delta", "name": "Volume delta", "short": "Delta", "category": "orderflow",
      "placement": "pane", "inputs": ["buy_volume", "sell_volume"], "params": [],
      "outputs": [{ "key": "delta", "label": "Delta", "style": "histogram", "color": "#3fb68b", "negativeColor": "#e5534b" }],
      "levels": [{ "value": 0 }]
    },
    {
      "id": "cvd", "name": "Cumulative volume delta", "short": "CVD", "category": "orderflow",
      "placement": "pane", "inputs": ["buy_volume", "sell_volume"],
      "params": [{ "key": "reset", "label": "Reset every N bars (0 = never)", "kind": "int", "default": 0, "min": 0, "max": 10000 }],
      "outputs": [{ "key": "cvd", "label": "CVD", "style": "line", "color": "#5b9cf6" }]
    },
    {
      "id": "oi-price", "name": "Open interest vs price change", "short": "OI vs price", "category": "orderflow",
      "placement": "pane", "inputs": ["close", "open_interest"],
      "params": [{ "key": "length", "label": "Bars", "kind": "int", "default": 24, "min": 1, "max": 1000 }],
      "outputs": [
        { "key": "oi", "label": "OI change %", "style": "histogram", "color": "#f2a93b", "negativeColor": "#8b98a5" },
        { "key": "price", "label": "Price change %", "style": "line", "color": "#e6edf3" }
      ],
      "levels": [{ "value": 0 }]
    }
  ]
}"##;

/// Buy volume minus sell volume, bar by bar.
fn delta(_params: &[f64], c: &Columns) -> Vec<Series> {
    let (buy, sell) = (c.get(0), c.get(1));
    vec![(0..c.len()).map(|i| buy[i] - sell[i]).collect()]
}

/// Running sum of the delta. A bar with missing volume has no value and adds nothing;
/// `reset` > 0 starts the sum again every `reset` bars.
fn cvd(params: &[f64], c: &Columns) -> Vec<Series> {
    let reset = params.first().copied().unwrap_or(0.0) as usize;
    let (buy, sell) = (c.get(0), c.get(1));
    let mut sum = 0.0;
    let out = (0..c.len())
        .map(|i| {
            if reset > 0 && i % reset == 0 {
                sum = 0.0;
            }
            let d = buy[i] - sell[i];
            if d.is_finite() {
                sum += d;
                sum
            } else {
                f64::NAN
            }
        })
        .collect();
    vec![out]
}

/// Percent change over `length` bars of open interest and of the close. Rising open interest
/// with a falling price means new shorts; falling open interest means positions closing.
fn oi_price(params: &[f64], c: &Columns) -> Vec<Series> {
    let n = params.first().copied().unwrap_or(24.0).max(1.0) as usize;
    let change = |x: &[f64]| -> Series {
        (0..x.len())
            .map(|i| {
                if i < n || x[i - n] == 0.0 {
                    f64::NAN
                } else {
                    (x[i] / x[i - n] - 1.0) * 100.0
                }
            })
            .collect()
    };
    vec![change(c.get(1)), change(c.get(0))]
}

static INDICATORS: &[Indicator] = &[
    Indicator {
        id: "delta",
        inputs: 2,
        outputs: 1,
        compute: delta,
    },
    Indicator {
        id: "cvd",
        inputs: 2,
        outputs: 1,
        compute: cvd,
    },
    Indicator {
        id: "oi-price",
        inputs: 2,
        outputs: 2,
        compute: oi_price,
    },
];

export_module!(META, INDICATORS);

#[cfg(test)]
mod tests {
    use super::*;
    use bathy_indicator::run;

    #[test]
    fn delta_and_cvd() {
        // buy = [3, 1, NaN, 2], sell = [1, 2, 1, 1]
        let input = [3.0, 1.0, f64::NAN, 2.0, 1.0, 2.0, 1.0, 1.0];
        assert_eq!(
            run(INDICATORS, "delta", &[], &input, 4).unwrap()[0][..2],
            [2.0, -1.0]
        );
        let cvd = &run(INDICATORS, "cvd", &[0.0], &input, 4).unwrap()[0];
        assert_eq!((cvd[0], cvd[1], cvd[3]), (2.0, 1.0, 2.0));
        assert!(cvd[2].is_nan());
        let reset = &run(INDICATORS, "cvd", &[2.0], &input, 4).unwrap()[0];
        assert_eq!((reset[1], reset[3]), (1.0, 1.0));
    }

    #[test]
    fn open_interest_against_price() {
        // close = [100, 110], open interest = [50, 40]
        let out = run(
            INDICATORS,
            "oi-price",
            &[1.0],
            &[100.0, 110.0, 50.0, 40.0],
            2,
        )
        .unwrap();
        assert!(out[0][0].is_nan());
        assert!((out[0][1] + 20.0).abs() < 1e-9);
        assert!((out[1][1] - 10.0).abs() < 1e-9);
    }
}
