import { parseColor, type RGBA } from '../core/color';
import { MICROS_PER_SECOND, type Affine } from '../core/scale';
import { HeatmapTexture } from '../gl/heatmap';
import { Layer, type Frame, type LayerOptions } from './layer';

/** A regular time × price grid of intensities. */
export type HeatmapGrid = {
  /** Start of column 0 (µs) and column width (µs). */
  time: number;
  columnWidth: number;
  /** Bottom of row 0 and row height, in price units. */
  price: number;
  rowHeight: number;
  columns: number;
  rows: number;
  /** Column-major: values[column * rows + row]. Zero or negative = empty. */
  values: Float32Array;
};

/** Palette colour at `at` (0–1 of the normalised intensity). */
export type PaletteStop = { at: number; color: string | RGBA };
/** Options for a {@link HeatmapLayer}. */
export type HeatmapOptions = LayerOptions & {
  palette?: readonly PaletteStop[];
  /** Value at the top of the palette; 'auto' uses the 99.5th percentile. */
  max?: number | 'auto';
  /** < 1 lifts faint liquidity, > 1 emphasises walls. */
  gamma?: number;
  opacity?: number;
  /** Blend between neighbouring price rows so walls read as bands; time columns stay sharp. */
  smooth?: boolean;
};

/** Transparent navy through blue, green and yellow to white. */
export const DEFAULT_HEATMAP_PALETTE: readonly PaletteStop[] = [
  { at: 0, color: 'rgba(15,40,80,0)' },
  { at: 0.08, color: 'rgba(25,70,140,0.55)' },
  { at: 0.35, color: '#1f8fbf' },
  { at: 0.6, color: '#3fd08b' },
  { at: 0.82, color: '#f2d24b' },
  { at: 1, color: '#ffffff' },
];

/** Dense time × price intensity grid (order book liquidity, liquidation maps, GEX by strike). */
export class HeatmapLayer extends Layer {
  private grid: HeatmapGrid | null = null;
  private max: number | 'auto';
  private resolvedMax = 1;
  private gamma: number;
  private heatOpacity: number;
  private smooth: boolean;
  private palette: { at: number; color: RGBA }[];
  private texture: HeatmapTexture | null = null;
  /** Index in `grid.values` of column 0: appendColumn turns the columns into a ring. */
  private ring = 0;
  private appended = 0;
  private dirty = { grid: true, palette: true, columns: new Set<number>() };

  constructor(options: HeatmapOptions = {}) {
    super({ autoscale: false, ...options, opacity: 1 });
    this.max = options.max ?? 'auto';
    this.gamma = options.gamma ?? 0.7;
    this.heatOpacity = options.opacity ?? 0.9;
    this.smooth = options.smooth ?? false;
    this.palette = (options.palette ?? DEFAULT_HEATMAP_PALETTE).map((s) => ({
      at: s.at,
      color: typeof s.color === 'string' ? parseColor(s.color) : s.color,
    }));
  }

  /** Change palette, scaling, opacity or smoothing; options not given keep their values. */
  setStyle(style: Pick<HeatmapOptions, 'max' | 'gamma' | 'opacity' | 'palette' | 'smooth'>) {
    if (style.max !== undefined) {
      this.max = style.max;
      this.resolveMax();
    }
    if (style.gamma !== undefined) this.gamma = style.gamma;
    if (style.opacity !== undefined) this.heatOpacity = style.opacity;
    if (style.smooth !== undefined) this.smooth = style.smooth;
    if (style.palette) {
      this.palette = style.palette.map((s) => ({
        at: s.at,
        color: typeof s.color === 'string' ? parseColor(s.color) : s.color,
      }));
      this.dirty.palette = true;
    }
    this.changed();
  }

  /**
   * Replace the grid. Throws when `values.length` is not `columns × rows`. A grid larger than the GPU's texture
   * size is drawn in several textures.
   */
  setGrid(grid: HeatmapGrid) {
    if (grid.values.length !== grid.columns * grid.rows)
      throw new Error('bathy: heatmap values length must equal columns × rows');
    // A copy of the description, as appendColumn moves its start; the values are shared.
    this.grid = { ...grid };
    this.ring = 0;
    this.dirty.grid = true;
    this.dirty.columns.clear();
    this.resolveMax();
    this.changed();
  }

  /** Replace one column in place (e.g. the live book snapshot). Writes into the grid's `values`. */
  setColumn(column: number, values: Float32Array) {
    const g = this.grid;
    if (!g || column < 0 || column >= g.columns || values.length !== g.rows) return;
    this.write(this.slot(column), values);
    this.changed();
  }

  /**
   * Add a newest column and drop the oldest: the grid keeps its size and moves one column later
   * in time, so a live book heat map can run for ever in fixed memory. Only the new column is
   * uploaded. Writes into the grid's `values` (the oldest column's place).
   */
  appendColumn(values: Float32Array) {
    const g = this.grid;
    if (!g || values.length !== g.rows) return;
    const slot = this.ring;
    this.ring = (this.ring + 1) % g.columns;
    g.time += g.columnWidth;
    this.write(slot, values);
    // 'auto' only rises on writes; re-take the percentile now and then so a spike that has
    // scrolled away stops setting the scale.
    if (++this.appended % 32 === 0) this.resolveMax();
    this.changed();
  }

  /** Place in `values` (in columns) of grid column `column`. */
  private slot(column: number) {
    return (column + this.ring) % this.grid!.columns;
  }

  private write(slot: number, values: Float32Array) {
    this.grid!.values.set(values, slot * this.grid!.rows);
    this.dirty.columns.add(slot);
    if (this.max === 'auto') for (const v of values) if (v > this.resolvedMax) this.resolvedMax = v;
  }

  latestTime() {
    return this.grid ? this.grid.time + (this.grid.columns - 1) * this.grid.columnWidth : null;
  }

  /** Intensity of the cell at `time` and `price`, if inside the grid. */
  valueAt(time: number, price?: number): number | null {
    const g = this.grid;
    if (!g || price === undefined) return null;
    const c = Math.floor((time - g.time) / g.columnWidth);
    const r = Math.floor((price - g.price) / g.rowHeight);
    return c >= 0 && c < g.columns && r >= 0 && r < g.rows ? g.values[this.slot(c) * g.rows + r]! : null;
  }

  draw(frame: Frame) {
    const g = this.grid;
    if (!g) return;
    this.texture ??= new HeatmapTexture(frame.renderer.heatmap);
    if (this.dirty.palette) {
      this.texture.setPalette(this.palette);
      this.dirty.palette = false;
    }
    if (this.dirty.grid) {
      this.texture.setGrid(g.values, g.columns, g.rows);
      this.dirty.grid = false;
      this.dirty.columns.clear();
    }
    for (const c of this.dirty.columns) this.texture.setColumn(c, g.values.subarray(c * g.rows, (c + 1) * g.rows));
    this.dirty.columns.clear();
    const extent = { x0: 0, x1: (g.columns * g.columnWidth) / MICROS_PER_SECOND, y0: 0, y1: g.rows * g.rowHeight };
    const y = frame.price.affine(g.price, frame.dpr);
    const time = frame.time;
    const draw = (x: Affine) =>
      this.texture!.draw(
        x,
        y,
        frame.width,
        frame.height,
        extent,
        this.resolvedMax,
        this.gamma,
        this.heatOpacity,
        this.smooth,
        this.ring,
      );
    if (!time.gaps.count) {
      draw(time.affine(g.time, frame.dpr));
      return;
    }
    // The shader reads columns along continuous time: with gaps, draw each open stretch on its
    // own, clipped to its pixels, where axis time is real time minus a fixed shift.
    const gl = frame.renderer.gl;
    const box = gl.getParameter(gl.SCISSOR_BOX) as Int32Array;
    const k = time.density * frame.dpr;
    const from = time.axis(time.from);
    for (const s of time.gaps.sections(time.from, time.to)) {
      const x0 = Math.round(time.toX(s.from) * frame.dpr);
      const x1 = Math.round(time.toX(s.to) * frame.dpr);
      if (x1 <= x0) continue;
      gl.scissor(box[0]! + x0, box[1]!, x1 - x0, box[3]!);
      draw({ scale: MICROS_PER_SECOND * k, offset: (g.time - s.shift - from) * k });
    }
    gl.scissor(box[0]!, box[1]!, box[2]!, box[3]!);
  }

  private resolveMax() {
    if (typeof this.max === 'number') {
      this.resolvedMax = this.max;
      return;
    }
    const values = this.grid?.values;
    if (!values?.length) return;
    // Sample for speed; exact percentiles are not needed for a colour ramp.
    const step = Math.max(1, Math.floor(values.length / 50_000));
    const sample: number[] = [];
    for (let i = 0; i < values.length; i += step) if (values[i]! > 0) sample.push(values[i]!);
    sample.sort((a, b) => a - b);
    this.resolvedMax = sample[Math.floor(sample.length * 0.995)] ?? sample.at(-1) ?? 1;
  }

  protected dispose() {
    this.texture?.dispose();
    this.texture = null;
    this.dirty = { grid: true, palette: true, columns: new Set() };
  }
}
