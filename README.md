# Bathy

[![bathy-chart on npm](https://img.shields.io/npm/v/bathy-chart?label=bathy-chart)](https://www.npmjs.com/package/bathy-chart)
[![bathy-compute on npm](https://img.shields.io/npm/v/bathy-compute?label=bathy-compute)](https://www.npmjs.com/package/bathy-compute)
[![CI](https://github.com/beyond009/bathy/actions/workflows/ci.yml/badge.svg)](https://github.com/beyond009/bathy/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A WebGL2 chart engine for dense order-flow views (candles, footprints, order-book heatmaps,
volume profiles and indicator panes on one continuous time axis), with an indicator runtime
written in dependency-free Rust and run as WebAssembly in a worker.

Status: early, API not frozen. Bathy is developed inside [SealHelm](https://sealhelm.top),
where it draws every chart.

![The demo: an order-book heat map, VWAP and candles over volume, with a delta pane below](docs/demo.jpg)

**[Live demo](https://beyond009.github.io/bathy/)** (synthetic data, up to 500 000 candles) ·
API reference: [engine](https://beyond009.github.io/bathy/api/engine/) ·
[compute](https://beyond009.github.io/bathy/api/compute/) · [Changelog](CHANGELOG.md)

Runs in any browser with WebGL2 (Chrome and Edge 56+, Firefox 51+, Safari 15+); the compute
runtime needs WebAssembly and module workers (Firefox 114+, Safari 15+).

| Directory | What |
|---|---|
| [`chart-engine/`](chart-engine/README.md) | `bathy-chart`: the engine: scales, panes, GPU layers, interaction, drawing tools |
| [`chart-compute/`](chart-compute/README.md) | `bathy-compute`: indicator compute core (Rust → WebAssembly) and its worker runtime; its module ABI is the extension point for third-party indicators |

## Install

```sh
npm install bathy-chart      # the chart engine
npm install bathy-compute    # optional: indicators computed in a worker
```

Both are ES modules with type declarations. `bathy-compute` ships its WebAssembly module and
worker as files next to its code; bundlers that understand `new URL(..., import.meta.url)`
(Vite, webpack 5, Rollup, esbuild with a plugin) emit them as assets.

```ts
import { Chart } from 'bathy-chart';

const chart = new Chart(document.getElementById('chart')!);
chart.main.addCandles({ interval: 60_000_000 }).setData(bars); // times in µs since the epoch
```

## Development

```bash
cd chart-engine && npm install && npm run dev     # demo with synthetic data
cd chart-engine && npm run check                  # typecheck, lint, unit tests
cd chart-compute && npm install && npm run check  # Rust fmt/clippy/tests, WebAssembly build, TS checks
cd chart-engine && npm run build                  # dist/lib: ES module + declarations
cd chart-compute && npm run build                 # lib/: JS + declarations + the WebAssembly module
```

## Contributing

Issues and pull requests are welcome. This repository is a mirror: an accepted pull request
is applied upstream and comes back here in the next sync (with you as the commit author),
so it is closed rather than merged. See [CONTRIBUTING.md](CONTRIBUTING.md);
report vulnerabilities privately ([SECURITY.md](SECURITY.md)).

## License

[MIT](LICENSE)
