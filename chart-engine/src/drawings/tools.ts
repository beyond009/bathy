import type { Theme } from '../theme';
import {
  distanceToSegment,
  extendSegment,
  FIB_LEVELS,
  FREEHAND,
  pointInRect,
  positionMetrics,
  type Drawing,
  type DrawingKind,
  type DrawingPoint,
  type TradeLevel,
  type TradeOverlay,
  type TradeTag,
  type XY,
} from './model';
import { lineStats, specs, type KindSpec } from './kinds';

/** One bar of the main series, for the magnet and position outcomes. */
export type Bar = { time: number; open: number; high: number; low: number; close: number };

/** Words in drawing labels; the host passes its own language. `{name}` is replaced. */
export type DrawingText = Record<
  | 'target'
  | 'stop'
  | 'openPnl'
  | 'closedPnl'
  | 'quantity'
  | 'ratio'
  | 'bars'
  | 'amount'
  | 'leftShoulder'
  | 'head'
  | 'rightShoulder',
  string
>;

/** Default words for drawing labels; pass translations to {@link Chart.setDrawingText}. */
export const ENGLISH_TEXT: DrawingText = {
  target: 'Target {price} ({percent}) · {amount}',
  stop: 'Stop {price} ({percent}) · {amount}',
  openPnl: 'Open P&L: {amount}',
  closedPnl: 'Closed P&L: {amount}',
  quantity: 'Qty: {quantity}',
  ratio: 'Risk/Reward Ratio: {ratio}',
  bars: '{bars} bars, {duration}',
  amount: '{amount}',
  leftShoulder: 'LS',
  head: 'H',
  rightShoulder: 'RS',
};

/** Tool specs for the words in use (built once per set of words). */
let specCache: { text: DrawingText | null; specs: Partial<Record<DrawingKind, KindSpec>> } = { text: null, specs: {} };
function specFor(kind: DrawingKind, v: DrawView): KindSpec | undefined {
  if (specCache.text !== v.text) specCache = { text: v.text, specs: specs(v.text) };
  return specCache.specs[kind];
}

export const fill = (template: string, vars: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

/** Geometry of the main pane, in its own CSS px (y = 0 at the pane top). */
export type DrawView = {
  /** Id of the pane this view draws (see `Drawing.pane`). */
  pane: string;
  /** Top of the pane in the chart, CSS px. */
  top: number;
  width: number;
  height: number;
  /** Bar width, µs. */
  interval: number;
  /** x of a time as is (brush strokes) and at the centre of the bar holding it (anchors). */
  rawX: (time: number) => number;
  x: (time: number) => number;
  y: (price: number) => number;
  time: (x: number) => number;
  price: (y: number) => number;
  /** The bar holding `time`, if loaded. */
  bar: (time: number) => Bar | null;
  /** Bars with open time in [from, to), oldest first. */
  bars: (from: number, to: number) => Bar[];
  formatPrice: (value: number) => string;
  theme: Theme;
  text: DrawingText;
  ctx: CanvasRenderingContext2D;
};

export type Part = { part: 'body' } | { part: 'handle'; index: number };

export const HIT_PX = 6;
export const HANDLE_RADIUS = 4.5;

/** The bar holding a time (anchors snap to bars; the chart axis is continuous). */
export const barStart = (time: number, interval: number) => Math.floor(time / interval) * interval;

export function screen(d: Drawing, v: DrawView): XY[] {
  return d.points.map((p) => ({ x: FREEHAND.has(d.kind) ? v.rawX(p.time) : v.x(p.time), y: v.y(p.price) }));
}

/** Trend-family lines: which ends run on to the plot edge. */
function extension(d: Drawing): [boolean, boolean] {
  return [
    d.kind === 'extended' || !!d.style.extendLeft,
    d.kind === 'ray' || d.kind === 'extended' || !!d.style.extendRight,
  ];
}

/** Channel: price of the parallel line at the a→b line's own times. */
export function channelOffset(d: Drawing): number {
  const [a, b, c] = d.points as [DrawingPoint, DrawingPoint, DrawingPoint | undefined];
  // While the first line is being placed there is no third point yet.
  if (!c) return 0;
  const k = b.time === a.time ? 0 : (c.time - a.time) / (b.time - a.time);
  return c.price - (a.price + (b.price - a.price) * k);
}

/** Price of fib level `level` (TradingView: 0 at the second point, 1 at the first). */
export const fibPrice = (d: Drawing, level: number) =>
  d.points[1]!.price + (d.points[0]!.price - d.points[1]!.price) * level;

/** Handle positions in pane px; the index is what `dragHandle` receives. */
export function handles(d: Drawing, v: DrawView): XY[] {
  const s = screen(d, v);
  const spec = specFor(d.kind, v);
  if (spec) return spec.handles?.(d, v, s) ?? s;
  switch (d.kind) {
    case 'brush':
      return [];
    case 'horizontal':
      return [{ x: Math.max(12, Math.min(v.width - 12, v.width / 2)), y: s[0]!.y }];
    case 'vertical':
      return [{ x: s[0]!.x, y: v.height / 2 }];
    case 'rectangle':
    case 'datePriceRange':
    case 'priceRange':
    case 'dateRange':
      return [s[0]!, s[1]!, { x: s[0]!.x, y: s[1]!.y }, { x: s[1]!.x, y: s[0]!.y }];
    case 'channel': {
      const off = channelOffset(d);
      const [a, b] = d.points as [DrawingPoint, DrawingPoint];
      return [s[0]!, s[1]!, { x: (s[0]!.x + s[1]!.x) / 2, y: v.y((a.price + b.price) / 2 + off) }];
    }
    case 'long':
    case 'short': {
      const [e, t, st] = s as [XY, XY, XY];
      return [e, { x: e.x, y: t.y }, { x: e.x, y: st.y }, { x: t.x, y: e.y }];
    }
    default:
      return s;
  }
}

export function hitTest(d: Drawing, v: DrawView, p: XY): Part | null {
  const hs = handles(d, v);
  for (let i = hs.length - 1; i >= 0; i--)
    if (Math.hypot(p.x - hs[i]!.x, p.y - hs[i]!.y) <= HANDLE_RADIUS + 3) return { part: 'handle', index: i };
  return hitBody(d, v, p) ? { part: 'body' } : null;
}

function hitBody(d: Drawing, v: DrawView, p: XY): boolean {
  const s = screen(d, v);
  const near = (a: XY, b: XY) => distanceToSegment(p, a, b) <= HIT_PX;
  const spec = specFor(d.kind, v);
  if (spec) return spec.hit(d, v, s, p);
  switch (d.kind) {
    case 'trend':
    case 'arrow':
    case 'ray':
    case 'extended': {
      const [a, b] = extendSegment(s[0]!, s[1]!, ...extension(d), v.width, v.height);
      return near(a, b);
    }
    case 'horizontal':
      return Math.abs(p.y - s[0]!.y) <= HIT_PX;
    case 'horizontalRay':
      return p.x >= s[0]!.x - HIT_PX && Math.abs(p.y - s[0]!.y) <= HIT_PX;
    case 'vertical':
      return Math.abs(p.x - s[0]!.x) <= HIT_PX;
    case 'cross':
      return Math.abs(p.x - s[0]!.x) <= HIT_PX || Math.abs(p.y - s[0]!.y) <= HIT_PX;
    case 'brush':
      return s.some((a, i) => i > 0 && near(s[i - 1]!, a));
    case 'text': {
      const box = textBox(d, v, s[0]!);
      return pointInRect(p, box.a, box.b, 2);
    }
    case 'rectangle':
    case 'priceRange':
    case 'dateRange':
    case 'datePriceRange':
      return d.style.fill || d.kind !== 'rectangle'
        ? pointInRect(p, s[0]!, s[1]!, HIT_PX)
        : pointInRect(p, s[0]!, s[1]!, HIT_PX) && !pointInRect(p, s[0]!, s[1]!, -HIT_PX);
    case 'fib': {
      if (near(s[0]!, s[1]!)) return true;
      const x0 = Math.min(s[0]!.x, s[1]!.x);
      const x1 = Math.max(s[0]!.x, s[1]!.x);
      if (p.x < x0 - HIT_PX || p.x > x1 + HIT_PX) return false;
      const ys = FIB_LEVELS.map((l) => v.y(fibPrice(d, l.level)));
      return (
        ys.some((y) => Math.abs(p.y - y) <= HIT_PX) ||
        (d.style.fill !== null && p.y >= Math.min(...ys.slice(0, 7)) && p.y <= Math.max(...ys.slice(0, 7)))
      );
    }
    case 'channel': {
      const [a, b] = channelLines(d, v);
      if (near(a[0], a[1]) || near(b[0], b[1])) return true;
      return d.style.fill !== null && insidePolygon(p, [a[0], a[1], b[1], b[0]]);
    }
    case 'long':
    case 'short': {
      const [e, t, st] = s as [XY, XY, XY];
      return pointInRect(p, { x: e.x, y: t.y }, { x: t.x, y: st.y }, 2);
    }
    default:
      return false;
  }
}

export function insidePolygon(p: XY, poly: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function channelLines(d: Drawing, v: DrawView): [[XY, XY], [XY, XY]] {
  const [a, b] = d.points as [DrawingPoint, DrawingPoint];
  const off = channelOffset(d);
  return [
    [
      { x: v.x(a.time), y: v.y(a.price) },
      { x: v.x(b.time), y: v.y(b.price) },
    ],
    [
      { x: v.x(a.time), y: v.y(a.price + off) },
      { x: v.x(b.time), y: v.y(b.price + off) },
    ],
  ];
}

export function font(size: number, theme: Theme, weight = 500) {
  return `${weight} ${size}px ${theme.fontFamily}`;
}

function textBox(d: Drawing, v: DrawView, at: XY): { a: XY; b: XY; lines: string[] } {
  const lines = (d.style.text || ' ').split('\n');
  v.ctx.font = font(d.style.fontSize, v.theme);
  const w = Math.max(8, ...lines.map((l) => v.ctx.measureText(l).width));
  const h = lines.length * d.style.fontSize * 1.3;
  return { a: { x: at.x, y: at.y - h }, b: { x: at.x + w, y: at.y }, lines };
}

/**
 * New drawing state after moving handle `index` to `p` (already snapped). Points stay
 * where they are unless the handle owns them.
 */
export function dragHandle(d: Drawing, index: number, p: DrawingPoint, v?: DrawView): Drawing {
  const spec = v ? specFor(d.kind, v) : undefined;
  if (spec) return { ...d, points: spec.drag?.(d, index, p) ?? d.points.map((q, i) => (i === index ? p : { ...q })) };
  const pts = d.points.map((q) => ({ ...q }));
  switch (d.kind) {
    case 'rectangle':
    case 'datePriceRange':
    case 'priceRange':
    case 'dateRange':
      if (index === 2) {
        pts[0]!.time = p.time;
        pts[1]!.price = p.price;
      } else if (index === 3) {
        pts[1]!.time = p.time;
        pts[0]!.price = p.price;
      } else pts[index] = p;
      break;
    case 'channel':
      if (index === 2) {
        const [a, b] = pts as [DrawingPoint, DrawingPoint];
        const mid = (a.time + b.time) / 2;
        const off = p.price - (a.price + b.price) / 2;
        pts[2] = { time: mid, price: (a.price + b.price) / 2 + off };
      } else {
        const off = channelOffset(d);
        pts[index] = p;
        const [a, b] = pts as [DrawingPoint, DrawingPoint];
        const mid = (a.time + b.time) / 2;
        pts[2] = { time: mid, price: (a.price + b.price) / 2 + off };
      }
      break;
    case 'long':
    case 'short':
      if (index === 0) pts[0] = p;
      else if (index === 1) pts[1]!.price = p.price;
      else if (index === 2) pts[2]!.price = p.price;
      else {
        pts[1]!.time = p.time;
        pts[2]!.time = p.time;
      }
      break;
    default:
      if (pts[index]) pts[index] = p;
  }
  return { ...d, points: pts };
}

// ---------------------------------------------------------------- painting

export function stroke(ctx: CanvasRenderingContext2D, d: Drawing) {
  ctx.strokeStyle = d.style.color;
  ctx.lineWidth = d.style.width;
  ctx.setLineDash(d.style.dash === 'dashed' ? [6, 4] : d.style.dash === 'dotted' ? [1.5, 3] : []);
}

export function line(ctx: CanvasRenderingContext2D, a: XY, b: XY) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

export function label(
  v: DrawView,
  text: string,
  x: number,
  y: number,
  background: string,
  color: string,
  align: CanvasTextAlign = 'center',
) {
  const ctx = v.ctx;
  ctx.font = font(11, v.theme, 600);
  const lines = text.split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 12;
  const lh = 15;
  const h = lines.length * lh + 6;
  // Kept inside the plot, so a label on a drawing running off the edge stays readable.
  const left = Math.max(2, Math.min(v.width - w - 2, align === 'center' ? x - w / 2 : align === 'right' ? x - w : x));
  ctx.setLineDash([]);
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.roundRect(left, y - h / 2, w, h, 4);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, left + w / 2, y - h / 2 + 3 + lh * (i + 0.5)));
}

export function arrowHead(ctx: CanvasRenderingContext2D, from: XY, to: XY, size: number) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - size * Math.cos(angle - 0.45), to.y - size * Math.sin(angle - 0.45));
  ctx.lineTo(to.x - size * Math.cos(angle + 0.45), to.y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  ctx.fill();
}

export const pct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;

export function formatDuration(micros: number): string {
  const m = Math.round(Math.abs(micros) / 60_000_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const min = m % 60;
  return [d ? `${d}d` : '', h ? `${h}h` : '', min || (!d && !h) ? `${min}m` : ''].filter(Boolean).join(' ');
}

const compact = (v: number) => {
  const a = Math.abs(v);
  return a >= 1e9
    ? `${(v / 1e9).toFixed(2)}B`
    : a >= 1e6
      ? `${(v / 1e6).toFixed(2)}M`
      : a >= 1e4
        ? `${(v / 1e3).toFixed(1)}K`
        : v.toFixed(a >= 100 ? 0 : 2);
};

/** Where a position stands: first bar after entry reaching target or stop, else the latest close. */
export function positionOutcome(
  d: Drawing,
  v: Pick<DrawView, 'bars' | 'interval'>,
): { state: 'target' | 'stop' | 'open' | 'waiting'; time: number; price: number } {
  const m = positionMetrics(d);
  const long = d.kind === 'long';
  const start = d.points[0]!.time;
  const end = d.points[1]!.time;
  const bars = v.bars(barStart(start, v.interval), end + v.interval);
  let entered = false;
  for (const bar of bars) {
    if (!entered) {
      if (bar.low <= m.entry && bar.high >= m.entry) entered = true;
      else continue;
    }
    const hitStop = long ? bar.low <= m.stop : bar.high >= m.stop;
    const hitTarget = long ? bar.high >= m.target : bar.low <= m.target;
    // Both in one bar: assume the worse one first, as a cautious backtest does.
    if (hitStop) return { state: 'stop', time: bar.time, price: m.stop };
    if (hitTarget) return { state: 'target', time: bar.time, price: m.target };
  }
  const last = bars.at(-1);
  return entered && last
    ? { state: 'open', time: last.time, price: last.close }
    : { state: 'waiting', time: start, price: m.entry };
}

export function paint(d: Drawing, v: DrawView, emphasis: 'none' | 'hover' | 'selected') {
  const ctx = v.ctx;
  const s = screen(d, v);
  ctx.save();
  stroke(ctx, d);
  ctx.fillStyle = d.style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const spec = specFor(d.kind, v);
  if (spec) spec.paint(d, v, s, emphasis);
  else
    switch (d.kind) {
      case 'trend':
      case 'ray':
      case 'extended':
      case 'arrow': {
        const [a, b] = extendSegment(s[0]!, s[1]!, ...extension(d), v.width, v.height);
        line(ctx, a, b);
        if (d.style.stats && s[1]) {
          const m = { x: (s[0]!.x + s[1].x) / 2, y: (s[0]!.y + s[1].y) / 2 };
          label(
            v,
            lineStats(d, v, s[0]!, s[1]),
            m.x,
            m.y + (s[1].y < s[0]!.y ? 30 : -30),
            v.theme.crosshairLabel,
            v.theme.crosshairLabelText,
          );
          ctx.fillStyle = d.style.color;
          stroke(ctx, d);
        }
        if (d.kind === 'arrow') arrowHead(ctx, s[0]!, s[1]!, 8 + d.style.width * 2);
        if (d.style.text) {
          ctx.setLineDash([]);
          ctx.font = font(d.style.fontSize, v.theme);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          const mid = { x: (s[0]!.x + s[1]!.x) / 2, y: (s[0]!.y + s[1]!.y) / 2 };
          ctx.translate(mid.x, mid.y);
          let angle = Math.atan2(s[1]!.y - s[0]!.y, s[1]!.x - s[0]!.x);
          if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;
          ctx.rotate(angle);
          ctx.fillText(d.style.text, 0, -4);
        }
        break;
      }
      case 'horizontal':
        line(ctx, { x: 0, y: s[0]!.y }, { x: v.width, y: s[0]!.y });
        textOnLine(d, v, 6, s[0]!.y);
        break;
      case 'horizontalRay':
        line(ctx, s[0]!, { x: v.width, y: s[0]!.y });
        textOnLine(d, v, s[0]!.x + 6, s[0]!.y);
        break;
      case 'vertical':
        line(ctx, { x: s[0]!.x, y: 0 }, { x: s[0]!.x, y: v.height });
        break;
      case 'cross':
        line(ctx, { x: 0, y: s[0]!.y }, { x: v.width, y: s[0]!.y });
        line(ctx, { x: s[0]!.x, y: 0 }, { x: s[0]!.x, y: v.height });
        break;
      case 'brush': {
        ctx.beginPath();
        s.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
        break;
      }
      case 'text': {
        const box = textBox(d, v, s[0]!);
        // Optional background (the fill colour), padded like TradingView's text box.
        if (d.style.fill) {
          ctx.fillStyle = d.style.fill;
          ctx.beginPath();
          ctx.roundRect(box.a.x - 6, box.a.y - 4, box.b.x - box.a.x + 12, box.b.y - box.a.y + 8, 4);
          ctx.fill();
          ctx.fillStyle = d.style.color;
        }
        ctx.font = font(d.style.fontSize, v.theme);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        box.lines.forEach((l, i) => ctx.fillText(l, box.a.x, box.a.y + i * d.style.fontSize * 1.3));
        if (emphasis !== 'none') {
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(box.a.x - 3, box.a.y - 3, box.b.x - box.a.x + 6, box.b.y - box.a.y + 6);
        }
        break;
      }
      case 'rectangle': {
        const x = Math.min(s[0]!.x, s[1]!.x);
        const y = Math.min(s[0]!.y, s[1]!.y);
        const w = Math.abs(s[1]!.x - s[0]!.x);
        const h = Math.abs(s[1]!.y - s[0]!.y);
        if (d.style.fill) {
          ctx.fillStyle = d.style.fill;
          ctx.fillRect(x, y, w, h);
        }
        ctx.strokeRect(x, y, w, h);
        if (d.style.text) {
          ctx.setLineDash([]);
          ctx.fillStyle = d.style.color;
          ctx.font = font(d.style.fontSize, v.theme);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(d.style.text, x + w / 2, y + h / 2);
        }
        break;
      }
      case 'channel': {
        const [a, b] = channelLines(d, v);
        if (d.style.fill) {
          ctx.fillStyle = d.style.fill;
          ctx.beginPath();
          ctx.moveTo(a[0].x, a[0].y);
          ctx.lineTo(a[1].x, a[1].y);
          ctx.lineTo(b[1].x, b[1].y);
          ctx.lineTo(b[0].x, b[0].y);
          ctx.closePath();
          ctx.fill();
        }
        line(ctx, a[0], a[1]);
        line(ctx, b[0], b[1]);
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.globalAlpha = 0.7;
        line(ctx, { x: a[0].x, y: (a[0].y + b[0].y) / 2 }, { x: a[1].x, y: (a[1].y + b[1].y) / 2 });
        break;
      }
      case 'fib':
        paintFib(d, v, s);
        break;
      case 'priceRange':
      case 'dateRange':
      case 'datePriceRange':
        paintMeasure(d, v, s);
        break;
      case 'long':
      case 'short':
        paintPosition(d, v, s, emphasis);
        break;
    }
  ctx.restore();
  if (emphasis !== 'none' && d.kind !== 'text') {
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    for (const h of handles(d, v)) {
      ctx.fillStyle = v.theme.background;
      ctx.strokeStyle = d.kind === 'long' || d.kind === 'short' ? v.theme.text : d.style.color;
      ctx.globalAlpha = emphasis === 'hover' ? 0.7 : 1;
      ctx.beginPath();
      ctx.arc(h.x, h.y, HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function textOnLine(d: Drawing, v: DrawView, x: number, y: number) {
  if (!d.style.text) return;
  const ctx = v.ctx;
  ctx.setLineDash([]);
  ctx.fillStyle = d.style.color;
  ctx.font = font(d.style.fontSize, v.theme);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(d.style.text, x, y - 3);
}

function paintFib(d: Drawing, v: DrawView, s: XY[]) {
  const ctx = v.ctx;
  const x0 = Math.min(s[0]!.x, s[1]!.x);
  const x1 = Math.max(s[0]!.x, s[1]!.x);
  const levels = FIB_LEVELS.map((l) => ({ ...l, price: fibPrice(d, l.level), y: v.y(fibPrice(d, l.level)) }));
  if (d.style.fill !== null) {
    ctx.globalAlpha = 0.07;
    for (let i = 1; i < levels.length; i++) {
      const a = levels[i - 1]!;
      const b = levels[i]!;
      ctx.fillStyle = b.color;
      ctx.fillRect(x0, Math.min(a.y, b.y), x1 - x0, Math.abs(b.y - a.y));
    }
    ctx.globalAlpha = 1;
  }
  ctx.setLineDash([3, 4]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = d.style.color;
  ctx.globalAlpha = 0.6;
  line(ctx, s[0]!, s[1]!);
  ctx.globalAlpha = 1;
  ctx.font = font(11, v.theme);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  for (const l of levels) {
    ctx.strokeStyle = l.color;
    ctx.lineWidth = d.style.width;
    ctx.setLineDash(d.style.dash === 'dashed' ? [6, 4] : d.style.dash === 'dotted' ? [1.5, 3] : []);
    line(ctx, { x: x0, y: l.y }, { x: x1, y: l.y });
    ctx.fillStyle = l.color;
    ctx.fillText(`${l.level} (${v.formatPrice(l.price)})`, x0 - 6, l.y);
  }
}

function paintMeasure(d: Drawing, v: DrawView, s: XY[]) {
  const ctx = v.ctx;
  const [a, b] = d.points as [DrawingPoint, DrawingPoint];
  const [sa, sb] = s as [XY, XY];
  const up = b.price >= a.price;
  const forward = b.time >= a.time;
  const color = d.kind === 'dateRange' ? (forward ? '#2962ff' : '#f23645') : up ? '#2962ff' : '#f23645';
  const x0 = Math.min(sa.x, sb.x);
  const x1 = Math.max(sa.x, sb.x);
  const y0 = Math.min(sa.y, sb.y);
  const y1 = Math.max(sa.y, sb.y);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.18;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  if (d.kind !== 'dateRange') {
    line(ctx, { x: mx, y: sa.y }, { x: mx, y: sb.y });
    arrowHead(ctx, { x: mx, y: sa.y }, { x: mx, y: sb.y }, 7);
  }
  if (d.kind !== 'priceRange') {
    line(ctx, { x: sa.x, y: my }, { x: sb.x, y: my });
    arrowHead(ctx, { x: sa.x, y: my }, { x: sb.x, y: my }, 7);
  }
  const delta = b.price - a.price;
  const bars = Math.round((barStart(b.time, v.interval) - barStart(a.time, v.interval)) / v.interval);
  const parts: string[] = [];
  if (d.kind !== 'dateRange') parts.push(`${v.formatPrice(delta)} (${pct((delta / a.price) * 100)})`);
  if (d.kind !== 'priceRange')
    parts.push(fill(v.text.bars, { bars: String(bars), duration: formatDuration(bars * v.interval) }));
  const below = d.kind === 'dateRange' ? true : up ? false : true;
  label(v, parts.join('\n'), mx, below ? y1 + 22 : y0 - 22, color, '#ffffff');
}

function paintPosition(d: Drawing, v: DrawView, s: XY[], emphasis: 'none' | 'hover' | 'selected') {
  const ctx = v.ctx;
  const [e, t, st] = s as [XY, XY, XY];
  const m = positionMetrics(d);
  const x0 = e.x;
  const x1 = Math.max(t.x, e.x + 4);
  const green = '#089981';
  const red = '#f23645';
  ctx.globalAlpha = 0.2;
  ctx.fillStyle = green;
  ctx.fillRect(x0, Math.min(e.y, t.y), x1 - x0, Math.abs(t.y - e.y));
  ctx.fillStyle = red;
  ctx.fillRect(x0, Math.min(e.y, st.y), x1 - x0, Math.abs(st.y - e.y));
  ctx.globalAlpha = 1;
  // Price path since entry: shaded in the colour of the side it is on, as TradingView does.
  const outcome = positionOutcome(d, v);
  if (outcome.state !== 'waiting') {
    const ox = Math.min(x1, v.x(outcome.time));
    const oy = v.y(outcome.price);
    const win = d.kind === 'long' ? outcome.price >= m.entry : outcome.price <= m.entry;
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = win ? green : red;
    ctx.fillRect(x0, Math.min(e.y, oy), Math.max(0, ox - x0), Math.abs(oy - e.y));
    ctx.globalAlpha = 1;
    ctx.strokeStyle = v.theme.mutedText;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    line(ctx, e, { x: ox, y: oy });
  }
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = v.theme.mutedText;
  line(ctx, { x: x0, y: e.y }, { x: x1, y: e.y });
  ctx.strokeStyle = green;
  line(ctx, { x: x0, y: t.y }, { x: x1, y: t.y });
  ctx.strokeStyle = red;
  line(ctx, { x: x0, y: st.y }, { x: x1, y: st.y });
  if (emphasis === 'none' && x1 - x0 < 40) return;
  // Centre labels on the visible part of the box.
  const mx = (Math.max(0, x0) + Math.min(v.width, x1)) / 2;
  const up = t.y < e.y;
  const amount = (value: number) => compact(value);
  label(
    v,
    fill(v.text.target, {
      price: v.formatPrice(m.target),
      percent: pct(m.targetPercent),
      amount: `+${amount(m.reward)}`,
    }),
    mx,
    up ? t.y - 14 : t.y + 14,
    green,
    '#ffffff',
  );
  label(
    v,
    fill(v.text.stop, {
      price: v.formatPrice(m.stop),
      percent: pct(m.stopPercent),
      amount: `-${amount(m.riskAmount)}`,
    }),
    mx,
    up ? st.y + 14 : st.y - 14,
    red,
    '#ffffff',
  );
  const pnl = outcome.state === 'waiting' ? 0 : (outcome.price - m.entry) * m.quantity * (d.kind === 'long' ? 1 : -1);
  const center = [
    fill(outcome.state === 'open' || outcome.state === 'waiting' ? v.text.openPnl : v.text.closedPnl, {
      amount: amount(pnl),
    }),
    fill(v.text.quantity, { quantity: compact(m.quantity) }),
    fill(v.text.ratio, { ratio: m.ratio.toFixed(2) }),
  ].join('\n');
  label(v, center, mx, e.y, pnl > 0 ? green : pnl < 0 ? red : v.theme.crosshairLabel, '#ffffff');
}

// ---------------------------------------------------------------- simulated trades

/** Colour of a long simulated trade and of profit. */
export const TRADE_UP = '#0ecb81';
/** Colour of a short simulated trade and of loss. */
export const TRADE_DOWN = '#f6465d';
const TRADE_LIQ = '#f0b90b';
const TAG_H = 20;
const TAG_PAD = 7;
const CLOSE_W = 18;

export type TradeTagBox = {
  level: TradeLevel | 'liquidation';
  y: number;
  x: number;
  w: number;
  close: { x: number; w: number } | null;
};

const tagFont = (v: DrawView) => font(11, v.theme, 600);

function tagWidths(v: DrawView, tag: TradeTag, closable: boolean) {
  v.ctx.font = tagFont(v);
  const parts = [tag.title, tag.detail, tag.value].map((t) => (t ? v.ctx.measureText(t).width + TAG_PAD * 2 : 0));
  return { parts, total: parts.reduce((s, w) => s + w, 0) + (closable ? CLOSE_W : 0) };
}

/** Where each line's tag sits (right-aligned in the plot), for painting and hit testing. */
export function tradeTags(t: TradeOverlay, v: DrawView): TradeTagBox[] {
  if (t.state === 'closed') return [];
  const out: TradeTagBox[] = [];
  const add = (level: TradeTagBox['level'], price: number | null, tag: TradeTag | undefined, closable: boolean) => {
    if (price === null || !tag) return;
    const { total } = tagWidths(v, tag, closable);
    const x = v.width - 8 - total;
    out.push({ level, y: v.y(price), x, w: total, close: closable ? { x: x + total - CLOSE_W, w: CLOSE_W } : null });
  };
  add('entry', t.entry, t.tag, true);
  if (t.state === 'open') add('liquidation', t.liquidation, t.liquidationTag, false);
  add('target', t.target, t.targetTag, true);
  add('stop', t.stop, t.stopTag, true);
  return out;
}

function lineColor(t: TradeOverlay, level: TradeTagBox['level']) {
  return level === 'target'
    ? TRADE_UP
    : level === 'stop'
      ? TRADE_DOWN
      : level === 'liquidation'
        ? TRADE_LIQ
        : t.side === 'long'
          ? TRADE_UP
          : TRADE_DOWN;
}

function paintTag(
  v: DrawView,
  box: { x: number; y: number },
  tag: TradeTag,
  color: string,
  closable: boolean,
  ghost = false,
) {
  const ctx = v.ctx;
  const { parts, total } = tagWidths(v, tag, closable);
  const top = box.y - TAG_H / 2;
  ctx.save();
  ctx.globalAlpha = ghost ? 0.85 : 1;
  ctx.setLineDash([]);
  ctx.fillStyle = v.theme.background;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(box.x + 0.5, top + 0.5, total - 1, TAG_H - 1, 3);
  ctx.fill();
  ctx.stroke();
  // Title on the line colour, then detail and value on the panel.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(box.x, top, parts[0]!, TAG_H, [3, 0, 0, 3]);
  ctx.fill();
  ctx.font = tagFont(v);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(tag.title, box.x + parts[0]! / 2, box.y + 0.5);
  let x = box.x + parts[0]!;
  ctx.fillStyle = v.theme.text;
  if (parts[1]) {
    ctx.fillText(tag.detail, x + parts[1] / 2, box.y + 0.5);
    x += parts[1];
  }
  if (parts[2]) {
    ctx.fillStyle = tag.tone === 'up' ? TRADE_UP : tag.tone === 'down' ? TRADE_DOWN : v.theme.text;
    ctx.fillText(tag.value, x + parts[2] / 2, box.y + 0.5);
    x += parts[2];
  }
  if (closable) {
    ctx.strokeStyle = v.theme.axisLine;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, top + 3);
    ctx.lineTo(x + 0.5, top + TAG_H - 3);
    ctx.stroke();
    ctx.strokeStyle = v.theme.mutedText;
    ctx.lineWidth = 1.3;
    const cx = x + CLOSE_W / 2;
    const r = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx - r, box.y - r);
    ctx.lineTo(cx + r, box.y + r);
    ctx.moveTo(cx + r, box.y - r);
    ctx.lineTo(cx - r, box.y + r);
    ctx.stroke();
  }
  ctx.restore();
}

export function paintTrade(t: TradeOverlay, v: DrawView, drag: { level: TradeLevel; price: number } | null) {
  const ctx = v.ctx;
  ctx.save();
  ctx.lineWidth = 1;
  if (t.state === 'closed') {
    // Executions, as exchanges mark them: an arrow at the fill, a dot at the exit, a dotted path and the result.
    const x0 = v.x(t.start);
    const y0 = v.y(t.entry);
    const up = t.side === 'long';
    ctx.fillStyle = up ? TRADE_UP : TRADE_DOWN;
    ctx.beginPath();
    ctx.moveTo(x0, y0 + (up ? 2 : -2));
    ctx.lineTo(x0 - 5, y0 + (up ? 10 : -10));
    ctx.lineTo(x0 + 5, y0 + (up ? 10 : -10));
    ctx.closePath();
    ctx.fill();
    if (t.exit) {
      const x1 = v.x(t.exit.time);
      const y1 = v.y(t.exit.price);
      ctx.strokeStyle = v.theme.mutedText;
      ctx.setLineDash([2, 3]);
      line(ctx, { x: x0, y: y0 }, { x: x1, y: y1 });
      ctx.setLineDash([]);
      ctx.fillStyle = t.pnl >= 0 ? TRADE_UP : TRADE_DOWN;
      ctx.beginPath();
      ctx.arc(x1, y1, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = font(11, v.theme, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(t.tag.value, x1 + 7, y1);
    }
    ctx.restore();
    return;
  }
  const boxes = tradeTags(t, v);
  for (const box of boxes) {
    const dragged = drag && drag.level === box.level && !(t.state === 'open' && box.level === 'entry');
    const color = lineColor(t, box.level);
    ctx.strokeStyle = color;
    ctx.globalAlpha = dragged ? 0.35 : 1;
    ctx.setLineDash(
      box.level === 'entry' ? (t.state === 'pending' ? [6, 4] : []) : box.level === 'liquidation' ? [2, 3] : [6, 4],
    );
    line(ctx, { x: 0, y: Math.round(box.y) + 0.5 }, { x: v.width, y: Math.round(box.y) + 0.5 });
    ctx.globalAlpha = 1;
    const tag =
      box.level === 'entry'
        ? t.tag
        : box.level === 'target'
          ? t.targetTag!
          : box.level === 'stop'
            ? t.stopTag!
            : t.liquidationTag!;
    paintTag(v, box, tag, color, box.close !== null, !!dragged);
  }
  if (t.state === 'open') {
    // The fill on the candle, so the line reads as "this position, since then".
    const x0 = v.x(t.start);
    const y0 = v.y(t.entry);
    const up = t.side === 'long';
    ctx.fillStyle = up ? TRADE_UP : TRADE_DOWN;
    ctx.beginPath();
    ctx.moveTo(x0, y0 + (up ? 2 : -2));
    ctx.lineTo(x0 - 5, y0 + (up ? 10 : -10));
    ctx.lineTo(x0 + 5, y0 + (up ? 10 : -10));
    ctx.closePath();
    ctx.fill();
  }
  if (drag && t.preview) {
    // Dragging a position's own line sets a take profit (profit side) or a stop loss.
    const level: TradeLevel =
      t.state === 'open' && drag.level === 'entry'
        ? drag.price > t.entry === (t.side === 'long')
          ? 'target'
          : 'stop'
        : drag.level;
    const color = level === 'target' ? TRADE_UP : level === 'stop' ? TRADE_DOWN : lineColor(t, 'entry');
    const y = Math.round(v.y(drag.price)) + 0.5;
    ctx.strokeStyle = color;
    ctx.setLineDash([6, 4]);
    line(ctx, { x: 0, y }, { x: v.width, y });
    const tag = t.preview(level, drag.price);
    const { total } = tagWidths(v, tag, false);
    paintTag(v, { x: v.width - 8 - total, y }, tag, color, false);
  }
  ctx.restore();
}
