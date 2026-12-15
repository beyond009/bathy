import { parseColor, toCss, withAlpha } from './core/color';
import { TimeGaps } from './core/gaps';
import { CONTEXT_ATTRIBUTES, type SharedContext } from './gl/shared';
import { followTime, mergeRange, TimeScale, type PriceScale, type Range } from './core/scale';
import { formatTimeLabel, scaleTicks, ticksAcrossGaps, timeTicks, TimeZone, type TimeLabelKind } from './core/ticks';
import { BandProgram } from './gl/bands';
import { AreaProgram } from './gl/areas';
import { CircleProgram } from './gl/circles';
import { HeatmapProgram } from './gl/heatmap';
import { LineProgram } from './gl/lines';
import type { Paint } from './gl/program';
import { RectBatch, RectProgram } from './gl/rects';
import { CandleLayer } from './layers/candles';
import { DrawingController } from './drawings/controller';
import { ENGLISH_TEXT, type DrawingText, type DrawView } from './drawings/tools';
import { MAIN_PANE } from './drawings/model';
import type { LastValue, Renderer } from './layers/layer';
import { Pane, type PaneOptions } from './pane';
import { ChartInput, type Hit } from './input';
import { DARK_THEME, type Theme } from './theme';

/** Options for {@link Chart}. Times are µs since the Unix epoch; sizes are CSS pixels. */
export type ChartOptions = {
  theme?: Theme;
  /** Price axis width, CSS px. */
  axisWidth?: number;
  /** Side of the price axis (default right). */
  priceAxis?: 'left' | 'right';
  /** Time axis height, CSS px. */
  timeAxisHeight?: number;
  /** Empty space right of the newest data while following, CSS px. */
  rightPadding?: number;
  /** Bar width, µs: a following view moves a whole bar at a time (see `followTime`). */
  followStep?: number;
  /** Smallest / largest visible span, µs. */
  minSpan?: number;
  maxSpan?: number;
  /** Earliest time the user may scroll to, µs. */
  earliest?: number;
  /** Latest time the view may reach, µs: the right edge stops here (a chart of a finished stretch of market). */
  latest?: number;
  /** Start following the newest data. */
  follow?: boolean;
  /** Height of the host's legend over the main pane (CSS px); callouts there flip below their point. */
  topInset?: number;
  /** Draw dates and times on the time axis and the crosshair (false hides them, e.g. to practise reading a chart without knowing its date). */
  timeLabels?: boolean;
  /** Draw at this many device pixels per CSS pixel instead of the screen's own ratio. For pictures of the chart: the ticking bar-close countdown is left out. */
  pixelRatio?: number;
  /** IANA time zone for axis labels and tick placement, such as `UTC` or `Asia/Tokyo`. Default: the browser's. */
  timeZone?: string;
  /** Locale for month names on the time axis (default: the browser's). */
  locale?: string;
  /** Text of a time label, replacing the default (see `TimeLabelKind`). `micros` is the label's instant. */
  formatTime?: (micros: number, kind: TimeLabelKind) => string;
  /**
   * Draw through a WebGL2 context shared with other charts (see {@link SharedContext}) instead of
   * one of its own: for pages with many charts, where browsers would otherwise drop contexts.
   */
  context?: SharedContext;
  /** Large faint text in the middle of the main pane, such as the symbol and interval. */
  watermark?: Watermark | null;
};

/** What moved the view: the user (drag, wheel, keys), an API call, following the newest data, or a resize. */
/** See {@link ChartOptions.watermark}. */
export type Watermark = {
  /** One line per `\n`. */
  text: string;
  /** Default: the theme's muted text at 12% opacity. */
  color?: string;
  /** CSS px (default 48); later lines are drawn at 60% of it. */
  fontSize?: number;
};

export type ViewportSource = 'user' | 'api' | 'follow' | 'resize';
/** The point under the crosshair: data coordinates, the pane it is in, and pane-local CSS pixels. */
export type CrosshairEvent = { time: number; price: number; pane: Pane; paneIndex: number; x: number; y: number };
/** Events {@link Chart.on} can listen to, with their payloads. */
export type ChartEvents = {
  viewport: { range: Range; source: ViewportSource };
  crosshair: CrosshairEvent | null;
  click: CrosshairEvent;
  follow: boolean;
  /** After each rendered frame; price scales hold their fitted ranges at this point. */
  frame: undefined;
  /** A pane separator was dragged; weights are the panes' new relative heights. */
  layout: { panes: Pane[]; weights: number[] };
};
/** A {@link Chart.on} listener. */
export type Listener<K extends keyof ChartEvents> = (event: ChartEvents[K]) => void;

const DAY = 86_400_000_000;

/**
 * A WebGL2 chart: panes stacked over one continuous time axis. Rendering is
 * on demand (data, view or pointer changes schedule one animation frame).
 */
export class Chart {
  /** The time axis shared by all panes. */
  readonly time = new TimeScale();
  /** Panes from top to bottom; `panes[0]` is the main pane. Use {@link addPane} / {@link removePane} to change them. */
  readonly panes: Pane[] = [];
  /** Element the chart created inside the container; it holds both canvases. */
  readonly root: HTMLDivElement;
  /** The chart's base canvas: WebGL2 of its own, or 2D with a {@link SharedContext}'s frames copied in. */
  private readonly glCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly shared: SharedContext | null;
  private readonly copy: CanvasRenderingContext2D | null = null;
  /** How the shared context reaches this chart on a context loss and restore. */
  private readonly member = { lost: () => this.contextLost(), restored: () => this.onContextRestored() };
  private readonly overlay: CanvasRenderingContext2D;
  private gl: WebGL2RenderingContext;
  private renderer: Renderer | null = null;
  private grids = new WeakMap<Pane, RectBatch>();
  private theme: Theme;
  private watermark: Watermark | null;
  private options: Required<
    Omit<
      ChartOptions,
      | 'theme'
      | 'earliest'
      | 'latest'
      | 'follow'
      | 'pixelRatio'
      | 'followStep'
      | 'timeZone'
      | 'locale'
      | 'formatTime'
      | 'context'
      | 'watermark'
    >
  > & { earliest: number | null; latest: number | null; pixelRatio: number | null };
  private following: boolean;
  private followStep: number | null;
  private lastLatest: number | null = null;
  private frame: number | null = null;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private readonly input: ChartInput;
  /** A time shown by another chart's crosshair (a linked chart); drawn only while this one has no pointer. */
  private linkedTime: number | null = null;
  private listeners = new Map<keyof ChartEvents, Set<(event: never) => void>>();
  private readonly resize: ResizeObserver;
  private destroyed = false;
  /** CPU time of the last frame (ms) and frames rendered; for diagnostics and benchmarks. */
  readonly stats = { frameMs: 0, frames: 0 };
  /** User drawings on the main pane (trend lines, fib, positions…). */
  readonly drawings = new DrawingController(() => this.requestRender());
  private drawingText: DrawingText = ENGLISH_TEXT;
  // Motion: an eased target range (zoom, glide to latest) and kinetic panning.
  private readonly reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private target: { range: Range; source: ViewportSource } | null = null;
  /** Kinetic pan velocity in µs per ms after a flick. */
  private velocity = 0;
  private lastFrameAt = 0;
  /** Live pulse: when the newest price last changed. */
  private pulse: { value: number; at: number } | null = null;
  /** Wakes the chart for the next second of a bar-close countdown; armed only while one is shown. */
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private countdownShown = false;
  /** Opacity of the layer being drawn, read by this chart's GPU programs (the shared context's, if any). */
  private readonly paint: Paint;
  private zone: TimeZone;
  private locale: string | undefined;
  private formatTime: ((micros: number, kind: TimeLabelKind) => string) | null;

  /** Whether this browser can create a WebGL2 context. Check before constructing a chart. */
  static isSupported(): boolean {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch {
      return false;
    }
  }

  constructor(
    readonly container: HTMLElement,
    options: ChartOptions = {},
  ) {
    this.theme = options.theme ?? DARK_THEME;
    this.watermark = options.watermark ?? null;
    this.options = {
      axisWidth: options.axisWidth ?? 72,
      priceAxis: options.priceAxis ?? 'right',
      timeAxisHeight: options.timeAxisHeight ?? 24,
      rightPadding: options.rightPadding ?? 64,
      minSpan: options.minSpan ?? 60_000_000,
      maxSpan: options.maxSpan ?? 400 * DAY,
      earliest: options.earliest ?? null,
      latest: options.latest ?? null,
      topInset: options.topInset ?? 0,
      timeLabels: options.timeLabels ?? true,
      pixelRatio: options.pixelRatio ?? null,
    };
    this.following = options.follow ?? true;
    this.zone = new TimeZone(options.timeZone);
    this.locale = options.locale;
    this.formatTime = options.formatTime ?? null;
    this.followStep = options.followStep ?? null;
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:relative;width:100%;height:100%;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;';
    this.glCanvas = document.createElement('canvas');
    this.overlayCanvas = document.createElement('canvas');
    for (const c of [this.glCanvas, this.overlayCanvas]) {
      c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
      this.root.appendChild(c);
    }
    this.overlayCanvas.style.cursor = 'crosshair';
    container.appendChild(this.root);
    this.shared = options.context ?? null;
    if (this.shared) {
      this.gl = this.shared.gl;
      this.paint = this.shared.paint;
      this.copy = this.glCanvas.getContext('2d', { alpha: false })!;
      this.shared.attach(this.member);
    } else {
      const gl = this.glCanvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
      if (!gl) throw new Error('bathy: WebGL2 is not available (enable hardware acceleration)');
      this.gl = gl;
      this.paint = { alpha: 1 };
      this.glCanvas.addEventListener('webglcontextlost', this.onContextLost);
      this.glCanvas.addEventListener('webglcontextrestored', this.onContextRestored);
    }
    this.overlay = this.overlayCanvas.getContext('2d')!;
    this.input = new ChartInput(this.overlayCanvas, {
      time: this.time,
      panes: this.panes,
      drawings: this.drawings,
      reducedMotion: this.reducedMotion,
      height: () => this.cssHeight,
      plotLeft: () => this.plotLeft,
      hit: (x, y) => this.hit(x, y),
      separatorAt: (y, slop) => this.separatorAt(y, slop),
      drawingView: (pane) => this.drawingView(pane),
      applyView: (range, source) => this.applyView(range, source),
      updateFollow: () => this.updateFollow(),
      settledRange: () => this.settledRange,
      stopMotion: () => {
        this.target = null;
        this.velocity = 0;
      },
      flick: (velocity) => {
        this.velocity = velocity;
      },
      zoomTo: (range, eased) => {
        this.velocity = 0;
        if (eased) {
          this.target = { range: this.clampRange(range), source: 'user' };
          this.requestRender();
        } else {
          this.target = null;
          this.applyView(range, 'user');
        }
      },
      scrollToLatest: () => this.scrollToLatest(),
      resizeNeighbours: (above, below, heights, dy) => this.resizeNeighbours(above, below, heights, dy),
      // A separator drag ends between frames: lay out first, so listeners read the new pixel heights, not last frame's.
      emit: (type, event) => {
        if (type === 'layout') this.layout();
        this.emit(type, event);
      },
      requestRender: this.requestRender,
    });
    this.resize = new ResizeObserver(() => this.requestRender());
    this.resize.observe(this.root);
    const now = Date.now() * 1000;
    this.time.set({ from: now - DAY / 2, to: now });
    this.addPane({ weight: 3, id: MAIN_PANE });
  }

  /** The first pane (candles). */
  get main(): Pane {
    return this.panes[0]!;
  }
  /** Whether the view keeps the newest data at its right edge. */
  get isFollowing() {
    return this.following;
  }
  /** Where the visible range is heading: the glide target while easing, else the current range. */
  get settledRange(): Range {
    return this.target ? { ...this.target.range } : { from: this.time.from, to: this.time.to };
  }
  /** The active theme. */
  get currentTheme(): Theme {
    return this.theme;
  }

  /** Add a pane below the others. */
  addPane(options?: PaneOptions): Pane {
    const pane = new Pane(this.onDataChange, options);
    this.panes.push(pane);
    this.requestRender();
    return pane;
  }

  /** Remove a pane and its layers. The main pane cannot be removed. */
  removePane(pane: Pane) {
    const i = this.panes.indexOf(pane);
    if (i <= 0) return; // the main pane stays
    for (const layer of [...pane.layers]) pane.remove(layer);
    this.panes.splice(i, 1);
    this.requestRender();
  }

  /** Move a pane to `index` (1 or more: the main pane stays on top). */
  movePane(pane: Pane, index: number) {
    const i = this.panes.indexOf(pane);
    if (i <= 0) return;
    this.panes.splice(i, 1);
    this.panes.splice(Math.max(1, Math.min(index, this.panes.length)), 0, pane);
    this.requestRender();
  }

  /**
   * Move the separator under `pane` by `dy` CSS px (positive makes `pane` taller), resizing
   * only it and the pane below — the same rule as dragging. Emits `layout`. For keyboard use.
   */
  resizePane(pane: Pane, dy: number) {
    const i = this.panes.indexOf(pane);
    const below = this.panes[i + 1];
    if (i < 0 || !below) return;
    this.resizeNeighbours(pane, below, [pane.height, below.height], dy);
    // Lay out now so listeners read the new pixel heights, not last frame's.
    this.layout();
    this.emit('layout', { panes: [...this.panes], weights: this.panes.map((p) => p.weight) });
  }

  /** Resize two neighbours only; weights follow pixel heights so other panes keep theirs. */
  private resizeNeighbours(above: Pane, below: Pane, heights: [number, number], dy: number) {
    const total = heights[0] + heights[1];
    const height = Math.max(above.minHeight, Math.min(total - below.minHeight, heights[0] + dy));
    const scale = (above.weight + below.weight) / total;
    above.weight = height * scale;
    below.weight = (total - height) * scale;
    this.requestRender();
  }

  /** Switch colours and fonts; takes effect on the next frame. */
  setTheme(theme: Theme) {
    this.theme = theme;
    this.requestRender();
  }

  /** Show, change or (null) remove the watermark; takes effect on the next frame. */
  setWatermark(watermark: Watermark | null) {
    this.watermark = watermark;
    this.requestRender();
  }

  /** Words used in drawing labels (position tool, measurements). */
  setDrawingText(text: Partial<DrawingText>) {
    this.drawingText = { ...ENGLISH_TEXT, ...text };
    this.requestRender();
  }

  /**
   * A pane as the drawing layer sees it (pane-local CSS px), or null before layout or for a
   * pane without an `id` (drawings need one to be saved with). Without `pane`: the pane of
   * the drawing in hand or selected, else the main pane.
   */
  drawingView(pane?: Pane): DrawView | null {
    if (!pane) {
      const active = this.drawings.activePane();
      pane = (active !== null ? this.panes.find((p) => p.id === active) : undefined) ?? this.main;
    }
    if (!pane || pane.id === null || pane.height <= 1) return null;
    const findCandles = (p: Pane) => p.layers.find((l): l is CandleLayer => l instanceof CandleLayer && l.visible);
    const candles = findCandles(pane);
    const scale = pane.scale(candles?.scaleId ?? 'right');
    const time = this.time;
    // A sub-pane has no bars of its own: anchors snap to the main pane's bar width.
    const interval = (candles ?? findCandles(this.main))?.interval ?? this.followStep ?? 60_000_000;
    const decimals = Math.max(scaleTicks(scale).decimals + 1, pane.valueDecimals);
    const format = pane.formatPrice;
    return {
      pane: pane.id,
      top: pane.top,
      width: this.plotWidth(),
      height: pane.height,
      interval,
      rawX: (t) => time.toX(t),
      x: (t) => time.toX(Math.floor(t / interval) * interval + interval / 2),
      y: (p) => scale.toY(p),
      time: (x) => time.fromX(x),
      price: (y) => scale.fromY(y),
      bar: (t) => candles?.valueAt(t) ?? null,
      bars: (from, to) => candles?.bars(from, to) ?? [],
      formatPrice: (v) => (format ? format(v, decimals) : v.toFixed(decimals)),
      theme: this.theme,
      text: this.drawingText,
      ctx: this.overlay,
    };
  }

  /** Change options after construction; options not given keep their values. */
  setOptions(
    options: Pick<
      ChartOptions,
      | 'earliest'
      | 'priceAxis'
      | 'timeZone'
      | 'locale'
      | 'formatTime'
      | 'minSpan'
      | 'maxSpan'
      | 'rightPadding'
      | 'topInset'
      | 'timeLabels'
      | 'followStep'
    >,
  ) {
    if (options.followStep !== undefined) this.followStep = options.followStep;
    if (options.timeLabels !== undefined) this.options.timeLabels = options.timeLabels;
    if (options.topInset !== undefined) this.options.topInset = options.topInset;
    if (options.earliest !== undefined) this.options.earliest = options.earliest;
    if (options.minSpan !== undefined) this.options.minSpan = options.minSpan;
    if (options.maxSpan !== undefined) this.options.maxSpan = options.maxSpan;
    if (options.rightPadding !== undefined) this.options.rightPadding = options.rightPadding;
    if (options.priceAxis !== undefined) this.options.priceAxis = options.priceAxis;
    if ('timeZone' in options) this.zone = new TimeZone(options.timeZone);
    if ('locale' in options) this.locale = options.locale;
    if ('formatTime' in options) this.formatTime = options.formatTime ?? null;
    this.requestRender();
  }

  /**
   * Leave stretches of time out of the axis (closed sessions, weekends, holidays): the bars on
   * either side meet, the way an index axis lays them out. `gapsFromBars` builds the list from
   * bar times. Layers rebuild their GPU data once; panning and zooming keep the bars' width
   * across gaps. Pass null or [] for a continuous axis again. Times inside a gap are drawn at its
   * start; the visible range keeps its edges.
   */
  setTimeGaps(gaps: readonly Range[] | null) {
    const next = gaps?.length ? new TimeGaps(gaps) : TimeGaps.none;
    if (next === this.time.gaps) return;
    this.time.gaps = next;
    this.target = null;
    this.velocity = 0;
    this.applyView({ from: this.time.from, to: this.time.to }, 'api');
    this.requestRender();
  }

  /**
   * The time range in view now (µs). During a glide this is where the view is, not where it is heading: see
   * {@link settledRange}.
   */
  getVisibleRange(): Range {
    return { from: this.time.from, to: this.time.to };
  }

  /** Show a time range (eased unless `animate` is false). Following stops unless the range reaches the newest data. */
  setVisibleRange(range: Range, options: { animate?: boolean } = {}) {
    this.velocity = 0;
    if (options.animate === false || this.reducedMotion) {
      this.target = null;
      this.applyView(range, 'api');
      this.updateFollow();
    } else {
      this.target = { range: this.clampRange(range), source: 'api' };
      this.requestRender();
    }
  }

  /** Glide to the newest data and keep following it. */
  scrollToLatest() {
    this.velocity = 0;
    this.setFollow(true);
    for (const pane of this.panes) for (const s of pane.scales.values()) s.auto = true;
    // Replace any pending glide; with no data yet, the first data change does the follow.
    if (this.latest() === null) {
      // Keep the requested span (apply a pending glide at once) so the first follow uses it.
      const pending = this.target;
      this.target = null;
      this.lastLatest = null;
      if (pending) this.applyView(pending.range, pending.source);
      return;
    }
    this.followLatest(true, !this.reducedMotion);
  }

  /** Listen to a chart event. Returns a function that removes the listener. */
  on<K extends keyof ChartEvents>(type: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /**
   * Schedule one frame. Layers and panes call this themselves; call it after changing a scale or a layer field
   * directly.
   */
  requestRender = () => {
    if (this.frame !== null || this.destroyed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.render();
    });
  };

  /**
   * The current frame as one canvas (plot plus axes), at device resolution. The frame is drawn
   * here and copied at once: the WebGL buffer is not kept after the browser presents it.
   */
  capture(): HTMLCanvasElement {
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.render();
    const out = document.createElement('canvas');
    out.width = this.glCanvas.width;
    out.height = this.glCanvas.height;
    const ctx = out.getContext('2d')!;
    ctx.drawImage(this.glCanvas, 0, 0);
    ctx.drawImage(this.overlayCanvas, 0, 0);
    return out;
  }

  /** Stop rendering, release GPU resources and remove the chart from the page. The chart cannot be used afterwards. */
  destroy() {
    this.destroyed = true;
    if (this.countdownTimer !== null) clearTimeout(this.countdownTimer);
    this.input.destroy();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    for (const pane of this.panes) for (const layer of [...pane.layers]) pane.remove(layer);
    if (this.shared) {
      // The programs and the context belong to the shared context; only this chart's grid lines go.
      for (const pane of this.panes) this.grids.get(pane)?.dispose();
      this.shared.detach(this.member);
    } else {
      this.renderer?.rects.dispose();
      this.renderer?.lines.dispose();
      this.renderer?.heatmap.dispose();
      this.renderer?.bands.dispose();
      this.renderer?.areas.dispose();
      this.renderer?.circles.dispose();
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.root.remove();
  }

  // ---------------------------------------------------------------- data flow

  private onDataChange = () => {
    if (this.following) this.followLatest(false);
    this.requestRender();
  };

  private latest(): number | null {
    let latest: number | null = null;
    for (const pane of this.panes)
      for (const layer of pane.layers) {
        const t = layer.visible ? layer.latestTime() : null;
        if (t !== null && (latest === null || t > latest)) latest = t;
      }
    return latest;
  }

  /** Keep the newest data at the right edge (plus padding) at the current span. */
  private followLatest(force: boolean, animate = false) {
    const newest = this.latest();
    if (newest === null) return;
    const latest = followTime(newest, this.followStep);
    if (!force && this.lastLatest !== null && latest <= this.lastLatest) return;
    this.lastLatest = latest;
    const g = this.time.gaps;
    const span = this.target?.range
      ? g.toAxis(this.target.range.to) - g.toAxis(this.target.range.from)
      : this.time.axisSpan;
    const pad = (this.options.rightPadding / Math.max(1, this.plotWidth())) * span;
    const end = g.toAxis(latest) + pad;
    const range = { from: g.toReal(end - span), to: g.toReal(end) };
    // A glide in progress retargets instead of jumping; live ticks otherwise snap so the tail stays crisp.
    if (animate || this.target) {
      this.target = { range: this.clampRange(range), source: 'follow' };
      this.requestRender();
    } else this.applyView(range, 'follow');
  }

  private setFollow(value: boolean) {
    if (value === this.following) return;
    this.following = value;
    this.emit('follow', value);
  }

  private updateFollow() {
    const latest = this.latest();
    // No data yet is not a reason to stop following: the first bars should snap into view.
    if (latest === null) return;
    this.setFollow(this.time.to >= latest && this.time.from <= latest);
    this.lastLatest = latest;
  }

  /** Apply span limits and the history start. Targets are clamped too, so repeated zooming past a limit does not pile up. */
  private clampRange(range: Range): Range {
    // On the axis: spans and edges leave out the time gaps (identity without gaps).
    const g = this.time.gaps;
    let from = g.toAxis(range.from);
    let to = g.toAxis(range.to);
    const span = Math.max(this.options.minSpan, Math.min(this.options.maxSpan, to - from));
    if (to - from !== span) {
      const mid = (from + to) / 2;
      from = mid - span / 2;
      to = mid + span / 2;
    }
    const earliest = this.options.earliest === null ? null : g.toAxis(this.options.earliest);
    if (earliest !== null && from < earliest - span * 0.5) {
      from = earliest - span * 0.5;
      to = from + span;
    }
    // The right edge wins over the left one: nothing after `latest` is ever shown.
    const latest = this.options.latest === null ? null : g.toAxis(this.options.latest);
    if (latest !== null && to > latest) {
      to = latest;
      from = to - span;
    }
    return g.count ? { from: g.toReal(from), to: g.toReal(to) } : { from, to };
  }

  private applyView(range: Range, source: ViewportSource) {
    const { from, to } = this.clampRange(range);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    if (from === this.time.from && to === this.time.to) return;
    this.time.set({ from, to });
    this.emit('viewport', { range: { from, to }, source });
    this.requestRender();
  }

  private emit<K extends keyof ChartEvents>(type: K, event: ChartEvents[K]) {
    this.listeners.get(type)?.forEach((l) => (l as Listener<K>)(event));
  }

  // ---------------------------------------------------------------- rendering

  /** Plot width in CSS px; measures the container if no frame has laid it out yet. */
  /**
   * Left edge of the plot in the chart, CSS px: the axis width when the price axis is on the left, else 0.
   * Pointer positions in events (`x`) and drawing boxes are measured from here.
   */
  get plotLeft() {
    return this.options.priceAxis === 'left' ? this.options.axisWidth : 0;
  }

  /** A value as the axis shows it: a signed percentage of the base on a percent scale, else the pane's price format. */
  private formatValue(pane: Pane, scale: PriceScale | null, value: number, decimals: number): string {
    if (scale?.mode === 'percent' && scale.base) {
      const percent = (value / scale.base - 1) * 100;
      return `${percent > 0 ? '+' : ''}${percent.toFixed(decimals)}%`;
    }
    return pane.formatPrice ? pane.formatPrice(value, decimals) : value.toFixed(decimals);
  }

  private plotWidth() {
    const width = this.cssWidth || this.root.getBoundingClientRect().width;
    return Math.max(1, width - this.options.axisWidth);
  }

  private ensureRenderer(): Renderer {
    if (this.shared) return (this.renderer = this.shared.renderer());
    this.renderer ??= {
      gl: this.gl,
      rects: new RectProgram(this.gl, this.paint),
      lines: new LineProgram(this.gl, this.paint),
      heatmap: new HeatmapProgram(this.gl, this.paint),
      bands: new BandProgram(this.gl, this.paint),
      areas: new AreaProgram(this.gl, this.paint),
      circles: new CircleProgram(this.gl, this.paint),
    };
    return this.renderer;
  }

  private layout() {
    const rect = this.root.getBoundingClientRect();
    const dpr = this.options.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 3);
    if (rect.width !== this.cssWidth || rect.height !== this.cssHeight || dpr !== this.dpr) {
      const widthChanged = this.cssWidth > 0 && rect.width !== this.cssWidth;
      const previousPlot = this.plotWidth();
      this.cssWidth = rect.width;
      this.cssHeight = rect.height;
      this.dpr = dpr;
      for (const c of [this.glCanvas, this.overlayCanvas]) {
        c.width = Math.max(1, Math.round(rect.width * dpr));
        c.height = Math.max(1, Math.round(rect.height * dpr));
      }
      // Keep the time density on resize: a wider window shows more history.
      if (widthChanged) this.applyView(this.time.moved(0, this.plotWidth() / previousPlot, 1), 'resize');
    }
    this.time.width = this.plotWidth();
    // Panes are separated by 1px lines; the last pane takes the remainder.
    const available = Math.max(0, this.cssHeight - this.options.timeAxisHeight - (this.panes.length - 1));
    const total = this.panes.reduce((sum, p) => sum + p.weight, 0) || 1;
    let top = 0;
    let used = 0;
    this.panes.forEach((pane, i) => {
      const last = i === this.panes.length - 1;
      const height = last ? available - used : Math.max(pane.minHeight, Math.round((available * pane.weight) / total));
      pane.top = top;
      pane.height = Math.max(1, height);
      top += pane.height + 1;
      used += pane.height;
    });
  }

  /** Fit auto scales to the visible data, easing toward it. Returns true while a scale still moves. */
  private autoscale(pane: Pane, ease: number): boolean {
    let moving = false;
    for (const [id, scale] of pane.scales) {
      scale.height = pane.height;
      if (scale.mode === 'percent') {
        scale.base = null;
        for (const layer of pane.layers)
          if (layer.visible && !layer.compare && layer.scaleId === id && layer.baseValue) {
            scale.base = layer.baseValue(this.time.from, this.time.to);
            if (scale.base) break;
          }
      }
      for (const layer of pane.layers) {
        if (layer.scaleId !== id || !layer.compare) continue;
        const own = scale.base && layer.baseValue ? layer.baseValue(this.time.from, this.time.to) : null;
        layer.priceFactor = scale.base && own && own > 0 ? scale.base / own : 1;
      }
      if (!scale.auto) continue;
      let range: Range | null = null;
      for (const layer of pane.layers)
        if (layer.visible && layer.autoscale && layer.scaleId === id) {
          const r = layer.priceRange(this.time.from, this.time.to);
          const f = layer.priceFactor;
          range = mergeRange(range, r && f !== 1 ? { from: r.from * f, to: r.to * f } : r);
        }
      if (scale.include && range) range = mergeRange(range, scale.include);
      if (scale.fit(range, ease)) moving = true;
    }
    return moving;
  }

  private render() {
    if (this.destroyed || this.gl.isContextLost()) return;
    const started = performance.now();
    this.layout();
    const dt = this.lastFrameAt ? Math.min(64, started - this.lastFrameAt) : 16;
    let moving = this.step(dt);
    const gl = this.gl;
    const r = this.ensureRenderer();
    // A shared context's canvas must hold this chart's frame; it draws into its bottom-left corner.
    this.shared?.fit(this.glCanvas.width, this.glCanvas.height);
    const dpr = this.dpr;
    const theme = this.theme;
    const bg = parseColor(theme.background);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    gl.clearColor(bg[0] / 255, bg[1] / 255, bg[2] / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    this.paint.alpha = 1;
    const ctx = this.overlay;
    // Everything on the overlay is drawn in plot coordinates: x = 0 is the plot's left edge.
    ctx.setTransform(dpr, 0, 0, dpr, this.plotLeft * dpr, 0);
    ctx.clearRect(-this.plotLeft, 0, this.cssWidth, this.cssHeight);
    const plotW = this.plotWidth();
    const ticks = timeTicks(this.time, plotW, this.zone, 84, this.time.axisSpan);
    if (this.time.gaps.count) ticks.ticks = ticksAcrossGaps(ticks.ticks, this.time.gaps, (t) => this.time.toX(t), 60);
    this.drawWatermark(plotW);

    const ease = this.reducedMotion ? 1 : 1 - Math.exp(-dt / 90);
    for (const pane of this.panes) {
      if (this.autoscale(pane, ease)) moving = true;
      const vx = Math.round(this.plotLeft * dpr);
      const vy = Math.round((this.cssHeight - pane.top - pane.height) * dpr);
      const vw = Math.round(plotW * dpr);
      const vh = Math.round(pane.height * dpr);
      gl.viewport(vx, vy, vw, vh);
      gl.scissor(vx, vy, vw, vh);
      const axis = pane.scale('right');
      this.drawGrid(
        pane,
        ticks.ticks.map((t) => t.time),
        scaleTicks(axis).values,
        r,
        vw,
        vh,
      );
      const frameBase = { renderer: r, dpr, time: this.time, width: vw, height: vh, overlay: ctx, theme };
      for (const layer of pane.layers) {
        if (layer.stepOpacity(dt, this.reducedMotion)) moving = true;
        if (!layer.visible || layer.opacity <= 0) continue;
        this.paint.alpha = layer.opacity;
        layer.draw({ ...frameBase, price: pane.scale(layer.scaleId).scaled(layer.priceFactor) });
      }
      this.paint.alpha = 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, pane.top, plotW, pane.height);
      ctx.clip();
      ctx.translate(0, pane.top);
      for (const layer of pane.layers) {
        if (!layer.visible || !layer.drawOverlay || layer.opacity <= 0) continue;
        ctx.globalAlpha = layer.opacity;
        layer.drawOverlay({ ...frameBase, price: pane.scale(layer.scaleId).scaled(layer.priceFactor) });
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }
    if (this.drawLive(started)) moving = true;
    const views: DrawView[] = [];
    for (const pane of this.panes) {
      const view = this.drawingView(pane);
      if (!view) continue;
      views.push(view);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, pane.top, plotW, pane.height);
      ctx.clip();
      ctx.translate(0, pane.top);
      this.drawings.draw(view);
      ctx.restore();
    }
    this.countdownShown = false;
    this.drawAxes(ticks);
    for (const view of views) this.drawDrawingMarks(view);
    this.drawCrosshair();
    if (this.copy && this.shared) {
      // Copied in the same task: the shared drawing buffer is not kept past it.
      const { width, height } = this.glCanvas;
      this.copy.drawImage(
        this.shared.canvas,
        0,
        this.shared.canvas.height - height,
        width,
        height,
        0,
        0,
        width,
        height,
      );
    }
    this.stats.frameMs = performance.now() - started;
    this.stats.frames++;
    this.lastFrameAt = moving ? started : 0;
    this.emit('frame', undefined);
    if (moving) this.requestRender();
    else if (this.countdownShown && this.countdownTimer === null)
      // Wake just after the next whole second, when the countdown text changes.
      this.countdownTimer = setTimeout(
        () => {
          this.countdownTimer = null;
          this.requestRender();
        },
        1005 - (Date.now() % 1000),
      );
  }

  /** Text of a time label in the chart's zone, through the host's `formatTime` when given. */
  private timeLabel(micros: number, kind: TimeLabelKind): string {
    return this.formatTime ? this.formatTime(micros, kind) : formatTimeLabel(micros, kind, this.zone, this.locale);
  }

  /** Advance the eased target and kinetic pan by `dt` ms. Returns true while anything still moves. */
  private step(dt: number): boolean {
    let moving = false;
    if (this.target) {
      const { range, source } = this.target;
      const k = 1 - Math.exp(-dt / 75);
      // Eased on the axis, so a glide across gaps keeps an even pace.
      const g = this.time.gaps;
      const [a0, a1, b0, b1] = [this.time.from, this.time.to, range.from, range.to].map((t) => g.toAxis(t)) as [
        number,
        number,
        number,
        number,
      ];
      const from = a0 + (b0 - a0) * k;
      const to = a1 + (b1 - a1) * k;
      const remaining = Math.max(Math.abs(b0 - from), Math.abs(b1 - to)) * this.time.density;
      if (remaining < 0.3) {
        this.target = null;
        this.applyView(range, source);
      } else {
        this.applyView({ from: g.toReal(from), to: g.toReal(to) }, source);
        moving = true;
      }
      if (source !== 'follow') this.updateFollow();
    }
    if (this.velocity) {
      const before = this.time.from;
      // Velocity is in axis µs per ms.
      this.applyView(this.time.moved(this.velocity * dt), 'user');
      this.velocity *= Math.exp(-dt / 325);
      // Stop when slower than 0.02 px/ms or pinned at the history edge.
      if (Math.abs(this.velocity) * this.time.density < 0.02 || this.time.from === before) this.velocity = 0;
      else moving = true;
      this.updateFollow();
    }
    return moving;
  }

  private drawWatermark(plotW: number) {
    const mark = this.watermark;
    const pane = this.panes[0];
    if (!mark?.text || !pane) return;
    const ctx = this.overlay;
    const theme = this.theme;
    const size = mark.fontSize ?? 48;
    const lines = mark.text.split('\n');
    const sizes = lines.map((_, i) => (i === 0 ? size : Math.round(size * 0.6)));
    const total = sizes.reduce((a, b) => a + b * 1.2, 0);
    let y = pane.top + pane.height / 2 - total / 2;
    ctx.save();
    ctx.fillStyle = mark.color ?? toCss(withAlpha(parseColor(theme.mutedText), 0.12));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    lines.forEach((line, i) => {
      ctx.font = `600 ${sizes[i]}px ${theme.fontFamily}`;
      ctx.fillText(line, plotW / 2, y + sizes[i]! * 0.1, plotW - 16);
      y += sizes[i]! * 1.2;
    });
    ctx.restore();
  }

  private drawGrid(pane: Pane, times: number[], prices: number[], r: Renderer, width: number, height: number) {
    let batch = this.grids.get(pane);
    if (!batch) {
      batch = new RectBatch(r.rects, 64);
      this.grids.set(pane, batch);
    }
    const color = parseColor(this.theme.grid);
    // A fully transparent grid colour turns the grid off.
    if (color[3] === 0) {
      batch.count = 0;
      return;
    }
    const scale = pane.scale('right');
    const t0 = this.time.from;
    const p0 = scale.from;
    const line = -Math.max(1, Math.round(this.dpr));
    const y = scale.affine(p0, this.dpr);
    // Data values at the pane's top and bottom edges, so vertical lines span the margins too.
    const top = -y.offset / y.scale;
    const bottom = (height - y.offset) / y.scale;
    if (!this.theme.gridVertical) times = [];
    batch.count = times.length + prices.length;
    let i = 0;
    for (const t of times)
      batch.set(i++, this.time.seconds(t, t0), this.time.seconds(t, t0), bottom, top, line, 0, color);
    for (const p of prices) batch.set(i++, 0, this.time.axisSpan / 1e6, p - p0, p - p0, 0, line, color);
    batch.draw(this.time.affine(t0, this.dpr), y, width, height);
  }

  private drawAxes(ticks: ReturnType<typeof timeTicks>) {
    const ctx = this.overlay;
    const theme = this.theme;
    const plotW = this.plotWidth();
    const axisW = this.options.axisWidth;
    ctx.font = `500 ${theme.fontSize}px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = theme.background;
    const left = this.options.priceAxis === 'left';
    ctx.fillRect(left ? -axisW : plotW, 0, axisW, this.cssHeight);
    ctx.fillRect(
      -this.plotLeft,
      this.cssHeight - this.options.timeAxisHeight,
      this.cssWidth,
      this.options.timeAxisHeight,
    );
    ctx.strokeStyle = theme.axisLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const pane of this.panes.slice(1)) {
      ctx.moveTo(-this.plotLeft, pane.top - 0.5);
      ctx.lineTo(this.cssWidth - this.plotLeft, pane.top - 0.5);
    }
    ctx.stroke();
    const wall = Date.now() * 1000;
    for (const pane of this.panes) {
      const scale = pane.scale('right');
      const t = scaleTicks(scale);
      const format = (v: number) => this.formatValue(pane, scale, v, t.decimals);
      // A value tag shows the series' own precision, not the grid's.
      const tagDecimals = Math.max(t.decimals, pane.valueDecimals);
      ctx.fillStyle = theme.mutedText;
      ctx.textAlign = left ? 'right' : 'left';
      for (const v of t.values) {
        const y = pane.top + scale.toY(v);
        if (y > pane.top + 6 && y < pane.top + pane.height - 6) ctx.fillText(format(v), left ? -8 : plotW + 8, y);
      }
      // Series pills; the newest candle's pill carries a bar-close countdown underneath.
      const tags: { y: number; text: string; color: string; countdown: string | null }[] = [];
      for (const layer of pane.layers) {
        const last: LastValue | null = layer.visible && layer.lastValue ? layer.lastValue() : null;
        if (!last) continue;
        const y = pane.top + pane.scale(layer.scaleId).toY(last.value * layer.priceFactor);
        if (y < pane.top + 6 || y > pane.top + pane.height - 6) continue;
        const left = last.end !== undefined ? last.end - wall : -1;
        tags.push({
          y,
          text:
            layer.scaleId === 'right'
              ? this.formatValue(
                  pane,
                  scale,
                  last.value * layer.priceFactor,
                  scale.mode === 'percent' ? 2 : tagDecimals,
                )
              : this.formatValue(pane, null, last.value, tagDecimals),
          color: last.color,
          countdown: this.options.pixelRatio === null && left > 0 && left < 86_400_000_000 ? countdown(left) : null,
        });
        if (tags.at(-1)!.countdown) this.countdownShown = true;
      }
      for (const tag of this.spread(tags, theme.fontSize + 7)) {
        this.pill(tag.y, tag.text, tag.color, readableOn(tag.color));
        if (tag.countdown) this.pill(tag.y + theme.fontSize + 8, tag.countdown, theme.crosshairLabel, tag.color);
      }
    }
    ctx.textAlign = 'center';
    const y = this.cssHeight - this.options.timeAxisHeight / 2;
    for (const tick of this.options.timeLabels ? ticks.ticks : []) {
      const x = this.time.toX(tick.time);
      if (x < 20 || x > plotW - 20) continue;
      ctx.fillStyle = tick.major ? theme.text : theme.mutedText;
      ctx.fillText(this.timeLabel(tick.time, tick.kind), x, y);
    }
  }

  /** Push overlapping axis pills apart vertically, keeping their order. */
  private spread<T extends { y: number }>(tags: T[], height: number): T[] {
    const sorted = [...tags].sort((a, b) => a.y - b.y);
    for (let i = 1; i < sorted.length; i++)
      if (sorted[i]!.y - sorted[i - 1]!.y < height) sorted[i]!.y = sorted[i - 1]!.y + height;
    return sorted;
  }

  /** Rounded label on the price axis, against the plot's edge. */
  private pill(y: number, text: string, background: string, color: string) {
    const ctx = this.overlay;
    const h = this.theme.fontSize + 7;
    const w = Math.min(this.options.axisWidth - 6, ctx.measureText(text).width + 12);
    const x = this.options.priceAxis === 'left' ? -3 - w : this.plotWidth() + 3;
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect(x, y - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(text, x + w / 2, y + 0.5);
  }

  /** Rounded label on the time axis, centred on `x` and kept inside the plot. Uses the font already set. */
  private timePill(x: number, label: string, background: string, color: string) {
    const ctx = this.overlay;
    const plotW = this.plotWidth();
    const w = ctx.measureText(label).width + 16;
    const h = this.options.timeAxisHeight - 4;
    const lx = Math.max(0, Math.min(plotW - w, x - w / 2));
    const ly = this.cssHeight - this.options.timeAxisHeight + 2;
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect(lx, ly, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(label, lx + w / 2, ly + h / 2 + 0.5);
  }

  /**
   * Main-pane live cues: dashed last-price line, visible high/low callouts, and
   * a short pulse at the newest close whenever the price changes.
   * Returns true while the pulse is animating.
   */
  private drawLive(now: number): boolean {
    const pane = this.main;
    const candles = pane.layers.find((l): l is CandleLayer => l instanceof CandleLayer && l.visible);
    if (!candles) return false;
    const ctx = this.overlay;
    const theme = this.theme;
    const plotW = this.plotWidth();
    const scale = pane.scale(candles.scaleId);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, pane.top, plotW, pane.height);
    ctx.clip();
    ctx.translate(0, pane.top);
    const last = candles.lastValue();
    let animating = false;
    if (last) {
      const y = Math.round(scale.toY(last.value)) + 0.5;
      ctx.strokeStyle = last.color;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (!this.pulse || this.pulse.value !== last.value) this.pulse = { value: last.value, at: now };
      const age = (now - this.pulse.at) / 900;
      const x = this.time.toX(last.time + (last.end - last.time) / 2);
      if (!this.reducedMotion && age < 1 && x >= 0 && x <= plotW) {
        ctx.fillStyle = last.color;
        ctx.globalAlpha = 0.45 * (1 - age);
        ctx.beginPath();
        ctx.arc(x, scale.toY(last.value), 3 + 10 * Math.sqrt(age), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        animating = true;
      }
    }
    const extremes = candles.extremes(this.time.from, this.time.to);
    if (extremes) {
      ctx.font = `600 ${theme.fontSize}px ${theme.fontFamily}`;
      ctx.textBaseline = 'middle';
      for (const [point, below] of [
        [extremes.high, false],
        [extremes.low, true],
      ] as const) {
        const x = this.time.toX(point.time);
        const py = scale.toY(point.value);
        // Under the host's legend (see `topInset`), drop the high callout straight down to
        // just below that band on a vertical leader, so it never covers their text.
        const flip = !below && py < this.options.topInset;
        const y = flip ? Math.max(py + 14, this.options.topInset + 8) : py + (below ? 2 : -2);
        if (x < 0 || x > plotW || y < 8 || y > pane.height - 8) continue;
        const calloutDecimals = Math.max(scaleTicks(scale).decimals, pane.valueDecimals);
        const text = pane.formatPrice
          ? pane.formatPrice(point.value, calloutDecimals)
          : point.value.toFixed(calloutDecimals);
        const leftward = x > plotW * 0.6;
        const end = x + (leftward ? -22 : 22);
        ctx.strokeStyle = theme.mutedText;
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (flip) {
          ctx.moveTo(x, py);
          ctx.lineTo(x, y);
        } else ctx.moveTo(x, y);
        ctx.lineTo(end, y);
        ctx.stroke();
        ctx.fillStyle = theme.annotation;
        ctx.beginPath();
        ctx.arc(x, flip ? py : y, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.textAlign = leftward ? 'right' : 'left';
        ctx.fillText(text, end + (leftward ? -4 : 4), y);
      }
    }
    ctx.restore();
    return animating;
  }

  /** Drawing prices and times marked on the axes in their colours (see `axisMarks`). */
  private drawDrawingMarks(view: DrawView) {
    for (const marks of this.drawings.axisMarks(view)) this.drawMarks(view, marks);
  }

  private drawMarks(view: DrawView, marks: { color: string; prices: number[]; times: number[] }) {
    const ctx = this.overlay;
    const theme = this.theme;
    const plotW = this.plotWidth();
    ctx.font = `500 ${theme.fontSize}px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    for (const price of marks.prices) {
      const y = view.top + view.y(price);
      if (y < view.top || y > view.top + view.height) continue;
      this.pill(y, view.formatPrice(price), marks.color, readableOn(marks.color));
    }
    if (!this.options.timeLabels) return;
    for (const time of marks.times) {
      const x = view.x(time);
      if (x < 0 || x > plotW) continue;
      this.timePill(
        x,
        this.timeLabel(Math.floor(time / view.interval) * view.interval, 'crosshair'),
        marks.color,
        readableOn(marks.color),
      );
    }
  }

  /** The crosshair under the pointer, or the one a long press left on a touch screen; null when none. */
  currentCrosshair(): CrosshairEvent | null {
    return this.input.crosshair();
  }

  /** Show (or with null, clear) a vertical line at `time`, the crosshair of a linked chart. */
  setLinkedCrosshair(time: number | null) {
    if (time === this.linkedTime) return;
    this.linkedTime = time;
    if (!this.input.pointer) this.requestRender();
  }

  private drawLinkedCrosshair() {
    const time = this.linkedTime;
    if (time === null) return;
    const x = this.time.toX(time);
    const plotW = this.plotWidth();
    if (!Number.isFinite(x) || x < 0 || x > plotW) return;
    const ctx = this.overlay;
    const theme = this.theme;
    const lineX = Math.round(x) + 0.5;
    ctx.strokeStyle = theme.crosshair;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(lineX, 0);
    ctx.lineTo(lineX, this.cssHeight - this.options.timeAxisHeight);
    ctx.stroke();
    ctx.setLineDash([]);
    if (!this.options.timeLabels) return;
    ctx.font = `500 ${theme.fontSize}px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    this.timePill(x, this.timeLabel(time, 'crosshair'), theme.crosshairLabel, theme.crosshairLabelText);
  }

  private drawCrosshair() {
    const p = this.input.pointer;
    if (!p) {
      this.drawLinkedCrosshair();
      return;
    }
    if (this.input.scalingAxis) return;
    const hit = this.hit(p.x, p.y);
    if (hit.kind !== 'plot') return;
    const ctx = this.overlay;
    const theme = this.theme;
    const plotW = this.plotWidth();
    ctx.strokeStyle = theme.crosshair;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x = Math.round(p.x) + 0.5;
    const y = Math.round(p.y) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.cssHeight - this.options.timeAxisHeight);
    ctx.moveTo(0, y);
    ctx.lineTo(plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);
    const pane = hit.pane;
    const scale = pane.scale('right');
    const price = scale.fromY(p.y - pane.top);
    const decimals = scale.mode === 'percent' ? 2 : Math.max(scaleTicks(scale).decimals + 1, pane.valueDecimals);
    ctx.font = `500 ${theme.fontSize}px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    this.pill(p.y, this.formatValue(pane, scale, price, decimals), theme.crosshairLabel, theme.crosshairLabelText);
    if (!this.options.timeLabels) return;
    this.timePill(
      p.x,
      this.timeLabel(this.time.fromX(p.x), 'crosshair'),
      theme.crosshairLabel,
      theme.crosshairLabelText,
    );
  }

  // ---------------------------------------------------------------- hit testing (pointer handling is in input.ts)

  private hit(x: number, y: number): Hit {
    if (y >= this.cssHeight - this.options.timeAxisHeight)
      return x >= 0 && x < this.plotWidth() ? { kind: 'time' } : { kind: 'none' };
    const index = this.panes.findIndex((p) => y >= p.top && y < p.top + p.height);
    const pane = this.panes[index];
    if (!pane) return { kind: 'none' };
    return { kind: x >= 0 && x < this.plotWidth() ? 'plot' : 'axis', pane, index };
  }

  /** The two panes around a separator within `slop` px of `y` (4 for a mouse, wider for a finger), if any. */
  private separatorAt(y: number, slop = 4): [Pane, Pane] | null {
    for (let i = 1; i < this.panes.length; i++) {
      const p = this.panes[i]!;
      if (Math.abs(y - (p.top - 0.5)) <= slop) return [this.panes[i - 1]!, p];
    }
    return null;
  }

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost();
  };
  private contextLost() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
  private onContextRestored = () => {
    this.renderer = null;
    this.grids = new WeakMap();
    for (const pane of this.panes) for (const layer of pane.layers) layer.releaseGpu();
    this.requestRender();
  };
}

/** mm:ss (or h:mm:ss) until the bar closes. */
function countdown(micros: number): string {
  const total = Math.ceil(micros / 1_000_000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

/** Dark or light text, whichever reads better on `color`. */
function readableOn(color: string): string {
  const [r, g, b] = parseColor(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150 ? '#15171a' : '#ffffff';
}
