import type { ChartEvents, CrosshairEvent, ViewportSource } from './chart';
import type { Range, TimeScale } from './core/scale';
import type { DrawingController } from './drawings/controller';
import type { DrawView } from './drawings/tools';
import type { Pane } from './pane';

export type Point = { x: number; y: number };
/** What lies under a point of the chart. */
export type Hit = { kind: 'plot' | 'axis'; pane: Pane; index: number } | { kind: 'time' } | { kind: 'none' };

/** The parts of the chart the pointer acts on. */
export type InputHost = {
  readonly time: TimeScale;
  readonly panes: readonly Pane[];
  readonly drawings: DrawingController;
  readonly reducedMotion: boolean;
  /** Chart height, CSS px. */
  height(): number;
  /** Left edge of the plot in the chart, CSS px (the price axis width when it is on the left). */
  plotLeft?(): number;
  hit(x: number, y: number): Hit;
  /** The two panes around a separator within `slop` px of `y`, if any. */
  separatorAt(y: number, slop?: number): [Pane, Pane] | null;
  /** A pane as the drawing layer sees it (default: the pane of the drawing in hand), or null. */
  drawingView(pane?: Pane): DrawView | null;
  applyView(range: Range, source: ViewportSource): void;
  /** Follow the newest data again when the view reaches it, stop when it leaves it. */
  updateFollow(): void;
  /** Where the visible range is heading: the glide target while easing, else the current range. */
  settledRange(): Range;
  /** Stop a glide and a flick in progress. */
  stopMotion(): void;
  /** Keep panning at `velocity` µs per ms, decelerating; 0 stops a flick. */
  flick(velocity: number): void;
  /** Zoom to `range`: eased toward it, or at once. Stops a flick. */
  zoomTo(range: Range, eased: boolean): void;
  scrollToLatest(): void;
  /** Resize two neighbouring panes from their heights at the start of the drag. */
  resizeNeighbours(above: Pane, below: Pane, heights: [number, number], dy: number): void;
  emit<K extends keyof ChartEvents>(type: K, event: ChartEvents[K]): void;
  requestRender(): void;
};

type Modifiers = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean };
type Positioned = { clientX: number; clientY: number };
export type PointerInput = Positioned &
  Modifiers & {
    type: string;
    pointerType: string;
    pointerId: number;
    button: number;
    isPrimary: boolean;
    timeStamp: number;
    preventDefault(): void;
  };
export type WheelInput = Positioned &
  Modifiers & { deltaX: number; deltaY: number; deltaMode: number; preventDefault(): void };

/** The element the pointer events arrive on (the chart's overlay canvas). */
export type InputElement = {
  // The handlers read a few fields of each event (`PointerInput`, `WheelInput`); DOM events carry them all.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener(type: string, listener: (event: any) => void, options?: { passive?: boolean }): void;
  setPointerCapture(id: number): void;
  hasPointerCapture(id: number): boolean;
  releasePointerCapture(id: number): void;
  getBoundingClientRect(): { left: number; top: number };
  style: { cursor: string };
};

type Drag =
  | {
      kind: 'plot';
      id: number;
      x: number;
      y: number;
      from: number;
      to: number;
      pane: Pane;
      price: { from: number; to: number } | null;
      moved: boolean;
      vertical: boolean;
    }
  | { kind: 'axis'; id: number; y: number; pane: Pane; from: number; to: number }
  | { kind: 'time'; id: number; x: number; from: number; to: number };

/** How long a finger must rest before it becomes a crosshair, ms. */
export const LONG_PRESS_MS = 450;

/**
 * Mouse, pen and touch on the chart: panning and flicking the plot, scaling the price and time
 * axes, dragging pane separators, wheel zoom, pinch zoom, the long-press crosshair, and handing
 * presses to the drawing layer. It holds the state of the gesture in progress; the view itself
 * stays with the chart (`InputHost`).
 */
export class ChartInput {
  /** Where the crosshair is: under the mouse, or where a long press left it. */
  pointer: Point | null = null;
  private drag: Drag | null = null;
  private paneDrag: { id: number; y: number; above: Pane; below: Pane; heights: [number, number] } | null = null;
  /** Pointer id of a press the drawing layer took. */
  private drawingPointer: number | null = null;
  /** Recent positions of a plot drag, to measure a flick. */
  private samples: { t: number; x: number }[] = [];
  // Touch: the fingers down, a two-finger pinch zoom, and a long press that turns the finger into
  // a crosshair (a plain drag pans). The crosshair stays after the finger lifts, until the next tap.
  private touches = new Map<number, Point>();
  private pinch: { a: number; b: number; dist: number; mid: number; from: number; to: number } | null = null;
  private press: { id: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private inspect: { id: number | null } | null = null;

  constructor(
    private readonly el: InputElement,
    private readonly host: InputHost,
  ) {
    el.addEventListener('pointerdown', (e: PointerInput) => this.pointerDown(e));
    el.addEventListener('pointermove', (e: PointerInput) => this.pointerMove(e));
    el.addEventListener('pointerup', (e: PointerInput) => this.pointerEnd(e));
    el.addEventListener('pointercancel', (e: PointerInput) => this.pointerEnd(e));
    // The browser took the pointer away without a pointerup (it also says so after every release of ours, when nothing is left to end).
    el.addEventListener('lostpointercapture', (e: PointerInput) => this.pointerEnd(e));
    el.addEventListener('pointerleave', () => this.pointerLeave());
    el.addEventListener('wheel', (e: WheelInput) => this.wheel(e), { passive: false });
    // A long press must not open the browser's context menu or text callout.
    el.addEventListener('contextmenu', (e: { preventDefault(): void }) => {
      if (this.press || this.inspect) e.preventDefault();
    });
    el.addEventListener('dblclick', (e: Positioned) => this.doubleClick(e));
  }

  /** True while the price axis is dragged: no crosshair is drawn then. */
  get scalingAxis(): boolean {
    return this.drag?.kind === 'axis';
  }

  /** The crosshair at `p` (the pointer when omitted); null off the plot. */
  crosshair(p = this.pointer): CrosshairEvent | null {
    if (!p) return null;
    const hit = this.host.hit(p.x, p.y);
    if (hit.kind !== 'plot') return null;
    return {
      time: this.host.time.fromX(p.x),
      price: hit.pane.scale('right').fromY(p.y - hit.pane.top),
      pane: hit.pane,
      paneIndex: hit.index,
      x: p.x,
      y: p.y,
    };
  }

  destroy() {
    this.cancelPress();
  }

  private local(e: Positioned): Point {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left - (this.host.plotLeft?.() ?? 0), y: e.clientY - r.top };
  }

  /** The pane under `p` and the pane-local point, when it is a plot that takes drawings. */
  private drawingPoint(p: Point): { pane: Pane; at: Point } | null {
    const hit = this.host.hit(p.x, p.y);
    return hit.kind === 'plot' && hit.pane.id !== null
      ? { pane: hit.pane, at: { x: p.x, y: p.y - hit.pane.top } }
      : null;
  }

  /** The drawing view for the drawing in hand (its own pane, wherever the pointer is), else for `pane`. */
  private drawingTarget(pane: Pane | undefined): DrawView | null {
    const { host } = this;
    return host.drawings.busy || this.drawingPointer !== null
      ? host.drawingView()
      : pane
        ? host.drawingView(pane)
        : null;
  }

  private release(id: number) {
    if (this.el.hasPointerCapture(id)) this.el.releasePointerCapture(id);
  }

  private pointerDown(e: PointerInput) {
    const { el, host } = this;
    if (e.pointerType === 'touch' && this.touchDown(e)) return;
    if (e.button !== 0 || this.drag || this.paneDrag) return;
    const separator = host.separatorAt(this.local(e).y, e.pointerType === 'touch' ? 12 : 4);
    if (separator) {
      const [above, below] = separator;
      this.paneDrag = { id: e.pointerId, y: this.local(e).y, above, below, heights: [above.height, below.height] };
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    // Grabbing the chart stops any glide or flick in progress.
    host.stopMotion();
    this.samples = [];
    const p = this.local(e);
    const hit = host.hit(p.x, p.y);
    const point = this.drawingPoint(p);
    const view = host.drawings.busy ? host.drawingView() : point ? host.drawingView(point.pane) : null;
    const at = view ? { x: p.x, y: p.y - view.top } : null;
    if (
      at &&
      view &&
      host.drawings.pointerDown(view, at, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey })
    ) {
      this.drawingPointer = e.pointerId;
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
      host.requestRender();
      return;
    }
    if (hit.kind === 'plot') {
      const s = hit.pane.scale('right');
      this.drag = {
        kind: 'plot',
        id: e.pointerId,
        x: p.x,
        y: p.y,
        from: host.time.from,
        to: host.time.to,
        pane: hit.pane,
        price: { from: s.from, to: s.to },
        moved: false,
        vertical: false,
      };
    } else if (hit.kind === 'axis') {
      const s = hit.pane.scale('right');
      this.drag = { kind: 'axis', id: e.pointerId, y: p.y, pane: hit.pane, from: s.from, to: s.to };
    } else if (hit.kind === 'time')
      this.drag = { kind: 'time', id: e.pointerId, x: p.x, from: host.time.from, to: host.time.to };
    if (this.drag) {
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
    if (e.pointerType === 'touch' && this.drag?.kind === 'plot') {
      const id = e.pointerId;
      this.press = { id, timer: setTimeout(() => this.startInspect(id), LONG_PRESS_MS) };
    }
  }

  private pointerMove(e: PointerInput) {
    const { el, host } = this;
    const p = this.local(e);
    if (e.pointerType === 'touch' && this.touchMove(e, p)) return;
    // A finger shows no crosshair while it pans; it does while it draws.
    this.pointer = e.pointerType === 'touch' && this.drawingPointer !== e.pointerId && !host.drawings.busy ? null : p;
    const sep = this.paneDrag;
    if (sep && sep.id === e.pointerId) {
      host.resizeNeighbours(sep.above, sep.below, sep.heights, p.y - sep.y);
      return;
    }
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey };
    if (!this.drag) {
      const point = this.drawingPoint(p);
      const view = this.drawingTarget(point?.pane);
      const at = view ? { x: p.x, y: p.y - view.top } : null;
      // Leaving one pane for another clears the hover there.
      if (point && view && point.pane.id !== view.pane && !host.drawings.busy) host.drawings.leave();
      if (view && at && (this.drawingPointer === e.pointerId || host.drawings.busy || point)) {
        host.drawings.pointerMove(view, at, mods);
        const cursor = point || host.drawings.busy ? host.drawings.cursor(view, at) : null;
        if (cursor) {
          el.style.cursor = cursor;
          host.emit('crosshair', this.crosshair());
          host.requestRender();
          return;
        }
      }
    }
    const d = this.drag;
    if (d && d.id === e.pointerId) {
      if (d.kind === 'plot') {
        const dx = p.x - d.x;
        const dy = p.y - d.y;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true;
        // Panned on the axis, so the bars keep their width when the view crosses time gaps.
        const span = host.time.axis(d.to) - host.time.axis(d.from);
        host.applyView(host.time.moved((-dx / host.time.width) * span, 1, 0.5, d), 'user');
        this.samples.push({ t: e.timeStamp, x: p.x });
        while (this.samples.length > 2 && e.timeStamp - this.samples[0]!.t > 100) this.samples.shift();
        // Vertical panning switches the axis to manual, like trading terminals do.
        if (!d.vertical && Math.abs(dy) > 12) d.vertical = true;
        if (d.vertical && d.price) {
          const s = d.pane.scale('right');
          s.auto = false;
          s.from = d.price.from;
          s.to = d.price.to;
          s.pan(dy);
        }
        host.updateFollow();
      } else if (d.kind === 'axis') {
        const s = d.pane.scale('right');
        s.auto = false;
        s.from = d.from;
        s.to = d.to;
        s.zoom(Math.exp((p.y - d.y) * 0.005));
      } else {
        const factor = Math.exp(-(p.x - d.x) * 0.005);
        host.applyView(host.time.moved(0, factor, 1, d), 'user');
        host.updateFollow();
      }
    } else
      el.style.cursor = host.separatorAt(p.y)
        ? 'row-resize'
        : host.hit(p.x, p.y).kind === 'axis'
          ? 'ns-resize'
          : host.hit(p.x, p.y).kind === 'time'
            ? 'ew-resize'
            : 'crosshair';
    host.emit('crosshair', this.crosshair());
    host.requestRender();
  }

  /** The pointer lifts (`pointerup`) or the browser takes it away (`pointercancel`). */
  private pointerEnd(e: PointerInput) {
    const { host } = this;
    if (e.pointerType === 'touch' && this.touchEnd(e)) return;
    const sep = this.paneDrag;
    if (sep && sep.id === e.pointerId) {
      // The release carries the final position; the last move before it may have been merged away.
      if (e.type === 'pointerup') host.resizeNeighbours(sep.above, sep.below, sep.heights, this.local(e).y - sep.y);
      this.paneDrag = null;
      this.release(e.pointerId);
      host.emit('layout', { panes: [...host.panes], weights: host.panes.map((p) => p.weight) });
      return;
    }
    if (this.drawingPointer === e.pointerId) {
      this.drawingPointer = null;
      this.release(e.pointerId);
      const view = host.drawingView();
      if (view) host.drawings.pointerUp(view, { x: this.local(e).x, y: this.local(e).y - view.top });
      host.requestRender();
      return;
    }
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.drag = null;
    this.release(e.pointerId);
    if (e.type === 'pointerup' && d.kind === 'plot' && !d.moved) {
      const event = this.crosshair(this.local(e));
      if (event) host.emit('click', event);
    }
    // A flick keeps the chart moving and decelerating, like a scroll view.
    if (e.type === 'pointerup' && d.kind === 'plot' && d.moved && !host.reducedMotion && this.samples.length >= 2) {
      const first = this.samples[0]!;
      const last = this.samples.at(-1)!;
      const elapsed = e.timeStamp - first.t;
      const pxPerMs = elapsed > 0 && e.timeStamp - last.t < 60 ? (last.x - first.x) / elapsed : 0;
      if (Math.abs(pxPerMs) > 0.25) {
        host.flick(-pxPerMs / host.time.density);
        host.requestRender();
      }
    }
    this.samples = [];
    host.requestRender();
  }

  private pointerLeave() {
    const { host } = this;
    host.drawings.leave();
    if (!this.drag && !this.inspect) {
      this.pointer = null;
      host.emit('crosshair', null);
      host.requestRender();
    }
  }

  private wheel(e: WheelInput) {
    const { host } = this;
    if (e.shiftKey) return; // leave Shift+wheel to the page
    const p = this.local(e);
    const hit = host.hit(p.x, p.y);
    if (hit.kind === 'none') return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? host.height() : 1;
    if (hit.kind === 'axis') {
      const s = hit.pane.scale('right');
      s.auto = false;
      s.zoom(Math.exp(e.deltaY * unit * 0.002));
      host.requestRender();
      return;
    }
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      host.applyView(host.time.moved(((e.deltaX * unit) / host.time.width) * host.time.axisSpan), 'user');
    } else {
      // Zoom toward an eased target so a mouse wheel's coarse steps feel continuous.
      // Trackpad pinch (ctrlKey) already streams small deltas and is applied directly.
      const factor = Math.exp(e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015));
      const f = Math.max(0, Math.min(1, p.x / host.time.width));
      host.zoomTo(host.time.moved(0, factor, f, host.settledRange()), !e.ctrlKey && !host.reducedMotion);
    }
    host.updateFollow();
  }

  private doubleClick(e: Positioned) {
    const { host } = this;
    const p = this.local(e);
    const hit = host.hit(p.x, p.y);
    const point = this.drawingPoint(p);
    const view = point ? host.drawingView(point.pane) : null;
    if (point && view && host.drawings.doubleClick(view, point.at)) return;
    if (hit.kind === 'plot' || hit.kind === 'axis') hit.pane.resetScales();
    else if (hit.kind === 'time') host.scrollToLatest();
  }

  /** A finger goes down. True when touch handling took it (pinch, dismissing a held crosshair). */
  private touchDown(e: PointerInput): boolean {
    const { el, host } = this;
    const p = this.local(e);
    // The first finger of a new touch: forget any finger whose lift was never seen.
    if (e.isPrimary) this.touches.clear();
    this.touches.set(e.pointerId, p);
    if (this.touches.size === 1 && this.inspect) {
      // A tap puts away the crosshair a long press left behind.
      this.inspect = null;
      this.pointer = null;
      host.emit('crosshair', null);
      host.requestRender();
      e.preventDefault();
      return true;
    }
    if (this.touches.size !== 2) return this.touches.size > 2;
    if (this.paneDrag || this.drawingPointer !== null) return true;
    const [[a, pa], [b, pb]] = [...this.touches] as [[number, Point], [number, Point]];
    this.cancelPress();
    this.drag = null;
    this.inspect = null;
    this.pointer = null;
    host.stopMotion();
    this.samples = [];
    this.pinch = {
      a,
      b,
      dist: Math.max(24, Math.hypot(pa.x - pb.x, pa.y - pb.y)),
      mid: (pa.x + pb.x) / 2,
      from: host.time.from,
      to: host.time.to,
    };
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
    host.emit('crosshair', null);
    host.requestRender();
    return true;
  }

  private touchMove(e: PointerInput, p: Point): boolean {
    const { host } = this;
    if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, p);
    const pinch = this.pinch;
    if (pinch) {
      const pa = this.touches.get(pinch.a);
      const pb = this.touches.get(pinch.b);
      if (!pa || !pb || (e.pointerId !== pinch.a && e.pointerId !== pinch.b)) return true;
      // The time under the fingers' first midpoint stays under their midpoint; the span follows their spread.
      // On the axis, so time gaps are left out.
      const width = host.time.width || 1;
      const g = host.time.gaps;
      const from0 = g.toAxis(pinch.from);
      const span0 = g.toAxis(pinch.to) - from0;
      const anchor = from0 + span0 * (pinch.mid / width);
      const span = (span0 * pinch.dist) / Math.max(24, Math.hypot(pa.x - pb.x, pa.y - pb.y));
      const f = (pa.x + pb.x) / 2 / width;
      host.applyView({ from: g.toReal(anchor - span * f), to: g.toReal(anchor + span * (1 - f)) }, 'user');
      host.updateFollow();
      return true;
    }
    if (this.inspect?.id === e.pointerId) {
      this.pointer = p;
      host.emit('crosshair', this.crosshair());
      host.requestRender();
      return true;
    }
    const d = this.drag;
    if (this.press?.id === e.pointerId && d?.kind === 'plot' && Math.hypot(p.x - d.x, p.y - d.y) > 8)
      this.cancelPress();
    return false;
  }

  /** A finger lifts. True when touch handling took it. */
  private touchEnd(e: PointerInput): boolean {
    const { host } = this;
    this.touches.delete(e.pointerId);
    if (this.press?.id === e.pointerId) this.cancelPress();
    if (this.pinch) {
      if (e.pointerId === this.pinch.a || e.pointerId === this.pinch.b) this.pinch = null;
      this.release(e.pointerId);
      host.requestRender();
      return true;
    }
    if (this.inspect?.id === e.pointerId) {
      this.release(e.pointerId);
      if (e.type === 'pointercancel') {
        this.inspect = null;
        this.pointer = null;
        host.emit('crosshair', null);
      } else this.inspect.id = null;
      host.requestRender();
      return true;
    }
    return false;
  }

  /** The finger held still: it now moves a crosshair instead of panning. */
  private startInspect(id: number) {
    const { host } = this;
    this.press = null;
    const d = this.drag;
    const p = this.touches.get(id);
    if (!d || d.kind !== 'plot' || d.id !== id || !p) return;
    // Undo the few pixels the finger wobbled while it was held.
    if (d.moved) host.applyView({ from: d.from, to: d.to }, 'user');
    this.drag = null;
    this.samples = [];
    host.flick(0);
    this.inspect = { id };
    this.pointer = p;
    try {
      navigator.vibrate?.(8);
    } catch {
      /* not every browser allows it */
    }
    host.emit('crosshair', this.crosshair());
    host.requestRender();
  }

  private cancelPress() {
    if (this.press) {
      clearTimeout(this.press.timer);
      this.press = null;
    }
  }
}
