import { parseColor, toCss, type RGBA } from '../core/color';
import { Buckets, lodLevel, MinMaxIndex } from '../core/lod';
import { lowerBound, type Range } from '../core/scale';
import { LineBatch } from '../gl/lines';
import { Layer, type Frame, type LayerOptions } from './layer';

/** One point: time (µs) and value. NaN leaves a gap. */
export type LinePoint = { time: number; value: number };
/** Options for a {@link LineLayer}. */
export type LineOptions = LayerOptions & {
  color?: string;
  /** CSS pixels. */
  width?: number;
  /** Break the line when consecutive points are further apart than this (µs). */
  maxGap?: number;
  /** Show the last value as a tag on the price axis. */
  axisLabel?: boolean;
  /** Name drawn just right of the last visible point (e.g. "dVWAP"). */
  label?: string;
};

/**
 * Polyline (VWAP and bands, CVD, OI, moving averages). NaN values break it.
 * In wide views each bucket keeps only its first, lowest, highest and last
 * points (M4), which draws the same pixels as the full line.
 */
export class LineLayer extends Layer {
  private color: RGBA;
  private width: number;
  private maxGap: number;
  private axisLabel: boolean;
  private label: string | null;
  private time: number[] = [];
  private value: number[] = [];
  private origin = { time: 0, value: 0 };
  private batch: LineBatch | null = null;
  private rebuild = true;
  /** End-point index of each GPU segment, for slicing to the view. */
  private segments: Int32Array = new Int32Array(0);
  private range = new MinMaxIndex();
  private levels = new Map<number, { batch: LineBatch; time: Float64Array; segments: Int32Array }>();

  constructor(options: LineOptions = {}) {
    super(options);
    this.color = parseColor(options.color ?? '#f5b83d');
    this.width = options.width ?? 1.5;
    this.maxGap = options.maxGap ?? Infinity;
    this.axisLabel = options.axisLabel ?? false;
    this.label = options.label ?? null;
  }

  /** Change colour or width. */
  setStyle(style: { color?: string; width?: number }) {
    if (style.color) this.color = parseColor(style.color);
    if (style.width !== undefined) this.width = style.width;
    this.changed();
  }

  /** Replace all points. Points must be sorted by time. */
  setData(points: readonly LinePoint[]) {
    this.time = points.map((p) => p.time);
    this.value = points.map((p) => p.value);
    this.origin = { time: this.time[0] ?? 0, value: this.value.find(Number.isFinite) ?? 0 };
    this.range.invalidate(0);
    this.rebuild = true;
    this.changed();
  }

  /** Replace the last point or append a newer one. */
  update(point: LinePoint) {
    const n = this.time.length;
    if (n && point.time === this.time[n - 1]) this.value[n - 1] = point.value;
    else if (!n || point.time > this.time[n - 1]!) {
      this.time.push(point.time);
      this.value.push(point.value);
    } else return false;
    if (n === 0) this.origin = { time: point.time, value: Number.isFinite(point.value) ? point.value : 0 };
    this.range.invalidate(Math.max(0, n - 1));
    this.rebuild = true;
    this.changed();
    return true;
  }

  latestTime() {
    return this.time.at(-1) ?? null;
  }

  lastValue() {
    if (!this.axisLabel) return null;
    for (let i = this.value.length - 1; i >= 0; i--)
      if (Number.isFinite(this.value[i])) return { value: this.value[i]!, color: toCss(this.color) };
    return null;
  }

  priceRange(from: number, to: number): Range | null {
    const start = Math.max(0, lowerBound(this.time, from) - 1);
    const end = lowerBound(this.time, to + 1);
    const { low, high } = this.range.query(this.value, this.value, this.time.length, start, end);
    return low >= 0 && high >= 0 ? { from: this.value[low]!, to: this.value[high]! } : null;
  }

  /** First finite value at or after `from` (before `to`). */
  baseValue(from: number, to: number): number | null {
    for (let i = lowerBound(this.time, from); i < this.time.length && this.time[i]! < to; i++)
      if (Number.isFinite(this.value[i])) return this.value[i]!;
    return null;
  }

  /** Value of the last point at or before `time`, if any. */
  valueAt(time: number): number | null {
    const i = lowerBound(this.time, time + 1) - 1;
    return i >= 0 && Number.isFinite(this.value[i]) ? this.value[i]! : null;
  }

  draw(frame: Frame) {
    if (this.time.length < 2) return;
    // maxGap is measured on the axis, so a closed session does not break the line.
    if (this.gapsChanged(frame)) this.rebuild = true;
    if (this.rebuild) {
      this.batch ??= new LineBatch(frame.renderer.lines, this.time.length);
      // Rebuilt on append too: a polyline is cheap and this keeps breaks exact.
      const xs = new Float32Array(this.time.length);
      const ys = new Float32Array(this.time.length);
      for (let i = 0; i < this.time.length; i++) {
        xs[i] = this.sec(this.time[i]!, this.origin.time);
        ys[i] = this.value[i]! - this.origin.value;
      }
      this.segments = this.batch.setPolyline(
        xs,
        ys,
        (i) => this.gaps.toAxis(this.time[i]!) - this.gaps.toAxis(this.time[i - 1]!) <= this.maxGap,
      );
      for (const level of this.levels.values()) level.batch.dispose();
      this.levels.clear();
      this.rebuild = false;
    }
    // Points are not evenly spaced in general; the average spacing stands in for a bar width.
    const step = (this.time.at(-1)! - this.time[0]!) / (this.time.length - 1);
    const k = lodLevel(step, frame.time.density, frame.dpr);
    const level = k > 0 ? this.level(frame, k, step) : null;
    const time = level?.time ?? this.time;
    const segments = level?.segments ?? this.segments;
    // A segment ending at point e spans e - 1..e; keep those touching the visible points.
    const firstPoint = lowerBound(time, frame.time.from);
    const lastPoint = lowerBound(time, frame.time.to + 1) - 1;
    const first = lowerBound(segments, firstPoint);
    const end = lowerBound(segments, lastPoint + 2);
    (level?.batch ?? this.batch!).draw(
      frame.time.affine(this.origin.time, frame.dpr),
      frame.price.affine(this.origin.value, frame.dpr),
      frame.width,
      frame.height,
      this.color,
      this.width * frame.dpr,
      first,
      end - first,
    );
  }

  /** M4-reduced polyline for buckets of `step · 2^k`; rebuilt with the full line. */
  private level(frame: Frame, k: number, step: number) {
    const cached = this.levels.get(k);
    if (cached) return cached;
    const n = this.time.length;
    const buckets = new Buckets(step * 2 ** k);
    buckets.sync(this.time, n);
    // breaks[i]: how many breaks (NaN point or gap > maxGap) occur up to point i, so two kept
    // points are joined only when the original line ran unbroken between them.
    const breaks = new Int32Array(n);
    for (let i = 0; i < n; i++)
      breaks[i] =
        (i ? breaks[i - 1]! : 0) +
        (!Number.isFinite(this.value[i]) ||
        (i > 0 && this.gaps.toAxis(this.time[i]!) - this.gaps.toAxis(this.time[i - 1]!) > this.maxGap)
          ? 1
          : 0);
    const keep: number[] = [];
    for (let j = 0; j < buckets.count; j++) {
      const a = buckets.first[j]!;
      const b = buckets.end(j, n);
      let first = -1;
      let last = -1;
      let lo = -1;
      let hi = -1;
      for (let i = a; i < b; i++) {
        const v = this.value[i]!;
        if (!Number.isFinite(v)) continue;
        if (first < 0) first = i;
        last = i;
        if (lo < 0 || v < this.value[lo]!) lo = i;
        if (hi < 0 || v > this.value[hi]!) hi = i;
      }
      if (first < 0) continue;
      for (const i of [first, lo, hi, last].sort((x, y) => x - y)) if (keep.at(-1) !== i) keep.push(i);
    }
    const xs = new Float32Array(keep.length);
    const ys = new Float32Array(keep.length);
    const time = new Float64Array(keep.length);
    keep.forEach((i, p) => {
      time[p] = this.time[i]!;
      xs[p] = this.sec(this.time[i]!, this.origin.time);
      ys[p] = this.value[i]! - this.origin.value;
    });
    const batch = new LineBatch(frame.renderer.lines, Math.max(1, keep.length));
    const segments = batch.setPolyline(xs, ys, (p) => breaks[keep[p]!] === breaks[keep[p - 1]!]);
    const level = { batch, time, segments };
    this.levels.set(k, level);
    return level;
  }

  drawOverlay(frame: Frame) {
    if (!this.label) return;
    // Label the last point inside the view so the name follows the line while panning.
    const last = lowerBound(this.time, frame.time.to + 1) - 1;
    for (let i = last; i >= 0 && this.time[i]! >= frame.time.from; i--) {
      if (!Number.isFinite(this.value[i])) continue;
      const { overlay: ctx, theme } = frame;
      ctx.font = `500 ${theme.fontSize}px ${theme.fontFamily}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = toCss(this.color);
      ctx.fillText(
        this.label,
        Math.min(frame.time.toX(this.time[i]!) + 6, frame.time.width - ctx.measureText(this.label).width - 4),
        frame.price.toY(this.value[i]!),
      );
      return;
    }
  }

  protected dispose() {
    this.batch?.dispose();
    this.batch = null;
    this.rebuild = true;
    for (const level of this.levels.values()) level.batch.dispose();
    this.levels.clear();
  }
}
