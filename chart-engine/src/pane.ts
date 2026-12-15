import { PriceScale, type PriceScaleMode, type ScaleMargins } from './core/scale';
import { AreaLayer, type AreaOptions } from './layers/area';
import { BandLayer, type BandOptions } from './layers/band';
import { CandleLayer, type CandleOptions } from './layers/candles';
import { CellsLayer, type CellsOptions } from './layers/cells';
import { CirclesLayer } from './layers/circles';
import { MarkersLayer } from './layers/markers';
import { AvatarsLayer } from './layers/avatars';
import { DockedLayer } from './layers/docked';
import { HeatmapLayer, type HeatmapOptions } from './layers/heatmap';
import { HistogramLayer, type HistogramOptions } from './layers/histogram';
import type { Layer, LayerOptions } from './layers/layer';
import { LevelsLayer } from './layers/levels';
import { LineLayer, type LineOptions } from './layers/line';

/** Options for a {@link Pane}. */
export type PaneOptions = {
  /** Stable name of the pane, kept with drawings placed on it. Panes without one take no drawings. */
  id?: string;
  /** Share of the free height relative to other panes. */
  weight?: number;
  /** CSS pixels. */
  minHeight?: number;
  /** Price formatter for this pane's axis and crosshair. */
  formatPrice?: (value: number, decimals: number) => string;
  /**
   * Least decimals for value tags (last-value pills, the crosshair price, high / low callouts).
   * Grid labels follow the tick step; a live price needs the instrument's own precision.
   */
  valueDecimals?: number;
};

/**
 * A horizontal strip sharing the chart's time axis. Each pane owns price
 * scales by id: 'right' is drawn as the axis, others are hidden overlay
 * scales (volume under candles, for example).
 */
export class Pane {
  /** Layers in draw order: later ones are drawn on top. */
  /** See {@link PaneOptions.id}; the main pane is `main`. */
  readonly id: string | null;
  readonly layers: Layer[] = [];
  /** Price scales by id; see {@link scale}. */
  readonly scales = new Map<string, PriceScale>();
  /** Share of the free height relative to other panes. */
  weight: number;
  /** Smallest height in CSS pixels. */
  minHeight: number;
  /** Price formatter for the axis and crosshair; null uses `toFixed`. */
  formatPrice: ((value: number, decimals: number) => string) | null;
  /** Least decimals for value tags; see {@link PaneOptions.valueDecimals}. */
  valueDecimals: number;
  /** Layout in CSS pixels, set by the chart every frame. */
  top = 0;
  /** Height in CSS pixels, set by the chart every frame. */
  height = 0;

  /** @internal */
  constructor(
    private readonly notify: () => void,
    options: PaneOptions = {},
  ) {
    this.id = options.id ?? null;
    this.weight = options.weight ?? 1;
    this.minHeight = options.minHeight ?? 60;
    this.formatPrice = options.formatPrice ?? null;
    this.valueDecimals = options.valueDecimals ?? 0;
    this.scale('right');
  }

  /** Get or create a price scale. */
  scale(id = 'right', margins?: ScaleMargins): PriceScale {
    let scale = this.scales.get(id);
    if (!scale) {
      scale = new PriceScale();
      this.scales.set(id, scale);
    }
    if (margins) scale.margins = margins;
    return scale;
  }

  /** Add a layer on top of the others. The `add…` shortcuts below create and add one in a single call. */
  add<T extends Layer>(layer: T): T {
    layer.attach(this.notify);
    this.layers.push(layer);
    this.notify();
    return layer;
  }

  /** Remove a layer and release its GPU resources. */
  remove(layer: Layer) {
    const i = this.layers.indexOf(layer);
    if (i < 0) return;
    this.layers.splice(i, 1);
    layer.detach();
    this.notify();
  }

  /** Re-order a layer (later = drawn on top). */
  moveLayer(layer: Layer, index: number) {
    const i = this.layers.indexOf(layer);
    if (i < 0) return;
    this.layers.splice(i, 1);
    this.layers.splice(Math.max(0, Math.min(index, this.layers.length)), 0, layer);
    this.notify();
  }

  /** Change options; options not given keep their values. */
  setOptions(options: PaneOptions) {
    if (options.weight !== undefined) this.weight = options.weight;
    if (options.minHeight !== undefined) this.minHeight = options.minHeight;
    if (options.formatPrice !== undefined) this.formatPrice = options.formatPrice;
    if (options.valueDecimals !== undefined) this.valueDecimals = options.valueDecimals;
    this.notify();
  }

  /** Switch a price scale between linear, logarithmic and percent (see {@link PriceScaleMode}). */
  setScaleMode(mode: PriceScaleMode, id = 'right') {
    const scale = this.scale(id);
    if (scale.mode === mode) return;
    scale.mode = mode;
    if (mode !== 'percent') scale.base = null;
    this.notify();
  }

  /** Return every price scale to auto-fit. */
  resetScales() {
    for (const s of this.scales.values()) s.auto = true;
    this.notify();
  }

  /** Add a {@link CandleLayer}. */
  addCandles(options: CandleOptions) {
    return this.add(new CandleLayer(options));
  }
  /** Add a {@link HistogramLayer}. */
  addHistogram(options: HistogramOptions) {
    return this.add(new HistogramLayer(options));
  }
  /** Add a {@link LineLayer}. */
  addLine(options?: LineOptions) {
    return this.add(new LineLayer(options));
  }
  /** Add a {@link CellsLayer}. */
  addCells(options?: CellsOptions) {
    return this.add(new CellsLayer(options));
  }
  /** Add a {@link HeatmapLayer}. */
  addHeatmap(options?: HeatmapOptions) {
    return this.add(new HeatmapLayer(options));
  }
  /** Add a {@link DockedLayer}. */
  addDocked(options?: LayerOptions) {
    return this.add(new DockedLayer(options));
  }
  /** Add a {@link BandLayer}. */
  addBand(options?: BandOptions) {
    return this.add(new BandLayer(options));
  }
  /** Add an {@link AreaLayer}. */
  addArea(options?: AreaOptions) {
    return this.add(new AreaLayer(options));
  }
  /** Add a {@link LevelsLayer}. */
  addLevels(options?: LayerOptions) {
    return this.add(new LevelsLayer(options));
  }
  /** Add a {@link CirclesLayer}. */
  addCircles<T = unknown>(options?: LayerOptions) {
    return this.add(new CirclesLayer<T>(options));
  }
  /** Add a {@link MarkersLayer}. */
  addMarkers<T = unknown>(options?: LayerOptions) {
    return this.add(new MarkersLayer<T>(options));
  }
  /** Add an {@link AvatarsLayer}. */
  addAvatars<T = unknown>(options?: LayerOptions) {
    return this.add(new AvatarsLayer<T>(options));
  }
}
