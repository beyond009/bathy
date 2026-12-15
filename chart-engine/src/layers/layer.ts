import type { PriceScale, Range, TimeScale } from '../core/scale';
import { TimeGaps } from '../core/gaps';
import { MICROS_PER_SECOND } from '../core/scale';
import type { AreaProgram } from '../gl/areas';
import type { BandProgram } from '../gl/bands';
import type { CircleProgram } from '../gl/circles';
import type { HeatmapProgram } from '../gl/heatmap';
import type { LineProgram } from '../gl/lines';
import type { GL } from '../gl/program';
import type { RectProgram } from '../gl/rects';
import type { Theme } from '../theme';

/** Axis tag for the newest value. `time`/`end` (µs) let the chart show a live pulse and a bar-close countdown. */
export type LastValue = { value: number; color: string; time?: number; end?: number };

/** @internal GPU programs shared by the layers of one chart. */
export type Renderer = {
  gl: GL;
  rects: RectProgram;
  lines: LineProgram;
  heatmap: HeatmapProgram;
  bands: BandProgram;
  areas: AreaProgram;
  circles: CircleProgram;
};

/** Everything a layer needs to draw one frame inside its pane. */
export type Frame = {
  renderer: Renderer;
  dpr: number;
  time: TimeScale;
  price: PriceScale;
  /** Pane plot size in device pixels (GL viewport). */
  width: number;
  height: number;
  /** 2D context in CSS pixels, translated to the pane's top-left and clipped to its plot. */
  overlay: CanvasRenderingContext2D;
  theme: Theme;
};

/** Options every layer accepts. */
export type LayerOptions = {
  /** Price scale id within the pane. 'right' is the visible axis; any other id is an overlay scale. */
  scaleId?: string;
  /** Excluded layers never widen the auto-fitted price range (e.g. wide bands). */
  autoscale?: boolean;
  visible?: boolean;
  /** 0–1, multiplies everything the layer draws (default 1). */
  opacity?: number;
  /**
   * A compared series (another symbol). On a percent scale it is drawn relative to its own first
   * visible value, so series of any price level share the axis: +2% on the axis is +2% for each.
   * It never sets the scale's 0% itself. On other scales it is drawn as is.
   */
  compare?: boolean;
};

/**
 * A render primitive. Layers own their GPU resources, which are created
 * lazily on the first draw so a layer can be built before the chart mounts.
 */
export abstract class Layer {
  /** Price scale id within the pane; see {@link LayerOptions.scaleId}. */
  scaleId: string;
  /** Whether the layer widens the auto-fitted price range. */
  autoscale: boolean;
  /** Whether the layer is drawn; change it with {@link setVisible}. */
  visible: boolean;
  /** Current opacity (0–1); eases toward the target set by {@link setOpacity}. */
  opacity: number;
  /** See {@link LayerOptions.compare}. */
  readonly compare: boolean;
  /** @internal What a compared layer's values are multiplied by to sit on its percent scale (else 1). */
  priceFactor = 1;
  private opacityTarget: number;
  private notify: (() => void) | null = null;

  constructor(options: LayerOptions = {}) {
    this.scaleId = options.scaleId ?? 'right';
    this.autoscale = options.autoscale ?? true;
    this.visible = options.visible ?? true;
    this.opacity = this.opacityTarget = options.opacity ?? 1;
    this.compare = options.compare ?? false;
  }

  /** @internal */ attach(notify: () => void) {
    this.notify = notify;
  }
  /** @internal */ detach() {
    this.notify = null;
    this.dispose();
  }
  /** @internal Drop GPU objects after a context loss; they are rebuilt on the next draw. */
  releaseGpu() {
    this.dispose();
  }
  /** Value and colour for the price-axis tag (last close, last indicator value). */
  lastValue?(): LastValue | null;

  /** Show or hide the layer at once (no fade). */
  setVisible(visible: boolean) {
    if (visible !== this.visible) {
      this.visible = visible;
      this.changed();
    }
  }

  /**
   * Fade the whole layer to `opacity` (0–1) over about 200 ms, or at once with
   * `animate: false`. A hidden layer stays hidden; this only scales what it draws.
   */
  setOpacity(opacity: number, options: { animate?: boolean } = {}) {
    const target = Math.max(0, Math.min(1, opacity));
    if (options.animate === false) {
      if (target === this.opacity && target === this.opacityTarget) return;
      this.opacity = target;
    } else if (target === this.opacityTarget) return;
    this.opacityTarget = target;
    this.changed();
  }

  /** The chart's time gaps the layer's GPU data was last built with. */
  protected gaps: TimeGaps = TimeGaps.none;
  /** True once each time the chart's time gaps differ from those the GPU data was built with. */
  protected gapsChanged(frame: Frame): boolean {
    if (frame.time.gaps === this.gaps) return false;
    this.gaps = frame.time.gaps;
    return true;
  }
  /** Axis seconds from `origin` to `time` (µs) under the gaps the data is built with. */
  protected sec(time: number, origin: number) {
    return (this.gaps.toAxis(time) - this.gaps.toAxis(origin)) / MICROS_PER_SECOND;
  }

  /** @internal Advance the fade by `dt` ms; true while still fading. */
  stepOpacity(dt: number, instant: boolean): boolean {
    const gap = this.opacityTarget - this.opacity;
    if (gap === 0) return false;
    const step = instant ? Math.abs(gap) : dt / 200;
    this.opacity = Math.abs(gap) <= step ? this.opacityTarget : this.opacity + Math.sign(gap) * step;
    return this.opacity !== this.opacityTarget;
  }

  /** Ask the chart for a new frame. */
  protected changed() {
    this.notify?.();
  }

  /** @internal Draw with WebGL into the pane; called by the chart once per frame. */
  abstract draw(frame: Frame): void;
  /** Text and other Canvas2D work after the GL pass. */
  drawOverlay?(frame: Frame): void;
  /** Value range of the data intersecting [from, to] (µs), for auto-scaling. */
  priceRange(_from: number, _to: number): Range | null {
    return null;
  }
  /** Newest data time (µs), used by follow-latest. */
  latestTime(): number | null {
    return null;
  }
  /** First value at or after `from` and before `to`: the 0% of a percent scale. */
  baseValue?(from: number, to: number): number | null;
  /** Value under the time, for crosshair readouts. */
  valueAt?(time: number): unknown;
  protected abstract dispose(): void;
}
