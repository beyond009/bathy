//! Technical-analysis primitives on `f64` columns.
//!
//! Conventions follow TradingView so values match what traders expect:
//! EMA and RMA (Wilder) are seeded with an SMA of the first `n` values,
//! standard deviation is the population form, and `NaN` means "no value".
//! Inputs may start with a run of `NaN` (the warm-up of an upstream study);
//! every helper starts counting at the first finite value.

pub type Series = Vec<f64>;

fn first_finite(src: &[f64]) -> usize {
    src.iter().position(|v| v.is_finite()).unwrap_or(src.len())
}

fn nan(len: usize) -> Series {
    vec![f64::NAN; len]
}

/// Simple moving average over `n` values.
pub fn sma(src: &[f64], n: usize) -> Series {
    let mut out = nan(src.len());
    if n == 0 {
        return out;
    }
    let start = first_finite(src);
    let mut sum = 0.0;
    for i in start..src.len() {
        sum += src[i];
        if i >= start + n {
            sum -= src[i - n];
        }
        if i + 1 >= start + n {
            out[i] = sum / n as f64;
        }
    }
    out
}

/// Exponential smoothing with factor `alpha`, seeded by the SMA of the first `n` values.
fn smoothed(src: &[f64], n: usize, alpha: f64) -> Series {
    let mut out = nan(src.len());
    if n == 0 {
        return out;
    }
    let start = first_finite(src);
    if start + n > src.len() {
        return out;
    }
    let mut value = src[start..start + n].iter().sum::<f64>() / n as f64;
    out[start + n - 1] = value;
    for i in start + n..src.len() {
        value = alpha * src[i] + (1.0 - alpha) * value;
        out[i] = value;
    }
    out
}

/// Exponential moving average (alpha = 2 / (n + 1)).
pub fn ema(src: &[f64], n: usize) -> Series {
    smoothed(src, n, 2.0 / (n as f64 + 1.0))
}

/// Wilder's moving average (alpha = 1 / n), used by RSI, ATR and ADX.
pub fn rma(src: &[f64], n: usize) -> Series {
    smoothed(src, n, 1.0 / n.max(1) as f64)
}

/// Linearly weighted moving average (newest value weighs `n`).
pub fn wma(src: &[f64], n: usize) -> Series {
    let mut out = nan(src.len());
    if n == 0 {
        return out;
    }
    let start = first_finite(src);
    let norm = (n * (n + 1)) as f64 / 2.0;
    for i in (start + n).saturating_sub(1)..src.len() {
        if i + 1 < start + n {
            continue;
        }
        let mut sum = 0.0;
        for k in 0..n {
            sum += src[i - k] * (n - k) as f64;
        }
        out[i] = sum / norm;
    }
    out
}

/// Population standard deviation over `n` values.
pub fn stdev(src: &[f64], n: usize) -> Series {
    let mean = sma(src, n);
    let mut out = nan(src.len());
    for i in 0..src.len() {
        if !mean[i].is_finite() {
            continue;
        }
        let var = src[i + 1 - n..=i]
            .iter()
            .map(|v| (v - mean[i]).powi(2))
            .sum::<f64>()
            / n as f64;
        out[i] = var.max(0.0).sqrt();
    }
    out
}

fn window<F: Fn(&[f64]) -> f64>(src: &[f64], n: usize, f: F) -> Series {
    let mut out = nan(src.len());
    if n == 0 {
        return out;
    }
    let start = first_finite(src);
    for i in start..src.len() {
        if i + 1 >= start + n {
            out[i] = f(&src[i + 1 - n..=i]);
        }
    }
    out
}

pub fn highest(src: &[f64], n: usize) -> Series {
    window(src, n, |w| {
        w.iter().copied().fold(f64::NEG_INFINITY, f64::max)
    })
}
pub fn lowest(src: &[f64], n: usize) -> Series {
    window(src, n, |w| w.iter().copied().fold(f64::INFINITY, f64::min))
}
pub fn sum(src: &[f64], n: usize) -> Series {
    window(src, n, |w| w.iter().sum())
}

/// True range; the first bar uses high − low.
pub fn true_range(high: &[f64], low: &[f64], close: &[f64]) -> Series {
    (0..high.len())
        .map(|i| {
            let range = high[i] - low[i];
            if i == 0 {
                return range;
            }
            range
                .max((high[i] - close[i - 1]).abs())
                .max((low[i] - close[i - 1]).abs())
        })
        .collect()
}

pub fn atr(high: &[f64], low: &[f64], close: &[f64], n: usize) -> Series {
    rma(&true_range(high, low, close), n)
}

/// RSI with Wilder smoothing; 100 when there were no losses, 0 when there were no gains.
pub fn rsi(src: &[f64], n: usize) -> Series {
    let len = src.len();
    let mut up = nan(len);
    let mut down = nan(len);
    for i in 1..len {
        let change = src[i] - src[i - 1];
        if change.is_finite() {
            up[i] = change.max(0.0);
            down[i] = (-change).max(0.0);
        }
    }
    let (up, down) = (rma(&up, n), rma(&down, n));
    (0..len)
        .map(|i| {
            if !up[i].is_finite() || !down[i].is_finite() {
                return f64::NAN;
            }
            if down[i] == 0.0 {
                return if up[i] == 0.0 { 50.0 } else { 100.0 };
            }
            100.0 - 100.0 / (1.0 + up[i] / down[i])
        })
        .collect()
}

/// Stochastic %K before smoothing: where `src` sits within the high–low range of `n` bars.
pub fn stoch(src: &[f64], high: &[f64], low: &[f64], n: usize) -> Series {
    let (hh, ll) = (highest(high, n), lowest(low, n));
    (0..src.len())
        .map(|i| {
            let range = hh[i] - ll[i];
            if !range.is_finite() {
                f64::NAN
            } else if range == 0.0 {
                50.0
            } else {
                100.0 * (src[i] - ll[i]) / range
            }
        })
        .collect()
}

/// Hull moving average: WMA(2·WMA(n/2) − WMA(n), ⌊√n⌋).
pub fn hma(src: &[f64], n: usize) -> Series {
    let half = wma(src, (n / 2).max(1));
    let full = wma(src, n);
    let diff: Series = half.iter().zip(&full).map(|(h, f)| 2.0 * h - f).collect();
    wma(&diff, ((n as f64).sqrt().floor() as usize).max(1))
}

/// Volume-weighted moving average: Σ(src·volume) / Σvolume over `n` bars.
pub fn vwma(src: &[f64], volume: &[f64], n: usize) -> Series {
    let weighted: Series = src.iter().zip(volume).map(|(s, v)| s * v).collect();
    let (num, den) = (sum(&weighted, n), sum(volume, n));
    num.iter()
        .zip(&den)
        .map(|(a, b)| if *b > 0.0 { a / b } else { f64::NAN })
        .collect()
}

/// `src` minus its value `n` bars back.
pub fn change(src: &[f64], n: usize) -> Series {
    (0..src.len())
        .map(|i| {
            if i >= n {
                src[i] - src[i - n]
            } else {
                f64::NAN
            }
        })
        .collect()
}

/// Rate of change in percent against the value `n` bars back.
pub fn roc(src: &[f64], n: usize) -> Series {
    (0..src.len())
        .map(|i| {
            if i < n || src[i - n] == 0.0 {
                f64::NAN
            } else {
                100.0 * (src[i] - src[i - n]) / src[i - n]
            }
        })
        .collect()
}

/// Close location value times volume: the money flow volume of Chaikin's A/D and CMF
/// (0 when the bar has no range).
pub fn money_flow_volume(high: &[f64], low: &[f64], close: &[f64], volume: &[f64]) -> Series {
    (0..close.len())
        .map(|i| {
            let range = high[i] - low[i];
            if range == 0.0 {
                0.0
            } else {
                ((close[i] - low[i]) - (high[i] - close[i])) / range * volume[i]
            }
        })
        .collect()
}

/// SuperTrend (TradingView `ta.supertrend`): the trailing band and the direction,
/// −1 while the trend is up (price above the lower band), 1 while it is down.
pub fn supertrend(
    high: &[f64],
    low: &[f64],
    close: &[f64],
    factor: f64,
    n: usize,
) -> (Series, Series) {
    let len = close.len();
    let range = atr(high, low, close, n);
    let (mut line, mut dir) = (nan(len), nan(len));
    let (mut upper_prev, mut lower_prev, mut line_prev) = (f64::NAN, f64::NAN, f64::NAN);
    for i in 0..len {
        if !range[i].is_finite() {
            continue;
        }
        let mid = (high[i] + low[i]) / 2.0;
        let (mut upper, mut lower) = (mid + factor * range[i], mid - factor * range[i]);
        let first = !line_prev.is_finite();
        if !first {
            if !(lower > lower_prev || close[i - 1] < lower_prev) {
                lower = lower_prev;
            }
            if !(upper < upper_prev || close[i - 1] > upper_prev) {
                upper = upper_prev;
            }
        }
        let d = if first {
            1.0
        } else if line_prev == upper_prev {
            if close[i] > upper { -1.0 } else { 1.0 }
        } else if close[i] < lower {
            1.0
        } else {
            -1.0
        };
        line[i] = if d < 0.0 { lower } else { upper };
        dir[i] = d;
        (upper_prev, lower_prev, line_prev) = (upper, lower, line[i]);
    }
    (line, dir)
}

/// Aroon up and down: 100 · (n − bars since the highest high / lowest low of the last n + 1 bars) / n.
/// Ties count from the most recent bar.
pub fn aroon(high: &[f64], low: &[f64], n: usize) -> (Series, Series) {
    let len = high.len();
    let (mut up, mut down) = (nan(len), nan(len));
    for i in n..len {
        let (mut hi, mut lo) = (i, i);
        for k in (i - n..=i).rev() {
            if high[k] > high[hi] {
                hi = k;
            }
            if low[k] < low[lo] {
                lo = k;
            }
        }
        up[i] = 100.0 * (n - (i - hi)) as f64 / n as f64;
        down[i] = 100.0 * (n - (i - lo)) as f64 / n as f64;
    }
    (up, down)
}

/// Parabolic SAR, a port of TradingView's reference implementation of `ta.sar`
/// (first trend from the first two closes; the stop never enters the last two bars).
pub fn sar(high: &[f64], low: &[f64], close: &[f64], start: f64, inc: f64, max: f64) -> Series {
    let len = close.len();
    let mut out = nan(len);
    if len < 2 {
        return out;
    }
    let (mut result, mut extreme, mut accel, mut below) = (0.0, 0.0, start, false);
    for i in 1..len {
        let mut first_bar = false;
        if i == 1 {
            below = close[1] > close[0];
            (extreme, result) = if below {
                (high[1], low[0])
            } else {
                (low[1], high[0])
            };
            first_bar = true;
            accel = start;
        }
        result += accel * (extreme - result);
        if below && result > low[i] {
            first_bar = true;
            below = false;
            result = high[i].max(extreme);
            extreme = low[i];
            accel = start;
        } else if !below && result < high[i] {
            first_bar = true;
            below = true;
            result = low[i].min(extreme);
            extreme = high[i];
            accel = start;
        }
        if !first_bar {
            if below && high[i] > extreme {
                extreme = high[i];
                accel = (accel + inc).min(max);
            } else if !below && low[i] < extreme {
                extreme = low[i];
                accel = (accel + inc).min(max);
            }
        }
        if below {
            result = result.min(low[i - 1]);
            if i > 1 {
                result = result.min(low[i - 2]);
            }
        } else {
            result = result.max(high[i - 1]);
            if i > 1 {
                result = result.max(high[i - 2]);
            }
        }
        out[i] = result;
    }
    out
}

/// Midpoint of the highest high and lowest low of `n` bars (Ichimoku's lines, Donchian basis).
pub fn midpoint(high: &[f64], low: &[f64], n: usize) -> Series {
    let (hh, ll) = (highest(high, n), lowest(low, n));
    hh.iter().zip(&ll).map(|(h, l)| (h + l) / 2.0).collect()
}

/// Price sources selectable as a `source` parameter, in ABI index order.
pub const SOURCES: [&str; 7] = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"];

pub fn source(index: usize, open: &[f64], high: &[f64], low: &[f64], close: &[f64]) -> Series {
    (0..close.len())
        .map(|i| match index {
            1 => open[i],
            2 => high[i],
            3 => low[i],
            4 => (high[i] + low[i]) / 2.0,
            5 => (high[i] + low[i] + close[i]) / 3.0,
            6 => (open[i] + high[i] + low[i] + close[i]) / 4.0,
            _ => close[i],
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn close(a: &[f64], b: &[f64]) -> bool {
        a.len() == b.len()
            && a.iter()
                .zip(b)
                .all(|(x, y)| (x.is_nan() && y.is_nan()) || (x - y).abs() < 1e-9)
    }
    const N: f64 = f64::NAN;

    #[test]
    fn moving_averages() {
        let src = [1.0, 2.0, 3.0, 4.0, 5.0];
        assert!(close(&sma(&src, 3), &[N, N, 2.0, 3.0, 4.0]));
        // EMA(3): alpha 0.5, seeded with SMA(1,2,3) = 2.
        assert!(close(&ema(&src, 3), &[N, N, 2.0, 3.0, 4.0]));
        // RMA(2): alpha 0.5, seed 1.5.
        assert!(close(&rma(&src, 2), &[N, 1.5, 2.25, 3.125, 4.0625]));
        // WMA(3) at 3: (1·1 + 2·2 + 3·3) / 6.
        assert!(close(
            &wma(&src, 3),
            &[N, N, 14.0 / 6.0, 20.0 / 6.0, 26.0 / 6.0]
        ));
    }

    #[test]
    fn skips_leading_nan_from_an_upstream_study() {
        let src = [N, N, 1.0, 2.0, 3.0];
        assert!(close(&sma(&src, 2), &[N, N, N, 1.5, 2.5]));
        assert!(close(
            &ema(&src, 2),
            &[N, N, N, 1.5, 2.0 / 3.0 * 3.0 + 1.0 / 3.0 * 1.5]
        ));
    }

    #[test]
    fn deviation_and_extremes() {
        let src = [2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0];
        assert!((stdev(&src, 8)[7] - 2.0).abs() < 1e-12); // textbook population example
        assert!(close(&highest(&[1.0, 3.0, 2.0], 2), &[N, 3.0, 3.0]));
        assert!(close(&lowest(&[1.0, 3.0, 2.0], 2), &[N, 1.0, 2.0]));
    }

    #[test]
    fn rsi_extremes_and_wilder_smoothing() {
        let rising: Vec<f64> = (0..20).map(f64::from).collect();
        assert_eq!(rsi(&rising, 14)[19], 100.0);
        let falling: Vec<f64> = (0..20).rev().map(f64::from).collect();
        assert_eq!(rsi(&falling, 14)[19], 0.0);
        // Gains 1, losses 1 alternating with n = 2: up and down RMA equal → RSI 50.
        let zigzag = [0.0, 1.0, 0.0, 1.0, 0.0, 1.0];
        assert!(rsi(&zigzag, 2)[5] > 50.0 && rsi(&zigzag, 2)[4] < 50.0);
        assert!(rsi(&zigzag, 2)[1].is_nan());
    }

    #[test]
    fn rsi_matches_a_hand_calculation() {
        // Changes 1..=14 sum to gains 3.34 and losses 1.40; the first RSI uses their simple
        // averages, the next applies one Wilder step with change 46.00 − 46.28 = −0.28.
        let closes = [
            44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03,
            45.61, 46.28, 46.28, 46.00,
        ];
        let r = rsi(&closes, 14);
        let (gain, loss) = (3.34 / 14.0, 1.40 / 14.0);
        assert!((r[14] - (100.0 - 100.0 / (1.0 + gain / loss))).abs() < 1e-9);
        let (gain, loss) = (gain * 13.0 / 14.0, (loss * 13.0 + 0.28) / 14.0);
        assert!((r[15] - (100.0 - 100.0 / (1.0 + gain / loss))).abs() < 1e-9);
        assert!(r[13].is_nan());
    }

    #[test]
    fn true_range_uses_previous_close() {
        let tr = true_range(&[10.0, 12.0], &[9.0, 11.0], &[9.5, 11.5]);
        assert_eq!(tr, vec![1.0, 2.5]); // gap up: high − previous close
    }

    #[test]
    fn hull_and_volume_weighted_averages() {
        let src: Vec<f64> = (1..=20).map(f64::from).collect();
        // A straight line: every WMA lags by (n − 1) / 3, and Hull removes the lag.
        let h = hma(&src, 9);
        assert!(h[10].is_finite() && h[9].is_nan()); // first value at 9 + ⌊√9⌋ − 2
        assert!((h[19] - 20.0).abs() < 1e-9);
        let v = vwma(&[1.0, 2.0, 4.0], &[1.0, 1.0, 2.0], 2);
        assert!(close(&v, &[N, 1.5, 10.0 / 3.0]));
        assert!(vwma(&[1.0, 2.0], &[0.0, 0.0], 2)[1].is_nan());
    }

    #[test]
    fn change_and_rate_of_change() {
        let src = [10.0, 11.0, 12.0, 9.0];
        assert!(close(&change(&src, 2), &[N, N, 2.0, -2.0]));
        assert!(close(&roc(&src, 2), &[N, N, 20.0, -100.0 * 2.0 / 11.0]));
        assert!(roc(&[0.0, 1.0], 1)[1].is_nan());
    }

    #[test]
    fn money_flow_volume_sign_follows_the_close_in_the_range() {
        let mfv = money_flow_volume(
            &[10.0, 10.0, 10.0],
            &[0.0, 0.0, 10.0],
            &[10.0, 2.5, 10.0],
            &[4.0, 4.0, 4.0],
        );
        assert!(close(&mfv, &[4.0, -2.0, 0.0]));
    }

    #[test]
    fn supertrend_flips_with_the_trend() {
        // Up for 40 bars, then down for 40: the line sits below price, then above it.
        let close: Vec<f64> = (0..80)
            .map(|i| {
                if i < 40 {
                    100.0 + i as f64
                } else {
                    180.0 - i as f64
                }
            })
            .collect();
        let high: Vec<f64> = close.iter().map(|c| c + 1.0).collect();
        let low: Vec<f64> = close.iter().map(|c| c - 1.0).collect();
        let (line, dir) = supertrend(&high, &low, &close, 3.0, 10);
        assert!(line[8].is_nan() && line[9].is_finite());
        assert_eq!(dir[35], -1.0);
        assert!(line[35] < close[35]);
        assert_eq!(dir[75], 1.0);
        assert!(line[75] > close[75]);
        // The lower band only rises while the trend is up.
        assert!((20..39).all(|i| line[i + 1] >= line[i]));
    }

    #[test]
    fn aroon_counts_bars_since_the_extremes() {
        let high = [1.0, 5.0, 2.0, 3.0, 6.0];
        let low = [1.0, 0.0, 2.0, 3.0, 4.0];
        let (up, down) = aroon(&high, &low, 3);
        assert!(up[2].is_nan());
        assert!(close(&up[3..], &[100.0 * 1.0 / 3.0, 100.0]));
        assert!(close(&down[3..], &[100.0 * 1.0 / 3.0, 0.0]));
    }

    #[test]
    fn parabolic_sar_trails_and_flips() {
        // Rising 30 bars, then falling: the stop sits under the lows, then over the highs.
        let close: Vec<f64> = (0..60)
            .map(|i| {
                if i < 30 {
                    100.0 + i as f64
                } else {
                    160.0 - i as f64
                }
            })
            .collect();
        let high: Vec<f64> = close.iter().map(|c| c + 0.5).collect();
        let low: Vec<f64> = close.iter().map(|c| c - 0.5).collect();
        let s = sar(&high, &low, &close, 0.02, 0.02, 0.2);
        assert!(s[0].is_nan());
        assert_eq!(s[1], low[0]); // first trend up: starts at the first low
        assert!((2..30).all(|i| s[i] <= low[i - 1] && s[i] < low[i]));
        assert!((2..29).all(|i| s[i + 1] > s[i])); // accelerating towards price
        assert!((40..60).all(|i| s[i] > high[i]));
        // By hand: bar 2 moves to 99.5 + 0.02 · (101.5 − 99.5) = 99.54 but may not pass the
        // low two bars back (99.5); the new high 102.5 raises the factor to 0.04 for bar 3.
        assert_eq!(s[2], 99.5);
        assert!((s[3] - (99.5 + 0.04 * (102.5 - 99.5))).abs() < 1e-12);
    }

    #[test]
    fn midpoint_of_the_range() {
        let m = midpoint(&[3.0, 5.0, 4.0], &[1.0, 2.0, 0.0], 2);
        assert!(close(&m, &[N, 3.0, 2.5]));
    }

    #[test]
    fn sources() {
        let s = source(5, &[0.0], &[3.0], &[1.0], &[2.0]);
        assert_eq!(s, vec![2.0]);
        assert_eq!(SOURCES[source_index("hlc3")], "hlc3");
    }
    fn source_index(name: &str) -> usize {
        SOURCES.iter().position(|s| *s == name).unwrap()
    }
}
