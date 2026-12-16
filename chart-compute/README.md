# chart-compute

Indicator computation for the Bathy chart engine (`chart-engine`). A dependency-free Rust core compiled
to WebAssembly, run in a Web Worker behind a small public ABI.

- **Built-in indicators** (`src/catalog.rs`): SMA, EMA, WMA, HMA, VWMA, SuperTrend,
  Parabolic SAR, Ichimoku Cloud, Aroon, ADX/DMI; Bollinger Bands, %B and BandWidth, Keltner and Donchian Channels,
  ATR, Historical Volatility; RSI, MACD, Stochastic, Stoch RSI, CCI, Williams %R,
  ROC, Momentum, Awesome Oscillator; MFI, OBV, Chaikin Money Flow,
  Accumulation/Distribution. TradingView conventions (SMA-seeded EMA/RMA, Wilder
  smoothing, population standard deviation). Historical Volatility is annualised
  from the candles' own spacing over 365 days (crypto trades every day).
- **TypeScript runtime** (`ts/`): validates modules, runs them in a worker with a
  time budget, and isolates failures per indicator.
- **The ABI is the extension point.** The built-in module is its reference
  implementation; community modules implement the same contract and load through
  the same client, worker and validation.

## Layout

| Path | What |
|---|---|
| `src/ta.rs` | TA primitives on `f64` columns (sma, ema, rma, wma, stdev, rsi, atr, …) |
| `src/catalog.rs` | Built-in module: `META` JSON and compute dispatch |
| `src/lib.rs` | ABI exports |
| `ts/abi.ts` | `meta` types and strict validation |
| `ts/module.ts` | Instantiates a module (no imports allowed) and calls it safely |
| `ts/protocol.ts`, `ts/worker.ts`, `ts/client.ts` | Worker protocol, worker entry, main-thread client |
| `ts/builtin.ts` | Built-in meta, available synchronously (generated from the WASM) |

## Build and test

Requires Rust 1.95 with the `wasm32-unknown-unknown` target (pinned by `rust-toolchain.toml`).

```sh
npm run build:wasm   # cargo build → dist/chart_compute.wasm, then dist/builtin-meta.ts
npm test             # TS runtime against the real WASM
cargo test           # Rust unit tests
npm run check        # fmt, clippy -D warnings, tests, wasm build, typecheck, lint
npm run build        # lib/: JS + declarations + the WASM, then a Vite app bundles it (worker and .wasm as assets)
```

`lib/` keeps the source layout (`lib/ts/*.js`, `lib/dist/`), so the worker and the WebAssembly module are
found with `new URL(…, import.meta.url)`, which bundlers (Vite, webpack 5, Rollup) turn into assets.
`scripts/consumer` is that app; open its build (`npx vite preview --outDir lib-consumer`) to see an SMA
computed in the worker.

The frontend Docker image builds the WASM in a Rust stage; nothing generated is committed.

## ABI v2 — writing an indicator module

A module is a WebAssembly binary with **no imports** (no network, DOM or host
calls) that exports `memory` and:

| Export | Signature | Meaning |
|---|---|---|
| `cc_abi_version` | `() -> u32` | `2` (modules built for ABI 1 still load) |
| `cc_alloc` | `(bytes: usize) -> *mut u8` | 8-byte aligned buffer for the host |
| `cc_free` | `(ptr, bytes)` | Release a `cc_alloc` buffer |
| `cc_meta_ptr`, `cc_meta_len` | `() -> *const u8`, `() -> usize` | UTF-8 JSON describing the module |
| `cc_compute` | see below | Run one indicator |

```text
cc_compute(id_ptr, id_len, params, n_params, input, len, output, n_outputs) -> i32
```

- `input`: one `f64` column of `len` values per entry of the indicator's `inputs`, back to
  back in that order. Without `inputs` the columns are the classic six: time (µs since epoch),
  open, high, low, close, volume.
- `params`: `n_params` `f64` values in `meta` order; a `source` parameter is its
  index in `meta.sources`. Values arrive clamped to the declared range.
- `output`: write `n_outputs` columns of `len` values in `meta` order. `NaN` means
  "no value" (warm-up, gaps); non-finite values are treated as `NaN`.
- Return the number of outputs written, or `-1` unknown id, `-2` output count
  mismatch, `-3` bad arguments.

### `meta` JSON

```json
{
  "abi": 2, "module": "community", "version": "1.0.0",
  "sources": ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"],
  "indicators": [{
    "id": "my-rsi", "name": "My RSI", "short": "mRSI", "category": "momentum",
    "inputs": ["time", "open", "high", "low", "close", "volume"],
    "placement": "pane",
    "params": [ { "key": "length", "label": "Length", "kind": "int", "default": 14, "min": 1, "max": 500 },
                { "key": "source", "label": "Source", "kind": "source", "default": "close" } ],
    "outputs": [ { "key": "value", "label": "RSI", "style": "line", "color": "#a78bfa" } ],
    "levels": [ { "value": 70 }, { "value": 30 } ],
    "range": { "min": 0, "max": 100 }
  }]
}
```

| Field | Notes |
|---|---|
| `inputs` | Columns the indicator reads, in the order it receives them (default: the classic six). At most 16; lower-case names |
| `placement` | `overlay` (on the candles' price scale) or `pane` (own pane) |
| `params[].kind` | `int` / `float` (with `min`, `max`, `default`, optional `step`) or `source` |
| `outputs[].style` | `line`, `histogram` (`negativeColor` colours negative bars) or `dots` (one dot per bar, e.g. Parabolic SAR; dots do not stretch a pane's scale): series on the indicator's scale. `markers` and `barColor` mark the price chart instead, see below |
| `outputs[].text`, `negativeText` | `markers` only: a label of at most 12 characters beside the arrow |
| `outputs[].colors` | `barColor` only: 1 to 8 colours the values index into |
| `outputs[].offset` | optional `{ bars, param?, scale? }`: draw value i at bar i + `bars` + `scale` × the int parameter `param` (Ichimoku spans ahead of and behind price); past the last bar it continues at the bar spacing |
| `fills` | `{ from, to, color, opacity, twoTone? }` — shaded area between two outputs with the same offset; `twoTone` uses `to`'s colour where `to` is on top |
| `levels` | Horizontal reference lines |
| `range` | Values a pane always shows (e.g. 0–100) |
| `window` | optional `{ bars, params? }`: each value depends only on the last `bars` + (sum of the int parameters named) bars, which lets a host recompute just the newest values (see below) |

Signals and bar colours:

- `markers`: a positive value puts an arrow under the bar pointing up (`color`, `text`), a
  negative value an arrow over it pointing down (`negativeColor`, `negativeText`); `0` and `NaN`
  mark nothing. Return `1` / `-1` / `0`.
- `barColor`: the bar's candle is painted `colors[value]` (body and wick); `NaN` or an index
  outside the list leaves the bar as it is. With bathy-chart, `CandleLayer.setBarColors()`.

Neither stretches a scale, and fills join only line, histogram and dots outputs.

Ids are lowercase (`[a-z0-9_.-]`), keys are identifiers, colours are `#rrggbb`.
`ts/abi.ts` (`parseMeta`) is the authoritative validator; a module that fails it is
not loaded.

### Input columns

An indicator asks for columns by name and gets exactly those. These names are conventional
(`STANDARD_INPUTS` in `ts/abi.ts`); a host documents which it offers and may offer others. An
indicator that asks for a column the host lacks is not run (`missingInputs` tells which). Missing
values inside a column are `NaN`, never `0`.

| Name | Meaning |
|---|---|
| `time` | Bar open time, µs since the Unix epoch |
| `open`, `high`, `low`, `close` | Prices |
| `volume`, `quote_volume` | Traded volume (base units), traded value (quote units) |
| `trades` | Number of trades |
| `buy_volume`, `sell_volume` | Volume of trades initiated by buyers / sellers (takers), base units |
| `buy_quote_volume`, `sell_quote_volume` | Value of those trades, quote units |
| `open_interest` | Open interest at the bar close, base units |
| `funding_rate` | Funding rate in force at the bar close (0.0001 = 0.01 %) |
| `liquidations_long`, `liquidations_short` | Value of long / short positions liquidated during the bar, quote units |

On the host side, `ComputeModule.compute` and `ComputeClient.compute` take the columns as an
object of named arrays (`{ close, buy_volume, … }`), or, for indicators that read only the
classic six, as one array holding them back to back.

### Incremental compute

When a new bar arrives, or the last one changes, a host only needs the newest values. Pass
`from` (`ComputeModule.compute(…, { from })`, or `from` on a `ComputeJob`) to get the values of
bars `from`.. only. An indicator that declares a `window` is then computed over just the bars
those values depend on; one without a window (anything that carries state from the first bar,
such as EMA, RSI or a cumulative sum) is computed in full and cut, so the answer is the same as a
full compute (up to floating-point rounding, where an indicator keeps a running sum). To send less data to the worker as well, ask `tailStart(indicator,
params, from, meta)` for the first bar needed, pass `columns[start..]` and `from - start`.

Declare a window only when it holds for every parameter value: overstating it is safe,
understating it gives wrong values. A test in `test/sandbox.test.ts` checks every windowed
indicator of the built-in and example modules against a full compute.

### Limits

Modules are untrusted, so the host caps them (`DEFAULT_LIMITS`, changeable per client with
`limits`):

| Limit | Default | When exceeded |
|---|---|---|
| Module size | 2 MB | Not loaded |
| Memory | 256 MB | Written into the module as its memory maximum before it is compiled: an allocation past it fails inside the module, and the call reports `out of memory` or `module crashed (hit the … memory limit)` |
| Bars per call | 200 000 (`MAX_BARS`) | The call is refused |
| `meta` size | 1 MB | Not loaded |
| Time per call | 10 s (`timeoutMs`) | The worker is stopped and restarted with the same modules |

A module that traps (a Rust panic, an out-of-memory abort) fails that call only; the next call
runs on a fresh instance of it. A compiled `WebAssembly.Module` given to `ComputeModule.load` is
trusted and not limited.

### How studies refer to indicators

A chart study stores `scriptId: "<module>:<indicator>"` (e.g. `builtin:rsi`) with
its parameters as `p:<key>` and colours as `c:<output>`. Unknown modules are kept
untouched in saved settings, so a study survives until its module is available.
Settings panels, legends and chart layers are generated from `meta`; adding an
indicator needs no UI code.

### Writing one

[WRITING_INDICATORS.md](WRITING_INDICATORS.md) walks through a module built with the Rust SDK
(`sdk/rust`, crate `bathy-indicator`); `examples/orderflow` is a complete one: volume delta,
cumulative delta, open interest against price, absorption signals and imbalance bar colours,
reading order-flow columns.

### Not yet

Publishing, versioning and review of modules are left to the host application; a script
language that compiles to this ABI is not planned yet.

## License

MIT, see [LICENSE](LICENSE).
