import {
  defaultLevels,
  distanceToSegment,
  extendSegment,
  pointInRect,
  type Drawing,
  type DrawingKind,
  type DrawingPoint,
  type LevelSetting,
  type XY,
} from './model';
import {
  arrowHead,
  barStart,
  font,
  formatDuration,
  HIT_PX,
  insidePolygon,
  label,
  line,
  pct,
  stroke,
  type DrawView,
} from './tools';

/**
 * Tools beyond the original set, each described by how it paints, what counts as a hit,
 * where its handles are and what dragging a handle does. `tools.ts` dispatches here
 * first; the original tools keep their own code there.
 */
export type Emphasis = 'none' | 'hover' | 'selected';
export type KindSpec = {
  paint: (d: Drawing, v: DrawView, s: XY[], e: Emphasis) => void;
  hit: (d: Drawing, v: DrawView, s: XY[], p: XY) => boolean;
  /** Handle positions (default: the anchor points). */
  handles?: (d: Drawing, v: DrawView, s: XY[]) => XY[];
  /** New points after handle `i` moved to `p` (default: that point moves). */
  drag?: (d: Drawing, i: number, p: DrawingPoint) => DrawingPoint[];
};

// ---------------------------------------------------------------- helpers

const near = (p: XY, a: XY, b: XY) => distanceToSegment(p, a, b) <= HIT_PX;
const nearPolyline = (p: XY, s: XY[]) => s.some((a, i) => i > 0 && near(p, s[i - 1]!, a));
const polyline = (ctx: CanvasRenderingContext2D, s: XY[], close = false) => {
  ctx.beginPath();
  s.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
  if (close) ctx.closePath();
};
const levelsOf = (d: Drawing): LevelSetting[] => (d.style.levels ?? defaultLevels(d.kind) ?? []).filter((l) => l.on);
const mid = (a: XY, b: XY): XY => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const far = (v: DrawView) => (v.width + v.height) * 4;
/** Point far along a→b (a ray's visible end). */
const rayEnd = (a: XY, b: XY, v: DrawView): XY => extendSegment(a, b, false, true, v.width, v.height)[1];
const withAlpha = (color: string, alpha: number) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return color;
  const n = parseInt(hex, 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
};
const fillIf = (ctx: CanvasRenderingContext2D, d: Drawing, path: () => void) => {
  if (d.style.fill) {
    ctx.save();
    ctx.fillStyle = d.style.fill;
    path();
    ctx.fill();
    ctx.restore();
  }
};
const levelLabel = (
  v: DrawView,
  text: string,
  x: number,
  y: number,
  color: string,
  align: CanvasTextAlign = 'right',
) => {
  const ctx = v.ctx;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = font(11, v.theme);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
  ctx.restore();
};
/** A pivot label above a local high, below a local low (patterns, waves). */
function pivotLabel(v: DrawView, s: XY[], i: number, text: string, color: string) {
  if (!text) return;
  const p = s[i]!;
  const prev = s[i - 1];
  const next = s[i + 1];
  const high = (prev ? p.y <= prev.y : true) && (next ? p.y <= next.y : true);
  const low = (prev ? p.y >= prev.y : true) && (next ? p.y >= next.y : true);
  const above = high || (!low && (prev ? p.y < prev.y : next ? p.y < next.y : true));
  label(v, text, p.x, p.y + (above ? -14 : 14), color, '#ffffff');
}

/** Text block anchored at `at` (bottom-left by default). */
function textBlock(d: Drawing, v: DrawView, at: XY, align: 'left' | 'center' = 'left', fallback = ' ') {
  const lines = (d.style.text || fallback).split('\n');
  v.ctx.font = font(d.style.fontSize, v.theme);
  const w = Math.max(8, ...lines.map((l) => v.ctx.measureText(l).width));
  const lh = d.style.fontSize * 1.3;
  const h = lines.length * lh;
  const x = align === 'center' ? at.x - w / 2 : at.x;
  return { x, y: at.y - h, w, h, lh, lines };
}
function paintBox(
  d: Drawing,
  v: DrawView,
  b: ReturnType<typeof textBlock>,
  pad: number,
  background: string | null,
  border: string | null,
  color: string,
) {
  const ctx = v.ctx;
  ctx.save();
  ctx.setLineDash([]);
  if (background) {
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2, 5);
    ctx.fill();
  }
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(b.x - pad + 0.5, b.y - pad + 0.5, b.w + pad * 2 - 1, b.h + pad * 2 - 1, 5);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.font = font(d.style.fontSize, v.theme);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  b.lines.forEach((l, i) => ctx.fillText(l, b.x, b.y + i * b.lh + (b.lh - d.style.fontSize) / 2));
  ctx.restore();
}
const inBlock = (p: XY, b: { x: number; y: number; w: number; h: number }, pad: number) =>
  p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
const readable = (fill: string | null) => (fill && /rgba?\([^)]*,\s*0?\.[0-4]\d*\)/.test(fill) ? null : '#ffffff');

/** Line statistics, as TradingView's info line shows them. */
export function lineStats(d: Drawing, v: DrawView, a: XY, b: XY): string {
  const p0 = d.points[0]!;
  const p1 = d.points[1]!;
  const delta = p1.price - p0.price;
  const bars = Math.round((barStart(p1.time, v.interval) - barStart(p0.time, v.interval)) / v.interval);
  const angle = (Math.atan2(-(b.y - a.y), b.x - a.x) * 180) / Math.PI;
  return `${v.formatPrice(delta)} (${pct((delta / p0.price) * 100)})\n${fillBars(v, bars)} · ${angle.toFixed(1)}°`;
}
const fillBars = (v: DrawView, bars: number) =>
  v.text.bars.replace('{bars}', String(bars)).replace('{duration}', formatDuration(bars * v.interval));

// ---------------------------------------------------------------- lines

const infoLine: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    line(ctx, s[0]!, s[1]!);
    const m = mid(s[0]!, s[1]!);
    label(
      v,
      lineStats(d, v, s[0]!, s[1]!),
      m.x,
      m.y + (s[1]!.y < s[0]!.y ? 30 : -30),
      v.theme.crosshairLabel,
      v.theme.crosshairLabelText,
    );
  },
  hit: (_d, _v, s, p) => near(p, s[0]!, s[1]!),
};

const trendAngle: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    line(ctx, a, b);
    const r = Math.min(40, Math.max(20, Math.hypot(b.x - a.x, b.y - a.y) / 3));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    line(ctx, a, { x: a.x + r * 1.6, y: a.y });
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, Math.min(0, angle), Math.max(0, angle));
    ctx.stroke();
    ctx.restore();
    levelLabel(
      v,
      `${((-angle * 180) / Math.PI).toFixed(1)}°`,
      a.x + r * 1.6 + 6,
      a.y + (angle < 0 ? -8 : 8),
      v.theme.text,
      'left',
    );
  },
  hit: (_d, _v, s, p) => near(p, s[0]!, s[1]!),
};

// ---------------------------------------------------------------- channels

/** Least-squares line over the closes between the two anchors, ±2 standard deviations. */
export function regression(d: Drawing, v: DrawView): { a: XY; b: XY; dev: number; r: number } | null {
  const t0 = Math.min(d.points[0]!.time, d.points[1]!.time);
  const t1 = Math.max(d.points[0]!.time, d.points[1]!.time);
  const bars = v.bars(barStart(t0, v.interval), barStart(t1, v.interval) + v.interval);
  if (bars.length < 2) return null;
  const n = bars.length;
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0,
    syy = 0;
  bars.forEach((bar, i) => {
    sx += i;
    sy += bar.close;
    sxx += i * i;
    sxy += i * bar.close;
    syy += bar.close * bar.close;
  });
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
  const intercept = (sy - slope * sx) / n;
  let ss = 0;
  bars.forEach((bar, i) => {
    ss += (bar.close - (intercept + slope * i)) ** 2;
  });
  const dev = 2 * Math.sqrt(ss / n);
  const r = (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy) || 1);
  const x0 = v.x(bars[0]!.time);
  const x1 = v.x(bars.at(-1)!.time);
  return {
    a: { x: x0, y: v.y(intercept) },
    b: { x: x1, y: v.y(intercept + slope * (n - 1)) },
    dev: v.y(intercept) - v.y(intercept + dev),
    r,
  };
}
const regressionSpec: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const g = regression(d, v);
    if (!g) {
      line(ctx, s[0]!, s[1]!);
      return;
    }
    const up = (q: XY) => ({ x: q.x, y: q.y - g.dev });
    const dn = (q: XY) => ({ x: q.x, y: q.y + g.dev });
    fillIf(ctx, d, () => polyline(ctx, [up(g.a), up(g.b), dn(g.b), dn(g.a)], true));
    line(ctx, g.a, g.b);
    ctx.setLineDash([5, 4]);
    line(ctx, up(g.a), up(g.b));
    line(ctx, dn(g.a), dn(g.b));
    levelLabel(v, `R ${g.r.toFixed(2)}`, g.b.x + 6, g.b.y, d.style.color, 'left');
  },
  hit: (d, v, s, p) => {
    const g = regression(d, v);
    if (!g) return near(p, s[0]!, s[1]!);
    const off = (q: XY, k: number) => ({ x: q.x, y: q.y + k * g.dev });
    return (
      near(p, g.a, g.b) ||
      near(p, off(g.a, -1), off(g.b, -1)) ||
      near(p, off(g.a, 1), off(g.b, 1)) ||
      (!!d.style.fill && insidePolygon(p, [off(g.a, -1), off(g.b, -1), off(g.b, 1), off(g.a, 1)]))
    );
  },
  handles: (d, v, s) => {
    const g = regression(d, v);
    return g ? [g.a, g.b] : s;
  },
};

const flatChannel: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const y = s[2]?.y ?? a.y;
    fillIf(ctx, d, () => polyline(ctx, [a, b, { x: b.x, y }, { x: a.x, y }], true));
    line(ctx, a, b);
    line(ctx, { x: a.x, y }, { x: b.x, y });
  },
  hit: (d, _v, s, p) => {
    const [a, b] = s as [XY, XY];
    const y = s[2]?.y ?? a.y;
    return (
      near(p, a, b) ||
      near(p, { x: a.x, y }, { x: b.x, y }) ||
      (!!d.style.fill && insidePolygon(p, [a, b, { x: b.x, y }, { x: a.x, y }]))
    );
  },
  handles: (_d, _v, s) => (s[2] ? [s[0]!, s[1]!, { x: (s[0]!.x + s[1]!.x) / 2, y: s[2].y }] : s),
  drag: (d, i, p) =>
    d.points.map((q, j) =>
      j !== i ? q : i === 2 ? { time: (d.points[0]!.time + d.points[1]!.time) / 2, price: p.price } : p,
    ),
};

type ForkOrigin = (a: XY, b: XY, c: XY) => XY;
function pitchforkSpec(origin: ForkOrigin): KindSpec {
  const geometry = (s: XY[], v: DrawView) => {
    const [a, b, c] = s as [XY, XY, XY | undefined];
    if (!c) return null;
    const o = origin(a, b, c);
    const m = mid(b, c);
    const dx = m.x - o.x;
    const dy = m.y - o.y;
    const len = Math.hypot(dx, dy) || 1;
    const k = far(v) / len;
    const go = (q: XY) => ({ x: q.x + dx * k, y: q.y + dy * k });
    return { o, m, b, c, median: [o, go(m)] as [XY, XY], upper: [b, go(b)] as [XY, XY], lower: [c, go(c)] as [XY, XY] };
  };
  return {
    paint: (d, v, s) => {
      const ctx = v.ctx;
      const g = geometry(s, v);
      if (!g) {
        line(ctx, s[0]!, s[1]!);
        return;
      }
      fillIf(ctx, d, () => polyline(ctx, [g.upper[0], g.upper[1], g.lower[1], g.lower[0]], true));
      line(ctx, g.median[0], g.median[1]);
      line(ctx, g.upper[0], g.upper[1]);
      line(ctx, g.lower[0], g.lower[1]);
      line(ctx, g.b, g.c);
      if (g.o !== s[0]) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        line(ctx, s[0]!, g.o);
        ctx.restore();
      }
    },
    hit: (d, v, s, p) => {
      const g = geometry(s, v);
      if (!g) return near(p, s[0]!, s[1]!);
      return (
        near(p, ...g.median) ||
        near(p, ...g.upper) ||
        near(p, ...g.lower) ||
        near(p, g.b, g.c) ||
        (!!d.style.fill && insidePolygon(p, [g.upper[0], g.upper[1], g.lower[1], g.lower[0]]))
      );
    },
  };
}

// ---------------------------------------------------------------- Fibonacci and Gann

function paintLevelBands(d: Drawing, v: DrawView, bands: { y: number; color: string }[], x0: number, x1: number) {
  if (d.style.fill === null) return;
  const ctx = v.ctx;
  ctx.save();
  ctx.globalAlpha = 0.07;
  for (let i = 1; i < bands.length; i++) {
    const a = bands[i - 1]!;
    const b = bands[i]!;
    ctx.fillStyle = b.color;
    ctx.fillRect(x0, Math.min(a.y, b.y), x1 - x0, Math.abs(b.y - a.y));
  }
  ctx.restore();
}
function levelStroke(ctx: CanvasRenderingContext2D, d: Drawing, color: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = d.style.width;
  ctx.setLineDash(d.style.dash === 'dashed' ? [6, 4] : d.style.dash === 'dotted' ? [1.5, 3] : []);
}

/** Trend-based Fibonacci extension: levels from the third point by multiples of the first move. */
const fibExtension: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const c = s[2];
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.7;
    polyline(ctx, c ? [a, b, c] : [a, b]);
    ctx.stroke();
    ctx.restore();
    if (!c) return;
    const [pa, pb, pc] = d.points as [DrawingPoint, DrawingPoint, DrawingPoint];
    const move = (pb.price - pa.price) * (d.style.reverse ? -1 : 1);
    const x0 = c.x;
    const x1 = d.style.extendRight ? v.width : c.x + Math.max(60, Math.abs(b.x - a.x));
    const ls = levelsOf(d).map((l) => ({ ...l, price: pc.price + move * l.value, y: v.y(pc.price + move * l.value) }));
    paintLevelBands(d, v, ls, x0, x1);
    for (const l of ls) {
      levelStroke(ctx, d, l.color);
      line(ctx, { x: x0, y: l.y }, { x: x1, y: l.y });
      levelLabel(v, `${l.value} (${v.formatPrice(l.price)})`, x0 - 6, l.y, l.color);
    }
  },
  hit: (d, v, s, p) => {
    if (nearPolyline(p, s)) return true;
    const c = s[2];
    if (!c) return false;
    const [pa, pb, pc] = d.points as [DrawingPoint, DrawingPoint, DrawingPoint];
    const move = (pb.price - pa.price) * (d.style.reverse ? -1 : 1);
    const x1 = d.style.extendRight ? v.width : c.x + Math.max(60, Math.abs(s[1]!.x - s[0]!.x));
    return (
      p.x >= c.x - HIT_PX &&
      p.x <= x1 + HIT_PX &&
      levelsOf(d).some((l) => Math.abs(p.y - v.y(pc.price + move * l.value)) <= HIT_PX)
    );
  },
};

const fibChannel: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const c = s[2];
    if (!c) {
      line(ctx, a, b);
      return;
    }
    const off = offsetFromLine(a, b, c);
    const ls = levelsOf(d).map((l) => ({
      ...l,
      a: { x: a.x, y: a.y + off * l.value },
      b: { x: b.x, y: b.y + off * l.value },
    }));
    if (d.style.fill !== null) {
      ctx.save();
      ctx.globalAlpha = 0.07;
      for (let i = 1; i < ls.length; i++) {
        const p = ls[i - 1]!;
        const q = ls[i]!;
        ctx.fillStyle = q.color;
        polyline(ctx, [p.a, p.b, q.b, q.a], true);
        ctx.fill();
      }
      ctx.restore();
    }
    for (const l of ls) {
      const [e0, e1] = extendSegment(l.a, l.b, !!d.style.extendLeft, !!d.style.extendRight, v.width, v.height);
      levelStroke(ctx, d, l.color);
      line(ctx, e0, e1);
      levelLabel(v, String(l.value), l.a.x - 6, l.a.y, l.color);
    }
  },
  hit: (d, _v, s, p) => {
    const [a, b] = s as [XY, XY];
    const c = s[2];
    if (!c) return near(p, a, b);
    const off = offsetFromLine(a, b, c);
    return levelsOf(d).some((l) => near(p, { x: a.x, y: a.y + off * l.value }, { x: b.x, y: b.y + off * l.value }));
  },
  handles: (_d, _v, s) =>
    s.length < 3
      ? s
      : [
          s[0]!,
          s[1]!,
          { x: (s[0]!.x + s[1]!.x) / 2, y: (s[0]!.y + s[1]!.y) / 2 + offsetFromLine(s[0]!, s[1]!, s[2]!) },
        ],
  drag: (d, i, p) => {
    const pts = d.points.map((q) => ({ ...q }));
    if (i < 2) {
      pts[i] = p;
      return pts;
    }
    const [a, b] = pts as [DrawingPoint, DrawingPoint];
    return [a, b, { time: (a.time + b.time) / 2, price: p.price }];
  },
};
/** Vertical offset (px) from line a→b to c, measured at c's x. */
function offsetFromLine(a: XY, b: XY, c: XY) {
  const k = b.x === a.x ? 0 : (c.x - a.x) / (b.x - a.x);
  return c.y - (a.y + (b.y - a.y) * k);
}

const fibTimeZone: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const unit = s[1]!.x - s[0]!.x;
    for (const l of levelsOf(d)) {
      const x = s[0]!.x + unit * l.value;
      if (x < -2 || x > v.width + 2) continue;
      levelStroke(ctx, d, l.color);
      line(ctx, { x, y: 0 }, { x, y: v.height });
      levelLabel(v, String(l.value), x + 4, 12, l.color, 'left');
    }
  },
  hit: (d, _v, s, p) => {
    const unit = s[1]!.x - s[0]!.x;
    return levelsOf(d).some((l) => Math.abs(p.x - (s[0]!.x + unit * l.value)) <= HIT_PX);
  },
};

const fibFan: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.6;
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    ctx.restore();
    for (const l of levelsOf(d)) {
      const t = { x: b.x, y: b.y + (a.y - b.y) * l.value };
      const end = rayEnd(a, t, v);
      levelStroke(ctx, d, l.color);
      line(ctx, a, end);
      levelLabel(v, String(l.value), t.x + 4, t.y, l.color, 'left');
    }
  },
  hit: (d, v, s, p) => {
    const [a, b] = s as [XY, XY];
    return levelsOf(d).some((l) => near(p, a, rayEnd(a, { x: b.x, y: b.y + (a.y - b.y) * l.value }, v)));
  },
};

const gannBox: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const x0 = Math.min(a.x, b.x);
    const x1 = Math.max(a.x, b.x);
    const y0 = Math.min(a.y, b.y);
    const y1 = Math.max(a.y, b.y);
    const ls = levelsOf(d);
    paintLevelBands(
      d,
      v,
      ls.map((l) => ({ y: y0 + (y1 - y0) * l.value, color: l.color })),
      x0,
      x1,
    );
    for (const l of ls) {
      const y = y0 + (y1 - y0) * l.value;
      const x = x0 + (x1 - x0) * l.value;
      levelStroke(ctx, d, l.color);
      line(ctx, { x: x0, y }, { x: x1, y });
      line(ctx, { x, y: y0 }, { x, y: y1 });
      levelLabel(v, String(l.value), x0 - 4, y, l.color);
      levelLabel(v, String(l.value), x, y0 - 8, l.color, 'center');
    }
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.6;
    line(ctx, { x: x0, y: y1 }, { x: x1, y: y0 });
    line(ctx, { x: x0, y: y0 }, { x: x1, y: y1 });
    ctx.restore();
  },
  hit: (_d, _v, s, p) =>
    (pointInRect(p, s[0]!, s[1]!, HIT_PX) && !pointInRect(p, s[0]!, s[1]!, -HIT_PX)) || pointInRect(p, s[0]!, s[1]!, 0),
  handles: (_d, _v, s) => [s[0]!, s[1]!, { x: s[0]!.x, y: s[1]!.y }, { x: s[1]!.x, y: s[0]!.y }],
  drag: cornerDrag,
};

const GANN_ANGLES: [number, number][] = [
  [1, 8],
  [1, 4],
  [1, 3],
  [1, 2],
  [1, 1],
  [2, 1],
  [3, 1],
  [4, 1],
  [8, 1],
];
const gannFan: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    GANN_ANGLES.forEach(([p, t], i) => {
      const target = { x: a.x + dx, y: a.y + (dy * p) / t };
      const end = rayEnd(a, target, v);
      ctx.save();
      stroke(ctx, d);
      if (p === 1 && t === 1) ctx.lineWidth = d.style.width + 1;
      ctx.globalAlpha = p === 1 && t === 1 ? 1 : 0.8;
      line(ctx, a, end);
      ctx.restore();
      const lx = a.x + dx * 1.04;
      const ly = a.y + (dy * 1.04 * p) / t;
      void i;
      levelLabel(v, `${p}x${t}`, lx + 4, ly, d.style.color, 'left');
    });
  },
  hit: (_d, v, s, p) => {
    const [a, b] = s as [XY, XY];
    return GANN_ANGLES.some(([q, t]) => near(p, a, rayEnd(a, { x: b.x, y: a.y + ((b.y - a.y) * q) / t }, v)));
  },
};

function cornerDrag(d: Drawing, i: number, p: DrawingPoint): DrawingPoint[] {
  const pts = d.points.map((q) => ({ ...q }));
  if (i === 2) {
    pts[0]!.time = p.time;
    pts[1]!.price = p.price;
  } else if (i === 3) {
    pts[1]!.time = p.time;
    pts[0]!.price = p.price;
  } else pts[i] = p;
  return pts;
}

// ---------------------------------------------------------------- patterns and waves

function patternSpec(
  labels: string[],
  extra?: (d: Drawing, v: DrawView, s: XY[]) => void,
  fills?: number[][],
): KindSpec {
  return {
    paint: (d, v, s) => {
      const ctx = v.ctx;
      for (const tri of fills ?? [])
        if (tri.every((i) => s[i]))
          fillIf(ctx, d, () =>
            polyline(
              ctx,
              tri.map((i) => s[i]!),
              true,
            ),
          );
      polyline(ctx, s);
      ctx.stroke();
      extra?.(d, v, s);
      s.forEach((_, i) => pivotLabel(v, s, i, labels[i] ?? '', d.style.color));
    },
    hit: (_d, _v, s, p) => nearPolyline(p, s),
  };
}
/** Dashed connector between two pivots with a ratio label at its middle. */
function ratio(v: DrawView, d: Drawing, a: XY | undefined, b: XY | undefined, value: number) {
  if (!a || !b || !Number.isFinite(value)) return;
  const ctx = v.ctx;
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.8;
  line(ctx, a, b);
  ctx.restore();
  const m = mid(a, b);
  label(v, value.toFixed(3), m.x, m.y, withAlpha(d.style.color, 0.85), '#ffffff');
}
const span = (p: DrawingPoint[], i: number, j: number) => Math.abs((p[j]?.price ?? NaN) - (p[i]?.price ?? NaN));
const harmonic = (labels: string[]) =>
  patternSpec(
    labels,
    (d, v, s) => {
      const p = d.points;
      ratio(v, d, s[0], s[2], span(p, 1, 2) / span(p, 0, 1));
      ratio(v, d, s[1], s[3], span(p, 2, 3) / span(p, 1, 2));
      ratio(v, d, s[2], s[4], span(p, 3, 4) / span(p, 2, 3));
      ratio(v, d, s[0], s[4], span(p, 1, 4) / span(p, 0, 1));
    },
    [
      [0, 1, 2],
      [2, 3, 4],
    ],
  );

const abcd = patternSpec(['A', 'B', 'C', 'D'], (d, v, s) => {
  const p = d.points;
  ratio(v, d, s[0], s[2], span(p, 1, 2) / span(p, 0, 1));
  ratio(v, d, s[1], s[3], span(p, 2, 3) / span(p, 1, 2));
});

function headShoulders(names: { left: string; head: string; right: string }): KindSpec {
  const base = patternSpec(
    ['', names.left, '', names.head, '', names.right, ''],
    (_d, v, s) => {
      // Neckline through the two troughs, across the whole pattern.
      const n1 = s[2];
      const n2 = s[4];
      if (!n1 || !n2) return;
      const ctx = v.ctx;
      const x0 = s[0]!.x;
      const x1 = s[6]?.x ?? n2.x;
      const k = (n2.y - n1.y) / (n2.x - n1.x || 1);
      ctx.save();
      ctx.setLineDash([5, 4]);
      line(ctx, { x: x0, y: n1.y + k * (x0 - n1.x) }, { x: x1, y: n1.y + k * (x1 - n1.x) });
      ctx.restore();
    },
    [
      [0, 1, 2],
      [2, 3, 4],
      [4, 5, 6],
    ],
  );
  return base;
}

/** Triangle: the two converging sides (A→C, B→D) continued half again past C and D. */
const trianglePattern = patternSpec(
  ['A', 'B', 'C', 'D'],
  (_d, v, s) => {
    const ctx = v.ctx;
    const past = (a: XY, b: XY) => ({ x: a.x + (b.x - a.x) * 1.5, y: a.y + (b.y - a.y) * 1.5 });
    ctx.save();
    ctx.setLineDash([5, 4]);
    if (s[2]) line(ctx, s[0]!, past(s[0]!, s[2]));
    if (s[3]) line(ctx, s[1]!, past(s[1]!, s[3]));
    ctx.restore();
  },
  [
    [0, 1, 2],
    [1, 2, 3],
  ],
);

// ---------------------------------------------------------------- cycles

const cyclicLines: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    const unit = Math.abs(s[1]!.x - s[0]!.x);
    if (unit < 2) {
      line(ctx, { x: s[0]!.x, y: 0 }, { x: s[0]!.x, y: v.height });
      return;
    }
    for (let x = s[0]!.x, i = 0; x <= v.width + 1 && i < 400; x += unit, i++)
      if (x >= -1) line(ctx, { x, y: 0 }, { x, y: v.height });
  },
  hit: (_d, _v, s, p) => {
    const unit = Math.abs(s[1]!.x - s[0]!.x);
    if (unit < 2) return Math.abs(p.x - s[0]!.x) <= HIT_PX;
    const k = (p.x - s[0]!.x) / unit;
    return k > -0.1 && Math.abs(k - Math.round(k)) * unit <= HIT_PX;
  },
};

const timeCycles: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    const unit = Math.abs(s[1]!.x - s[0]!.x);
    const y = s[0]!.y;
    if (unit < 4) return;
    for (let x = s[0]!.x, i = 0; x <= v.width + unit && i < 200; x += unit, i++) {
      ctx.beginPath();
      ctx.arc(x + unit / 2, y, unit / 2, Math.PI, 0);
      ctx.stroke();
    }
    line(ctx, { x: s[0]!.x, y }, { x: v.width, y });
  },
  hit: (_d, _v, s, p) => {
    const unit = Math.abs(s[1]!.x - s[0]!.x);
    if (unit < 4) return false;
    const y = s[0]!.y;
    const k = Math.floor((p.x - s[0]!.x) / unit);
    if (k < 0) return false;
    const cx = s[0]!.x + unit * (k + 0.5);
    return p.y <= y + HIT_PX && Math.abs(Math.hypot(p.x - cx, p.y - y) - unit / 2) <= HIT_PX;
  },
};

const sineLine: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const half = b.x - a.x;
    if (Math.abs(half) < 2) {
      line(ctx, a, b);
      return;
    }
    const mid = (a.y + b.y) / 2;
    const amp = (a.y - b.y) / 2;
    ctx.beginPath();
    for (let x = 0; x <= v.width; x += 2) {
      const y = mid + amp * Math.cos((Math.PI * (x - a.x)) / half);
      if (x) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.stroke();
  },
  hit: (_d, _v, s, p) => {
    const [a, b] = s as [XY, XY];
    const half = b.x - a.x;
    if (Math.abs(half) < 2) return false;
    return Math.abs((a.y + b.y) / 2 + ((a.y - b.y) / 2) * Math.cos((Math.PI * (p.x - a.x)) / half) - p.y) <= HIT_PX;
  },
};

// ---------------------------------------------------------------- freehand, paths, shapes

const highlighter: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = d.style.width * 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([]);
    polyline(ctx, s);
    ctx.stroke();
    ctx.restore();
  },
  hit: (d, _v, s, p) =>
    s.some((a, i) => i > 0 && distanceToSegment(p, s[i - 1]!, a) <= Math.max(HIT_PX, d.style.width * 2)),
  handles: () => [],
};
const path: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    polyline(ctx, s);
    ctx.stroke();
    if (s.length >= 2) {
      ctx.fillStyle = ctx.strokeStyle;
      arrowHead(ctx, s.at(-2)!, s.at(-1)!, 10);
    }
  },
  hit: (_d, _v, s, p) => nearPolyline(p, s),
};
const polylineSpec: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    fillIf(ctx, d, () => polyline(ctx, s, true));
    polyline(ctx, s);
    ctx.stroke();
  },
  hit: (d, _v, s, p) => nearPolyline(p, s) || (!!d.style.fill && s.length > 2 && insidePolygon(p, s)),
};

const ellipse: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const path = () => {
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    };
    fillIf(ctx, d, path);
    path();
    ctx.stroke();
  },
  hit: (d, _v, s, p) => {
    const [a, b] = s as [XY, XY];
    const rx = Math.max(1, Math.abs(b.x - a.x) / 2);
    const ry = Math.max(1, Math.abs(b.y - a.y) / 2);
    const q = Math.hypot((p.x - (a.x + b.x) / 2) / rx, (p.y - (a.y + b.y) / 2) / ry);
    return d.style.fill ? q <= 1 + HIT_PX / Math.min(rx, ry) : Math.abs(q - 1) * Math.min(rx, ry) <= HIT_PX;
  },
  handles: (_d, _v, s) => [s[0]!, s[1]!, { x: s[0]!.x, y: s[1]!.y }, { x: s[1]!.x, y: s[0]!.y }],
  drag: cornerDrag,
};
const circle: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const r = Math.hypot(s[1]!.x - s[0]!.x, s[1]!.y - s[0]!.y);
    const path = () => {
      ctx.beginPath();
      ctx.arc(s[0]!.x, s[0]!.y, r, 0, Math.PI * 2);
    };
    fillIf(ctx, d, path);
    path();
    ctx.stroke();
  },
  hit: (d, _v, s, p) => {
    const r = Math.hypot(s[1]!.x - s[0]!.x, s[1]!.y - s[0]!.y);
    const q = Math.hypot(p.x - s[0]!.x, p.y - s[0]!.y);
    return d.style.fill ? q <= r + HIT_PX : Math.abs(q - r) <= HIT_PX;
  },
};
const triangle: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    fillIf(ctx, d, () => polyline(ctx, s, true));
    polyline(ctx, s, s.length === 3);
    ctx.stroke();
  },
  hit: (d, _v, s, p) => nearPolyline(p, [...s, s[0]!]) || (!!d.style.fill && s.length === 3 && insidePolygon(p, s)),
};
function rotated(s: XY[]): XY[] {
  const [a, b] = s as [XY, XY];
  const c = s[2];
  if (!c) return [a, b];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const w = (c.x - a.x) * nx + (c.y - a.y) * ny;
  return [a, b, { x: b.x + nx * w, y: b.y + ny * w }, { x: a.x + nx * w, y: a.y + ny * w }];
}
const rotatedRectangle: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const r = rotated(s);
    fillIf(ctx, d, () => polyline(ctx, r, true));
    polyline(ctx, r, r.length === 4);
    ctx.stroke();
  },
  hit: (d, _v, s, p) => {
    const r = rotated(s);
    return nearPolyline(p, [...r, r[0]!]) || (!!d.style.fill && r.length === 4 && insidePolygon(p, r));
  },
};
/** Circle through three screen points, or null when they are on one line. */
function circumcircle(a: XY, b: XY, c: XY) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, y, r: Math.hypot(a.x - x, a.y - y) };
}
/** Arc from the first to the second point through the third. */
const arc: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const c = s[2];
    const o = c && circumcircle(a, c, b);
    if (!o) {
      line(ctx, a, b);
      return;
    }
    const t0 = Math.atan2(a.y - o.y, a.x - o.x);
    const t1 = Math.atan2(b.y - o.y, b.x - o.x);
    const tc = Math.atan2(c.y - o.y, c.x - o.x);
    const norm = (t: number) => (t - t0 + Math.PI * 4) % (Math.PI * 2);
    ctx.beginPath();
    ctx.arc(o.x, o.y, o.r, t0, t1, norm(tc) > norm(t1));
    ctx.stroke();
  },
  hit: (_d, _v, s, p) => {
    const [a, b] = s as [XY, XY];
    const c = s[2];
    const o = c && circumcircle(a, c, b);
    if (!o) return near(p, a, b);
    if (Math.abs(Math.hypot(p.x - o.x, p.y - o.y) - o.r) > HIT_PX) return false;
    const t0 = Math.atan2(a.y - o.y, a.x - o.x);
    const norm = (t: number) => (t - t0 + Math.PI * 4) % (Math.PI * 2);
    const t1 = norm(Math.atan2(b.y - o.y, b.x - o.x));
    const tc = norm(Math.atan2(c.y - o.y, c.x - o.x));
    const tp = norm(Math.atan2(p.y - o.y, p.x - o.x));
    return tc < t1 ? tp <= t1 : tp >= t1;
  },
};
/** Quadratic curve from the first to the second point, bent towards the third. */
const curve: KindSpec = {
  paint: (_d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const c = s[2] ?? mid(a, b);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
    ctx.stroke();
  },
  hit: (_d, _v, s, p) => {
    const [a, b] = s as [XY, XY];
    const c = s[2] ?? mid(a, b);
    let prev = a;
    for (let i = 1; i <= 24; i++) {
      const t = i / 24;
      const q = {
        x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
        y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
      };
      if (near(p, prev, q)) return true;
      prev = q;
    }
    return false;
  },
};

// ---------------------------------------------------------------- arrows and marks

const arrowMarker: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 2) return;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const nx = -uy;
    const ny = ux;
    const head = Math.min(len * 0.45, 22);
    const w = 5;
    const hw = 12;
    const neck = { x: b.x - ux * head, y: b.y - uy * head };
    const poly = [
      { x: a.x + nx * w, y: a.y + ny * w },
      { x: neck.x + nx * w, y: neck.y + ny * w },
      { x: neck.x + nx * hw, y: neck.y + ny * hw },
      b,
      { x: neck.x - nx * hw, y: neck.y - ny * hw },
      { x: neck.x - nx * w, y: neck.y - ny * w },
      { x: a.x - nx * w, y: a.y - ny * w },
    ];
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = d.style.fill ?? d.style.color;
    polyline(ctx, poly, true);
    ctx.fill();
    ctx.restore();
    if (d.style.text) {
      const t = textBlock(d, v, { x: a.x, y: a.y + (uy < 0 ? d.style.fontSize * 1.6 : -6) }, 'center');
      paintBox(d, v, t, 0, null, null, d.style.color);
    }
  },
  hit: (_d, _v, s, p) => distanceToSegment(p, s[0]!, s[1]!) <= 12,
};

const MARK = 16;
function markSpec(dir: 'up' | 'down' | 'left' | 'right'): KindSpec {
  const shape = (q: XY): XY[] => {
    const h = MARK;
    const w = 7;
    const t = 4;
    switch (dir) {
      case 'up':
        return [
          q,
          { x: q.x + w, y: q.y + h * 0.55 },
          { x: q.x + t / 2, y: q.y + h * 0.55 },
          { x: q.x + t / 2, y: q.y + h },
          { x: q.x - t / 2, y: q.y + h },
          { x: q.x - t / 2, y: q.y + h * 0.55 },
          { x: q.x - w, y: q.y + h * 0.55 },
        ];
      case 'down':
        return shape2(q, -1);
      case 'left':
        return [
          q,
          { x: q.x + h * 0.55, y: q.y - w },
          { x: q.x + h * 0.55, y: q.y - t / 2 },
          { x: q.x + h, y: q.y - t / 2 },
          { x: q.x + h, y: q.y + t / 2 },
          { x: q.x + h * 0.55, y: q.y + t / 2 },
          { x: q.x + h * 0.55, y: q.y + w },
        ];
      case 'right':
        return [
          q,
          { x: q.x - h * 0.55, y: q.y - w },
          { x: q.x - h * 0.55, y: q.y - t / 2 },
          { x: q.x - h, y: q.y - t / 2 },
          { x: q.x - h, y: q.y + t / 2 },
          { x: q.x - h * 0.55, y: q.y + t / 2 },
          { x: q.x - h * 0.55, y: q.y + w },
        ];
    }
  };
  const shape2 = (q: XY, k: number): XY[] => [
    q,
    { x: q.x + 7, y: q.y + k * MARK * 0.55 },
    { x: q.x + 2, y: q.y + k * MARK * 0.55 },
    { x: q.x + 2, y: q.y + k * MARK },
    { x: q.x - 2, y: q.y + k * MARK },
    { x: q.x - 2, y: q.y + k * MARK * 0.55 },
    { x: q.x - 7, y: q.y + k * MARK * 0.55 },
  ];
  return {
    paint: (d, v, s) => {
      const ctx = v.ctx;
      ctx.save();
      ctx.setLineDash([]);
      ctx.fillStyle = d.style.color;
      polyline(ctx, shape(s[0]!), true);
      ctx.fill();
      ctx.restore();
      if (d.style.text) {
        const q = s[0]!;
        const at =
          dir === 'up'
            ? { x: q.x, y: q.y + MARK + d.style.fontSize * 1.4 }
            : dir === 'down'
              ? { x: q.x, y: q.y - MARK - 4 }
              : { x: q.x, y: q.y - 10 };
        paintBox(d, v, textBlock(d, v, at, 'center'), 0, null, null, d.style.color);
      }
    },
    hit: (_d, _v, s, p) => insidePolygon(p, shape(s[0]!)) || Math.hypot(p.x - s[0]!.x, p.y - s[0]!.y) <= 8,
  };
}

const flag: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const q = s[0]!;
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    line(ctx, q, { x: q.x, y: q.y - 26 });
    ctx.fillStyle = d.style.color;
    ctx.beginPath();
    ctx.moveTo(q.x, q.y - 26);
    ctx.lineTo(q.x + 16, q.y - 21);
    ctx.lineTo(q.x, q.y - 15);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },
  hit: (_d, _v, s, p) => p.x >= s[0]!.x - 4 && p.x <= s[0]!.x + 18 && p.y >= s[0]!.y - 28 && p.y <= s[0]!.y + 4,
};

// ---------------------------------------------------------------- notes and labels

const note: KindSpec = {
  paint: (d, v, s) => {
    const b = textBlock(d, v, s[0]!, 'left', '…');
    paintBox(d, v, b, 8, d.style.fill, d.style.color, v.theme.text);
  },
  hit: (d, v, s, p) => inBlock(p, textBlock(d, v, s[0]!, 'left', '…'), 8),
};
const callout: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    const t = textBlock(d, v, b, 'left', '…');
    const cx = Math.max(t.x - 8, Math.min(t.x + t.w + 8, a.x));
    const cy = Math.max(t.y - 8, Math.min(t.y + t.h + 8, a.y));
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = d.style.fill ?? d.style.color;
    ctx.lineWidth = 1.5;
    line(ctx, a, { x: cx, y: cy });
    ctx.restore();
    paintBox(d, v, t, 8, d.style.fill, null, readable(d.style.fill) ?? v.theme.text);
  },
  hit: (d, v, s, p) => inBlock(p, textBlock(d, v, s[1]!, 'left', '…'), 8) || near(p, s[0]!, s[1]!),
};
const priceLabel: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const q = s[0]!;
    const text = v.formatPrice(d.points[0]!.price);
    ctx.font = font(12, v.theme, 600);
    const w = ctx.measureText(text).width + 14;
    const h = 20;
    const x = q.x - w / 2;
    const y = q.y - h - 7;
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = d.style.color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 4);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(q.x - 5, y + h);
    ctx.lineTo(q.x, q.y);
    ctx.lineTo(q.x + 5, y + h);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, q.x, y + h / 2 + 0.5);
    ctx.restore();
  },
  hit: (_d, _v, s, p) => p.x >= s[0]!.x - 40 && p.x <= s[0]!.x + 40 && p.y >= s[0]!.y - 28 && p.y <= s[0]!.y + 2,
};
const priceNote: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const [a, b] = s as [XY, XY];
    line(ctx, a, b);
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = d.style.color;
    ctx.beginPath();
    ctx.arc(a.x, a.y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    label(
      v,
      d.style.text ? `${d.style.text} ${v.formatPrice(d.points[0]!.price)}` : v.formatPrice(d.points[0]!.price),
      b.x,
      b.y,
      d.style.color,
      '#ffffff',
    );
  },
  hit: (_d, _v, s, p) => near(p, s[0]!, s[1]!) || Math.hypot(p.x - s[1]!.x, p.y - s[1]!.y) <= 24,
};
const signpost: KindSpec = {
  paint: (d, v, s) => {
    const ctx = v.ctx;
    const q = s[0]!;
    const top = { x: q.x, y: q.y - 34 };
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    line(ctx, q, top);
    ctx.restore();
    const t = textBlock(d, v, { x: top.x, y: top.y - 4 }, 'center', v.formatPrice(d.points[0]!.price));
    paintBox(d, v, t, 6, d.style.fill ?? d.style.color, null, readable(d.style.fill) ?? v.theme.text);
  },
  hit: (d, v, s, p) =>
    inBlock(p, textBlock(d, v, { x: s[0]!.x, y: s[0]!.y - 38 }, 'center', v.formatPrice(d.points[0]!.price)), 6) ||
    (Math.abs(p.x - s[0]!.x) <= HIT_PX && p.y <= s[0]!.y && p.y >= s[0]!.y - 34),
};

// ---------------------------------------------------------------- registry

/** Words on pattern labels; the host passes its own language (see `DrawingText`). */
export function specs(words: {
  leftShoulder: string;
  head: string;
  rightShoulder: string;
}): Partial<Record<DrawingKind, KindSpec>> {
  return {
    infoLine,
    trendAngle,
    regression: regressionSpec,
    flatChannel,
    pitchfork: pitchforkSpec((a) => a),
    schiffPitchfork: pitchforkSpec((a, b) => ({ x: a.x, y: (a.y + b.y) / 2 })),
    modifiedSchiffPitchfork: pitchforkSpec((a, b) => mid(a, b)),
    fibExtension,
    fibChannel,
    fibTimeZone,
    fibFan,
    gannBox,
    gannFan,
    xabcd: harmonic(['X', 'A', 'B', 'C', 'D']),
    cypher: harmonic(['X', 'A', 'B', 'C', 'D']),
    abcd,
    headShoulders: headShoulders({ left: words.leftShoulder, head: words.head, right: words.rightShoulder }),
    trianglePattern,
    threeDrives: patternSpec(['', '1', '', '2', '', '3', '']),
    elliottImpulse: patternSpec(['(0)', '(1)', '(2)', '(3)', '(4)', '(5)']),
    elliottCorrection: patternSpec(['(0)', '(A)', '(B)', '(C)']),
    elliottTriangle: patternSpec(['(0)', '(A)', '(B)', '(C)', '(D)', '(E)']),
    elliottDouble: patternSpec(['(0)', '(W)', '(X)', '(Y)']),
    elliottTriple: patternSpec(['(0)', '(W)', '(X)', '(Y)', '(X)', '(Z)']),
    cyclicLines,
    timeCycles,
    sineLine,
    highlighter,
    path,
    polyline: polylineSpec,
    ellipse,
    circle,
    triangle,
    rotatedRectangle,
    arc,
    curve,
    arrowMarker,
    arrowUp: markSpec('up'),
    arrowDown: markSpec('down'),
    arrowLeft: markSpec('left'),
    arrowRight: markSpec('right'),
    flag,
    note,
    callout,
    priceLabel,
    priceNote,
    signpost,
  };
}
