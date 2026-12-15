import { TimeGaps } from './gaps';
/**
 * Time is always microseconds since the Unix epoch and the axis is continuous: missing data
 * leaves a visible hole instead of being packed away, unless the chart is given time gaps to
 * leave out (closed sessions; see {@link TimeGaps}). Layers then store axis time.
 *
 * GPU buffers hold values relative to a per-layer origin (seconds for time,
 * price units for price) so float32 keeps sub-pixel precision. The scales hand
 * out affine transforms `device_px = value * scale + offset`, computed in
 * float64 on the CPU, so panning and zooming only change shader uniforms.
 */
export type Affine = {
  scale: number;
  offset: number;
  /**
   * Set on a logarithmic price scale: device_px = ln((value + origin) * inv) * scale + offset,
   * where `origin` is the layer's value origin and `inv` is 1 / the scale's lower bound.
   */
  log?: { origin: number; inv: number };
};
/** A span of time (µs) or of price, `from` < `to`. */
export type Range = { from: number; to: number };

/** Times in the engine are microseconds since the Unix epoch. */
export const MICROS_PER_SECOND = 1_000_000;

/**
 * The time a following view keeps at its right edge: the start of the bar that holds the
 * newest data, when a bar width is known. Events inside the forming bar (a liquidation,
 * an open-interest point) are later than the bar's start; following them made the view
 * creep by fractions of a bar, and everything keyed by the visible range was asked again.
 */
export function followTime(latest: number, step: number | null): number {
  return step !== null && step > 0 ? Math.floor(latest / step) * step : latest;
}

/** Maps time (µs) to x in CSS pixels across the plot width. One per chart, shared by its panes. */
export class TimeScale {
  /** Visible range, µs (real time). */
  from = 0;
  to = 1;
  /** Plot width in CSS pixels. */
  width = 1;
  /** Time the axis leaves out (see {@link TimeGaps}); set through {@link Chart.setTimeGaps}. */
  gaps: TimeGaps = TimeGaps.none;

  /** Visible duration, µs of real time. */
  get span() {
    return this.to - this.from;
  }
  /** Visible duration on the axis, µs: the span without the left-out time. */
  get axisSpan() {
    return this.gaps.toAxis(this.to) - this.gaps.toAxis(this.from);
  }
  /** Axis time of `micros` (real time minus left-out time before it). */
  axis(micros: number) {
    return this.gaps.toAxis(micros);
  }
  /** Seconds along the axis from `origin` to `micros`: what layers store on the GPU. */
  seconds(micros: number, origin: number) {
    return (this.gaps.toAxis(micros) - this.gaps.toAxis(origin)) / MICROS_PER_SECOND;
  }
  /** x in CSS pixels from the plot's left edge. */
  toX(micros: number) {
    return ((this.gaps.toAxis(micros) - this.gaps.toAxis(this.from)) / this.axisSpan) * this.width;
  }
  /** Time (µs) at x CSS pixels from the plot's left edge. */
  fromX(x: number) {
    return this.gaps.toReal(this.gaps.toAxis(this.from) + (x / this.width) * this.axisSpan);
  }
  /** Pixels per microsecond of axis time. */
  get density() {
    return this.width / this.axisSpan;
  }

  /** Affine for GPU values stored as axis seconds relative to `origin` (µs; see {@link seconds}). */
  affine(origin: number, dpr: number): Affine {
    const k = this.density;
    return {
      scale: MICROS_PER_SECOND * k * dpr,
      offset: (this.gaps.toAxis(origin) - this.gaps.toAxis(this.from)) * k * dpr,
    };
  }

  /**
   * The range moved by `shift` µs of axis time and its axis span scaled by `factor` around the
   * fraction `anchor` (0 = left edge, 1 = right edge). Pans and zooms go through this, so with
   * gaps the bars keep their width while the view crosses them.
   */
  moved(shift: number, factor = 1, anchor = 0.5, base: Range = this): Range {
    const g = this.gaps;
    const a0 = g.toAxis(base.from);
    const a1 = g.toAxis(base.to);
    const pivot = a0 + (a1 - a0) * anchor;
    const from = pivot - (pivot - a0) * factor + shift;
    const to = pivot + (a1 - pivot) * factor + shift;
    return { from: g.toReal(from), to: g.toReal(to) };
  }

  /** Set the visible range directly, without the chart's clamping or events. Prefer {@link Chart.setVisibleRange}. */
  set(range: Range) {
    this.from = range.from;
    this.to = range.to;
  }
}

/** Empty space above and below the data, as fractions of the pane height. */
export type ScaleMargins = { top: number; bottom: number };

/**
 * How a price scale maps values: evenly (`linear`), by ratio (`log`: equal percentage
 * moves look equal), or evenly with labels in percent from a base value (`percent`:
 * 0% is the first visible bar, see {@link PriceScale.base}).
 */
export type PriceScaleMode = 'linear' | 'log' | 'percent';

/** Maps a value to y in CSS pixels within a pane. Each pane has one per scale id. */
export class PriceScale {
  /** Value range shown; refitted every frame while {@link auto} is on. */
  from = 0;
  to = 1;
  /** Pane height in CSS pixels. */
  height = 1;
  /** Empty space above and below the fitted range. */
  margins: ScaleMargins = { top: 0.08, bottom: 0.08 };
  /** When true the range follows the visible data every frame. */
  auto = true;
  /** A range auto-fitting always covers (e.g. 0–100 for oscillators); data outside it still widens the scale. */
  include: Range | null = null;
  /** Mapping and labels; see {@link PriceScaleMode}. Set it through {@link Pane.setScaleMode}. */
  mode: PriceScaleMode = 'linear';
  /** 0% of a percent scale: the chart sets it every frame from the first visible value. */
  base: number | null = null;

  /** True when values are placed by their logarithm: a log scale over a positive range. */
  get isLog() {
    return this.mode === 'log' && this.from > 0 && this.to > this.from;
  }
  /** The value as placed on the axis (its logarithm on a log scale). */
  private t(value: number) {
    return this.isLog ? Math.log(Math.max(value, Number.MIN_VALUE)) : value;
  }

  private get top() {
    return this.height * this.margins.top;
  }
  private get bottom() {
    return this.height * (1 - this.margins.bottom);
  }
  private get k() {
    return (this.bottom - this.top) / (this.t(this.to) - this.t(this.from));
  }

  /** y in CSS pixels from the pane's top edge. */
  toY(price: number) {
    return this.bottom - (this.t(price) - this.t(this.from)) * this.k;
  }
  /** Value at y CSS pixels from the pane's top edge. */
  fromY(y: number) {
    const d = (this.bottom - y) / this.k;
    return this.isLog ? this.from * Math.exp(d) : this.from + d;
  }

  /**
   * The same scale for values multiplied by `factor` (a compared series): a view whose bounds are
   * divided by it, so toY, fromY and affine place `v` where `v · factor` sits on this scale.
   */
  scaled(factor: number): PriceScale {
    if (factor === 1 || !(factor > 0) || !Number.isFinite(factor)) return this;
    const view = Object.create(this) as PriceScale;
    view.from = this.from / factor;
    view.to = this.to / factor;
    return view;
  }

  /** Affine for GPU values stored relative to `origin` (price units). */
  affine(origin: number, dpr: number): Affine {
    const k = this.k;
    if (this.isLog) return { scale: -k * dpr, offset: this.bottom * dpr, log: { origin, inv: 1 / this.from } };
    return { scale: -k * dpr, offset: (this.bottom - (origin - this.from) * k) * dpr };
  }

  /** False until the first fit, so the initial range snaps instead of easing in from [0, 1]. */
  fitted = false;

  /**
   * Fit a data range; a flat range is widened so it stays drawable. `ease`
   * (0–1) moves only part of the way there so auto-scaling glides across
   * frames. Returns true while still moving.
   */
  fit(range: Range | null, ease = 1): boolean {
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return false;
    let { from, to } = range;
    if (to - from <= Math.abs(to) * 1e-9) {
      const pad = Math.abs(to) * 0.001 || 1;
      from -= pad;
      to += pad;
    }
    if (!this.fitted || ease >= 1) {
      this.from = from;
      this.to = to;
      this.fitted = true;
      return false;
    }
    // Stop once the remaining move is under a tenth of a pixel.
    const epsilon = ((this.to - this.from) / Math.max(1, this.height)) * 0.1;
    if (Math.abs(from - this.from) < epsilon && Math.abs(to - this.to) < epsilon) {
      this.from = from;
      this.to = to;
      return false;
    }
    this.from += (from - this.from) * ease;
    this.to += (to - this.to) * ease;
    return true;
  }

  /** Zoom around the pane centre; factor > 1 shows more price. */
  zoom(factor: number) {
    if (this.isLog) {
      const mid = Math.sqrt(this.from * this.to);
      const half = Math.sqrt(this.to / this.from) ** factor;
      if (Number.isFinite(half) && half > 1) {
        this.from = mid / half;
        this.to = mid * half;
      }
      return;
    }
    const mid = (this.from + this.to) / 2;
    const half = ((this.to - this.from) / 2) * factor;
    if (half > 0 && Number.isFinite(half)) {
      this.from = mid - half;
      this.to = mid + half;
    }
  }

  /** Move by a pixel delta (positive = content moves down). */
  pan(dy: number) {
    const shift = dy / this.k;
    if (this.isLog) {
      this.from *= Math.exp(shift);
      this.to *= Math.exp(shift);
      return;
    }
    this.from += shift;
    this.to += shift;
  }
}

/** Union of optional ranges. */
export function mergeRange(a: Range | null, b: Range | null): Range | null {
  if (!a) return b;
  if (!b) return a;
  return { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) };
}

/** First index with `values[i] >= target` in an ascending array. */
export function lowerBound(values: ArrayLike<number>, target: number, length = values.length): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
