# chart-engine

A WebGL2 financial chart engine for dense order-flow views: candles, footprints,
order-book heatmaps, volume profiles and indicator panes on one continuous time axis.

Status: early, API not frozen. Part of **Bathy** (MIT): it is developed inside the SealHelm
repository but has no dependency on the app. The npm package name is set at the first release.

## Why another chart engine

General chart libraries are built around candles and lines drawn with Canvas2D, with a
time axis that packs bars by index. Order-flow tools need different things:

- **Dense 2D data.** A book heatmap is a time × price grid with hundreds of thousands of
  cells. Here it is a float texture coloured in a fragment shader, so the cost is per screen
  pixel, not per cell.
- **A real time axis.** Time is continuous (µs since epoch). Missing data leaves a visible
  hole instead of moving yesterday next to now, and every layer is addressed in time,
  which is what data loaders already use. Markets that close can leave the closed hours
  out of the axis (`setTimeGaps`), so sessions sit next to each other like on an index axis.
- **Cheap interaction.** Data is uploaded once, as offsets from a per-layer origin.
  The scales give affine transforms, so panning and zooming only change shader uniforms.
  Layers draw only their visible slice (binary search over time-sorted instances).
- **Render primitives, not chart types.** Indicators produce generic layers (rects, cells
  with labels, lines, histograms, heatmaps). What a footprint row or a GEX bucket *means*
  stays in the application or a future indicator runtime.

## Architecture

```
Chart ─ TimeScale (shared)                      Canvas2D overlay: axes, labels, crosshair
  └─ Pane[] ─ PriceScale per id ('right' = visible axis, others = overlay scales)
       └─ Layer[] ─ CandleLayer · HistogramLayer · LineLayer · CellsLayer · HeatmapLayer
                       │
                       └─ GPU batches: RectBatch (instanced rects) · LineBatch (instanced
                          segments, AA) · HeatmapTexture (R32F grid, tiled past MAX_TEXTURE_SIZE, + palette)
```

- One instanced rect program draws candle bodies and wicks, volume bars, footprint and
  profile cells and grid lines. Each instance carries minimum or fixed pixel widths, and
  its edges are snapped to device pixels.
- Rendering is on demand. Data, view and pointer changes schedule one animation frame.
- A lost WebGL context is recovered: layers drop GPU objects and rebuild them on the next draw.

## Usage

```ts
import { Chart, gapsFromBars, SharedContext } from 'bathy-chart';

const chart = new Chart(container, { earliest: historyStartMicros });
const candles = chart.main.addCandles({ interval: 60_000_000 });
candles.setData(bars);                       // [{ time (µs), open, high, low, close }]
candles.update(liveBar);                     // same time replaces, later time appends
candles.setOptions({ style: 'heikinAshi' }); // or hollow, bars, line, area, baseline

const volume = chart.main.addHistogram({ interval: 60_000_000, scaleId: 'volume' });
chart.main.scale('volume', { top: 0.82, bottom: 0 });

const heat = chart.main.addHeatmap({ gamma: 0.7 });
heat.setGrid({ time, columnWidth, price, rowHeight, columns, rows, values });
heat.setColumn(columns - 1, latestSnapshot); // live book column
heat.appendColumn(nextSnapshot); // a new column: the oldest drops off, only this one is uploaded

const flow = chart.addPane({ weight: 1 });
flow.addLine({ color: '#60a5fa', axisLabel: true }).setData(cvd);

// Markets with sessions: leave closed hours, weekends and holidays out of the axis.
chart.setTimeGaps(gapsFromBars(bars.map((b) => b.time), 60_000_000));

const spy = chart.main.addLine({ compare: true, color: '#f0b90b', label: 'SPY' });
spy.setData(spyCloses);                      // on a percent scale: relative to its own first bar in view
chart.main.setScaleMode('percent');

// Many charts on one page: browsers keep about 16 WebGL contexts, so let them share one.
const context = SharedContext.page();
const charts = containers.map((el) => new Chart(el, { context }));

chart.on('viewport', ({ range, source }) => loadData(range)); // drive data loading
chart.on('crosshair', (e) => updateLegend(e));
chart.on('click', (e) => placeAnchor(e.time));
```

Interaction: drag to pan (a vertical drag switches the price axis to manual); wheel or pinch to
zoom around the cursor; Shift+wheel is left to the page. Drag or wheel on the price axis to
scale prices, and drag the time axis to scale time. Double-click a pane or axis to auto-fit.
Double-click the time axis to return to the latest data.

## Development

```bash
npm install
npm run dev      # demo with synthetic data: http://127.0.0.1:5173 (see the header for frame stats)
npm run check    # format check + typecheck + lint + unit tests
npm run build    # dist/lib: one ES module + source map, and type declarations; checks the exports
npm run format   # Prettier, the code style (120 columns)
npm run test:visual                    # gestures and the pan benchmark on the demo page, in headless Chromium
npm run visual:compare -- origin/main  # the same gestures on that ref and on the working tree: which steps differ
```

The demo builds 10k–500k one-minute candles with volume, VWAP, a 2000×400 book heatmap, footprint
cells and a CVD/delta pane. **Benchmark pan** moves the view for 300 frames and reports
frame intervals and CPU time per frame.

Measured with headless Chromium on SwiftShader (software GL, no GPU), 100k bars, 1400×860:
pan stays at 60 fps (frame p95 17.6 ms, 0 dropped), and CPU time per frame is 0.3 ms p50 /
0.5 ms p95. On an Apple M3 Max at 5120×2880, panning a full screen of footprint numbers stays
at 60 fps with about 4.5 ms of main-thread time per frame, most of it Canvas2D text.

## Roadmap

Done: level of detail for wide views, drawing tools (trend lines, Fibonacci, Gann, patterns,
positions and more), markers, price levels, touch gestures, linked crosshairs. Indicators are
computed by [`chart-compute`](../chart-compute/README.md) in a worker.

Next:

- A stable, documented API and an npm release (the build exists: `npm run build`; the package still exports its sources).
- Text rendering on the GPU (SDF atlas) for footprint-heavy screens.
- More layer unit tests.
- Optional WebGPU backend.

## License

MIT, see [LICENSE](LICENSE).
