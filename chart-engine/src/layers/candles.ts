import { parseColor, toCss, type RGBA } from '../core/color';
import { Buckets, lodLevel, MinMaxIndex } from '../core/lod';
import { lowerBound, MICROS_PER_SECOND, type Range } from '../core/scale';
import { RectBatch } from '../gl/rects';
import { AreaLayer } from './area';
import { Layer, type Frame, type LayerOptions } from './layer';
import { LineLayer } from './line';

/** One OHLC bar. */
export type Candle = {
  /** Bar open time, µs since epoch. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Fixed body width in CSS px, e.g. a thin spine under a footprint. */
  bodyWidth?: number;
};

/**
 * How bars are drawn: candles; hollow candles (rising bars outlined); OHLC bars; Heikin Ashi candles
 * (computed from the bars; lookups still return the real prices); or from the closes only: a line,
 * an area filled to the bottom, or a baseline chart filled above and below a base price.
 */
export type CandleStyle = 'candles' | 'hollow' | 'bars' | 'heikinAshi' | 'line' | 'area' | 'baseline';

/** Options for a {@link CandleLayer}. */
export type CandleOptions = LayerOptions & {
  /** Bar duration in µs; sets body width and placement. */
  interval: number;
  upColor?: string;
  downColor?: string;
  /** Wick colour of rising / falling bars (default: their body colour). OHLC bars use the body colours. */
  wickUpColor?: string | null;
  wickDownColor?: string | null;
  /** Fraction of the slot left empty on each side of a body. */
  gap?: number;
  /** Default 'candles'. */
  style?: CandleStyle;
  /** Line colour of the line, area and baseline styles. */
  lineColor?: string;
  /** Line width of those styles, CSS px (default 2). */
  lineWidth?: number;
  /** Base price of the baseline style; null (default) = the close of the first bar in view. */
  baseline?: number | null;
};

const LINE_STYLES = new Set<CandleStyle>(['line', 'area', 'baseline']);
/** Rect instances per bar for each style drawn with rects. */
const PER_BAR: Record<CandleStyle, number> = {
  candles: 2,
  heikinAshi: 2,
  bars: 3,
  hollow: 6,
  line: 0,
  area: 0,
  baseline: 0,
};
const CLEAR: RGBA = [0, 0, 0, 0];
const withAlpha = (c: RGBA, a: number): string => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/**
 * OHLC candles: two rect instances per bar (wick, body). Columns are kept in
 * float64 on the CPU for exact lookups; the GPU gets float32 offsets from a
 * per-layer origin. Live updates rewrite only the touched instances.
 * Bars narrower than two device pixels are drawn as merged buckets (see core/lod).
 */
export class CandleLayer extends Layer {
  /** Bar duration, µs. */
  interval: number;
  private up: RGBA;
  private down: RGBA;
  private wickUp: RGBA | null;
  private wickDown: RGBA | null;
  private barColors: Map<number, RGBA> | null = null;
  private gap: number;
  private style: CandleStyle;
  private lineColor: string;
  private lineWidth: number;
  private baseline: number | null;
  /** The line, area and baseline styles draw the closes through these. */
  private closeLine: LineLayer | null = null;
  private closeArea: AreaLayer | null = null;
  /** Heikin Ashi bars, when that style is on (otherwise the display arrays are the bars themselves). */
  private ha: { open: Float64Array; high: Float64Array; low: Float64Array; close: Float64Array } | null = null;
  private closeRange = new MinMaxIndex();
  private time = new Float64Array(0);
  private open = new Float64Array(0);
  private high = new Float64Array(0);
  private low = new Float64Array(0);
  private close = new Float64Array(0);
  private body = new Float32Array(0);
  private length = 0;
  private timeOrigin = 0;
  private priceOrigin = 0;
  private batch: RectBatch | null = null;
  private rebuild = true;
  private range = new MinMaxIndex();
  private levels = new Map<number, { buckets: Buckets; batch: RectBatch | null; dpr: number }>();

  constructor(options: CandleOptions) {
    super(options);
    this.interval = options.interval;
    this.up = parseColor(options.upColor ?? '#2ebd85');
    this.down = parseColor(options.downColor ?? '#f6465d');
    this.wickUp = options.wickUpColor ? parseColor(options.wickUpColor) : null;
    this.wickDown = options.wickDownColor ? parseColor(options.wickDownColor) : null;
    this.gap = options.gap ?? 0.15;
    this.style = options.style ?? 'candles';
    this.lineColor = options.lineColor ?? '#5b9cf6';
    this.lineWidth = options.lineWidth ?? 2;
    this.baseline = options.baseline ?? null;
  }

  /** The drawing style; see {@link CandleStyle}. */
  get candleStyle(): CandleStyle {
    return this.style;
  }

  private get lineLike() {
    return LINE_STYLES.has(this.style);
  }
  private get per() {
    return PER_BAR[this.style];
  }
  /** The bars as drawn: Heikin Ashi when that style is on. */
  private get shown() {
    return this.ha ?? { open: this.open, high: this.high, low: this.low, close: this.close };
  }

  /** Number of bars. */
  get size() {
    return this.length;
  }
  /** Open time of bar `i` (µs), oldest first. */
  timeAt(i: number) {
    return this.time[i];
  }

  /** Change interval, colours or gap; options not given keep their values. */
  setOptions(options: Partial<Omit<CandleOptions, keyof LayerOptions>>) {
    if (options.interval !== undefined) this.interval = options.interval;
    if (options.upColor) this.up = parseColor(options.upColor);
    if (options.downColor) this.down = parseColor(options.downColor);
    // null clears a wick colour back to the body colour.
    if (options.wickUpColor !== undefined) this.wickUp = options.wickUpColor ? parseColor(options.wickUpColor) : null;
    if (options.wickDownColor !== undefined)
      this.wickDown = options.wickDownColor ? parseColor(options.wickDownColor) : null;
    if (options.gap !== undefined) this.gap = options.gap;
    if (options.lineColor) this.lineColor = options.lineColor;
    if (options.lineWidth !== undefined) this.lineWidth = options.lineWidth;
    if (options.baseline !== undefined) this.baseline = options.baseline;
    if (options.style !== undefined && options.style !== this.style) {
      this.style = options.style;
      this.batch?.dispose();
      this.batch = null;
    }
    this.syncStyle();
    this.range.invalidate(0);
    this.dropLevels();
    this.rebuild = true;
    this.changed();
  }

  /**
   * Paint single bars in their own colour (body and wick), keyed by bar open time in µs; for
   * indicators that colour bars by a condition. null clears them. Bars merged when zoomed far
   * out keep the up / down colours.
   */
  setBarColors(colors: ReadonlyMap<number, string> | null) {
    this.barColors = colors?.size ? new Map([...colors].map(([time, c]) => [time, parseColor(c)])) : null;
    this.dropLevels();
    this.rebuild = true;
    this.changed();
  }

  /** Replace all bars; input must be ascending by time. */
  setData(bars: readonly Candle[]) {
    this.length = 0;
    this.ensure(bars.length);
    for (const bar of bars) this.write(this.length++, bar);
    this.timeOrigin = bars[0]?.time ?? 0;
    this.priceOrigin = bars[0]?.close ?? 0;
    this.syncStyle();
    this.range.invalidate(0);
    this.dropLevels();
    this.rebuild = true;
    this.changed();
  }

  /**
   * Insert or replace one bar. Same time as an existing bar replaces it (live
   * tick or historical correction); a later time appends. Returns false for an
   * unknown time inside the series, which needs setData.
   */
  update(bar: Candle): boolean {
    const n = this.length;
    if (n === 0) {
      this.setData([bar]);
      return true;
    }
    let index: number;
    if (bar.time > this.time[n - 1]!) {
      this.ensure(n + 1);
      index = this.length++;
    } else {
      index = lowerBound(this.time, bar.time, n);
      if (this.time[index] !== bar.time) return false;
    }
    this.write(index, bar);
    // Heikin Ashi bars depend on the bars before them: a corrected older bar redoes the rest.
    if (this.ha) {
      this.heikinAshi(index);
      if (index < this.length - 1) this.rebuild = true;
    }
    if (this.lineLike) {
      const point = { time: bar.time + this.interval / 2, value: bar.close };
      if (!this.closeLine!.update(point) || !this.closeArea!.update(point)) this.syncStyle();
    }
    this.range.invalidate(index);
    this.closeRange.invalidate(index);
    for (const level of this.levels.values()) level.buckets.invalidate(index);
    if (!this.rebuild && this.batch) {
      this.batch.count = this.length * this.per;
      this.instance(index);
    }
    this.changed();
    return true;
  }

  latestTime() {
    return this.length ? this.time[this.length - 1]! : null;
  }

  lastValue() {
    const i = this.length - 1;
    if (i < 0) return null;
    const shown = this.shown;
    return {
      value: this.close[i]!,
      color: this.lineLike ? this.lineColor : toCss(shown.close[i]! >= shown.open[i]! ? this.up : this.down),
      time: this.time[i]!,
      end: this.time[i]! + this.interval,
    };
  }

  /** Highest high and lowest low among bars intersecting [from, to], with their bar times. */
  extremes(
    from: number,
    to: number,
  ): { high: { time: number; value: number }; low: { time: number; value: number } } | null {
    const start = lowerBound(this.time, from, this.length);
    const end = lowerBound(this.time, to - this.interval + 1, this.length);
    const [low, high] = this.extent();
    const { low: lo, high: hi } = this.extentIndex().query(low, high, this.length, start, end);
    return hi < 0 || lo < 0
      ? null
      : {
          high: { time: this.time[hi]! + this.interval / 2, value: high[hi]! },
          low: { time: this.time[lo]! + this.interval / 2, value: low[lo]! },
        };
  }

  priceRange(from: number, to: number): Range | null {
    const start = lowerBound(this.time, from - this.interval, this.length);
    const end = lowerBound(this.time, to + 1, this.length);
    const [low, high] = this.extent();
    const { low: lo, high: hi } = this.extentIndex().query(low, high, this.length, start, end);
    return lo >= 0 && hi >= 0 ? { from: low[lo]!, to: high[hi]! } : null;
  }

  /** Low and high as drawn: the closes for the line styles, Heikin Ashi bars for that style. */
  private extent(): [Float64Array, Float64Array] {
    if (this.lineLike) return [this.close, this.close];
    const shown = this.shown;
    return [shown.low, shown.high];
  }
  private extentIndex() {
    return this.lineLike ? this.closeRange : this.range;
  }

  /** Close of the first bar that opens at or after `from` (before `to`). */
  baseValue(from: number, to: number): number | null {
    const i = lowerBound(this.time, from, this.length);
    return i < this.length && this.time[i]! < to ? this.close[i]! : null;
  }

  /** Bar containing `time`, if any. */
  valueAt(time: number): Candle | null {
    const i = lowerBound(this.time, time + 1, this.length) - 1;
    if (i < 0 || time >= this.time[i]! + this.interval) return null;
    return { time: this.time[i]!, open: this.open[i]!, high: this.high[i]!, low: this.low[i]!, close: this.close[i]! };
  }

  /** Bars with open time in [from, to), oldest first. */
  bars(from: number, to: number): Candle[] {
    const out: Candle[] = [];
    for (let i = lowerBound(this.time, from, this.length); i < this.length && this.time[i]! < to; i++)
      out.push({
        time: this.time[i]!,
        open: this.open[i]!,
        high: this.high[i]!,
        low: this.low[i]!,
        close: this.close[i]!,
      });
    return out;
  }

  draw(frame: Frame) {
    if (!this.length) return;
    if (this.gapsChanged(frame)) {
      this.rebuild = true;
      this.dropLevels();
    }
    if (this.lineLike) {
      this.drawCloses(frame);
      return;
    }
    const level = lodLevel(this.interval, frame.time.density, frame.dpr);
    if (level > 0) {
      this.drawLevel(frame, level);
      return;
    }
    this.batch ??= new RectBatch(frame.renderer.rects, Math.max(256, this.length * this.per));
    // Wick and fixed body widths are baked in device pixels.
    if (frame.dpr !== this.dpr) {
      this.dpr = frame.dpr;
      this.rebuild = true;
    }
    if (this.rebuild) {
      this.batch.count = this.length * this.per;
      for (let i = 0; i < this.length; i++) this.instance(i);
      this.rebuild = false;
    }
    const first = lowerBound(this.time, frame.time.from - this.interval, this.length);
    const end = lowerBound(this.time, frame.time.to + 1, this.length);
    this.batch.draw(
      frame.time.affine(this.timeOrigin, frame.dpr),
      frame.price.affine(this.priceOrigin, frame.dpr),
      frame.width,
      frame.height,
      first * this.per,
      (end - first) * this.per,
    );
  }

  /** The line, area and baseline styles. */
  private drawCloses(frame: Frame) {
    if (this.style === 'baseline' && this.baseline === null) {
      // The close of the first bar in view; moving it rebuilds nothing (the base is a uniform).
      const i = Math.min(this.length - 1, lowerBound(this.time, frame.time.from, this.length));
      this.closeArea!.setBaseQuietly(this.close[i]!);
    }
    if (this.style !== 'line') this.closeArea!.draw(frame);
    this.closeLine!.draw(frame);
  }

  /** The base price the baseline style is drawn against now, or null in other styles. */
  baselineValue(): number | null {
    return this.style === 'baseline' ? (this.closeArea?.basePrice ?? null) : null;
  }

  /** Bring the derived data in line with the style: Heikin Ashi bars, or the close line and fill. */
  private syncStyle() {
    if (this.style === 'heikinAshi') {
      const n = this.time.length;
      if (!this.ha || this.ha.open.length !== n)
        this.ha = {
          open: new Float64Array(n),
          high: new Float64Array(n),
          low: new Float64Array(n),
          close: new Float64Array(n),
        };
      this.heikinAshi(0);
    } else this.ha = null;
    if (this.lineLike) {
      const points = [];
      for (let i = 0; i < this.length; i++)
        points.push({ time: this.time[i]! + this.interval / 2, value: this.close[i]! });
      this.closeLine ??= new LineLayer({ scaleId: this.scaleId });
      this.closeLine.setStyle({ color: this.lineColor, width: this.lineWidth });
      this.closeLine.setData(points);
      const line = parseColor(this.lineColor);
      this.closeArea ??= new AreaLayer({ scaleId: this.scaleId });
      this.closeArea.setStyle(
        this.style === 'area'
          ? { base: 'bottom', aboveColor: withAlpha(line, 0.32), fade: 0.9 }
          : {
              base: this.baseline ?? this.close[0] ?? 0,
              aboveColor: withAlpha(this.up, 0.28),
              belowColor: withAlpha(this.down, 0.28),
              fade: 0.6,
            },
      );
      this.closeArea.setData(points);
      this.closeRange.invalidate(0);
    } else {
      this.closeLine?.releaseGpu();
      this.closeArea?.releaseGpu();
      this.closeLine = this.closeArea = null;
    }
  }

  /** Heikin Ashi bars from `from` on (each depends on the one before). */
  private heikinAshi(from: number) {
    const ha = this.ha!;
    for (let i = from; i < this.length; i++) {
      const o = this.open[i]!;
      const h = this.high[i]!;
      const l = this.low[i]!;
      const c = this.close[i]!;
      const close = (o + h + l + c) / 4;
      const open = i === 0 ? (o + c) / 2 : (ha.open[i - 1]! + ha.close[i - 1]!) / 2;
      ha.open[i] = open;
      ha.close[i] = close;
      ha.high[i] = Math.max(h, open, close);
      ha.low[i] = Math.min(l, open, close);
    }
  }

  /** Wide view: one candle per bucket of 2^level bars (first open, high, low, last close). */
  private drawLevel(frame: Frame, k: number) {
    let level = this.levels.get(k);
    if (!level) {
      level = { buckets: new Buckets(this.interval * 2 ** k), batch: null, dpr: 0 };
      this.levels.set(k, level);
    }
    const { buckets } = level;
    let changed = buckets.sync(this.time, this.length);
    if (!level.batch || level.dpr !== frame.dpr) {
      level.batch ??= new RectBatch(frame.renderer.rects, Math.max(256, buckets.count * 2));
      level.dpr = frame.dpr;
      changed = 0;
    }
    const batch = level.batch;
    batch.count = buckets.count * this.per;
    const shown = this.shown;
    for (let j = changed; j < buckets.count; j++) {
      const a = buckets.first[j]!;
      const b = buckets.end(j, this.length);
      let hi = shown.high[a]!;
      let lo = shown.low[a]!;
      for (let i = a + 1; i < b; i++) {
        if (shown.high[i]! > hi) hi = shown.high[i]!;
        if (shown.low[i]! < lo) lo = shown.low[i]!;
      }
      // A bucket's width on the axis: narrower when it holds left-out time.
      const t = this.sec(buckets.time[j]!, this.timeOrigin);
      const w = this.sec(buckets.time[j]! + buckets.width, this.timeOrigin) - t;
      this.emit(batch, j * this.per, t, w, shown.open[a]!, hi, lo, shown.close[b - 1]!, 1, frame.dpr);
    }
    const first = lowerBound(buckets.time, frame.time.from - buckets.width, buckets.count);
    const end = lowerBound(buckets.time, frame.time.to + 1, buckets.count);
    batch.draw(
      frame.time.affine(this.timeOrigin, frame.dpr),
      frame.price.affine(this.priceOrigin, frame.dpr),
      frame.width,
      frame.height,
      first * this.per,
      (end - first) * this.per,
    );
  }

  private dropLevels() {
    for (const level of this.levels.values()) level.batch?.dispose();
    this.levels.clear();
  }

  private dpr = 1;
  private instance(i: number) {
    const shown = this.shown;
    const t = this.sec(this.time[i]!, this.timeOrigin);
    const fixed = this.style === 'candles' ? this.body[i]! : 0;
    this.emit(
      this.batch!,
      i * this.per,
      t,
      this.interval / MICROS_PER_SECOND,
      shown.open[i]!,
      shown.high[i]!,
      shown.low[i]!,
      shown.close[i]!,
      fixed > 0 ? -fixed * this.dpr : 1,
      this.dpr,
      this.barColors?.get(this.time[i]!),
    );
  }

  /**
   * Write one bar's rects (PER_BAR of them) at `at`: time `t` and width `w` in seconds from the time
   * origin, prices absolute. `bodyMin` is the body's minimum width (negative: exactly that, device px).
   */
  private emit(
    batch: RectBatch,
    at: number,
    t: number,
    w: number,
    o: number,
    h: number,
    l: number,
    c: number,
    bodyMin: number,
    dpr: number,
    paint?: RGBA,
  ) {
    const p = this.priceOrigin;
    const color = paint ?? (c >= o ? this.up : this.down);
    const wick = paint ?? (c >= o ? this.wickUp : this.wickDown) ?? color;
    const line = -Math.max(1, Math.round(dpr));
    const mid = t + w / 2;
    const left = t + w * this.gap;
    const right = t + w * (1 - this.gap);
    const top = Math.max(o, c);
    const bottom = Math.min(o, c);
    switch (this.style) {
      case 'bars':
        batch.set(at, mid, mid, l - p, h - p, line, 1, color);
        batch.set(at + 1, left, mid, o - p, o - p, 1, line, color);
        batch.set(at + 2, mid, right, c - p, c - p, 1, line, color);
        return;
      case 'hollow':
        // Wick above and below the body, so it never shows through a hollow one.
        batch.set(at, mid, mid, top - p, h - p, line, 1, wick);
        batch.set(at + 1, mid, mid, l - p, bottom - p, line, 1, wick);
        if (c >= o) {
          batch.set(at + 2, left, left, bottom - p, top - p, line, 1, color);
          batch.set(at + 3, right, right, bottom - p, top - p, line, 1, color);
          batch.set(at + 4, left, right, top - p, top - p, 1, line, color);
          batch.set(at + 5, left, right, bottom - p, bottom - p, 1, line, color);
        } else {
          batch.set(at + 2, left, right, o - p, c - p, 1, 1, color);
          for (let k = 3; k < 6; k++) batch.set(at + k, mid, mid, c - p, c - p, 1, 1, CLEAR);
        }
        return;
      default:
        batch.set(at, mid, mid, l - p, h - p, line, 1, wick);
        batch.set(at + 1, left, right, o - p, c - p, bodyMin, 1, color);
    }
  }

  private write(i: number, bar: Candle) {
    this.time[i] = bar.time;
    this.open[i] = bar.open;
    this.high[i] = bar.high;
    this.low[i] = bar.low;
    this.close[i] = bar.close;
    this.body[i] = bar.bodyWidth ?? 0;
  }

  private ensure(n: number) {
    if (n <= this.time.length) return;
    const size = Math.max(n, this.time.length * 2, 64);
    const grow = <T extends Float64Array | Float32Array>(a: T, make: (n: number) => T) => {
      const b = make(size);
      b.set(a);
      return b;
    };
    this.time = grow(this.time, (k) => new Float64Array(k));
    this.open = grow(this.open, (k) => new Float64Array(k));
    this.high = grow(this.high, (k) => new Float64Array(k));
    this.low = grow(this.low, (k) => new Float64Array(k));
    this.close = grow(this.close, (k) => new Float64Array(k));
    this.body = grow(this.body, (k) => new Float32Array(k));
    if (this.ha)
      this.ha = {
        open: grow(this.ha.open, (k) => new Float64Array(k)),
        high: grow(this.ha.high, (k) => new Float64Array(k)),
        low: grow(this.ha.low, (k) => new Float64Array(k)),
        close: grow(this.ha.close, (k) => new Float64Array(k)),
      };
  }

  protected dispose() {
    this.batch?.dispose();
    this.batch = null;
    this.rebuild = true;
    this.dropLevels();
    this.closeLine?.releaseGpu();
    this.closeArea?.releaseGpu();
  }
}
