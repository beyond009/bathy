# Writing an indicator module

An indicator module is a WebAssembly binary that bathy-compute loads next to the built-in
indicators. It describes its indicators in JSON (`meta`), and computes them over columns of
bar data. Anything that compiles to WebAssembly works; the Rust SDK in `sdk/rust`
(`bathy-indicator`) writes the exports for you, and `examples/orderflow` is a complete module
built with it.

## The rules

- **Pure.** A module gets no imports: no network, no clock, no randomness, no host calls. A
  module that imports anything is refused. Each call starts from the inputs alone.
- **Columns in, columns out.** An indicator names the columns it reads (`inputs`) and returns
  one value per bar for each of its `outputs`. `NaN` means "no value at this bar" (warm-up,
  missing data); never write `0` for a value you do not have.
- **Validated.** The host checks `meta` strictly and checks every output's length; a module
  that fails is not loaded, an indicator that fails is not drawn. Calls that run too long are
  stopped (10 s by default) and the worker restarted.
- **Small.** A module may be 2 MB at most and its memory may grow to 256 MB (the host's
  defaults). Past that, allocations fail; a call that panics or runs out fails on its own and
  the next call gets a fresh instance, so do not rely on state kept between calls.

## Quick start with the Rust SDK

```sh
cp -r examples/orderflow my-module   # then rename the package in Cargo.toml
cd my-module
cargo test                            # the indicator functions run natively
cargo build --release --target wasm32-unknown-unknown
# → target/wasm32-unknown-unknown/release/my_module.wasm
```

The Rust toolchain needs the `wasm32-unknown-unknown` target
(`rustup target add wasm32-unknown-unknown`). Point the `bathy-indicator` dependency at this
repository (`git = "https://github.com/beyond009/bathy"`) or at a local copy of `sdk/rust`.

A module is three parts:

```rust
use bathy_indicator::{Columns, Indicator, Series, export_module};

// 1. What it offers: indicators, their inputs, parameters and outputs.
const META: &str = r##"{
  "abi": 2, "module": "my-module", "version": "0.1.0",
  "indicators": [{
    "id": "delta", "name": "Volume delta", "short": "Delta", "category": "orderflow",
    "placement": "pane", "inputs": ["buy_volume", "sell_volume"], "params": [],
    "outputs": [{ "key": "delta", "label": "Delta", "style": "histogram",
                  "color": "#3fb68b", "negativeColor": "#e5534b" }]
  }]
}"##;

// 2. The computation: columns arrive in `inputs` order; return one series per output.
fn delta(_params: &[f64], c: &Columns) -> Vec<Series> {
    let (buy, sell) = (c.get(0), c.get(1));
    vec![(0..c.len()).map(|i| buy[i] - sell[i]).collect()]
}

// 3. The exports: the SDK dispatches by id and checks the shapes.
static INDICATORS: &[Indicator] = &[Indicator { id: "delta", inputs: 2, outputs: 1, compute: delta }];
export_module!(META, INDICATORS);
```

`inputs` and `outputs` in the `Indicator` list must match the lengths in `meta`. Parameters
reach the function as `f64` values in `meta` order, already clamped to their declared range
(a `source` parameter as its index in `meta.sources`). In tests, `bathy_indicator::run` calls
an indicator the way the host does.

## Inputs

An indicator asks for columns by name; the conventional names are listed in
[README.md](README.md#input-columns) (`STANDARD_INPUTS` in code): prices and volume, volume
split by the side that started each trade (`buy_volume`, `sell_volume`), open interest,
funding, liquidations. A host documents which columns it offers, and may offer others. An
indicator asking for a column the host does not have is not run.

The full `meta` format (parameters, output styles, offsets, fills, levels, ranges) is in
[README.md](README.md#abi-v2--writing-an-indicator-module).

## Signals and bar colours

Besides series on its own scale, an indicator can mark the price chart:

- a `markers` output returns `1` (arrow under the bar), `-1` (arrow over it) or `0` (nothing) per
  bar, e.g. the example's `absorption`;
- a `barColor` output returns an index into its `colors`, or `NaN` to leave the bar alone, e.g.
  the example's `imbalance-bars`.

A host draws markers beside the bars (bathy-chart's `MarkersLayer`, pointing at each bar's
high or low) and passes bar colours to `CandleLayer.setBarColors()`:

```ts
const palette = meta.indicators.find((i) => i.id === 'imbalance-bars')!.outputs[0].colors!;
const [sides] = result.outputs;
const colors = new Map<number, string>();
sides.forEach((k, i) => {
  if (Number.isInteger(k) && palette[k]) colors.set(time[i], palette[k]);
});
candles.setBarColors(colors);
```

## Windows: recomputing only the newest bars

If each value of an indicator depends only on the last few bars, say so with `window`: the host
can then recompute just the newest values when a bar changes, from a short tail of the data.
`window` is `bars` plus the sum of the int parameters it names:

```json
"window": { "bars": 1, "params": ["length"] }
```

reads "value i depends on bars i - length .. i". In the example module, `delta` and
`imbalance-bars` look at one bar (`{ "bars": 1 }`), `oi-price` and `absorption` at `length` + 1
bars. `cvd` declares none: a running sum depends on every bar before it.

Only declare a window that holds for every parameter value, and leave it out of anything with
state carried from the first bar (exponential averages, Wilder smoothing, running sums, bar
counts from the start). Check it the way `test/sandbox.test.ts` does: compute in full, compute
from a tail, and compare.

## Running a module in a page

```ts
import { ComputeClient, createComputeWorker, missingInputs } from 'bathy-compute';
import { Chart } from 'bathy-chart';

const compute = new ComputeClient({ createWorker: createComputeWorker });
const meta = await compute.loadModule('orderflow', { url: '/modules/orderflow.wasm' });

// Columns by name, one value per bar (µs times, as on the chart).
const columns = { time, buy_volume, sell_volume };
const cvd = meta.indicators.find((i) => i.id === 'cvd')!;
if (missingInputs(cvd, columns).length === 0) {
  const [result] = await compute.compute(columns, time.length, [
    { key: 'cvd', scriptId: 'orderflow:cvd', params: { reset: 0 } },
  ]);
  if ('outputs' in result) {
    const series = result.outputs[0];
    const pane = chart.addPane({ weight: 1 });
    pane
      .addLine({ color: cvd.outputs[0].color })
      .setData(Array.from(series, (value, i) => ({ time: time[i], value })).filter((p) => !Number.isNaN(p.value)));
  }
}
```

`ComputeModule` (`ComputeModule.load(bytes)`) runs the same module on the calling thread,
without a worker: in tests, in Node, or on a server.

On a live update, ask only for the newest values: `{ key, scriptId, params, from: len - 1 }`
returns one value per output. With `tailStart` the page can also send just the bars the
indicator's window needs (see "Incremental compute" in the README).

## Other languages

Any language that compiles to a WebAssembly module without imports can implement the ABI
directly: the exports are listed in [README.md](README.md#abi-v2--writing-an-indicator-module),
and `sdk/rust/src/lib.rs` is a short reference. Watch for runtimes that import from the host
by default (allocators, `console.log`, `abort`); they have to be turned off.
