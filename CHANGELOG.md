# Changelog

The API is not frozen before 1.0: minor versions may change it, and this file says how.

## Unreleased

Engine (`chart-engine`):
- Candle wick colours of their own: `wickUpColor` / `wickDownColor` (null = the body colour).
- `watermark` chart option and `setWatermark()`: large faint text in the main pane, such as the
  symbol and interval.
- A fully transparent theme `grid` colour (`'transparent'` is now understood) turns the grid off.
- `CandleLayer.setBarColors()`: paint single bars in their own colour, keyed by bar time.

Compute (`chart-compute`):
- ABI 2: named inputs. An indicator lists the columns it reads in `meta` (`inputs`, e.g.
  `["close", "buy_volume", "open_interest"]`) and receives exactly those; `STANDARD_INPUTS` names
  the conventional columns. Hosts pass columns as an object of named arrays; the six-columns-in-one-
  array form still works. ABI 1 modules load unchanged. `missingInputs()` says what a host lacks.
- Rust SDK for indicator modules (`sdk/rust`, crate `bathy-indicator`): list the indicators, call
  `export_module!`, and the WebAssembly exports are written for you.
- `examples/orderflow`: a complete module built with it (volume delta, cumulative delta, open
  interest against price), and `WRITING_INDICATORS.md`, a guide to writing one.
- Output styles `markers` (signals: an arrow under the bar for positive values, over it for
  negative ones, with optional short text) and `barColor` (paints the bar `colors[value]`). The
  example module gains `absorption` (markers) and `imbalance-bars` (bar colours).
- Sandbox limits (`DEFAULT_LIMITS`, `limits` option): modules above 2 MB are refused, and memory
  is capped at 256 MB by writing the cap into the module's memory section before compiling. A
  module that traps fails that call only; the next call gets a fresh instance.
- Incremental compute: `from` on `compute` and on jobs returns only the newest values. Indicators
  may declare a `window` in `meta` (ABI 2); those are computed over just the bars the newest
  values depend on, and `tailStart()` tells a host how many bars to send. Windows declared for
  17 built-in indicators and 4 of the example's.
- Standard inputs `buy_quote_volume` and `sell_quote_volume`: taker buy / sell value in quote units.

## 0.1.0 (2026-12-15)

First release, published on npm as `bathy-chart` and `bathy-compute`.

Engine (`chart-engine`):
- WebGL2 renderer with GPU-side view transforms: candles, histograms, lines, bands, cells
  (footprints, profiles), circles, markers, price levels, avatar stacks and order-book heat maps.
- Bar styles: candles, hollow candles, OHLC bars, Heikin Ashi, line, area and baseline (fills
  computed per pixel, split exactly where the line crosses the base).
- Compared series (`compare: true` on any layer): on a percent scale each is drawn relative to its
  own first visible value, so symbols of any price level share one axis.
- Time gaps (`setTimeGaps`, `gapsFromBars`): closed sessions, weekends and holidays are left
  out of the axis, so bars on either side meet; panning and zooming keep bar widths across them.
- `SharedContext`: any number of charts on a page draw through one WebGL2 context (browsers
  keep about 16), with programs compiled once.
- One continuous time axis over any number of panes; per-pane price scales: linear, logarithmic
  and percentage; price axis on the right or left.
- Time zone and locale for axis labels; calendar-aware month and year ticks.
- Heat maps beyond the GPU texture size (tiled), and a ring of columns for live data
  (`appendColumn`).
- 65 drawing tools (lines, channels, pitchforks, Fibonacci and Gann tools, harmonic and
  Elliott wave patterns, shapes, text, brushes, measurements, long/short positions), on any pane
  with an id; position and order lines with draggable take profit / stop loss.
- Mouse, wheel and touch interaction with eased zoom and inertia.
- Library build: one ES module with source map and type declarations (`npm run build`).

Compute (`chart-compute`):
- Indicator runtime in dependency-free Rust compiled to WebAssembly, run in a worker, with a
  versioned module ABI for third-party indicators.
- Library build that bundlers turn into a worker chunk and a `.wasm` asset (`npm run build`).
