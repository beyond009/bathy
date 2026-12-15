import { parseColor, type RGBA } from '../core/color';
import { Buckets, lodLevel, MinMaxIndex } from '../core/lod';
import { lowerBound, MICROS_PER_SECOND, type Range } from '../core/scale';
import { RectBatch } from '../gl/rects';
import { Layer, type Frame, type LayerOptions } from './layer';

const TRANSPARENT: RGBA = [0, 0, 0, 0];

/** One bar: open time (µs), value, and an optional colour of its own. */
export type HistogramPoint = { time: number; value: number; color?: string };
/**
 * Options for a {@link HistogramLayer}: bar duration (µs), default colour, the value bars grow from (`base`,
 * default 0) and the empty share of each slot (`gap`).
 */
export type HistogramOptions = LayerOptions & { interval: number; color?: string; base?: number; gap?: number };

/**
 * Bars from a base value (volume, delta, OI change). Signed values grow both ways.
 * In wide views each bucket shows its tallest bar on each side of the base.
 */
export class HistogramLayer extends Layer {
  /** Bar duration, µs. */
  interval: number;
  private color: RGBA;
  private base: number;
  private gap: number;
  private time: number[] = [];
  private value: number[] = [];
  private colors: (RGBA | null)[] = [];
  private origin = 0;
  private batch: RectBatch | null = null;
  private rebuild = true;
  private range = new MinMaxIndex();
  private levels = new Map<number, { buckets: Buckets; batch: RectBatch | null }>();

  constructor(options: HistogramOptions) {
    super(options);
    this.interval = options.interval;
    this.color = parseColor(options.color ?? '#64748b');
    this.base = options.base ?? 0;
    this.gap = options.gap ?? 0.15;
  }

  /** Replace all bars. Points must be sorted by time. */
  setData(points: readonly HistogramPoint[]) {
    this.time = points.map((p) => p.time);
    this.value = points.map((p) => p.value);
    this.colors = points.map((p) => (p.color ? parseColor(p.color) : null));
    this.origin = this.time[0] ?? 0;
    this.range.invalidate(0);
    this.dropLevels();
    this.rebuild = true;
    this.changed();
  }

  /**
   * Live update: the same time as an existing bar replaces it; a later time appends. Returns false for an unknown
   * time inside the series, which needs {@link setData}.
   */
  update(point: HistogramPoint): boolean {
    const n = this.time.length;
    const color = point.color ? parseColor(point.color) : null;
    let i: number;
    if (!n || point.time > this.time[n - 1]!) {
      i = n;
      this.time.push(point.time);
      this.value.push(point.value);
      this.colors.push(color);
      if (!n) this.origin = point.time;
    } else {
      i = lowerBound(this.time, point.time);
      if (this.time[i] !== point.time) return false;
      this.value[i] = point.value;
      this.colors[i] = color;
    }
    this.range.invalidate(i);
    for (const level of this.levels.values()) level.buckets.invalidate(i);
    if (this.batch && !this.rebuild) {
      this.batch.count = this.time.length;
      this.instance(i);
    }
    this.changed();
    return true;
  }

  latestTime() {
    return this.time.at(-1) ?? null;
  }

  priceRange(from: number, to: number): Range | null {
    const start = lowerBound(this.time, from - this.interval);
    const end = lowerBound(this.time, to + 1);
    if (start >= end) return null;
    const { low, high } = this.range.query(this.value, this.value, this.time.length, start, end);
    return {
      from: Math.min(this.base, low >= 0 ? this.value[low]! : this.base),
      to: Math.max(this.base, high >= 0 ? this.value[high]! : this.base),
    };
  }

  /** Value of the bar containing `time`, if any. */
  valueAt(time: number): number | null {
    const i = lowerBound(this.time, time + 1) - 1;
    return i >= 0 && time < this.time[i]! + this.interval ? this.value[i]! : null;
  }

  draw(frame: Frame) {
    if (!this.time.length) return;
    if (this.gapsChanged(frame)) {
      this.rebuild = true;
      this.dropLevels();
    }
    const level = lodLevel(this.interval, frame.time.density, frame.dpr);
    if (level > 0) {
      this.drawLevel(frame, level);
      return;
    }
    this.batch ??= new RectBatch(frame.renderer.rects, Math.max(256, this.time.length));
    if (this.rebuild) {
      this.batch.count = this.time.length;
      for (let i = 0; i < this.time.length; i++) this.instance(i);
      this.rebuild = false;
    }
    const first = lowerBound(this.time, frame.time.from - this.interval);
    const end = lowerBound(this.time, frame.time.to + 1);
    this.batch.draw(
      frame.time.affine(this.origin, frame.dpr),
      frame.price.affine(0, frame.dpr),
      frame.width,
      frame.height,
      first,
      end - first,
    );
  }

  /** Wide view: per bucket, the tallest bar above the base and the deepest below it, each in its own colour. */
  private drawLevel(frame: Frame, k: number) {
    let level = this.levels.get(k);
    if (!level) {
      level = { buckets: new Buckets(this.interval * 2 ** k), batch: null };
      this.levels.set(k, level);
    }
    const { buckets } = level;
    const n = this.time.length;
    let changed = buckets.sync(this.time, n);
    if (!level.batch) {
      level.batch = new RectBatch(frame.renderer.rects, Math.max(256, buckets.count * 2));
      changed = 0;
    }
    const batch = level.batch;
    batch.count = buckets.count * 2;
    for (let j = changed; j < buckets.count; j++) {
      const a = buckets.first[j]!;
      const b = buckets.end(j, n);
      let up = -1;
      let down = -1;
      for (let i = a; i < b; i++) {
        const v = this.value[i]!;
        if (v > this.base && (up < 0 || v > this.value[up]!)) up = i;
        if (v < this.base && (down < 0 || v < this.value[down]!)) down = i;
      }
      const t = this.sec(buckets.time[j]!, this.origin);
      const w = this.sec(buckets.time[j]! + buckets.width, this.origin) - t;
      const x0 = t + w * this.gap;
      const x1 = t + w * (1 - this.gap);
      // An empty side is a zero-height bar at the base; minH 0 keeps it invisible.
      batch.set(
        j * 2,
        x0,
        x1,
        this.base,
        up < 0 ? this.base : this.value[up]!,
        1,
        0,
        up < 0 ? TRANSPARENT : (this.colors[up] ?? this.color),
      );
      batch.set(
        j * 2 + 1,
        x0,
        x1,
        this.base,
        down < 0 ? this.base : this.value[down]!,
        1,
        0,
        down < 0 ? TRANSPARENT : (this.colors[down] ?? this.color),
      );
    }
    const first = lowerBound(buckets.time, frame.time.from - buckets.width, buckets.count);
    const end = lowerBound(buckets.time, frame.time.to + 1, buckets.count);
    batch.draw(
      frame.time.affine(this.origin, frame.dpr),
      frame.price.affine(0, frame.dpr),
      frame.width,
      frame.height,
      first * 2,
      (end - first) * 2,
    );
  }

  private dropLevels() {
    for (const level of this.levels.values()) level.batch?.dispose();
    this.levels.clear();
  }

  private instance(i: number) {
    const t = this.sec(this.time[i]!, this.origin);
    const w = this.interval / MICROS_PER_SECOND;
    this.batch!.set(
      i,
      t + w * this.gap,
      t + w * (1 - this.gap),
      this.base,
      this.value[i]!,
      1,
      0,
      this.colors[i] ?? this.color,
    );
  }

  protected dispose() {
    this.batch?.dispose();
    this.batch = null;
    this.rebuild = true;
    this.dropLevels();
  }
}
