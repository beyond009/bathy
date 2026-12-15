import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartEvents } from '../src/chart';
import { TimeScale, type Range } from '../src/core/scale';
import { DrawingController } from '../src/drawings/controller';
import {
  ChartInput,
  LONG_PRESS_MS,
  type Hit,
  type InputElement,
  type InputHost,
  type PointerInput,
  type WheelInput,
} from '../src/input';
import { Pane } from '../src/pane';

const MIN = 60_000_000;
// A 1072 × 600 chart: the plot is 1000 px wide (1 px = 1 minute), the price axis 72 px, the time
// axis 24 px. The main pane is y 0–400 (prices 0–100), the pane below y 401–576.
const PLOT = 1000;
const HEIGHT = 600;
const TIME_AXIS = 24;

function setup(options: { reducedMotion?: boolean } = {}) {
  const time = new TimeScale();
  time.set({ from: 0, to: 1000 * MIN });
  time.width = PLOT;
  const main = new Pane(() => {});
  main.top = 0;
  main.height = 400;
  const sub = new Pane(() => {});
  sub.top = 401;
  sub.height = 175;
  const panes = [main, sub];
  for (const pane of panes) {
    const s = pane.scale('right');
    s.height = pane.height;
    s.margins = { top: 0, bottom: 0 };
    s.from = 0;
    s.to = 100;
  }

  const listeners = new Map<string, (event: unknown) => void>();
  const captured = new Set<number>();
  const el: InputElement = {
    addEventListener: (type, listener) => {
      listeners.set(type, listener);
    },
    setPointerCapture: (id) => {
      captured.add(id);
    },
    hasPointerCapture: (id) => captured.has(id),
    releasePointerCapture: (id) => {
      captured.delete(id);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    style: { cursor: '' },
  };

  const log = {
    views: [] as Range[],
    events: [] as [keyof ChartEvents, unknown][],
    flicks: [] as number[],
    zooms: [] as { range: Range; eased: boolean }[],
    resizes: [] as { heights: [number, number]; dy: number }[],
    stops: 0,
    latest: 0,
  };
  const host: InputHost = {
    time,
    panes,
    drawings: new DrawingController(() => {}),
    reducedMotion: options.reducedMotion ?? false,
    height: () => HEIGHT,
    hit: (x, y): Hit => {
      if (y >= HEIGHT - TIME_AXIS) return x < PLOT ? { kind: 'time' } : { kind: 'none' };
      const index = panes.findIndex((p) => y >= p.top && y < p.top + p.height);
      const pane = panes[index];
      return pane ? { kind: x < PLOT ? 'plot' : 'axis', pane, index } : { kind: 'none' };
    },
    separatorAt: (y, slop = 4) => (Math.abs(y - (sub.top - 0.5)) <= slop ? [main, sub] : null),
    drawingView: () => null,
    applyView: (range) => {
      time.set(range);
      log.views.push(range);
    },
    updateFollow: () => {},
    settledRange: () => ({ from: time.from, to: time.to }),
    stopMotion: () => {
      log.stops++;
    },
    flick: (velocity) => {
      log.flicks.push(velocity);
    },
    zoomTo: (range, eased) => {
      log.zooms.push({ range, eased });
    },
    scrollToLatest: () => {
      log.latest++;
    },
    resizeNeighbours: (_above, _below, heights, dy) => {
      log.resizes.push({ heights, dy });
    },
    emit: (type, event) => {
      log.events.push([type, event]);
    },
    requestRender: () => {},
  };
  const input = new ChartInput(el, host);

  const pointer = (type: string, x: number, y: number, more: Partial<PointerInput> = {}) => {
    const event: PointerInput = {
      type,
      clientX: x,
      clientY: y,
      pointerType: 'mouse',
      pointerId: 1,
      button: 0,
      isPrimary: true,
      timeStamp: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {},
      ...more,
    };
    listeners.get(type)!(event);
  };
  const wheel = (x: number, y: number, more: Partial<WheelInput>) => {
    let prevented = false;
    const event: WheelInput = {
      clientX: x,
      clientY: y,
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {
        prevented = true;
      },
      ...more,
    };
    listeners.get('wheel')!(event);
    return prevented;
  };
  const fire = (type: string, x: number, y: number) =>
    listeners.get(type)!({ clientX: x, clientY: y, preventDefault: () => {} });
  const emitted = <K extends keyof ChartEvents>(type: K) =>
    log.events.filter(([t]) => t === type).map(([, e]) => e as ChartEvents[K]);
  return { input, time, main, sub, el, log, captured, pointer, wheel, fire, emitted };
}

describe('mouse on the plot', () => {
  it('pans by the distance dragged and reports no click', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointermove', 400, 200, { timeStamp: 500 });
    expect(c.time.from).toBe(100 * MIN);
    expect(c.time.to).toBe(1100 * MIN);
    expect(c.captured.has(1)).toBe(true);
    c.pointer('pointerup', 400, 200, { timeStamp: 1000 });
    expect(c.captured.has(1)).toBe(false);
    expect(c.emitted('click')).toEqual([]);
    // Released at rest: the chart stays where it was put.
    expect(c.log.flicks).toEqual([]);
  });

  it('reports a click, with its time, price and pane, when the pointer did not move', () => {
    const c = setup();
    c.pointer('pointerdown', 250, 100);
    c.pointer('pointermove', 252, 101);
    c.pointer('pointerup', 252, 101);
    const [click] = c.emitted('click');
    // The 2 px wobble panned the view with it, so the click is at the time that was pressed.
    expect(click).toMatchObject({ time: 250 * MIN, pane: c.main, paneIndex: 0, x: 252, y: 101 });
    expect(click!.price).toBeCloseTo(100 - 101 / 4);
    expect(c.time.from).toBe(-2 * MIN);
  });

  it('keeps moving after a flick, in the direction of the drag', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200, { timeStamp: 0 });
    c.pointer('pointermove', 480, 200, { timeStamp: 10 });
    c.pointer('pointermove', 440, 200, { timeStamp: 30 });
    c.pointer('pointerup', 440, 200, { timeStamp: 40 });
    // 40 px in 30 ms to the left: the view goes on toward later times, at 1 minute a pixel.
    expect(c.log.flicks).toHaveLength(1);
    expect(c.log.flicks[0]).toBeCloseTo((40 / 30) * MIN);
  });

  it('does not flick when the pointer rested before the release, or when motion is reduced', () => {
    const rested = setup();
    rested.pointer('pointerdown', 500, 200, { timeStamp: 0 });
    rested.pointer('pointermove', 480, 200, { timeStamp: 10 });
    rested.pointer('pointermove', 440, 200, { timeStamp: 30 });
    rested.pointer('pointerup', 440, 200, { timeStamp: 200 });
    expect(rested.log.flicks).toEqual([]);

    const reduced = setup({ reducedMotion: true });
    reduced.pointer('pointerdown', 500, 200, { timeStamp: 0 });
    reduced.pointer('pointermove', 480, 200, { timeStamp: 10 });
    reduced.pointer('pointermove', 440, 200, { timeStamp: 30 });
    reduced.pointer('pointerup', 440, 200, { timeStamp: 40 });
    expect(reduced.log.flicks).toEqual([]);
  });

  it('a cancelled drag neither clicks nor flicks', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointercancel', 500, 200);
    expect(c.emitted('click')).toEqual([]);
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointerup', 500, 200);
    expect(c.emitted('click')).toHaveLength(1);
  });

  it('ends the drag when the pointer capture is lost, without a click', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200);
    c.pointer('lostpointercapture', 500, 200);
    c.pointer('pointermove', 300, 200);
    expect(c.log.views).toEqual([]);
    expect(c.emitted('click')).toEqual([]);
    // The next press starts a new drag.
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointermove', 400, 200);
    expect(c.time.from).toBe(100 * MIN);
  });

  it('stops a glide or flick when the chart is grabbed', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200);
    expect(c.log.stops).toBe(1);
  });

  it('moves the price scale too once the drag goes 12 px up or down, and stops auto-fitting it', () => {
    const c = setup();
    const scale = c.main.scale('right');
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointermove', 500, 210);
    expect(scale.auto).toBe(true);
    expect(scale.from).toBe(0);
    c.pointer('pointermove', 500, 240);
    // 40 px down at 4 px a unit: the content moves down, so the scale shows 10 units more above.
    expect(scale.auto).toBe(false);
    expect(scale.from).toBeCloseTo(10);
    expect(scale.to).toBeCloseTo(110);
  });

  it('ignores other buttons and a second pointer while one drags', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200, { button: 2 });
    c.pointer('pointermove', 400, 200);
    expect(c.log.views).toEqual([]);
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointerdown', 100, 200, { pointerId: 2 });
    c.pointer('pointermove', 300, 200, { pointerId: 2 });
    expect(c.log.views).toEqual([]);
  });
});

describe('crosshair', () => {
  it('follows the mouse over the plot and goes when it leaves', () => {
    const c = setup();
    c.pointer('pointermove', 300, 450);
    expect(c.input.pointer).toEqual({ x: 300, y: 450 });
    expect(c.input.crosshair()).toMatchObject({ time: 300 * MIN, pane: c.sub, paneIndex: 1 });
    expect(c.emitted('crosshair').at(-1)).toMatchObject({ x: 300, y: 450 });
    c.fire('pointerleave', 0, 0);
    expect(c.input.pointer).toBeNull();
    expect(c.emitted('crosshair').at(-1)).toBeNull();
  });

  it('is null over the axes', () => {
    const c = setup();
    c.pointer('pointermove', 1030, 200);
    expect(c.input.crosshair()).toBeNull();
    c.pointer('pointermove', 300, 590);
    expect(c.input.crosshair()).toBeNull();
  });

  it('stays while a drag leaves the chart', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200);
    c.pointer('pointermove', 450, 200);
    c.fire('pointerleave', 0, 0);
    expect(c.input.pointer).toEqual({ x: 450, y: 200 });
  });

  it('shows what a drag there would do as the cursor', () => {
    const c = setup();
    c.pointer('pointermove', 300, 200);
    expect(c.el.style.cursor).toBe('crosshair');
    c.pointer('pointermove', 1030, 200);
    expect(c.el.style.cursor).toBe('ns-resize');
    c.pointer('pointermove', 300, 590);
    expect(c.el.style.cursor).toBe('ew-resize');
    c.pointer('pointermove', 300, 401);
    expect(c.el.style.cursor).toBe('row-resize');
  });
});

describe('axes and separators', () => {
  it('dragging the price axis scales that pane around its middle and stops auto-fitting it', () => {
    const c = setup();
    const scale = c.sub.scale('right');
    c.pointer('pointerdown', 1030, 450);
    expect(c.input.scalingAxis).toBe(true);
    c.pointer('pointermove', 1030, 450 + Math.log(2) / 0.005);
    expect(scale.auto).toBe(false);
    expect(scale.from).toBeCloseTo(-50);
    expect(scale.to).toBeCloseTo(150);
    expect(c.main.scale('right').auto).toBe(true);
    c.pointer('pointerup', 1030, 600);
    expect(c.input.scalingAxis).toBe(false);
    expect(c.emitted('click')).toEqual([]);
  });

  it('dragging the time axis zooms, keeping the right edge', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 590);
    c.pointer('pointermove', 500 - Math.log(2) / 0.005, 590);
    expect(c.time.to).toBe(1000 * MIN);
    expect(c.time.from).toBeCloseTo(-1000 * MIN, -3);
  });

  it('dragging a separator resizes the two panes around it from their heights at the start, then reports the layout', () => {
    const c = setup();
    c.pointer('pointerdown', 300, 402);
    c.pointer('pointermove', 300, 372);
    c.pointer('pointermove', 300, 352);
    expect(c.log.resizes).toEqual([
      { heights: [400, 175], dy: -30 },
      { heights: [400, 175], dy: -50 },
    ]);
    expect(c.log.views).toEqual([]);
    expect(c.emitted('layout')).toEqual([]);
    // The release position counts too: here the pointer went on to 340 without a move being seen.
    c.pointer('pointerup', 300, 340);
    expect(c.log.resizes.at(-1)).toEqual({ heights: [400, 175], dy: -62 });
    expect(c.emitted('layout')).toEqual([{ panes: [c.main, c.sub], weights: [c.main.weight, c.sub.weight] }]);
    expect(c.captured.size).toBe(0);
  });

  it('a double click returns the pane to auto-fit; on the time axis it returns to the newest data', () => {
    const c = setup();
    c.main.scale('right').auto = false;
    c.sub.scale('right').auto = false;
    c.fire('dblclick', 300, 200);
    expect(c.main.scale('right').auto).toBe(true);
    expect(c.sub.scale('right').auto).toBe(false);
    c.fire('dblclick', 1030, 450);
    expect(c.sub.scale('right').auto).toBe(true);
    expect(c.log.latest).toBe(0);
    c.fire('dblclick', 300, 590);
    expect(c.log.latest).toBe(1);
  });
});

describe('wheel', () => {
  it('zooms around the time under the pointer, eased', () => {
    const c = setup();
    expect(c.wheel(250, 200, { deltaY: Math.log(2) / 0.0015 })).toBe(true);
    const [zoom] = c.log.zooms;
    expect(zoom!.eased).toBe(true);
    // Twice the span, with minute 250 still a quarter of the way across.
    expect(zoom!.range.from).toBeCloseTo(-250 * MIN, -3);
    expect(zoom!.range.to).toBeCloseTo(1750 * MIN, -3);
  });

  it('applies a trackpad pinch at once, and every zoom at once when motion is reduced', () => {
    const c = setup();
    c.wheel(500, 200, { deltaY: -10, ctrlKey: true });
    expect(c.log.zooms[0]!.eased).toBe(false);
    const reduced = setup({ reducedMotion: true });
    reduced.wheel(500, 200, { deltaY: 100 });
    expect(reduced.log.zooms[0]!.eased).toBe(false);
  });

  it('pans on a sideways scroll', () => {
    const c = setup();
    c.wheel(500, 200, { deltaX: 50, deltaY: 3 });
    expect(c.log.zooms).toEqual([]);
    expect(c.time.from).toBe(50 * MIN);
    expect(c.time.to).toBe(1050 * MIN);
  });

  it('counts a line as 16 px', () => {
    const c = setup();
    c.wheel(500, 200, { deltaX: 2, deltaMode: 1 });
    expect(c.time.from).toBe(32 * MIN);
  });

  it('scales the price over the price axis, and leaves the time alone', () => {
    const c = setup();
    const scale = c.main.scale('right');
    c.wheel(1030, 200, { deltaY: Math.log(2) / 0.002 });
    expect(scale.auto).toBe(false);
    expect(scale.from).toBeCloseTo(-50);
    expect(scale.to).toBeCloseTo(150);
    expect(c.log.zooms).toEqual([]);
    expect(c.log.views).toEqual([]);
  });

  it('leaves Shift+wheel, and the corner under the price axis, to the page', () => {
    const c = setup();
    expect(c.wheel(500, 200, { deltaY: 100, shiftKey: true })).toBe(false);
    expect(c.wheel(1030, 590, { deltaY: 100 })).toBe(false);
    expect(c.log.zooms).toEqual([]);
  });
});

describe('touch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const touch = { pointerType: 'touch' };

  it('pans with one finger and shows no crosshair', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200, touch);
    c.pointer('pointermove', 400, 200, touch);
    expect(c.time.from).toBe(100 * MIN);
    expect(c.input.pointer).toBeNull();
    // Past the long-press time nothing changes: the finger moved away.
    vi.advanceTimersByTime(LONG_PRESS_MS + 50);
    expect(c.input.pointer).toBeNull();
    c.pointer('pointermove', 300, 200, touch);
    expect(c.time.from).toBe(200 * MIN);
  });

  it('a finger held still becomes a crosshair, which stays after it lifts until the next tap', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200, touch);
    // A wobble of a few pixels is still a hold, and is undone.
    c.pointer('pointermove', 495, 202, touch);
    expect(c.time.from).toBe(5 * MIN);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(c.time.from).toBe(0);
    expect(c.input.pointer).toEqual({ x: 495, y: 202 });
    expect(c.log.flicks).toEqual([0]);

    c.pointer('pointermove', 300, 150, touch);
    expect(c.time.from).toBe(0);
    expect(c.input.crosshair()).toMatchObject({ time: 300 * MIN, x: 300, y: 150 });

    c.pointer('pointerup', 300, 150, touch);
    expect(c.input.pointer).toEqual({ x: 300, y: 150 });
    expect(c.emitted('click')).toEqual([]);
    c.fire('pointerleave', 0, 0);
    expect(c.input.pointer).toEqual({ x: 300, y: 150 });

    c.pointer('pointerdown', 700, 300, touch);
    expect(c.input.pointer).toBeNull();
    expect(c.emitted('crosshair').at(-1)).toBeNull();
    // That tap only put the crosshair away: it starts no drag.
    c.pointer('pointermove', 600, 300, touch);
    expect(c.time.from).toBe(0);
  });

  it('a lift before the long-press time is a tap', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200, touch);
    c.pointer('pointerup', 500, 200, touch);
    expect(c.emitted('click')).toHaveLength(1);
    vi.advanceTimersByTime(LONG_PRESS_MS + 50);
    expect(c.input.pointer).toBeNull();
  });

  it('pinches around the time between the fingers', () => {
    const c = setup();
    c.pointer('pointerdown', 400, 200, { ...touch, pointerId: 1 });
    c.pointer('pointerdown', 600, 200, { ...touch, pointerId: 2, isPrimary: false });
    expect(c.emitted('crosshair').at(-1)).toBeNull();
    // Fingers twice as far apart, same midpoint: half the span around minute 500.
    c.pointer('pointermove', 300, 200, { ...touch, pointerId: 1 });
    c.pointer('pointermove', 700, 200, { ...touch, pointerId: 2, isPrimary: false });
    expect(c.time.from).toBeCloseTo(250 * MIN, -3);
    expect(c.time.to).toBeCloseTo(750 * MIN, -3);
    // Both fingers slide right together: the time under them follows.
    c.pointer('pointermove', 400, 200, { ...touch, pointerId: 1 });
    c.pointer('pointermove', 800, 200, { ...touch, pointerId: 2, isPrimary: false });
    expect(c.time.from).toBeCloseTo(200 * MIN, -3);
    expect(c.time.to).toBeCloseTo(700 * MIN, -3);
    // One finger lifts: the other does not start panning from where it is.
    c.pointer('pointerup', 800, 200, { ...touch, pointerId: 2, isPrimary: false });
    const views = c.log.views.length;
    c.pointer('pointermove', 100, 200, { ...touch, pointerId: 1 });
    expect(c.log.views).toHaveLength(views);
    expect(c.emitted('click')).toEqual([]);
    // No long press fires afterwards either.
    vi.advanceTimersByTime(LONG_PRESS_MS + 50);
    expect(c.input.pointer).toBeNull();
  });

  it('gives a finger 12 px to catch a separator', () => {
    const c = setup();
    c.pointer('pointerdown', 300, 411, touch);
    c.pointer('pointermove', 300, 431, touch);
    expect(c.log.resizes).toEqual([{ heights: [400, 175], dy: 20 }]);
    expect(c.log.views).toEqual([]);
  });

  it('destroy cancels a pending long press', () => {
    const c = setup();
    c.pointer('pointerdown', 500, 200, touch);
    c.input.destroy();
    vi.advanceTimersByTime(LONG_PRESS_MS + 50);
    expect(c.input.pointer).toBeNull();
  });
});
