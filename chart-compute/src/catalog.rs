//! The built-in indicator module: its `meta` description and compute dispatch.
//!
//! This module is the reference implementation of the chart-compute ABI. A
//! community module (any language compiled to WebAssembly) exposes the same
//! two things: a JSON `meta` document and a `compute` entry point.

use crate::ta::{self, Series};

/// The classic input columns, in ABI order: every built-in indicator reads these six.
pub struct Columns<'a> {
    pub time: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
}

/// Module description, ABI v2 (no indicator here declares `inputs`, so each gets the classic six). Parameter values reach `compute` as an f64
/// array in the order listed; a `source` parameter is its index in
/// `ta::SOURCES`. Outputs are written in the order listed; NaN = no value.
pub const META: &str = r##"{
  "abi": 2,
  "module": "builtin",
  "version": "0.1.0",
  "sources": ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"],
  "indicators": [
    { "id": "sma", "name": "Simple Moving Average", "short": "SMA", "category": "trend", "placement": "overlay",
      "window": { "params": ["length"] },
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "sma", "label": "SMA", "style": "line", "color": "#e3c565" } ] },
    { "id": "ema", "name": "Exponential Moving Average", "short": "EMA", "category": "trend", "placement": "overlay",
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 21, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "ema", "label": "EMA", "style": "line", "color": "#60a5fa" } ] },
    { "id": "wma", "name": "Weighted Moving Average", "short": "WMA", "category": "trend", "placement": "overlay",
      "window": { "params": ["length"] },
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "wma", "label": "WMA", "style": "line", "color": "#a78bfa" } ] },
    { "id": "bb", "name": "Bollinger Bands", "short": "BB", "category": "volatility", "placement": "overlay",
      "window": { "params": ["length"] },
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 },
                  { "key": "mult", "label": "StdDev", "kind": "float", "default": 2, "min": 0.1, "max": 10, "step": 0.1 } ],
      "outputs": [ { "key": "basis", "label": "Basis", "style": "line", "color": "#f2a93b" },
                   { "key": "upper", "label": "Upper", "style": "line", "color": "#60a5fa" },
                   { "key": "lower", "label": "Lower", "style": "line", "color": "#60a5fa" } ],
      "fills": [ { "from": "upper", "to": "lower", "color": "#60a5fa", "opacity": 0.06 } ] },
    { "id": "kc", "name": "Keltner Channels", "short": "KC", "category": "volatility", "placement": "overlay",
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 },
                  { "key": "mult", "label": "Multiplier", "kind": "float", "default": 2, "min": 0.1, "max": 10, "step": 0.1 },
                  { "key": "atrLength", "label": "ATR length", "kind": "int", "default": 10, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "basis", "label": "Basis", "style": "line", "color": "#f472b6" },
                   { "key": "upper", "label": "Upper", "style": "line", "color": "#a78bfa" },
                   { "key": "lower", "label": "Lower", "style": "line", "color": "#a78bfa" } ],
      "fills": [ { "from": "upper", "to": "lower", "color": "#a78bfa", "opacity": 0.06 } ] },
    { "id": "dc", "name": "Donchian Channels", "short": "DC", "category": "volatility", "placement": "overlay",
      "window": { "params": ["length"] },
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "upper", "label": "Upper", "style": "line", "color": "#34d399" },
                   { "key": "basis", "label": "Basis", "style": "line", "color": "#fb923c" },
                   { "key": "lower", "label": "Lower", "style": "line", "color": "#34d399" } ],
      "fills": [ { "from": "upper", "to": "lower", "color": "#34d399", "opacity": 0.05 } ] },
    { "id": "rsi", "name": "Relative Strength Index", "short": "RSI", "category": "momentum", "placement": "pane",
      "range": { "min": 0, "max": 100 }, "levels": [ { "value": 70 }, { "value": 50 }, { "value": 30 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 14, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "rsi", "label": "RSI", "style": "line", "color": "#a78bfa" } ] },
    { "id": "macd", "name": "MACD", "short": "MACD", "category": "momentum", "placement": "pane",
      "levels": [ { "value": 0 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "fast", "label": "Fast length", "kind": "int", "default": 12, "min": 1, "max": 1000 },
                  { "key": "slow", "label": "Slow length", "kind": "int", "default": 26, "min": 1, "max": 1000 },
                  { "key": "signal", "label": "Signal length", "kind": "int", "default": 9, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "histogram", "label": "Histogram", "style": "histogram", "color": "#3fb68b", "negativeColor": "#e5534b" },
                   { "key": "macd", "label": "MACD", "style": "line", "color": "#60a5fa" },
                   { "key": "signal", "label": "Signal", "style": "line", "color": "#fb923c" } ] },
    { "id": "stoch", "name": "Stochastic", "short": "Stoch", "category": "momentum", "placement": "pane",
      "window": { "params": ["kLength", "kSmoothing", "dSmoothing"] },
      "range": { "min": 0, "max": 100 }, "levels": [ { "value": 80 }, { "value": 20 } ],
      "params": [ { "key": "kLength", "label": "%K length", "kind": "int", "default": 14, "min": 1, "max": 1000 },
                  { "key": "kSmoothing", "label": "%K smoothing", "kind": "int", "default": 1, "min": 1, "max": 100 },
                  { "key": "dSmoothing", "label": "%D smoothing", "kind": "int", "default": 3, "min": 1, "max": 100 } ],
      "outputs": [ { "key": "k", "label": "%K", "style": "line", "color": "#60a5fa" },
                   { "key": "d", "label": "%D", "style": "line", "color": "#fb923c" } ] },
    { "id": "stochrsi", "name": "Stochastic RSI", "short": "Stoch RSI", "category": "momentum", "placement": "pane",
      "range": { "min": 0, "max": 100 }, "levels": [ { "value": 80 }, { "value": 20 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "rsiLength", "label": "RSI length", "kind": "int", "default": 14, "min": 1, "max": 1000 },
                  { "key": "stochLength", "label": "Stochastic length", "kind": "int", "default": 14, "min": 1, "max": 1000 },
                  { "key": "kSmoothing", "label": "%K smoothing", "kind": "int", "default": 3, "min": 1, "max": 100 },
                  { "key": "dSmoothing", "label": "%D smoothing", "kind": "int", "default": 3, "min": 1, "max": 100 } ],
      "outputs": [ { "key": "k", "label": "%K", "style": "line", "color": "#60a5fa" },
                   { "key": "d", "label": "%D", "style": "line", "color": "#fb923c" } ] },
    { "id": "atr", "name": "Average True Range", "short": "ATR", "category": "volatility", "placement": "pane",
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 14, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "atr", "label": "ATR", "style": "line", "color": "#f472b6" } ] },
    { "id": "cci", "name": "Commodity Channel Index", "short": "CCI", "category": "momentum", "placement": "pane",
      "window": { "params": ["length"] },
      "levels": [ { "value": 100 }, { "value": 0 }, { "value": -100 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "hlc3" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "cci", "label": "CCI", "style": "line", "color": "#22d3ee" } ] },
    { "id": "mfi", "name": "Money Flow Index", "short": "MFI", "category": "volume", "placement": "pane",
      "window": { "bars": 1, "params": ["length"] },
      "range": { "min": 0, "max": 100 }, "levels": [ { "value": 80 }, { "value": 20 } ],
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 14, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "mfi", "label": "MFI", "style": "line", "color": "#34d399" } ] },
    { "id": "obv", "name": "On-Balance Volume", "short": "OBV", "category": "volume", "placement": "pane",
      "params": [],
      "outputs": [ { "key": "obv", "label": "OBV", "style": "line", "color": "#60a5fa" } ] },
    { "id": "willr", "name": "Williams %R", "short": "%R", "category": "momentum", "placement": "pane",
      "window": { "params": ["length"] },
      "range": { "min": -100, "max": 0 }, "levels": [ { "value": -20 }, { "value": -80 } ],
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 14, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "r", "label": "%R", "style": "line", "color": "#a78bfa" } ] },
    { "id": "adx", "name": "Average Directional Index", "short": "ADX", "category": "trend", "placement": "pane",
      "levels": [ { "value": 25 } ],
      "params": [ { "key": "diLength", "label": "DI length", "kind": "int", "default": 14, "min": 1, "max": 1000 },
                  { "key": "adxSmoothing", "label": "ADX smoothing", "kind": "int", "default": 14, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "adx", "label": "ADX", "style": "line", "color": "#f2a93b" },
                   { "key": "plusDi", "label": "+DI", "style": "line", "color": "#3fb68b" },
                   { "key": "minusDi", "label": "−DI", "style": "line", "color": "#e5534b" } ] },
    { "id": "hma", "name": "Hull Moving Average", "short": "HMA", "category": "trend", "placement": "overlay",
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 9, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "hma", "label": "HMA", "style": "line", "color": "#22d3ee" } ] },
    { "id": "vwma", "name": "Volume Weighted Moving Average", "short": "VWMA", "category": "trend", "placement": "overlay",
      "window": { "params": ["length"] },
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "vwma", "label": "VWMA", "style": "line", "color": "#fb923c" } ] },
    { "id": "supertrend", "name": "SuperTrend", "short": "ST", "category": "trend", "placement": "overlay",
      "params": [ { "key": "atrLength", "label": "ATR length", "kind": "int", "default": 10, "min": 1, "max": 1000 },
                  { "key": "factor", "label": "Factor", "kind": "float", "default": 3, "min": 0.1, "max": 20, "step": 0.1 } ],
      "outputs": [ { "key": "up", "label": "Up", "style": "line", "color": "#3fb68b" },
                   { "key": "down", "label": "Down", "style": "line", "color": "#e5534b" } ] },
    { "id": "aroon", "name": "Aroon", "short": "Aroon", "category": "trend", "placement": "pane",
      "window": { "bars": 1, "params": ["length"] },
      "range": { "min": 0, "max": 100 },
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 14, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "up", "label": "Up", "style": "line", "color": "#fb923c" },
                   { "key": "down", "label": "Down", "style": "line", "color": "#60a5fa" } ] },
    { "id": "roc", "name": "Rate of Change", "short": "ROC", "category": "momentum", "placement": "pane",
      "window": { "bars": 1, "params": ["length"] },
      "levels": [ { "value": 0 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 9, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "roc", "label": "ROC", "style": "line", "color": "#60a5fa" } ] },
    { "id": "mom", "name": "Momentum", "short": "MOM", "category": "momentum", "placement": "pane",
      "window": { "bars": 1, "params": ["length"] },
      "levels": [ { "value": 0 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 10, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "mom", "label": "MOM", "style": "line", "color": "#a78bfa" } ] },
    { "id": "ao", "name": "Awesome Oscillator", "short": "AO", "category": "momentum", "placement": "pane",
      "window": { "params": ["fast", "slow"] },
      "levels": [ { "value": 0 } ],
      "params": [ { "key": "fast", "label": "Fast length", "kind": "int", "default": 5, "min": 1, "max": 1000 },
                  { "key": "slow", "label": "Slow length", "kind": "int", "default": 34, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "rising", "label": "Rising", "style": "histogram", "color": "#3fb68b" },
                   { "key": "falling", "label": "Falling", "style": "histogram", "color": "#e5534b" } ] },
    { "id": "bbpct", "name": "Bollinger Bands %B", "short": "%B", "category": "volatility", "placement": "pane",
      "window": { "params": ["length"] },
      "levels": [ { "value": 1 }, { "value": 0.5 }, { "value": 0 } ],
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 },
                  { "key": "mult", "label": "StdDev", "kind": "float", "default": 2, "min": 0.1, "max": 10, "step": 0.1 } ],
      "outputs": [ { "key": "pct", "label": "%B", "style": "line", "color": "#22d3ee" } ] },
    { "id": "bbw", "name": "Bollinger BandWidth", "short": "BBW", "category": "volatility", "placement": "pane",
      "window": { "params": ["length"] },
      "params": [ { "key": "source", "label": "Source", "kind": "source", "default": "close" },
                  { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 },
                  { "key": "mult", "label": "StdDev", "kind": "float", "default": 2, "min": 0.1, "max": 10, "step": 0.1 } ],
      "outputs": [ { "key": "bbw", "label": "BBW", "style": "line", "color": "#60a5fa" } ] },
    { "id": "hv", "name": "Historical Volatility", "short": "HV", "category": "volatility", "placement": "pane",
      "window": { "bars": 1, "params": ["length"] },
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 10, "min": 2, "max": 1000 } ],
      "outputs": [ { "key": "hv", "label": "HV", "style": "line", "color": "#f472b6" } ] },
    { "id": "cmf", "name": "Chaikin Money Flow", "short": "CMF", "category": "volume", "placement": "pane",
      "window": { "params": ["length"] },
      "levels": [ { "value": 0 } ],
      "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 20, "min": 1, "max": 1000 } ],
      "outputs": [ { "key": "cmf", "label": "CMF", "style": "line", "color": "#34d399" } ] },
    { "id": "ad", "name": "Accumulation/Distribution", "short": "A/D", "category": "volume", "placement": "pane",
      "params": [],
      "outputs": [ { "key": "ad", "label": "A/D", "style": "line", "color": "#f2a93b" } ] },
    { "id": "psar", "name": "Parabolic SAR", "short": "SAR", "category": "trend", "placement": "overlay",
      "params": [ { "key": "start", "label": "Start", "kind": "float", "default": 0.02, "min": 0.001, "max": 1, "step": 0.001 },
                  { "key": "increment", "label": "Increment", "kind": "float", "default": 0.02, "min": 0.001, "max": 1, "step": 0.001 },
                  { "key": "maximum", "label": "Maximum", "kind": "float", "default": 0.2, "min": 0.001, "max": 1, "step": 0.01 } ],
      "outputs": [ { "key": "sar", "label": "SAR", "style": "dots", "color": "#60a5fa" } ] },
    { "id": "ichimoku", "name": "Ichimoku Cloud", "short": "Ichimoku", "category": "trend", "placement": "overlay",
      "params": [ { "key": "conversion", "label": "Conversion line length", "kind": "int", "default": 9, "min": 1, "max": 500 },
                  { "key": "base", "label": "Base line length", "kind": "int", "default": 26, "min": 1, "max": 500 },
                  { "key": "spanB", "label": "Leading span B length", "kind": "int", "default": 52, "min": 1, "max": 500 },
                  { "key": "displacement", "label": "Displacement", "kind": "int", "default": 26, "min": 1, "max": 500 } ],
      "outputs": [ { "key": "conversion", "label": "Conversion", "style": "line", "color": "#60a5fa" },
                   { "key": "base", "label": "Base", "style": "line", "color": "#e5534b" },
                   { "key": "lagging", "label": "Lagging", "style": "line", "color": "#3fb68b",
                     "offset": { "bars": 1, "param": "displacement", "scale": -1 } },
                   { "key": "leadA", "label": "Lead A", "style": "line", "color": "#86efac",
                     "offset": { "bars": -1, "param": "displacement", "scale": 1 } },
                   { "key": "leadB", "label": "Lead B", "style": "line", "color": "#fca5a5",
                     "offset": { "bars": -1, "param": "displacement", "scale": 1 } } ],
      "fills": [ { "from": "leadA", "to": "leadB", "color": "#86efac", "opacity": 0.12, "twoTone": true } ] }
  ]
}"##;

fn len(params: &[f64], i: usize) -> usize {
    params.get(i).copied().unwrap_or(1.0).round().max(1.0) as usize
}
fn num(params: &[f64], i: usize) -> f64 {
    params
        .get(i)
        .copied()
        .filter(|v| v.is_finite())
        .unwrap_or(1.0)
}
fn src(params: &[f64], i: usize, c: &Columns) -> Series {
    ta::source(
        params.get(i).copied().unwrap_or(0.0).max(0.0) as usize,
        c.open,
        c.high,
        c.low,
        c.close,
    )
}
fn zip(a: &[f64], b: &[f64], f: impl Fn(f64, f64) -> f64) -> Series {
    a.iter().zip(b).map(|(x, y)| f(*x, *y)).collect()
}

/// Compute indicator `id`. Returns its outputs in `meta` order, or `None` for an unknown id.
pub fn compute(id: &str, p: &[f64], c: &Columns) -> Option<Vec<Series>> {
    Some(match id {
        "sma" => vec![ta::sma(&src(p, 0, c), len(p, 1))],
        "ema" => vec![ta::ema(&src(p, 0, c), len(p, 1))],
        "wma" => vec![ta::wma(&src(p, 0, c), len(p, 1))],
        "bb" => {
            let s = src(p, 0, c);
            let n = len(p, 1);
            let mult = num(p, 2);
            let basis = ta::sma(&s, n);
            let dev = ta::stdev(&s, n);
            vec![
                basis.clone(),
                zip(&basis, &dev, |b, d| b + mult * d),
                zip(&basis, &dev, |b, d| b - mult * d),
            ]
        }
        "kc" => {
            let basis = ta::ema(&src(p, 0, c), len(p, 1));
            let mult = num(p, 2);
            let range = ta::atr(c.high, c.low, c.close, len(p, 3));
            vec![
                basis.clone(),
                zip(&basis, &range, |b, r| b + mult * r),
                zip(&basis, &range, |b, r| b - mult * r),
            ]
        }
        "dc" => {
            let n = len(p, 0);
            let upper = ta::highest(c.high, n);
            let lower = ta::lowest(c.low, n);
            let basis = zip(&upper, &lower, |u, l| (u + l) / 2.0);
            vec![upper, basis, lower]
        }
        "rsi" => vec![ta::rsi(&src(p, 0, c), len(p, 1))],
        "macd" => {
            let s = src(p, 0, c);
            let line = zip(&ta::ema(&s, len(p, 1)), &ta::ema(&s, len(p, 2)), |f, s| {
                f - s
            });
            let signal = ta::ema(&line, len(p, 3));
            vec![zip(&line, &signal, |m, s| m - s), line, signal]
        }
        "stoch" => {
            let k = ta::sma(&ta::stoch(c.close, c.high, c.low, len(p, 0)), len(p, 1));
            let d = ta::sma(&k, len(p, 2));
            vec![k, d]
        }
        "stochrsi" => {
            let r = ta::rsi(&src(p, 0, c), len(p, 1));
            let k = ta::sma(&ta::stoch(&r, &r, &r, len(p, 2)), len(p, 3));
            let d = ta::sma(&k, len(p, 4));
            vec![k, d]
        }
        "atr" => vec![ta::atr(c.high, c.low, c.close, len(p, 0))],
        "cci" => {
            let s = src(p, 0, c);
            let n = len(p, 1);
            let mean = ta::sma(&s, n);
            vec![
                (0..s.len())
                    .map(|i| {
                        if !mean[i].is_finite() {
                            return f64::NAN;
                        }
                        let dev = s[i + 1 - n..=i]
                            .iter()
                            .map(|v| (v - mean[i]).abs())
                            .sum::<f64>()
                            / n as f64;
                        if dev == 0.0 {
                            0.0
                        } else {
                            (s[i] - mean[i]) / (0.015 * dev)
                        }
                    })
                    .collect(),
            ]
        }
        "mfi" => {
            let n = len(p, 0);
            let tp = ta::source(5, c.open, c.high, c.low, c.close);
            let mut pos = vec![f64::NAN; tp.len()];
            let mut neg = vec![f64::NAN; tp.len()];
            for i in 1..tp.len() {
                let flow = tp[i] * c.volume[i];
                pos[i] = if tp[i] > tp[i - 1] { flow } else { 0.0 };
                neg[i] = if tp[i] < tp[i - 1] { flow } else { 0.0 };
            }
            let (pos, neg) = (ta::sum(&pos, n), ta::sum(&neg, n));
            vec![zip(&pos, &neg, |p, n| {
                if !(p + n).is_finite() {
                    f64::NAN
                } else if n == 0.0 {
                    100.0
                } else {
                    100.0 - 100.0 / (1.0 + p / n)
                }
            })]
        }
        "obv" => {
            let mut total = 0.0;
            vec![
                (0..c.close.len())
                    .map(|i| {
                        if i > 0 && c.close[i] > c.close[i - 1] {
                            total += c.volume[i];
                        }
                        if i > 0 && c.close[i] < c.close[i - 1] {
                            total -= c.volume[i];
                        }
                        total
                    })
                    .collect(),
            ]
        }
        "willr" => {
            let n = len(p, 0);
            let hh = ta::highest(c.high, n);
            let ll = ta::lowest(c.low, n);
            vec![
                (0..c.close.len())
                    .map(|i| {
                        let range = hh[i] - ll[i];
                        if !range.is_finite() {
                            f64::NAN
                        } else if range == 0.0 {
                            -50.0
                        } else {
                            100.0 * (c.close[i] - hh[i]) / range
                        }
                    })
                    .collect(),
            ]
        }
        "adx" => {
            let (n, smoothing) = (len(p, 0), len(p, 1));
            let size = c.close.len();
            let mut plus = vec![f64::NAN; size];
            let mut minus = vec![f64::NAN; size];
            for i in 1..size {
                let up = c.high[i] - c.high[i - 1];
                let down = c.low[i - 1] - c.low[i];
                plus[i] = if up > down && up > 0.0 { up } else { 0.0 };
                minus[i] = if down > up && down > 0.0 { down } else { 0.0 };
            }
            let mut tr = ta::true_range(c.high, c.low, c.close);
            if let Some(first) = tr.first_mut() {
                *first = f64::NAN;
            }
            let range = ta::rma(&tr, n);
            let plus_di = zip(&ta::rma(&plus, n), &range, |d, r| {
                if r == 0.0 { 0.0 } else { 100.0 * d / r }
            });
            let minus_di = zip(&ta::rma(&minus, n), &range, |d, r| {
                if r == 0.0 { 0.0 } else { 100.0 * d / r }
            });
            let dx = zip(&plus_di, &minus_di, |p, m| {
                if p + m == 0.0 {
                    0.0
                } else {
                    100.0 * (p - m).abs() / (p + m)
                }
            });
            vec![ta::rma(&dx, smoothing), plus_di, minus_di]
        }
        "hma" => vec![ta::hma(&src(p, 0, c), len(p, 1))],
        "vwma" => vec![ta::vwma(&src(p, 0, c), c.volume, len(p, 1))],
        "supertrend" => {
            let (line, dir) = ta::supertrend(c.high, c.low, c.close, num(p, 1), len(p, 0));
            // Two lines, each drawn only while its trend holds, so the chart breaks at a flip.
            vec![
                zip(&line, &dir, |l, d| if d < 0.0 { l } else { f64::NAN }),
                zip(&line, &dir, |l, d| if d > 0.0 { l } else { f64::NAN }),
            ]
        }
        "aroon" => {
            let (up, down) = ta::aroon(c.high, c.low, len(p, 0));
            vec![up, down]
        }
        "roc" => vec![ta::roc(&src(p, 0, c), len(p, 1))],
        "mom" => vec![ta::change(&src(p, 0, c), len(p, 1))],
        "ao" => {
            let mid = ta::source(4, c.open, c.high, c.low, c.close);
            let ao = zip(
                &ta::sma(&mid, len(p, 0)),
                &ta::sma(&mid, len(p, 1)),
                |f, s| f - s,
            );
            // Coloured by whether it rose from the previous bar, as traders read it.
            let rising: Series = (0..ao.len())
                .map(|i| {
                    if i > 0 && ao[i] >= ao[i - 1] {
                        ao[i]
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            let falling = zip(&ao, &rising, |a, r| if r.is_nan() { a } else { f64::NAN });
            vec![rising, falling]
        }
        "bbpct" | "bbw" => {
            let s = src(p, 0, c);
            let n = len(p, 1);
            let mult = num(p, 2);
            let basis = ta::sma(&s, n);
            let dev = ta::stdev(&s, n);
            if id == "bbpct" {
                vec![
                    (0..s.len())
                        .map(|i| {
                            let width = 2.0 * mult * dev[i];
                            if width == 0.0 {
                                0.5
                            } else {
                                (s[i] - (basis[i] - mult * dev[i])) / width
                            }
                        })
                        .collect(),
                ]
            } else {
                vec![zip(&basis, &dev, |b, d| {
                    if b == 0.0 {
                        f64::NAN
                    } else {
                        100.0 * 2.0 * mult * d / b
                    }
                })]
            }
        }
        "hv" => {
            let returns: Series = (0..c.close.len())
                .map(|i| {
                    if i > 0 && c.close[i] > 0.0 && c.close[i - 1] > 0.0 {
                        (c.close[i] / c.close[i - 1]).ln()
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            let scale = 100.0 * bars_per_year(c.time).sqrt();
            vec![
                ta::stdev(&returns, len(p, 0))
                    .iter()
                    .map(|d| d * scale)
                    .collect(),
            ]
        }
        "cmf" => {
            let n = len(p, 0);
            let flow = ta::sum(&ta::money_flow_volume(c.high, c.low, c.close, c.volume), n);
            vec![zip(&flow, &ta::sum(c.volume, n), |f, v| {
                if v > 0.0 { f / v } else { f64::NAN }
            })]
        }
        "ad" => {
            let mut total = 0.0;
            vec![
                ta::money_flow_volume(c.high, c.low, c.close, c.volume)
                    .into_iter()
                    .map(|m| {
                        total += m;
                        total
                    })
                    .collect(),
            ]
        }
        "psar" => vec![ta::sar(
            c.high,
            c.low,
            c.close,
            num(p, 0),
            num(p, 1),
            num(p, 2),
        )],
        "ichimoku" => {
            // Unshifted: the host draws the leading spans `displacement − 1` bars ahead
            // and the lagging span as many bars back (see each output's `offset`).
            let conversion = ta::midpoint(c.high, c.low, len(p, 0));
            let base = ta::midpoint(c.high, c.low, len(p, 1));
            let lead_a = zip(&conversion, &base, |a, b| (a + b) / 2.0);
            let lead_b = ta::midpoint(c.high, c.low, len(p, 2));
            vec![conversion, base, c.close.to_vec(), lead_a, lead_b]
        }
        _ => return None,
    })
}

/// Bars per year at the candles' spacing (the median gap, so a missing bar does not skew it).
/// Crypto trades every day of the year; without a usable spacing this falls back to daily bars.
fn bars_per_year(time: &[f64]) -> f64 {
    let mut gaps: Vec<f64> = time
        .windows(2)
        .map(|w| w[1] - w[0])
        .filter(|g| *g > 0.0)
        .collect();
    if gaps.is_empty() {
        return 365.0;
    }
    gaps.sort_by(|a, b| a.total_cmp(b));
    365.0 * 86_400e6 / gaps[gaps.len() / 2]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns(close: &[f64]) -> (Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>) {
        let high = close.iter().map(|v| v + 1.0).collect();
        let low = close.iter().map(|v| v - 1.0).collect();
        let volume = vec![10.0; close.len()];
        (high, low, close.to_vec(), volume)
    }

    #[test]
    fn every_meta_indicator_computes_with_its_declared_outputs() {
        let close: Vec<f64> = (0..300)
            .map(|i| 100.0 + (i as f64 / 7.0).sin() * 5.0 + i as f64 * 0.05)
            .collect();
        let (high, low, close, volume) = columns(&close);
        let time: Vec<f64> = (0..close.len()).map(|i| i as f64 * 60e6).collect();
        let cols = Columns {
            time: &time,
            open: &close,
            high: &high,
            low: &low,
            close: &close,
            volume: &volume,
        };
        // Parse ids and output counts from META without a JSON dependency.
        for chunk in META.split("{ \"id\": \"").skip(1) {
            let id = &chunk[..chunk.find('"').unwrap()];
            let outputs = chunk
                .split("\"outputs\"")
                .nth(1)
                .unwrap()
                .split("\"style\"")
                .count()
                - 1;
            // The parameter list is the last "params" before the outputs (a window names some too).
            let defaults: Vec<f64> = chunk
                .split("\"outputs\"")
                .next()
                .unwrap()
                .split("\"params\"")
                .last()
                .unwrap()
                .split("\"default\": ")
                .skip(1)
                .map(|d| {
                    let raw = d.split([',', ' ', '}']).next().unwrap().trim_matches('"');
                    raw.parse().unwrap_or_else(|_| {
                        ta::SOURCES.iter().position(|s| *s == raw).unwrap() as f64
                    })
                })
                .collect();
            let out = compute(id, &defaults, &cols).unwrap_or_else(|| panic!("{id} missing"));
            assert_eq!(out.len(), outputs, "{id}");
            // Split outputs (SuperTrend up/down, AO rising/falling) take turns, so each must
            // draw somewhere after warm-up and one of them at every bar.
            for series in &out {
                assert_eq!(series.len(), close.len(), "{id}");
                assert!(
                    series[150..].iter().any(|v| v.is_finite()),
                    "{id} has values after warm-up"
                );
            }
            assert!(
                out.iter().any(|series| series[250].is_finite()),
                "{id} has a value at bar 250"
            );
        }
        assert!(compute("nope", &[], &cols).is_none());
    }

    #[test]
    fn oscillators_stay_in_range() {
        let close: Vec<f64> = (0..200).map(|i| 50.0 + ((i * 37) % 23) as f64).collect();
        let (high, low, close, volume) = columns(&close);
        let cols = Columns {
            time: &close,
            open: &close,
            high: &high,
            low: &low,
            close: &close,
            volume: &volume,
        };
        for (id, params, lo, hi) in [
            ("rsi", vec![0.0, 14.0], 0.0, 100.0),
            ("stoch", vec![14.0, 1.0, 3.0], 0.0, 100.0),
            ("mfi", vec![14.0], 0.0, 100.0),
            ("willr", vec![14.0], -100.0, 0.0),
            ("stochrsi", vec![0.0, 14.0, 14.0, 3.0, 3.0], 0.0, 100.0),
            ("aroon", vec![14.0], 0.0, 100.0),
            ("cmf", vec![20.0], -1.0, 1.0),
        ] {
            for v in compute(id, &params, &cols).unwrap()[0]
                .iter()
                .filter(|v| v.is_finite())
            {
                assert!((lo..=hi).contains(v), "{id} {v}");
            }
        }
    }

    #[test]
    fn macd_histogram_is_line_minus_signal() {
        let close: Vec<f64> = (0..100).map(|i| (i as f64).sqrt()).collect();
        let (high, low, close, volume) = columns(&close);
        let cols = Columns {
            time: &close,
            open: &close,
            high: &high,
            low: &low,
            close: &close,
            volume: &volume,
        };
        let out = compute("macd", &[0.0, 12.0, 26.0, 9.0], &cols).unwrap();
        assert!(out[0][32].is_nan() && out[0][33].is_finite()); // 26 + 9 − 2 warm-up bars
        assert!((out[0][80] - (out[1][80] - out[2][80])).abs() < 1e-12);
    }

    /// Time, high, low, close and volume of a wavy daily series.
    type Wavy = (Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>);
    fn wavy() -> Wavy {
        let close: Vec<f64> = (0..300)
            .map(|i| 100.0 + (i as f64 / 9.0).sin() * 6.0 + ((i * 13) % 7) as f64 * 0.3)
            .collect();
        let high = close
            .iter()
            .enumerate()
            .map(|(i, v)| v + 0.5 + (i % 3) as f64 * 0.4)
            .collect();
        let low = close
            .iter()
            .enumerate()
            .map(|(i, v)| v - 0.5 - (i % 4) as f64 * 0.3)
            .collect();
        let volume = (0..300).map(|i| 5.0 + (i % 11) as f64).collect();
        let time = (0..300).map(|i| i as f64 * 86_400e6).collect();
        (time, high, low, close, volume)
    }

    #[test]
    fn bollinger_percent_b_and_width_follow_the_bands() {
        let (time, high, low, close, volume) = wavy();
        let cols = Columns {
            time: &time,
            open: &close,
            high: &high,
            low: &low,
            close: &close,
            volume: &volume,
        };
        let p = [0.0, 20.0, 2.0];
        let bb = compute("bb", &p, &cols).unwrap();
        let pct = &compute("bbpct", &p, &cols).unwrap()[0];
        let bbw = &compute("bbw", &p, &cols).unwrap()[0];
        for i in [100, 200, 299] {
            let (basis, upper, lower) = (bb[0][i], bb[1][i], bb[2][i]);
            assert!((pct[i] - (close[i] - lower) / (upper - lower)).abs() < 1e-12);
            assert!((bbw[i] - 100.0 * (upper - lower) / basis).abs() < 1e-9);
        }
        assert!(pct[18].is_nan() && pct[19].is_finite());
    }

    #[test]
    fn accumulation_distribution_sums_what_cmf_averages() {
        let (time, high, low, close, volume) = wavy();
        let cols = Columns {
            time: &time,
            open: &close,
            high: &high,
            low: &low,
            close: &close,
            volume: &volume,
        };
        let ad = &compute("ad", &[], &cols).unwrap()[0];
        let cmf = &compute("cmf", &[20.0], &cols).unwrap()[0];
        // A/D gained over the last 20 bars, over their volume, is CMF(20).
        let i = 250;
        let volume_sum: f64 = volume[i - 19..=i].iter().sum();
        assert!(((ad[i] - ad[i - 20]) / volume_sum - cmf[i]).abs() < 1e-9);
    }

    #[test]
    fn historical_volatility_is_annualised_by_bar_spacing() {
        // Log returns alternate ±r: their population deviation is r.
        let r = 0.01_f64;
        let close: Vec<f64> = (0..40)
            .map(|i| if i % 2 == 0 { 100.0 } else { 100.0 * r.exp() })
            .collect();
        let daily: Vec<f64> = (0..40).map(|i| i as f64 * 86_400e6).collect();
        let hourly: Vec<f64> = (0..40).map(|i| i as f64 * 3_600e6).collect();
        for (time, per_year) in [(&daily, 365.0_f64), (&hourly, 365.0 * 24.0)] {
            let cols = Columns {
                time,
                open: &close,
                high: &close,
                low: &close,
                close: &close,
                volume: &close,
            };
            let hv = &compute("hv", &[10.0], &cols).unwrap()[0];
            assert!(hv[9].is_nan());
            assert!(
                (hv[30] - 100.0 * r * per_year.sqrt()).abs() < 1e-9,
                "{per_year}"
            );
        }
    }

    #[test]
    fn split_outputs_never_overlap() {
        let (time, high, low, close, volume) = wavy();
        let cols = Columns {
            time: &time,
            open: &close,
            high: &high,
            low: &low,
            close: &close,
            volume: &volume,
        };
        for (id, params) in [("ao", vec![5.0, 34.0]), ("supertrend", vec![10.0, 3.0])] {
            let out = compute(id, &params, &cols).unwrap();
            for (i, (a, b)) in out[0].iter().zip(&out[1]).enumerate().skip(60) {
                assert!(a.is_finite() != b.is_finite(), "{id} at {i}");
            }
        }
        let ao = compute("ao", &[5.0, 34.0], &cols).unwrap();
        let value = |i: usize| {
            if ao[0][i].is_finite() {
                ao[0][i]
            } else {
                ao[1][i]
            }
        };
        assert!((100..300).all(|i| ao[0][i].is_finite() == (value(i) >= value(i - 1))));
    }

    #[test]
    fn obv_accumulates_signed_volume() {
        let close = [1.0, 2.0, 2.0, 1.0];
        let cols = Columns {
            time: &close,
            open: &close,
            high: &close,
            low: &close,
            close: &close,
            volume: &[5.0, 3.0, 4.0, 2.0],
        };
        assert_eq!(
            compute("obv", &[], &cols).unwrap()[0],
            vec![0.0, 3.0, 3.0, 1.0]
        );
    }
}
