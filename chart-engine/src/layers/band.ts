import { parseColor, type RGBA } from '../core/color';
import { lowerBound, type Range } from '../core/scale';
import { BandBatch } from '../gl/bands';
import { Layer, type Frame, type LayerOptions } from './layer';

/** One point: time (µs) and the two edges. NaN leaves a gap. */
export type BandPoint = { time: number; lower: number; upper: number };
/** Options for a {@link BandLayer}. */
export type BandOptions = LayerOptions & {
  color?: string;
  /** Break the fill when consecutive points are further apart than this (µs). */
  maxGap?: number;
};

/** Translucent fill between a lower and an upper line. Excluded from auto-scaling by default. */
export class BandLayer extends Layer {
  private color: RGBA;
  private maxGap: number;
  private time: number[] = [];
  private lower: number[] = [];
  private upper: number[] = [];
  private origin = { time: 0, value: 0 };
  private batch: BandBatch | null = null;
  private rebuild = true;
  private segments: Int32Array = new Int32Array(0);

  constructor(options: BandOptions = {}) {
    super({ autoscale: false, ...options });
    this.color = parseColor(options.color ?? 'rgba(94,160,120,0.16)');
    this.maxGap = options.maxGap ?? Infinity;
  }

  /** Change the fill colour. */
  setColor(color: string) {
    this.color = parseColor(color);
    this.changed();
  }

  /** Replace all points. Points must be sorted by time. */
  setData(points: readonly BandPoint[]) {
    this.time = points.map((p) => p.time);
    this.lower = points.map((p) => p.lower);
    this.upper = points.map((p) => p.upper);
    const first = points.find((p) => Number.isFinite(p.lower));
    this.origin = { time: this.time[0] ?? 0, value: first?.lower ?? 0 };
    this.rebuild = true;
    this.changed();
  }

  latestTime() {
    return this.time.at(-1) ?? null;
  }

  priceRange(from: number, to: number): Range | null {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = Math.max(0, lowerBound(this.time, from) - 1); i < this.time.length && this.time[i]! <= to; i++) {
      if (Number.isFinite(this.lower[i])) lo = Math.min(lo, this.lower[i]!);
      if (Number.isFinite(this.upper[i])) hi = Math.max(hi, this.upper[i]!);
    }
    return lo <= hi ? { from: lo, to: hi } : null;
  }

  draw(frame: Frame) {
    if (this.time.length < 2) return;
    this.batch ??= new BandBatch(frame.renderer.bands, this.time.length);
    if (this.gapsChanged(frame)) this.rebuild = true;
    if (this.rebuild) {
      const n = this.time.length;
      const xs = new Float32Array(n);
      const lo = new Float32Array(n);
      const hi = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        xs[i] = this.sec(this.time[i]!, this.origin.time);
        lo[i] = this.lower[i]! - this.origin.value;
        hi[i] = this.upper[i]! - this.origin.value;
      }
      this.segments = this.batch.set(
        xs,
        lo,
        hi,
        (i) => this.gaps.toAxis(this.time[i]!) - this.gaps.toAxis(this.time[i - 1]!) <= this.maxGap,
      );
      this.rebuild = false;
    }
    const firstPoint = lowerBound(this.time, frame.time.from);
    const lastPoint = lowerBound(this.time, frame.time.to + 1) - 1;
    const first = lowerBound(this.segments, firstPoint);
    const end = lowerBound(this.segments, lastPoint + 2);
    this.batch.draw(
      frame.time.affine(this.origin.time, frame.dpr),
      frame.price.affine(this.origin.value, frame.dpr),
      frame.width,
      frame.height,
      this.color,
      first,
      end - first,
    );
  }

  protected dispose() {
    this.batch?.dispose();
    this.batch = null;
    this.rebuild = true;
  }
}
