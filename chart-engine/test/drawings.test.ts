import { describe, expect, it } from 'vitest';
import { DrawingController } from '../src/drawings/controller';
import {
  FREEHAND,
  OPEN_ENDED,
  defaultStyle,
  parseDrawings,
  POINT_COUNT,
  positionMetrics,
  type Drawing,
  type DrawingKind,
  type XY,
} from '../src/drawings/model';
import { DARK_THEME } from '../src/theme';
import {
  ENGLISH_TEXT,
  handles,
  hitTest,
  positionOutcome,
  tradeTags,
  type Bar,
  type DrawView,
} from '../src/drawings/tools';

const MIN = 60_000_000;
// 1 px = 6 s (10 px a minute bar), 1 px = 1 price unit, price 1000 at y = 0.
const bars: Bar[] = Array.from({ length: 100 }, (_, i) => ({
  time: i * MIN,
  open: 950,
  high: 960 + i,
  low: 940,
  close: 955,
}));
const view: DrawView = {
  pane: 'main',
  top: 0,
  width: 1000,
  height: 500,
  interval: MIN,
  rawX: (t) => t / 6e6,
  x: (t) => (Math.floor(t / MIN) * MIN + MIN / 2) / 6e6,
  y: (p) => 1000 - p,
  time: (x) => x * 6e6,
  price: (y) => 1000 - y,
  bar: (t) => bars.find((b) => t >= b.time && t < b.time + MIN) ?? null,
  bars: (from, to) => bars.filter((b) => b.time >= from && b.time < to),
  formatPrice: (v) => v.toFixed(2),
  theme: DARK_THEME,
  text: ENGLISH_TEXT,
  ctx: { measureText: (s: string) => ({ width: s.length * 7 }), font: '' } as unknown as CanvasRenderingContext2D,
};
const none = { shift: false, ctrl: false, alt: false };

function setup() {
  const c = new DrawingController(() => {});
  const changes: Drawing[][] = [];
  c.on('change', (e) => changes.push(e.drawings));
  return { c, changes };
}

describe('placing drawings', () => {
  it('places a trend line with two clicks, snapping times to bars, then returns to the cursor', () => {
    const { c, changes } = setup();
    let tool: unknown = 'x';
    c.on('tool', (t) => {
      tool = t;
    });
    c.setTool('trend');
    expect(c.pointerDown(view, { x: 103, y: 500 }, none)).toBe(true);
    c.pointerUp(view, { x: 103, y: 500 });
    c.pointerMove(view, { x: 205, y: 450 }, none);
    expect(changes).toHaveLength(0);
    c.pointerDown(view, { x: 205, y: 450 }, none);
    expect(changes).toHaveLength(1);
    expect(changes[0]![0]!.points).toEqual([
      { time: 10 * MIN, price: 500 },
      { time: 20 * MIN, price: 550 },
    ]);
    expect(c.selected).toBe(changes[0]![0]!.id);
    expect(c.tool).toBeNull();
    expect(tool).toBeNull();
  });

  it('accepts press–drag–release for two-point tools', () => {
    const { c, changes } = setup();
    c.setTool('rectangle');
    c.pointerDown(view, { x: 100, y: 100 }, none);
    c.pointerMove(view, { x: 300, y: 200 }, none);
    c.pointerUp(view, { x: 300, y: 200 });
    expect(changes[0]![0]!.points).toEqual([
      { time: 10 * MIN, price: 900 },
      { time: 30 * MIN, price: 800 },
    ]);
  });

  it('stays in drawing mode when asked', () => {
    const { c } = setup();
    c.stay = true;
    c.setTool('horizontal');
    c.pointerDown(view, { x: 100, y: 100 }, none);
    c.pointerDown(view, { x: 100, y: 200 }, none);
    expect(c.drawings).toHaveLength(2);
    expect(c.tool).toBe('horizontal');
  });

  it('paints a channel while its first line is placed (no third point yet)', () => {
    const { c } = setup();
    c.setTool('channel');
    c.pointerDown(view, { x: 0, y: 500 }, none);
    c.pointerMove(view, { x: 80, y: 450 }, none);
    const calls: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_, k) =>
          k === 'measureText'
            ? () => ({ width: 10 })
            : typeof k === 'string' &&
                /^[a-z]/.test(k) &&
                ![
                  'font',
                  'fillStyle',
                  'strokeStyle',
                  'lineWidth',
                  'globalAlpha',
                  'lineCap',
                  'lineJoin',
                  'textAlign',
                  'textBaseline',
                ].includes(k)
              ? (...a: unknown[]) => {
                  calls.push(k);
                  void a;
                }
              : undefined,
        set: () => true,
      },
    );
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => {
      errors.push(a);
    };
    try {
      c.draw({ ...view, ctx: ctx as unknown as CanvasRenderingContext2D });
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
    expect(calls).toContain('stroke');
  });

  it('builds a channel from a line and a third point', () => {
    const { c, changes } = setup();
    c.setTool('channel');
    c.pointerDown(view, { x: 0, y: 500 }, none);
    c.pointerDown(view, { x: 100, y: 400 }, none);
    c.pointerMove(view, { x: 50, y: 400 }, none);
    c.pointerDown(view, { x: 50, y: 400 }, none);
    const d = changes[0]![0]!;
    expect(d.points).toHaveLength(3);
    // Line at x 50 is at price 550; the click is at 600, so the parallel is 50 above.
    expect(d.points[2]!.price - (d.points[0]!.price + d.points[1]!.price) / 2).toBeCloseTo(50, 5);
  });

  it('places a position with one click and keeps target / stop on their sides', () => {
    const { c, changes } = setup();
    c.setTool('long');
    c.pointerDown(view, { x: 100, y: 500 }, none);
    const d = changes[0]![0]!;
    const m = positionMetrics(d);
    expect(m.target).toBeGreaterThan(500);
    expect(m.stop).toBeLessThan(500);
    expect(m.riskAmount).toBe(100);
    expect(m.quantity * (m.entry - m.stop)).toBeCloseTo(100);
    // Dragging the stop above the entry is clamped.
    c.pointerDown(view, { x: view.x(d.points[0]!.time), y: view.y(m.stop) }, none);
    c.pointerMove(view, { x: view.x(d.points[0]!.time), y: 300 }, none);
    c.pointerUp(view, { x: 0, y: 300 });
    expect(positionMetrics(c.drawings[0]!).stop).toBeLessThan(500);
  });

  it('snaps to the bar high with the magnet', () => {
    const { c, changes } = setup();
    c.magnet = 'weak';
    c.setTool('horizontal');
    // Bar 10 high is 970 → y 30; the close (955) is at y 45.
    c.pointerDown(view, { x: 105, y: 34 }, none);
    expect(changes[0]![0]!.points[0]!.price).toBe(970);
  });

  it('measures with Shift-click without saving anything', () => {
    const { c, changes } = setup();
    c.pointerDown(view, { x: 100, y: 100 }, { ...none, shift: true });
    c.pointerDown(view, { x: 200, y: 50 }, none);
    expect(changes).toHaveLength(0);
    expect(c.pointerDown(view, { x: 600, y: 400 }, none)).toBe(false);
  });

  it('Esc drops the drawing being placed', () => {
    const { c, changes } = setup();
    c.setTool('trend');
    c.pointerDown(view, { x: 100, y: 100 }, none);
    expect(c.cancel()).toBe(true);
    c.pointerDown(view, { x: 200, y: 100 }, none);
    expect(changes).toHaveLength(0);
    expect(c.tool).toBeNull();
  });
});

describe('editing drawings', () => {
  const line = (): Drawing => ({
    id: 'a',
    kind: 'trend',
    points: [
      { time: 10 * MIN, price: 500 },
      { time: 30 * MIN, price: 500 },
    ],
    style: { color: '#fff', width: 2, dash: 'solid', fill: null, text: '', fontSize: 14 },
  });

  it('moves a body by whole bars and reports once', () => {
    const { c, changes } = setup();
    c.set([line()]);
    expect(c.pointerDown(view, { x: 200, y: 500 }, none)).toBe(true);
    c.pointerMove(view, { x: 237, y: 480 }, none);
    c.pointerMove(view, { x: 254, y: 480 }, none);
    expect(changes).toHaveLength(0);
    c.pointerUp(view, { x: 254, y: 480 });
    expect(changes).toHaveLength(1);
    expect(changes[0]![0]!.points[0]).toEqual({ time: 15 * MIN, price: 520 });
  });

  it('drags a handle', () => {
    const { c } = setup();
    c.set([line()]);
    c.pointerDown(view, { x: view.x(30 * MIN), y: 500 }, none);
    c.pointerMove(view, { x: 400, y: 400 }, none);
    c.pointerUp(view, { x: 400, y: 400 });
    expect(c.drawings[0]!.points[1]).toEqual({ time: 40 * MIN, price: 600 });
  });

  it('copies on Ctrl-drag and leaves the original', () => {
    const { c, changes } = setup();
    c.set([line()]);
    c.pointerDown(view, { x: 200, y: 500 }, { ...none, ctrl: true });
    c.pointerMove(view, { x: 300, y: 500 }, none);
    c.pointerUp(view, { x: 300, y: 500 });
    expect(changes[0]).toHaveLength(2);
    expect(changes[0]![0]!.points[0]!.time).toBe(10 * MIN);
    expect(changes[0]![1]!.points[0]!.time).toBe(20 * MIN);
  });

  it('selects but does not move a locked drawing, and lets the chart pan', () => {
    const { c, changes } = setup();
    c.set([{ ...line(), locked: true }]);
    expect(c.pointerDown(view, { x: 200, y: 500 }, none)).toBe(false);
    expect(c.selected).toBe('a');
    expect(changes).toHaveLength(0);
  });

  it('a press on empty space deselects and is left to the chart', () => {
    const { c } = setup();
    c.set([line()]);
    c.select('a');
    expect(c.pointerDown(view, { x: 600, y: 100 }, none)).toBe(false);
    expect(c.selected).toBeNull();
  });
});

describe('positions and storage', () => {
  it('finds the first bar reaching the stop or target after entry', () => {
    const d: Drawing = {
      id: 'p',
      kind: 'long',
      points: [
        { time: 0, price: 955 },
        { time: 50 * MIN, price: 1000 },
        { time: 50 * MIN, price: 900 },
      ],
      style: { color: '#000', width: 1, dash: 'solid', fill: null, text: '', fontSize: 14 },
    };
    // Highs rise 960 + i: bar 40 reaches 1000.
    expect(positionOutcome(d, view)).toEqual({ state: 'target', time: 40 * MIN, price: 1000 });
    expect(
      positionOutcome(
        { ...d, points: [d.points[0]!, { time: 20 * MIN, price: 1000 }, { time: 20 * MIN, price: 900 }] },
        view,
      ).state,
    ).toBe('open');
  });

  it('drops malformed stored drawings', () => {
    const parsed = parseDrawings([
      { id: 'x', kind: 'trend', points: [{ time: 1, price: 2 }] },
      { id: 'y', kind: 'nope', points: [] },
      { id: 'z', kind: 'horizontal', points: [{ time: 1, price: 2 }], style: { width: 99 } },
    ]);
    expect(parsed.map((d) => d.id)).toEqual(['z']);
    expect(parsed[0]!.style.width).toBe(4);
  });
});

describe('simulated trades', () => {
  const tag = (title: string) => ({ title, detail: '1', value: '+0', tone: 'none' as const });
  const trade = {
    id: 't',
    side: 'long' as const,
    state: 'open' as const,
    start: 10 * MIN,
    end: 40 * MIN,
    entry: 500,
    target: 550,
    stop: 480,
    liquidation: 450,
    exit: null,
    pnl: 0,
    tag: tag('Long 10x'),
    targetTag: tag('TP'),
    stopTag: tag('SL'),
    liquidationTag: tag('Liq'),
  };

  it('drags a stop tag, closes with ×, and leaves the chart alone elsewhere', () => {
    const c = new DrawingController(() => {});
    const moves: unknown[] = [];
    const actions: unknown[] = [];
    c.on('trade', (e) => moves.push(e));
    c.on('tradeAction', (e) => actions.push(e));
    c.setTrades([trade]);
    const stop = tradeTags(trade, view).find((b) => b.level === 'stop')!;
    expect(c.pointerDown(view, { x: stop.x + 4, y: stop.y }, none)).toBe(true);
    c.pointerMove(view, { x: stop.x + 4, y: stop.y + 10 }, none);
    c.pointerUp(view, { x: stop.x + 4, y: stop.y + 10 });
    expect(moves).toEqual([{ id: 't', level: 'stop', price: 470 }]);
    const entry = tradeTags(trade, view).find((b) => b.level === 'entry')!;
    c.pointerDown(view, { x: entry.close!.x + 5, y: entry.y }, none);
    expect(actions).toEqual([{ id: 't', action: 'close' }]);
    // The liquidation tag only informs; a press beside the tags pans the chart.
    const liq = tradeTags(trade, view).find((b) => b.level === 'liquidation')!;
    expect(c.pointerDown(view, { x: liq.x + 4, y: liq.y }, none)).toBe(false);
    expect(c.pointerDown(view, { x: 200, y: 520 }, none)).toBe(false);
  });
});

describe('the full tool set', () => {
  const fakeCtx = () =>
    new Proxy(
      {},
      {
        get: (_, k) =>
          k === 'measureText'
            ? () => ({ width: 10 })
            : typeof k === 'string' &&
                /^[a-z]/.test(k) &&
                ![
                  'font',
                  'fillStyle',
                  'strokeStyle',
                  'lineWidth',
                  'globalAlpha',
                  'lineCap',
                  'lineJoin',
                  'textAlign',
                  'textBaseline',
                ].includes(k)
              ? () => undefined
              : undefined,
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
  const kinds = Object.keys(POINT_COUNT) as DrawingKind[];

  it.each(kinds)('places, paints and hits %s', (kind) => {
    const { c, changes } = setup();
    const v = { ...view, ctx: fakeCtx() };
    c.setTool(kind);
    const clicks: XY[] = [
      { x: 100, y: 300 },
      { x: 300, y: 200 },
      { x: 200, y: 400 },
      { x: 400, y: 250 },
      { x: 500, y: 350 },
      { x: 600, y: 200 },
      { x: 700, y: 300 },
    ];
    if (FREEHAND.has(kind)) {
      c.pointerDown(v, clicks[0]!, none);
      c.pointerMove(v, clicks[1]!, none);
      c.pointerUp(v, clicks[1]!);
    } else if (OPEN_ENDED.has(kind)) {
      for (const p of clicks.slice(0, 3)) {
        c.pointerDown(v, p, none);
        c.pointerUp(v, p);
      }
      expect(c.complete()).toBe(true);
    } else {
      const need = kind === 'long' || kind === 'short' ? 1 : POINT_COUNT[kind];
      for (const p of clicks.slice(0, need)) {
        c.pointerMove(v, p, none);
        c.pointerDown(v, p, none);
        c.pointerUp(v, p);
      }
    }
    expect(changes).toHaveLength(1);
    const d = changes[0]![0]!;
    expect(d.kind).toBe(kind);
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => {
      errors.push(a);
    };
    try {
      c.draw(v);
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
    // Some part of it can be grabbed: its handles, or a point on what it drew.
    const grabbable =
      handles(d, v).length > 0 ||
      clicks.slice(0, 3).some((p) => hitTest(d, v, p) !== null) ||
      [...Array(60).keys()].some(
        (i) =>
          hitTest(d, v, { x: 100 + i * 10, y: 300 }) !== null || hitTest(d, v, { x: 300, y: 150 + i * 5 }) !== null,
      );
    expect(grabbable).toBe(true);
    expect(parseDrawings(JSON.parse(JSON.stringify([d])))).toHaveLength(1);
  });

  it('keeps 45° steps with Shift and squares rectangles', () => {
    const { c, changes } = setup();
    c.setTool('trend');
    c.pointerDown(view, { x: 100, y: 300 }, none);
    c.pointerMove(view, { x: 300, y: 285 }, { ...none, shift: true });
    c.pointerDown(view, { x: 300, y: 285 }, { ...none, shift: true });
    expect(changes[0]![0]!.points[1]!.price).toBe(changes[0]![0]!.points[0]!.price);
  });

  it('nudges the selection by bars and pixels', () => {
    const { c } = setup();
    c.setTool('horizontal');
    c.pointerDown(view, { x: 100, y: 300 }, none);
    const before = c.drawings[0]!.points[0]!;
    expect(c.nudge(view, 1, -10)).toBe(true);
    expect(c.drawings[0]!.points[0]).toEqual({ time: before.time + MIN, price: before.price + 10 });
  });

  it('hides drawings that begin after the replay clock unless drawn during the replay', () => {
    const line = (id: string): Drawing => ({
      id,
      kind: 'horizontal',
      points: [{ time: 0, price: 500 }],
      style: { color: '#fff', width: 1, dash: 'solid', fill: null, text: '', fontSize: 14 },
    });
    const hits = (cutoff: Parameters<DrawingController['setReplayCutoff']>[0]) => {
      const { c } = setup();
      c.set([line('h')]);
      c.setReplayCutoff(cutoff);
      c.draw({ ...view, ctx: fakeCtx() });
      return c.pointerDown(view, { x: 100, y: 500 }, none);
    };
    expect(hits(null)).toBe(true);
    expect(hits({ at: 1, keep: new Set() })).toBe(true);
    expect(hits({ at: 0, keep: new Set() })).toBe(false);
    expect(hits({ at: 0, keep: new Set(['h']) })).toBe(true);
  });

  it('shows a drawing only on its intervals', () => {
    const { c } = setup();
    c.set([
      {
        id: 'h',
        kind: 'horizontal',
        points: [{ time: 0, price: 500 }],
        style: { color: '#fff', width: 1, dash: 'solid', fill: null, text: '', fontSize: 14 },
        showOn: [15],
      },
    ]);
    c.draw({ ...view, ctx: fakeCtx() });
    expect(c.pointerDown(view, { x: 100, y: 500 }, none)).toBe(false);
  });
});

describe('drawings on sub-panes', () => {
  const sub: DrawView = { ...view, pane: 'oi', top: 600 };
  it('keeps a drawing on the pane it was placed on', () => {
    const { c, changes } = setup();
    c.setTool('trend');
    c.pointerDown(sub, { x: 103, y: 100 }, none);
    c.pointerUp(sub, { x: 103, y: 100 });
    c.pointerDown(sub, { x: 205, y: 200 }, none);
    const placed = changes.at(-1)![0]!;
    expect(placed.pane).toBe('oi');
    expect(c.activePane()).toBe('oi');
    // Found from its own pane, not from the main pane at the same pane-local point.
    c.select(null);
    expect(c.cursor(view, { x: 150, y: 145 })).toBeNull();
    expect(c.cursor(sub, { x: 150, y: 145 })).not.toBeNull();
    expect(c.axisMarks(view)).toHaveLength(0);
    expect(c.selectedBox(view)).toBeNull();
  });
  it('saves the pane and leaves main-pane drawings without one', () => {
    const parsed = parseDrawings([
      { id: 'a', kind: 'horizontal', points: [{ time: 0, price: 5 }], style: defaultStyle('horizontal'), pane: 'oi' },
      { id: 'b', kind: 'horizontal', points: [{ time: 0, price: 5 }], style: defaultStyle('horizontal'), pane: 'main' },
    ]);
    expect(parsed.map((d) => d.pane)).toEqual(['oi', undefined]);
  });
});

describe('position tools', () => {
  it('are placed only on the main pane', () => {
    const { c } = setup();
    c.setTool('long');
    expect(c.pointerDown({ ...view, pane: 'oi', top: 600 }, { x: 100, y: 100 }, none)).toBe(false);
    expect(c.pointerDown(view, { x: 100, y: 100 }, none)).toBe(true);
  });
});
