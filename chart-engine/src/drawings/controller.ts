import {
  MAIN_PANE,
  cloneDrawing,
  defaultStyle,
  normalizePosition,
  POINT_COUNT,
  DEFAULT_POSITION,
  FREEHAND,
  OPEN_ENDED,
  type Drawing,
  type DrawingKind,
  type DrawingPoint,
  type DrawingStyle,
  type TradeAction,
  type TradeLevel,
  type TradeOverlay,
  type XY,
} from './model';
import { barStart, dragHandle, hitTest, paint, paintTrade, tradeTags, type DrawView, type Part } from './tools';

/** Snapping of new points to bar prices: off, weak (only near a price) or strong (always). */
export type Magnet = 'off' | 'weak' | 'strong';
/** Why the stored set of drawings changed. */
export type DrawingChange = 'create' | 'edit' | 'remove';

/** Events of the {@link DrawingController} (see `on`). */
export type DrawingEvents = {
  /** The stored set changed (not while a drag is in flight). */
  change: { drawings: Drawing[]; reason: DrawingChange };
  select: string | null;
  /** The active tool went back to the cursor after a drawing was placed. */
  tool: DrawingKind | null;
  /** A drawing asks to be edited: double-click, or a text drawing just placed. */
  edit: string;
  /** A trade line was dragged to `price` (an open position's entry line: a new TP / SL there). */
  trade: { id: string; level: TradeLevel; price: number };
  /** The × on a trade line's tag. */
  tradeAction: { id: string; action: TradeAction };
};

/** Keys held during a pointer event. */
export type Modifiers = { shift: boolean; ctrl: boolean; alt: boolean };

/** Points a weak magnet snaps from, CSS px. */
const WEAK_MAGNET_PX = 24;
const CLICK_PX = 4;

let counter = 0;
const same = (a: DrawingPoint, b: DrawingPoint) => a.time === b.time && a.price === b.price;
/** Placed, then typed into at once. */
const TYPE_FIRST = new Set<DrawingKind>(['text', 'note', 'signpost']);
/** Shift keeps these square. */
const SQUARE = new Set<DrawingKind>(['rectangle', 'ellipse', 'gannBox', 'datePriceRange']);
/** Position tools size a trade in prices: only the main pane holds them. */
const MAIN_ONLY = new Set<DrawingKind>(['long', 'short']);

/** One drawing that fails to paint must not abort the chart's frame (axes are drawn after drawings). */
function safely(fn: () => void, v: DrawView) {
  v.ctx.save();
  try {
    fn();
  } catch (error) {
    console.error('bathy: drawing failed to paint', error);
  }
  v.ctx.restore();
}
/** Whether `d` belongs to the pane `v` draws. */
const onPane = (d: Drawing, v: DrawView) => (d.pane ?? MAIN_PANE) === v.pane;
const newId = () => `d${Date.now().toString(36)}${(counter++).toString(36)}`;

/**
 * Drawing interaction on the main pane: placing with the active tool, hover, select,
 * dragging bodies and handles, the magnet and Shift-measure. Pointer coordinates are
 * the pane's own CSS px. The host persists `change` events and drives keys.
 */
export class DrawingController {
  /** The stored drawings. Replace them with {@link set}; edits go through the methods below. */
  drawings: Drawing[] = [];
  /** The tool being placed, or null for the cursor; change it with {@link setTool}. */
  tool: DrawingKind | null = null;
  /** Snapping of new points; see {@link Magnet}. */
  magnet: Magnet = 'off';
  /** Keep the tool after placing a drawing (TradingView's "stay in drawing mode"). */
  stay = false;
  /** Hide all drawings (they are kept). */
  hidden = false;
  /** Lock all drawings against moving and editing. */
  locked = false;
  /** Id of the selected drawing; change it with {@link select}. */
  selected: string | null = null;
  /** Style a new drawing of each kind starts with (the host remembers the last one used). */
  styleDefaults: Partial<Record<DrawingKind, DrawingStyle>> = {};
  /** Set {@link styleDefaults}. */
  setStyleDefaults(styles: Partial<Record<DrawingKind, DrawingStyle>>) {
    this.styleDefaults = styles;
  }
  /** Bar width (minutes) of the last frame, for per-interval visibility. */
  private intervalMinutes = 0;
  private hover: { id: string; part: Part } | null = null;
  private creating: { drawing: Drawing; placed: number; down: XY | null; measure: boolean } | null = null;
  /** A Shift-click measurement; it goes away on the next click. */
  private measure: Drawing | null = null;
  private drag: {
    id: string;
    part: Part;
    from: DrawingPoint;
    at: XY;
    original: Drawing;
    moved: boolean;
    clone: boolean;
  } | null = null;
  private listeners = new Map<keyof DrawingEvents, Set<(e: never) => void>>();
  /** Positions and orders (live, paper or replayed trading), drawn over the drawings; owned by the host. */
  private trades: TradeOverlay[] = [];
  private editing: string | null = null;
  private tradeDrag: { id: string; level: TradeLevel; price: number; y: number; moved: boolean } | null = null;

  constructor(private readonly request: () => void) {}

  /** Listen to a drawing event. Returns a function that removes the listener. */
  on<K extends keyof DrawingEvents>(type: K, listener: (e: DrawingEvents[K]) => void): () => void {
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
  private emit<K extends keyof DrawingEvents>(type: K, e: DrawingEvents[K]) {
    this.listeners.get(type)?.forEach((l) => (l as (e: DrawingEvents[K]) => void)(e));
  }

  /** Replace the set (loading, undo); emits nothing. */
  set(drawings: Drawing[]) {
    this.drawings = drawings.map((d) => d);
    if (this.selected && !drawings.some((d) => d.id === this.selected)) this.select(null);
    this.drag = null;
    this.hover = null;
    this.request();
  }

  /** Simulated trades to draw over the drawings, with draggable lines; see {@link TradeOverlay}. */
  setTrades(trades: TradeOverlay[]) {
    this.trades = trades;
    if (this.tradeDrag && !trades.some((t) => t.id === this.tradeDrag!.id)) this.tradeDrag = null;
    this.request();
  }

  /** The trade tag under `p`, and whether the press is on its ×. */
  private tradeHandleAt(
    v: DrawView,
    p: XY,
  ): { id: string; level: TradeLevel; close: boolean; state: TradeOverlay['state'] } | null {
    for (let i = this.trades.length - 1; i >= 0; i--) {
      const t = this.trades[i]!;
      for (const box of tradeTags(t, v)) {
        if (box.level === 'liquidation' || Math.abs(p.y - box.y) > 10 || p.x < box.x || p.x > box.x + box.w) continue;
        return { id: t.id, level: box.level, close: !!box.close && p.x >= box.close.x, state: t.state };
      }
    }
    return null;
  }

  /** Start placing `tool` (null: back to the cursor). Clears the selection. */
  setTool(tool: DrawingKind | null) {
    this.creating = null;
    this.tool = tool;
    if (tool) this.select(null);
    this.request();
  }

  /** Select a drawing by id (null: none). Emits `select`. */
  select(id: string | null) {
    if (id === this.selected) return;
    this.selected = id;
    this.emit('select', id);
    this.request();
  }

  /** Apply a change from the host (style, lock, text…) and report it. */
  update(id: string, patch: Partial<Omit<Drawing, 'id' | 'kind'>>) {
    this.commit(
      this.drawings.map((d) =>
        d.id === id ? normalizePosition({ ...d, ...patch, style: { ...d.style, ...patch.style } }) : d,
      ),
      'edit',
    );
  }

  /** Delete a drawing. Emits `change`. */
  remove(id: string) {
    if (!this.drawings.some((d) => d.id === id)) return;
    if (this.selected === id) this.select(null);
    this.commit(
      this.drawings.filter((d) => d.id !== id),
      'remove',
    );
  }

  /** Delete every drawing. Emits `change`. */
  removeAll() {
    this.select(null);
    this.measure = null;
    if (this.drawings.length) this.commit([], 'remove');
  }

  /** Copy a drawing a few bars to the right; the copy is selected. */
  clone(id: string): string | null {
    const d = this.drawings.find((x) => x.id === id);
    if (!d) return null;
    const copy = cloneDrawing(d, newId());
    this.commit([...this.drawings, copy], 'create');
    this.select(copy.id);
    return copy.id;
  }

  /** Esc: drop the drawing being placed, then the measurement, then the selection. Returns whether it did anything. */
  cancel(): boolean {
    // A path or polyline with two points or more is kept, as TradingView does on Esc.
    if (this.creating && OPEN_ENDED.has(this.creating.drawing.kind) && this.creating.placed >= 2) {
      this.complete();
      return true;
    }
    if (this.creating) {
      const wasMeasure = this.creating.measure;
      this.creating = null;
      if (!wasMeasure && !this.stay) this.backToCursor();
      this.request();
      return true;
    }
    if (this.measure) {
      this.measure = null;
      this.request();
      return true;
    }
    if (this.tool) {
      this.backToCursor();
      return true;
    }
    if (this.selected) {
      this.select(null);
      return true;
    }
    return false;
  }

  /** Finish a path / polyline being placed (Enter, Esc or a double-click). */
  complete(): boolean {
    const c = this.creating;
    if (!c || !OPEN_ENDED.has(c.drawing.kind)) return false;
    // Drop the point following the pointer, and the double-click's repeated point.
    const pts = c.drawing.points.slice(0, c.placed);
    while (pts.length > 2 && same(pts.at(-1)!, pts.at(-2)!)) pts.pop();
    if (pts.length < 2) {
      this.creating = null;
      this.request();
      return true;
    }
    c.drawing.points = pts;
    this.finish();
    return true;
  }

  /** Arrow keys: move the selection by whole bars sideways and by pixels up and down. */
  nudge(v: DrawView, bars: number, pixels: number): boolean {
    const d = this.drawings.find((x) => x.id === this.selected);
    if (!d || this.isLocked(d) || !onPane(d, v)) return false;
    const dt = bars * v.interval;
    // Move each point by the pixels on screen, so a log scale moves them by the same ratio.
    this.update(d.id, { points: d.points.map((q) => ({ time: q.time + dt, price: v.price(v.y(q.price) + pixels) })) });
    return true;
  }

  /**
   * Bar replay: drawings that begin at or after `at` (µs) could not have been drawn then and
   * are hidden, except those in `keep` (drawn during this replay). Null outside a replay.
   */
  private cutoff: { at: number; keep: ReadonlySet<string> } | null = null;
  /**
   * Hide drawings that begin at or after `cutoff.at`, except those in `cutoff.keep`; null shows all. For replaying
   * past data.
   */
  setReplayCutoff(cutoff: { at: number; keep: ReadonlySet<string> } | null) {
    const was = this.cutoff;
    this.cutoff = cutoff;
    if (was?.at === cutoff?.at && was?.keep === cutoff?.keep) return;
    if (this.selected) {
      const d = this.drawings.find((x) => x.id === this.selected);
      if (d && !this.shown(d)) this.select(null);
    }
    this.request();
  }

  /** Shown on the current interval and replay clock (hidden ones and other intervals' drawings are left out). */
  private shown(d: Drawing) {
    if (d.hidden || (d.showOn && this.intervalMinutes && !d.showOn.includes(this.intervalMinutes))) return false;
    const cut = this.cutoff;
    return !cut || cut.keep.has(d.id) || !d.points.length || Math.min(...d.points.map((p) => p.time)) < cut.at;
  }

  /**
   * Pane id of the drawing being placed or dragged, or of the selection when nothing is in
   * hand: the pane pointer and keyboard input go to.
   */
  activePane(): string | null {
    const d =
      this.creating?.drawing ??
      (this.drag ? this.drawings.find((x) => x.id === this.drag!.id) : undefined) ??
      this.drawings.find((x) => x.id === this.selected);
    if (this.tradeDrag) return MAIN_PANE;
    return d ? (d.pane ?? MAIN_PANE) : null;
  }

  /** Whether a drawing or a trade line is being placed or dragged. */
  get busy() {
    return this.creating !== null || this.drag !== null || this.tradeDrag !== null;
  }

  /** Cursor for a pointer at `p`, or null to let the chart decide. */
  cursor(v: DrawView, p: XY): string | null {
    if (this.tradeDrag) return 'ns-resize';
    const tag = !this.tool && !this.creating && v.pane === MAIN_PANE ? this.tradeHandleAt(v, p) : null;
    if (tag) return tag.close ? 'pointer' : 'ns-resize';
    if (this.tool || this.creating) return 'crosshair';
    if (this.drag) return this.drag.part.part === 'body' ? 'grabbing' : 'pointer';
    const hit = this.hidden ? null : this.hitAt(v, p);
    return hit ? (hit.part.part === 'handle' && !this.isLocked(hit.drawing) ? 'pointer' : 'move') : null;
  }

  // ------------------------------------------------------------ pointer

  /** Returns true when the drawing layer takes the press (no chart panning). */
  pointerDown(v: DrawView, p: XY, mods: Modifiers): boolean {
    this.measure = null;
    const c = this.creating;
    const point = c ? this.snap(v, p, mods, c.drawing.points[c.placed - 1], c.drawing.kind) : this.snap(v, p, mods);
    if (c) {
      this.place(v, point, p);
      return true;
    }
    if (this.tool && MAIN_ONLY.has(this.tool) && v.pane !== MAIN_PANE) return false;
    const handle = this.tool || v.pane !== MAIN_PANE ? null : this.tradeHandleAt(v, p);
    if (handle?.close) {
      const action: TradeAction =
        handle.level === 'target'
          ? 'clearTarget'
          : handle.level === 'stop'
            ? 'clearStop'
            : handle.state === 'pending'
              ? 'cancel'
              : 'close';
      this.emit('tradeAction', { id: handle.id, action });
      return true;
    }
    if (handle) {
      this.tradeDrag = { id: handle.id, level: handle.level, price: v.price(p.y), y: p.y, moved: false };
      this.request();
      return true;
    }
    if (this.tool || mods.shift) {
      const kind = this.tool ?? 'datePriceRange';
      this.start(kind, point, p, !this.tool, v);
      return true;
    }
    const hit = this.hidden ? null : this.hitAt(v, p);
    if (!hit) {
      this.select(null);
      return false;
    }
    this.select(hit.drawing.id);
    if (this.isLocked(hit.drawing)) return false;
    this.drag = {
      id: hit.drawing.id,
      part: hit.part,
      from: { time: v.time(p.x), price: v.price(p.y) },
      at: p,
      original: hit.drawing,
      moved: false,
      clone: mods.ctrl || mods.alt,
    };
    this.request();
    return true;
  }

  /** @internal Called by the chart. Returns true when the drawing layer handles the move. */
  pointerMove(v: DrawView, p: XY, mods: Modifiers): boolean {
    const td = this.tradeDrag;
    if (td) {
      if (Math.abs(p.y - td.y) >= CLICK_PX) td.moved = true;
      if (td.moved) td.price = this.snap(v, p, mods).price;
      this.request();
      return true;
    }
    const c = this.creating;
    if (c) {
      if (FREEHAND.has(c.drawing.kind)) {
        if (c.down) {
          const last = c.drawing.points.at(-1)!;
          if (Math.hypot(v.rawX(last.time) - p.x, v.y(last.price) - p.y) >= 2)
            c.drawing.points.push({ time: v.time(p.x), price: v.price(p.y) });
        }
      } else this.preview(v, this.snap(v, p, mods, c.drawing.points[c.placed - 1], c.drawing.kind));
      this.request();
      return true;
    }
    const d = this.drag;
    if (!d) {
      this.updateHover(v, p);
      return false;
    }
    if (!d.moved && Math.hypot(p.x - d.at.x, p.y - d.at.y) < CLICK_PX) return true;
    if (!d.moved && d.clone) {
      // Ctrl / Alt drag leaves the original in place and moves a copy.
      const copy = cloneDrawing(d.original, newId());
      this.drawings = [...this.drawings, copy];
      d.id = copy.id;
      d.original = copy;
      this.select(copy.id);
    }
    d.moved = true;
    let next: Drawing;
    if (d.part.part === 'handle') {
      const other = d.original.points[d.part.index === 0 ? 1 : 0];
      next = dragHandle(
        d.original,
        d.part.index,
        this.snap(v, p, mods, d.original.points.length === 2 ? other : undefined, d.original.kind),
        v,
      );
    } else {
      const anchored = !FREEHAND.has(d.original.kind);
      const raw = v.time(p.x) - d.from.time;
      let dt = anchored ? Math.round(raw / v.interval) * v.interval : raw;
      let dp = v.price(p.y) - d.from.price;
      // Shift: move along one axis only.
      if (mods.shift) {
        if (Math.abs(p.x - d.at.x) >= Math.abs(p.y - d.at.y)) dp = 0;
        else dt = 0;
      }
      next = { ...d.original, points: d.original.points.map((q) => ({ time: q.time + dt, price: q.price + dp })) };
    }
    next = normalizePosition(next);
    this.drawings = this.drawings.map((x) => (x.id === d.id ? next : x));
    this.request();
    return true;
  }

  /** @internal Called by the chart. Returns true when the drawing layer handled the press. */
  pointerUp(v: DrawView, p: XY): boolean {
    const td = this.tradeDrag;
    if (td) {
      this.tradeDrag = null;
      if (td.moved) this.emit('trade', { id: td.id, level: td.level, price: td.price });
      this.request();
      return true;
    }
    const c = this.creating;
    if (c) {
      if (FREEHAND.has(c.drawing.kind)) {
        c.down = null;
        if (c.drawing.points.length >= 2) this.finish();
        else this.creating = null;
        this.request();
        return true;
      }
      // Press–drag–release places the second point too (TradingView accepts both styles).
      if (c.down && Math.hypot(p.x - c.down.x, p.y - c.down.y) > CLICK_PX && c.placed < this.need(c.drawing))
        this.place(v, c.drawing.points[c.placed]!, p);
      if (this.creating) this.creating.down = null;
      return true;
    }
    const d = this.drag;
    if (!d) return false;
    this.drag = null;
    if (d.moved) this.commit([...this.drawings], d.clone ? 'create' : 'edit');
    this.request();
    return true;
  }

  /** @internal Called by the chart. Returns true when a drawing took the double-click (emits `edit`). */
  doubleClick(v: DrawView, p: XY): boolean {
    if (this.creating && OPEN_ENDED.has(this.creating.drawing.kind)) return this.complete();
    if (this.tool || this.creating || this.hidden) return false;
    const hit = this.hitAt(v, p);
    if (!hit) return false;
    this.select(hit.drawing.id);
    this.emit('edit', hit.drawing.id);
    return true;
  }

  // ------------------------------------------------------------ placing

  private need(d: Drawing) {
    return POINT_COUNT[d.kind] || Infinity;
  }

  private start(kind: DrawingKind, point: DrawingPoint, p: XY, measure: boolean, v: DrawView) {
    const drawing: Drawing = {
      id: newId(),
      kind,
      points: [point],
      style: { ...defaultStyle(kind), ...this.styleDefaults[kind], text: '' },
      ...(v.pane !== MAIN_PANE ? { pane: v.pane } : {}),
    };
    if (FREEHAND.has(kind)) {
      drawing.points = [{ time: v.time(p.x), price: v.price(p.y) }];
      this.creating = { drawing, placed: 1, down: p, measure };
      return;
    }
    if (kind === 'long' || kind === 'short') {
      // One click: a box ~10% of the visible price range tall each way, about a fifth of the
      // plot wide (3–20 bars), as TradingView does.
      const span = Math.abs(v.price(0) - v.price(v.height)) * 0.1;
      const dir = kind === 'long' ? 1 : -1;
      const barPx = Math.max(1, v.x(point.time + v.interval) - v.x(point.time));
      const end = point.time + Math.max(3, Math.min(20, Math.round((v.width * 0.2) / barPx))) * v.interval;
      drawing.points = [
        point,
        { time: end, price: point.price + dir * span * 1.5 },
        { time: end, price: point.price - dir * span },
      ];
      drawing.position = { ...DEFAULT_POSITION };
      this.creating = { drawing, placed: 3, down: null, measure };
      this.finish();
      return;
    }
    if (POINT_COUNT[kind] === 1) {
      this.creating = { drawing, placed: 1, down: null, measure };
      this.finish();
      if (TYPE_FIRST.has(kind)) this.emit('edit', drawing.id);
      return;
    }
    drawing.points.push({ ...point });
    this.creating = { drawing, placed: 1, down: p, measure };
    this.request();
  }

  private place(v: DrawView, point: DrawingPoint, p: XY) {
    const c = this.creating!;
    c.drawing.points[c.placed] = point;
    c.placed++;
    if (c.placed >= this.need(c.drawing)) {
      this.finish();
      return;
    }
    // Channel: the third point starts where the line ended; moving sets the width.
    c.drawing.points.push({ ...point });
    c.down = p;
    this.preview(v, point);
  }

  private preview(_v: DrawView, point: DrawingPoint) {
    const c = this.creating!;
    const d = c.drawing;
    if (d.kind === 'channel' && c.placed === 2) {
      const [a, b] = d.points as [DrawingPoint, DrawingPoint];
      const mid = (a.time + b.time) / 2;
      const k = b.time === a.time ? 0 : (point.time - a.time) / (b.time - a.time);
      const off = point.price - (a.price + (b.price - a.price) * k);
      d.points[2] = { time: mid, price: (a.price + b.price) / 2 + off };
    } else d.points[c.placed] = point;
  }

  private finish() {
    const c = this.creating!;
    this.creating = null;
    if (c.measure) {
      this.measure = c.drawing;
      this.request();
      return;
    }
    const d = normalizePosition(c.drawing);
    this.commit([...this.drawings, d], 'create');
    this.select(d.id);
    if (!this.stay) this.backToCursor();
    if (d.kind === 'callout') this.emit('edit', d.id);
  }

  private backToCursor() {
    this.tool = null;
    this.emit('tool', null);
    this.request();
  }

  private commit(drawings: Drawing[], reason: DrawingChange) {
    this.drawings = drawings;
    this.emit('change', { drawings, reason });
    this.request();
  }

  private isLocked(d: Drawing) {
    return this.locked || !!d.locked;
  }

  /**
   * Data point under `p`: time at its bar; price snapped to the bar's open/high/low/close
   * by the magnet. With Shift and a reference point, the line stays level.
   */
  private snap(v: DrawView, p: XY, mods: Modifiers, from?: DrawingPoint, kind?: DrawingKind): DrawingPoint {
    // Shift from a reference point: lines keep to 45° steps, boxes stay square.
    if (mods.shift && from && !this.creating?.measure) {
      const fx = v.x(from.time);
      const fy = v.y(from.price);
      const dx = p.x - fx;
      const dy = p.y - fy;
      if (kind && SQUARE.has(kind)) {
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        p = { x: fx + Math.sign(dx || 1) * side, y: fy + Math.sign(dy || 1) * side };
      } else {
        const step = Math.PI / 4;
        const angle = Math.round(Math.atan2(dy, dx) / step) * step;
        const len = Math.hypot(dx, dy);
        p = { x: fx + Math.cos(angle) * len, y: fy + Math.sin(angle) * len };
        if (Math.abs(Math.sin(angle)) < 1e-9) return { time: barStart(v.time(p.x), v.interval), price: from.price };
        if (Math.abs(Math.cos(angle)) < 1e-9) return { time: from.time, price: v.price(p.y) };
      }
    }
    const time = barStart(v.time(p.x), v.interval);
    let price = v.price(p.y);
    // Ctrl / Cmd flips the magnet while held.
    const magnet = mods.ctrl ? (this.magnet === 'off' ? 'strong' : 'off') : this.magnet;
    if (magnet !== 'off' && !(mods.shift && from)) {
      const bar = v.bar(time);
      if (bar) {
        let best = price;
        let distance = Infinity;
        for (const value of [bar.open, bar.high, bar.low, bar.close]) {
          const dy = Math.abs(v.y(value) - p.y);
          if (dy < distance) {
            distance = dy;
            best = value;
          }
        }
        if (magnet === 'strong' || distance <= WEAK_MAGNET_PX) price = best;
      }
    }
    return { time, price };
  }

  private hitAt(v: DrawView, p: XY): { drawing: Drawing; part: Part } | null {
    // The selection wins, then the newest drawing on top.
    const order = [...this.drawings].reverse().filter((d) => this.shown(d) && onPane(d, v));
    const selected = order.find((d) => d.id === this.selected);
    for (const d of selected ? [selected, ...order.filter((x) => x !== selected)] : order) {
      const part = hitTest(d, v, p);
      if (part) return { drawing: d, part: this.isLocked(d) ? { part: 'body' } : part };
    }
    return null;
  }

  private updateHover(v: DrawView, p: XY) {
    const hit = this.tool || this.hidden ? null : this.hitAt(v, p);
    const next = hit ? { id: hit.drawing.id, part: hit.part } : null;
    if (next?.id !== this.hover?.id) {
      this.hover = next;
      this.request();
    }
  }

  /** @internal Called by the chart when the pointer leaves the plot. */
  leave() {
    if (this.hover) {
      this.hover = null;
      this.request();
    }
  }

  // ------------------------------------------------------------ painting

  /** @internal Called by the chart once per frame. */
  draw(v: DrawView) {
    this.intervalMinutes = Math.round(v.interval / 60_000_000);
    if (!this.hidden)
      for (const d of this.drawings) {
        if (!this.shown(d) || !onPane(d, v) || d.id === this.editing) continue;
        safely(() => paint(d, v, d.id === this.selected ? 'selected' : d.id === this.hover?.id ? 'hover' : 'none'), v);
      }
    if (v.pane === MAIN_PANE)
      for (const t of this.trades)
        safely(() => paintTrade(t, v, this.tradeDrag?.id === t.id && this.tradeDrag.moved ? this.tradeDrag : null), v);
    const creating = this.creating?.drawing;
    if (creating && onPane(creating, v)) safely(() => paint(creating, v, 'selected'), v);
    const measure = this.measure;
    if (measure && onPane(measure, v)) safely(() => paint(measure, v, 'none'), v);
  }

  /**
   * Axis marks: horizontal lines and rays always show their price (as on TradingView);
   * the selected (or in-progress) drawing shows all its prices and times.
   */
  axisMarks(v: DrawView): { color: string; prices: number[]; times: number[] }[] {
    const out: { color: string; prices: number[]; times: number[] }[] = [];
    const active = this.creating?.drawing ?? this.drawings.find((x) => x.id === this.selected);
    if (!this.hidden)
      for (const d of this.drawings) {
        if (!this.shown(d) || !onPane(d, v) || d === active || (d.kind !== 'horizontal' && d.kind !== 'horizontalRay'))
          continue;
        out.push({ color: d.style.color, prices: [d.points[0]!.price], times: [] });
      }
    if (active && onPane(active, v) && !FREEHAND.has(active.kind)) {
      const one = (kind: DrawingKind, prices: boolean) =>
        (kind === 'vertical' && prices) || (kind === 'horizontal' && !prices);
      const prices = one(active.kind, true) ? [] : [...new Set(active.points.map((p) => p.price))];
      const times =
        one(active.kind, false) || active.kind === 'horizontalRay'
          ? []
          : [...new Set(active.points.map((p) => p.time))];
      out.push({
        color: active.kind === 'long' || active.kind === 'short' ? '#787b86' : active.style.color,
        prices,
        times,
      });
    }
    return out;
  }

  /** A drawing whose text is being typed on the chart by the host: it is not painted meanwhile. */
  setEditing(id: string | null) {
    this.editing = id;
    this.request();
  }

  /** Bounding box of the selected drawing in pane px, for a floating toolbar. */
  selectedBox(v: DrawView): { left: number; top: number; right: number; bottom: number } | null {
    const d = this.drawings.find((x) => x.id === this.selected);
    if (!d || !onPane(d, v)) return null;
    const xs = d.points.map((p) => (FREEHAND.has(d.kind) ? v.rawX(p.time) : v.x(p.time)));
    const ys = d.points.map((p) => v.y(p.price));
    if (d.kind === 'horizontal') {
      xs.length = 0;
      xs.push(0, v.width);
    }
    if (d.kind === 'vertical') {
      ys.length = 0;
      ys.push(0, v.height);
    }
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  }
}
