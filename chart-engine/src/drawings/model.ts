/**
 * Chart drawings: user-placed objects anchored in data space (time µs, price), so they
 * stay on the market as the view pans, zooms or changes interval. The set and its
 * behaviour follow TradingView's drawing tools, so traders find what they know.
 */
export type DrawingPoint = { time: number; price: number };

/** Every drawing tool. */
export type DrawingKind =
  | 'trend'
  | 'ray'
  | 'extended'
  | 'arrow'
  | 'infoLine'
  | 'trendAngle'
  | 'horizontal'
  | 'horizontalRay'
  | 'vertical'
  | 'cross'
  | 'channel'
  | 'regression'
  | 'flatChannel'
  | 'pitchfork'
  | 'schiffPitchfork'
  | 'modifiedSchiffPitchfork'
  | 'fib'
  | 'fibExtension'
  | 'fibChannel'
  | 'fibTimeZone'
  | 'fibFan'
  | 'gannBox'
  | 'gannFan'
  | 'xabcd'
  | 'cypher'
  | 'abcd'
  | 'headShoulders'
  | 'trianglePattern'
  | 'threeDrives'
  | 'elliottImpulse'
  | 'elliottCorrection'
  | 'elliottTriangle'
  | 'elliottDouble'
  | 'elliottTriple'
  | 'cyclicLines'
  | 'timeCycles'
  | 'sineLine'
  | 'brush'
  | 'highlighter'
  | 'path'
  | 'polyline'
  | 'rectangle'
  | 'rotatedRectangle'
  | 'ellipse'
  | 'circle'
  | 'triangle'
  | 'arc'
  | 'curve'
  | 'arrowMarker'
  | 'arrowUp'
  | 'arrowDown'
  | 'arrowLeft'
  | 'arrowRight'
  | 'flag'
  | 'text'
  | 'note'
  | 'callout'
  | 'priceLabel'
  | 'priceNote'
  | 'signpost'
  | 'priceRange'
  | 'dateRange'
  | 'datePriceRange'
  | 'long'
  | 'short';

/** One level of a Fibonacci / Gann tool: on or off, its ratio and colour. */
export type LevelSetting = { value: number; color: string; on: boolean };

/** Line pattern of a drawing. */
export type LineDash = 'solid' | 'dashed' | 'dotted';

/** How a drawing looks; each kind starts from {@link defaultStyle}. */
export type DrawingStyle = {
  color: string;
  /** CSS px. */
  width: number;
  dash: LineDash;
  /** Fill of shapes (rectangle, channel, fib bands); null = none. */
  fill: string | null;
  /** Text tool body, or an optional label on lines. */
  text: string;
  fontSize: number;
  /** Lines: continue past the first / second point to the plot edge. */
  extendLeft?: boolean;
  extendRight?: boolean;
  /** Lines: price change, %, bars, duration and angle next to the line. */
  stats?: boolean;
  /** Fibonacci and Gann tools: levels shown (defaults per tool when absent). */
  levels?: LevelSetting[];
  /** Fibonacci: swap 0 and 1. */
  reverse?: boolean;
};

/** Long / short position tool sizing, as in TradingView's position settings. */
export type PositionSettings = {
  /** Account size in quote currency. */
  account: number;
  /** Risk per trade, % of the account. */
  riskPercent: number;
};

/**
 * Points by kind:
 * - one point: horizontal, horizontalRay, vertical, cross, text
 * - two points: trend, ray, extended, arrow, rectangle, fib, priceRange, dateRange, datePriceRange
 * - three points: channel (a line, then any point the parallel line passes through)
 * - brush: any number
 * - long / short: [entry, {time: end, price: target}, {time: end, price: stop}]
 */
export type Drawing = {
  id: string;
  kind: DrawingKind;
  points: DrawingPoint[];
  style: DrawingStyle;
  locked?: boolean;
  hidden?: boolean;
  position?: PositionSettings;
  /** Bar widths (minutes) the drawing shows on; absent = every interval (TradingView's "Visibility"). */
  showOn?: number[];
  /** Id of the pane the drawing is on (`PaneOptions.id`); absent = the main pane. */
  pane?: string;
};

/** Pane id of the main pane, where drawings without a `pane` belong. */
export const MAIN_PANE = 'main';

/** Anchor points per kind; 0 = any number (freehand strokes, paths and polylines). */
export const POINT_COUNT: Record<DrawingKind, number> = {
  trend: 2,
  ray: 2,
  extended: 2,
  arrow: 2,
  infoLine: 2,
  trendAngle: 2,
  horizontal: 1,
  horizontalRay: 1,
  vertical: 1,
  cross: 1,
  channel: 3,
  regression: 2,
  flatChannel: 3,
  pitchfork: 3,
  schiffPitchfork: 3,
  modifiedSchiffPitchfork: 3,
  fib: 2,
  fibExtension: 3,
  fibChannel: 3,
  fibTimeZone: 2,
  fibFan: 2,
  gannBox: 2,
  gannFan: 2,
  xabcd: 5,
  cypher: 5,
  abcd: 4,
  headShoulders: 7,
  trianglePattern: 4,
  threeDrives: 7,
  elliottImpulse: 6,
  elliottCorrection: 4,
  elliottTriangle: 6,
  elliottDouble: 4,
  elliottTriple: 6,
  cyclicLines: 2,
  timeCycles: 2,
  sineLine: 2,
  brush: 0,
  highlighter: 0,
  path: 0,
  polyline: 0,
  rectangle: 2,
  rotatedRectangle: 3,
  ellipse: 2,
  circle: 2,
  triangle: 3,
  arc: 3,
  curve: 3,
  arrowMarker: 2,
  arrowUp: 1,
  arrowDown: 1,
  arrowLeft: 1,
  arrowRight: 1,
  flag: 1,
  text: 1,
  note: 1,
  callout: 2,
  priceLabel: 1,
  priceNote: 2,
  signpost: 1,
  priceRange: 2,
  dateRange: 2,
  datePriceRange: 2,
  long: 3,
  short: 3,
};

/** Drawn by dragging (points follow the pointer). */
export const FREEHAND = new Set<DrawingKind>(['brush', 'highlighter']);
/** Placed click by click until a double-click, Enter or Esc. */
export const OPEN_ENDED = new Set<DrawingKind>(['path', 'polyline']);

/** TradingView's default retracement levels and colours. */
export const FIB_LEVELS: readonly { level: number; color: string }[] = [
  { level: 0, color: '#787b86' },
  { level: 0.236, color: '#f23645' },
  { level: 0.382, color: '#ff9800' },
  { level: 0.5, color: '#4caf50' },
  { level: 0.618, color: '#089981' },
  { level: 0.786, color: '#00bcd4' },
  { level: 1, color: '#787b86' },
  { level: 1.618, color: '#2962ff' },
  { level: 2.618, color: '#f23645' },
];

const lv = (value: number, color: string, on = true): LevelSetting => ({ value, color, on });
/** Default levels by tool (TradingView's). */
export function defaultLevels(kind: DrawingKind): LevelSetting[] | undefined {
  switch (kind) {
    case 'fib':
    case 'fibChannel':
      return [...FIB_LEVELS.map((l) => lv(l.level, l.color)), lv(3.618, '#9c27b0', false), lv(4.236, '#e91e63', false)];
    case 'fibExtension':
      return [
        lv(0, '#787b86'),
        lv(0.382, '#f23645'),
        lv(0.618, '#089981'),
        lv(1, '#787b86'),
        lv(1.272, '#ff9800'),
        lv(1.618, '#2962ff'),
        lv(2, '#00bcd4'),
        lv(2.618, '#f23645'),
        lv(3.618, '#9c27b0', false),
        lv(4.236, '#e91e63', false),
      ];
    case 'fibFan':
      return [
        lv(0.236, '#f23645'),
        lv(0.382, '#ff9800'),
        lv(0.5, '#4caf50'),
        lv(0.618, '#089981'),
        lv(0.786, '#00bcd4'),
        lv(1, '#787b86'),
      ];
    case 'fibTimeZone':
      return [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89].map((n) => lv(n, n === 0 ? '#787b86' : '#2962ff'));
    case 'gannBox':
      return [
        lv(0, '#787b86'),
        lv(0.25, '#ff9800'),
        lv(0.382, '#089981'),
        lv(0.5, '#4caf50'),
        lv(0.618, '#00bcd4'),
        lv(0.75, '#2962ff'),
        lv(1, '#787b86'),
      ];
    default:
      return undefined;
  }
}

/** Position tool sizing used when a drawing has none. */
export const DEFAULT_POSITION: PositionSettings = { account: 10_000, riskPercent: 1 };

/** Style a new drawing of `kind` starts with, including its default levels. */
export function defaultStyle(kind: DrawingKind): DrawingStyle {
  const style = baseStyle(kind);
  const levels = defaultLevels(kind);
  return levels ? { ...style, levels } : style;
}

function baseStyle(kind: DrawingKind): DrawingStyle {
  const base: DrawingStyle = { color: '#2962ff', width: 2, dash: 'solid', fill: null, text: '', fontSize: 14 };
  switch (kind) {
    case 'rectangle':
      return { ...base, color: '#9c27b0', fill: 'rgba(156,39,176,0.2)' };
    case 'channel':
      return { ...base, fill: 'rgba(41,98,255,0.12)' };
    case 'fib':
      return { ...base, color: '#787b86', width: 1, fill: 'rgba(120,123,134,0.08)' };
    case 'priceRange':
    case 'dateRange':
    case 'datePriceRange':
      return { ...base, width: 1, fill: 'rgba(41,98,255,0.2)' };
    case 'fibExtension':
    case 'fibChannel':
    case 'fibFan':
    case 'fibTimeZone':
      return { ...base, color: '#787b86', width: 1, fill: 'rgba(120,123,134,0.08)' };
    case 'gannBox':
      return { ...base, color: '#787b86', width: 1, fill: 'rgba(120,123,134,0.06)' };
    case 'gannFan':
      return { ...base, color: '#ff9800', width: 1 };
    case 'regression':
      return { ...base, fill: 'rgba(41,98,255,0.1)' };
    case 'flatChannel':
      return { ...base, fill: 'rgba(41,98,255,0.12)' };
    case 'pitchfork':
    case 'schiffPitchfork':
    case 'modifiedSchiffPitchfork':
      return { ...base, color: '#f23645', width: 1, fill: 'rgba(242,54,69,0.08)' };
    case 'xabcd':
    case 'cypher':
    case 'abcd':
    case 'headShoulders':
    case 'trianglePattern':
    case 'threeDrives':
      return { ...base, color: '#2962ff', width: 2, fill: 'rgba(41,98,255,0.15)' };
    case 'elliottImpulse':
    case 'elliottCorrection':
    case 'elliottTriangle':
    case 'elliottDouble':
    case 'elliottTriple':
      return { ...base, color: '#2962ff', width: 1 };
    case 'cyclicLines':
    case 'timeCycles':
    case 'sineLine':
      return { ...base, color: '#089981', width: 1 };
    case 'highlighter':
      return { ...base, color: '#ffeb3b', width: 4 };
    case 'path':
    case 'polyline':
      return { ...base };
    case 'rotatedRectangle':
    case 'ellipse':
    case 'circle':
    case 'triangle':
      return { ...base, color: '#9c27b0', fill: 'rgba(156,39,176,0.2)' };
    case 'arc':
    case 'curve':
      return { ...base };
    case 'arrowMarker':
      return { ...base, color: '#2962ff', fill: 'rgba(41,98,255,0.9)' };
    case 'arrowUp':
      return { ...base, color: '#089981' };
    case 'arrowDown':
      return { ...base, color: '#f23645' };
    case 'arrowLeft':
    case 'arrowRight':
      return { ...base, color: '#2962ff' };
    case 'flag':
      return { ...base, color: '#f23645' };
    case 'note':
      return { ...base, width: 1, fill: 'rgba(41,98,255,0.15)', text: '' };
    case 'callout':
      return { ...base, width: 1, fill: 'rgba(41,98,255,0.9)' };
    case 'priceLabel':
    case 'priceNote':
      return { ...base, width: 1 };
    case 'signpost':
      return { ...base, width: 1, fill: 'rgba(41,98,255,0.9)' };
    case 'infoLine':
      return { ...base, stats: true };
    case 'trendAngle':
      return { ...base };
    case 'text':
      return { ...base, width: 1 };
    case 'brush':
      return { ...base, color: '#f23645' };
    case 'long':
    case 'short':
      return { ...base, color: '#787b86', width: 1 };
    default:
      return base;
  }
}

/** Position quantities for a long / short drawing (quantity from risk ÷ stop distance). */
export function positionMetrics(d: Drawing) {
  const [entry, target, stop] = d.points as [DrawingPoint, DrawingPoint, DrawingPoint];
  const settings = d.position ?? DEFAULT_POSITION;
  const riskAmount = (settings.account * settings.riskPercent) / 100;
  const stopDistance = Math.abs(entry.price - stop.price);
  const quantity = stopDistance > 0 ? riskAmount / stopDistance : 0;
  const reward = Math.abs(target.price - entry.price) * quantity;
  return {
    entry: entry.price,
    target: target.price,
    stop: stop.price,
    quantity,
    riskAmount,
    reward,
    ratio: riskAmount > 0 ? reward / riskAmount : 0,
    targetPercent: ((target.price - entry.price) / entry.price) * 100,
    stopPercent: ((stop.price - entry.price) / entry.price) * 100,
  };
}

/** Keep a position's target on the profit side and stop on the loss side. */
export function normalizePosition(d: Drawing): Drawing {
  if (d.kind !== 'long' && d.kind !== 'short') return d;
  const [entry, target, stop] = d.points as [DrawingPoint, DrawingPoint, DrawingPoint];
  const up = d.kind === 'long';
  const min = Math.abs(entry.price) * 1e-6 || 1e-9;
  const t = up ? Math.max(target.price, entry.price + min) : Math.min(target.price, entry.price - min);
  const s = up ? Math.min(stop.price, entry.price - min) : Math.max(stop.price, entry.price + min);
  const end = Math.max(target.time, entry.time);
  return { ...d, points: [entry, { time: end, price: t }, { time: end, price: s }] };
}

/** A copy of `d` under a new id, moved a few bars to the right. */
export function cloneDrawing(d: Drawing, id: string): Drawing {
  return {
    ...d,
    id,
    points: d.points.map((p) => ({ ...p })),
    style: { ...d.style, ...(d.style.levels ? { levels: d.style.levels.map((l) => ({ ...l })) } : {}) },
    ...(d.position ? { position: { ...d.position } } : {}),
    ...(d.showOn ? { showOn: [...d.showOn] } : {}),
  };
}

/** Parse untrusted stored drawings; drops anything malformed. */
export function parseDrawings(value: unknown): Drawing[] {
  if (!Array.isArray(value)) return [];
  const out: Drawing[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<Drawing>;
    if (typeof r.id !== 'string' || typeof r.kind !== 'string' || !(r.kind in POINT_COUNT) || !Array.isArray(r.points))
      continue;
    const points = r.points
      .filter((p): p is DrawingPoint => !!p && Number.isFinite(p.time) && Number.isFinite(p.price))
      .map((p) => ({ time: p.time, price: p.price }));
    const need = POINT_COUNT[r.kind];
    if (need ? points.length !== need : points.length < 2) continue;
    const base = defaultStyle(r.kind);
    const s = (r.style ?? {}) as Partial<DrawingStyle>;
    const style: DrawingStyle = {
      color: typeof s.color === 'string' ? s.color : base.color,
      width: Number.isFinite(s.width) ? Math.max(1, Math.min(4, s.width!)) : base.width,
      dash: s.dash === 'dashed' || s.dash === 'dotted' ? s.dash : 'solid',
      fill: typeof s.fill === 'string' ? s.fill : s.fill === null ? null : base.fill,
      text: typeof s.text === 'string' ? s.text.slice(0, 500) : '',
      fontSize: Number.isFinite(s.fontSize) ? Math.max(8, Math.min(48, s.fontSize!)) : base.fontSize,
    };
    if (s.extendLeft === true) style.extendLeft = true;
    if (s.extendRight === true) style.extendRight = true;
    if (typeof s.stats === 'boolean') style.stats = s.stats;
    else if (base.stats) style.stats = true;
    if (s.reverse === true) style.reverse = true;
    const levels = Array.isArray(s.levels)
      ? s.levels
          .filter((l): l is LevelSetting => !!l && Number.isFinite(l.value) && typeof l.color === 'string')
          .slice(0, 24)
          .map((l) => ({ value: l.value, color: l.color, on: l.on !== false }))
      : base.levels;
    if (levels) style.levels = levels;
    const d: Drawing = { id: r.id, kind: r.kind, points, style };
    if (r.locked) d.locked = true;
    if (r.hidden) d.hidden = true;
    if (typeof r.pane === 'string' && r.pane && r.pane !== MAIN_PANE && r.pane.length <= 64) d.pane = r.pane;
    if (Array.isArray(r.showOn)) {
      const on = r.showOn.filter((n) => Number.isFinite(n) && n > 0);
      if (on.length) d.showOn = on;
    }
    if (r.kind === 'long' || r.kind === 'short') {
      const p = (r.position ?? {}) as Partial<PositionSettings>;
      d.position = {
        account: Number.isFinite(p.account) && p.account! > 0 ? p.account! : DEFAULT_POSITION.account,
        riskPercent:
          Number.isFinite(p.riskPercent) && p.riskPercent! > 0
            ? Math.min(100, p.riskPercent!)
            : DEFAULT_POSITION.riskPercent,
      };
    }
    out.push(d);
  }
  return out;
}

// ---------------------------------------------------------------- geometry (CSS px)

/** A point in CSS pixels. */
export type XY = { x: number; y: number };

/** Distance from `p` to the segment a–b, CSS pixels. */
export function distanceToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The part of the line through a, b that is drawn: from a to b, extended past either
 * end to the edge of a `width` × `height` box when asked.
 */
export function extendSegment(a: XY, b: XY, left: boolean, right: boolean, width: number, height: number): [XY, XY] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (!dx && !dy) return [a, b];
  // Parameter t along a→b where the line leaves the box on either side.
  const far = Math.max(width, height) * 4 + Math.abs(a.x) + Math.abs(a.y);
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const start = left ? { x: a.x - ux * far, y: a.y - uy * far } : a;
  const end = right ? { x: b.x + ux * far, y: b.y + uy * far } : b;
  return [start, end];
}

/** Whether `p` is inside the rectangle with corners a and b, grown by `pad` on each side. */
export function pointInRect(p: XY, a: XY, b: XY, pad = 0): boolean {
  return (
    p.x >= Math.min(a.x, b.x) - pad &&
    p.x <= Math.max(a.x, b.x) + pad &&
    p.y >= Math.min(a.y, b.y) - pad &&
    p.y <= Math.max(a.y, b.y) + pad
  );
}

/** One price-line tag, drawn exchange-style at the right of the plot: [title][detail][value][×]. */
export type TradeTag = { title: string; detail: string; value: string; tone: 'up' | 'down' | 'none' };

/**
 * A position or order drawn over the chart (live, paper or replayed trading), the way exchanges
 * show positions on their charts: full-width lines for the entry (or pending order),
 * take profit, stop loss and liquidation, each with a tag at the right. Owned by the host,
 * never stored with drawings. Tags can be dragged (`trade` events) and closed (×,
 * `tradeAction` events); dragging an open position's tag sets a take profit or stop loss.
 */
export type TradeOverlay = {
  id: string;
  side: 'long' | 'short';
  state: 'pending' | 'open' | 'closed';
  /** Fill (or placement) time and where the trade ends (exit, or the clock), µs. */
  start: number;
  end: number;
  entry: number;
  target: number | null;
  stop: number | null;
  liquidation: number | null;
  exit: DrawingPoint | null;
  pnl: number;
  tag: TradeTag;
  targetTag?: TradeTag;
  stopTag?: TradeTag;
  liquidationTag?: TradeTag;
  /** Tag text while a line is dragged to `price` (e.g. "TP 63,000 · +120 (+24%)"). */
  preview?: (level: TradeLevel, price: number) => TradeTag;
};

/** A draggable line of a simulated trade. */
export type TradeLevel = 'entry' | 'target' | 'stop';
/** What the × on a simulated trade's tag asks for. */
export type TradeAction = 'close' | 'cancel' | 'clearTarget' | 'clearStop';
