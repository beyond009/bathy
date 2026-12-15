import { parseColor, type RGBA } from '../core/color';
import { lowerBound } from '../core/scale';
import { AreaBatch, type AreaBase } from '../gl/areas';
import type { LinePoint } from './line';
import { Layer, type Frame, type LayerOptions } from './layer';

/** Options for an {@link AreaLayer}. */
export type AreaOptions = LayerOptions & {
  /** Fill down to the bottom of the pane (default), or to a value on the price scale (a baseline chart). */
  base?: number | 'bottom';
  /** Fill above the base (and for 'bottom', the whole fill). */
  aboveColor?: string;
  /** Fill below the base. */
  belowColor?: string;
  /** 0 = solid; 1 = fades to transparent at the base (default 0.85). */
  fade?: number;
  /** Break the fill when consecutive points are further apart than this (µs). */
  maxGap?: number;
};

/**
 * Fill between a polyline and a base: the bottom of the pane (area chart) or a price (baseline chart,
 * two colours, split exactly where the line crosses). Draws no line itself: pair it with a
 * {@link LineLayer}. Excluded from auto-scaling by default.
 */
export class AreaLayer extends Layer {
  private base: AreaBase;
  private above: RGBA;
  private below: RGBA;
  private fade: number;
  private maxGap: number;
  private time: number[] = [];
  private value: number[] = [];
  private origin = { time: 0, value: 0 };
  private batch: AreaBatch | null = null;
  private rebuild = true;
  private segments: Int32Array = new Int32Array(0);

  constructor(options: AreaOptions = {}) {
    super({ autoscale: false, ...options });
    this.base = toBase(options.base);
    this.above = parseColor(options.aboveColor ?? 'rgba(91,156,246,0.35)');
    this.below = parseColor(options.belowColor ?? 'rgba(246,70,93,0.35)');
    this.fade = options.fade ?? 0.85;
    this.maxGap = options.maxGap ?? Infinity;
  }

  /** Change base, colours or fade; options not given keep their values. */
  setStyle(style: Pick<AreaOptions, 'base' | 'aboveColor' | 'belowColor' | 'fade'>) {
    if (style.base !== undefined) this.base = toBase(style.base);
    if (style.aboveColor) this.above = parseColor(style.aboveColor);
    if (style.belowColor) this.below = parseColor(style.belowColor);
    if (style.fade !== undefined) this.fade = style.fade;
    this.changed();
  }

  /** The base price, or null when filling to the bottom of the pane. */
  get basePrice(): number | null {
    return this.base.kind === 'value' ? this.base.value : null;
  }

  /** @internal Move the base without asking for a frame (called while drawing). */
  setBaseQuietly(value: number) {
    this.base = { kind: 'value', value };
  }

  /** Replace all points. Points must be sorted by time. */
  setData(points: readonly LinePoint[]) {
    this.time = points.map((p) => p.time);
    this.value = points.map((p) => p.value);
    this.origin = { time: this.time[0] ?? 0, value: this.value.find(Number.isFinite) ?? 0 };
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
    this.rebuild = true;
    this.changed();
    return true;
  }

  latestTime() {
    return this.time.at(-1) ?? null;
  }

  draw(frame: Frame) {
    if (this.time.length < 2) return;
    this.batch ??= new AreaBatch(frame.renderer.areas, this.time.length);
    if (this.gapsChanged(frame)) this.rebuild = true;
    if (this.rebuild) {
      const n = this.time.length;
      const xs = new Float32Array(n);
      const ys = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        xs[i] = this.sec(this.time[i]!, this.origin.time);
        ys[i] = this.value[i]! - this.origin.value;
      }
      this.segments = this.batch.set(
        xs,
        ys,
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
      this.base,
      this.origin.value,
      this.above,
      this.below,
      this.fade,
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

const toBase = (base: number | 'bottom' | undefined): AreaBase =>
  base === undefined || base === 'bottom' ? { kind: 'bottom' } : { kind: 'value', value: base };
