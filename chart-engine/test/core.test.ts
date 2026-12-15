import { TimeGaps, gapsFromBars } from '../src/core/gaps';
import { ticksAcrossGaps } from '../src/core/ticks';
import { parseColor } from '../src/core/color';
import { followTime, lowerBound, MICROS_PER_SECOND, PriceScale, TimeScale } from '../src/core/scale';
import { decimalsFor, formatTimeLabel, niceStep, priceTicks, scaleTicks, timeTicks, TimeZone } from '../src/core/ticks';
import { gridTiles } from '../src/gl/heatmap';
import { HeatmapLayer } from '../src/layers/heatmap';
import { CandleLayer } from '../src/layers/candles';
import { LineLayer } from '../src/layers/line';

const MIN = 60 * MICROS_PER_SECOND;

describe('parseColor', () => {
  it('reads hex and rgb() forms', () => {
    expect(parseColor('#2ebd85')).toEqual([46, 189, 133, 255]);
    expect(parseColor('#f00a')).toEqual([255, 0, 0, 170]);
    expect(parseColor('rgba(148,163,184,0.5)')).toEqual([148, 163, 184, 128]);
    expect(parseColor('rgb(1 2 3 / 50%)')).toEqual([1, 2, 3, 128]);
  });
  it('makes mistakes visible instead of transparent', () => expect(parseColor('nope')).toEqual([255, 0, 255, 255]));
  it('reads transparent', () => expect(parseColor('transparent')).toEqual([0, 0, 0, 0]));
});

describe('scales', () => {
  it('time affine maps origin-relative seconds to the same pixels as toX', () => {
    const s = new TimeScale();
    s.width = 800;
    s.set({ from: 1_795_000_000_000_000, to: 1_795_000_000_000_000 + 400 * MIN });
    const origin = 1_794_990_000_000_000;
    const t = s.from + 123 * MIN;
    const a = s.affine(origin, 2);
    expect(((t - origin) / MICROS_PER_SECOND) * a.scale + a.offset).toBeCloseTo(s.toX(t) * 2, 6);
  });
  it('price affine matches toY and respects margins', () => {
    const p = new PriceScale();
    p.height = 500;
    p.fit({ from: 100, to: 200 });
    expect(p.toY(200)).toBeCloseTo(40);
    expect(p.toY(100)).toBeCloseTo(460);
    const a = p.affine(150, 1);
    expect((180 - 150) * a.scale + a.offset).toBeCloseTo(p.toY(180), 9);
    expect(p.fromY(p.toY(123.4))).toBeCloseTo(123.4, 9);
  });
  it('keeps a flat range drawable', () => {
    const p = new PriceScale();
    p.fit({ from: 5, to: 5 });
    expect(p.to).toBeGreaterThan(p.from);
  });
  it('binary searches ascending arrays', () => {
    expect(lowerBound([1, 3, 5, 7], 4)).toBe(2);
    expect(lowerBound([1, 3, 5, 7], 0)).toBe(0);
    expect(lowerBound([1, 3], 9)).toBe(2);
  });
});

describe('ticks', () => {
  it('picks 1/2/2.5/5 steps and enough decimals', () => {
    expect(niceStep(0.3)).toBe(0.5);
    expect(niceStep(23)).toBe(25);
    expect(niceStep(7000)).toBe(10000);
    expect(decimalsFor(0.25)).toBe(2);
    expect(decimalsFor(25)).toBe(0);
    expect(decimalsFor(0.001)).toBe(3);
    expect(decimalsFor(2.5)).toBe(1);
  });
  it('places price ticks inside the range', () => {
    const t = priceTicks({ from: 62_913, to: 64_102 }, 600);
    expect(t.values.every((v) => v >= 62_913 && v <= 64_102)).toBe(true);
    expect(t.values.length).toBeGreaterThan(5);
  });
  it('aligns time ticks to wall-clock boundaries and marks midnight', () => {
    const day = Date.UTC(2026, 10, 23) * 1000;
    const { step, ticks } = timeTicks({ from: day - 3 * 60 * MIN, to: day + 3 * 60 * MIN }, 1000, UTC);
    expect(ticks.every((t) => t.time % step === 0)).toBe(true);
    expect(ticks.find((t) => t.time === day)?.major).toBe(true);
  });
  it('puts month ticks on the first of each calendar month, January as the year', () => {
    const from = Date.UTC(2025, 9, 15) * 1000;
    const to = Date.UTC(2026, 5, 15) * 1000;
    const { ticks } = timeTicks({ from, to }, 900, UTC);
    expect(ticks.map((t) => formatTimeLabel(t.time, t.kind, UTC, 'en-US'))).toEqual([
      'Nov',
      'Dec',
      '2026',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
    ]);
    expect(ticks.every((t) => new Date(t.time / 1000).getUTCDate() === 1)).toBe(true);
  });
  it('keeps hour ticks on round local times across a daylight-saving change', () => {
    const ny = new TimeZone('America/New_York');
    // 2026-03-08 02:00 EST → 03:00 EDT.
    const from = Date.UTC(2026, 2, 8, 0) * 1000;
    const to = Date.UTC(2026, 2, 8, 14) * 1000;
    const { ticks } = timeTicks({ from, to }, 1200, ny);
    for (const t of ticks) expect(ny.wall(t.time).minute).toBe(0);
    expect(ny.offset(from)).toBe(-5 * 60 * MIN);
    expect(ny.offset(to)).toBe(-4 * 60 * MIN);
    const midnight = ticks.find((t) => t.major);
    expect(midnight && formatTimeLabel(midnight.time, 'crosshair', ny)).toBe('2026-03-08 00:00');
  });
  it('maps wall-clock times to instants in a zone', () => {
    const tokyo = new TimeZone('Asia/Tokyo');
    expect(tokyo.instant(2026, 1, 1)).toBe(Date.UTC(2025, 11, 31, 15) * 1000);
    expect(formatTimeLabel(tokyo.instant(2026, 1, 1, 9, 30), 'time', tokyo)).toBe('09:30');
    expect(formatTimeLabel(Date.UTC(2026, 0, 1) * 1000, 'day', UTC)).toBe('1/1');
  });
});

const UTC = new TimeZone('UTC');

describe('CandleLayer data', () => {
  const bars = [0, 1, 2, 3].map((i) => ({ time: i * MIN, open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i }));
  it('auto-scales to the bars intersecting the view', () => {
    const layer = new CandleLayer({ interval: MIN });
    layer.setData(bars);
    expect(layer.priceRange(MIN, 2 * MIN)).toEqual({ from: 9, to: 14 });
    expect(layer.priceRange(10 * MIN, 11 * MIN)).toBeNull();
  });
  it('replaces the live bar, appends newer bars and corrects history', () => {
    const layer = new CandleLayer({ interval: MIN });
    layer.setData(bars);
    expect(layer.update({ ...bars[3]!, close: 20, high: 21 })).toBe(true);
    expect(layer.valueAt(3 * MIN + 5)?.close).toBe(20);
    expect(layer.update({ time: 4 * MIN, open: 1, high: 2, low: 0, close: 1 })).toBe(true);
    expect(layer.size).toBe(5);
    expect(layer.latestTime()).toBe(4 * MIN);
    expect(layer.update({ ...bars[1]!, low: 1 })).toBe(true);
    expect(layer.priceRange(MIN, MIN)?.from).toBe(1);
    expect(layer.update({ time: 1.5 * MIN, open: 1, high: 1, low: 1, close: 1 })).toBe(false);
  });
  it('reports the bar under a time and nothing in holes', () => {
    const layer = new CandleLayer({ interval: MIN });
    layer.setData([bars[0]!, bars[3]!]);
    expect(layer.valueAt(30 * MICROS_PER_SECOND)?.time).toBe(0);
    expect(layer.valueAt(2 * MIN)).toBeNull();
  });
});

describe('LineLayer data', () => {
  it('ignores NaN when scaling and exposes the last finite value only when asked', () => {
    const line = new LineLayer({ axisLabel: true, color: '#ff0000' });
    line.setData([
      { time: 0, value: 5 },
      { time: MIN, value: NaN },
      { time: 2 * MIN, value: 7 },
      { time: 3 * MIN, value: NaN },
    ]);
    expect(line.priceRange(0, 3 * MIN)).toEqual({ from: 5, to: 7 });
    expect(line.lastValue()?.value).toBe(7);
    expect(new LineLayer().lastValue()).toBeNull();
  });
});

describe('followTime', () => {
  it('holds a following view at the start of the forming bar', () => {
    const bar = 5 * MIN;
    expect(followTime(10 * bar, bar)).toBe(10 * bar);
    expect(followTime(10 * bar + 2.5 * MIN, bar)).toBe(10 * bar); // an event inside the bar
    expect(followTime(11 * bar, bar)).toBe(11 * bar); // the next bar
    expect(followTime(10 * bar + 7, null)).toBe(10 * bar + 7); // no bar width known
  });
});

describe('layer opacity', () => {
  it('fades toward the target over about 200 ms, or jumps when asked', () => {
    const layer = new LineLayer({ opacity: 0 });
    expect(layer.opacity).toBe(0);
    layer.setOpacity(1);
    expect(layer.stepOpacity(100, false)).toBe(true);
    expect(layer.opacity).toBeCloseTo(0.5);
    expect(layer.stepOpacity(100, false)).toBe(false);
    expect(layer.opacity).toBe(1);
    layer.setOpacity(0.4);
    expect(layer.stepOpacity(16, true)).toBe(false);
    expect(layer.opacity).toBe(0.4);
    layer.setOpacity(0, { animate: false });
    expect(layer.opacity).toBe(0);
    expect(layer.stepOpacity(16, false)).toBe(false);
  });
});

describe('PriceScale modes', () => {
  const scale = (mode: 'linear' | 'log' | 'percent', from: number, to: number) => {
    const s = new PriceScale();
    s.height = 400;
    s.margins = { top: 0, bottom: 0 };
    s.mode = mode;
    s.from = from;
    s.to = to;
    return s;
  };
  it('places equal ratios at equal distances on a log scale', () => {
    const s = scale('log', 100, 10_000);
    expect(s.isLog).toBe(true);
    expect(s.toY(100)).toBeCloseTo(400);
    expect(s.toY(1000)).toBeCloseTo(200);
    expect(s.toY(10_000)).toBeCloseTo(0);
    expect(s.fromY(200)).toBeCloseTo(1000);
    // The GPU affine agrees with toY: ln((v + origin) * inv) * scale + offset, at dpr 1.
    const a = s.affine(1000, 1);
    expect(a.log).toBeDefined();
    const y = Math.log((500 + a.log!.origin) * a.log!.inv) * a.scale + a.offset;
    expect(y).toBeCloseTo(s.toY(1500));
  });
  it('falls back to linear when a log range is not positive', () => {
    expect(scale('log', -5, 10).isLog).toBe(false);
    expect(scale('log', -5, 10).toY(2.5)).toBeCloseTo(200);
  });
  it('zooms and pans a log scale by ratios', () => {
    const s = scale('log', 100, 10_000);
    s.zoom(0.5);
    expect(s.from).toBeCloseTo(316.23, 1);
    expect(s.to).toBeCloseTo(3162.3, 0);
    const before = s.to / s.from;
    s.pan(50);
    expect(s.to / s.from).toBeCloseTo(before);
  });
  it('gives log ticks whose step grows with the price', () => {
    const t = scaleTicks(scale('log', 10, 100_000));
    expect(t.values.length).toBeGreaterThan(5);
    expect(t.values.every((v, i) => i === 0 || v > t.values[i - 1]!)).toBe(true);
    expect(t.values.some((v) => v < 100)).toBe(true);
    expect(t.values.some((v) => v > 10_000)).toBe(true);
  });
  it('gives round percentages of the base on a percent scale', () => {
    const s = scale('percent', 95, 110);
    s.base = 100;
    const t = scaleTicks(s);
    const percents = t.values.map((v) => +((v / 100 - 1) * 100).toFixed(6));
    expect(percents).toContain(0);
    expect(percents.every((p) => Number.isInteger(p * 2))).toBe(true);
  });
});

describe('heat map tiles', () => {
  it('keeps a grid that fits in one tile', () => {
    expect(gridTiles(2000, 400, 16384)).toEqual([{ column: 0, columns: 2000, row: 0, rows: 400 }]);
  });
  it('splits evenly on both sides and covers every cell once', () => {
    const tiles = gridTiles(10_001, 5000, 4096);
    expect(tiles.map((t) => [t.columns, t.rows])).toEqual([
      [3334, 2500],
      [3334, 2500],
      [3334, 2500],
      [3334, 2500],
      [3333, 2500],
      [3333, 2500],
    ]);
    expect(new Set(tiles.map((t) => t.column)).size).toBe(3);
    expect(new Set(tiles.map((t) => t.row)).size).toBe(2);
    expect(Math.max(...tiles.map((t) => Math.max(t.columns, t.rows)))).toBeLessThanOrEqual(4096);
    let cells = 0;
    for (const t of tiles) cells += t.columns * t.rows;
    expect(cells).toBe(10_001 * 5000);
    const columnsCovered = [...new Set(tiles.map((t) => `${t.column}:${t.columns}`))]
      .map((k) => k.split(':').map(Number) as [number, number])
      .sort((a, b) => a[0] - b[0]);
    let next = 0;
    for (const [at, n] of columnsCovered) {
      expect(at).toBe(next);
      next = at + n;
    }
    expect(next).toBe(10_001);
  });
});

describe('heat map ring of columns', () => {
  const MIN = 60_000_000;
  const grid = () => ({
    time: 0,
    columnWidth: MIN,
    price: 100,
    rowHeight: 1,
    columns: 3,
    rows: 2,
    values: new Float32Array([1, 1, 2, 2, 3, 3]),
  });
  it('appends a newest column, drops the oldest and moves the grid in time', () => {
    const layer = new HeatmapLayer();
    layer.setGrid(grid());
    layer.appendColumn(new Float32Array([4, 4]));
    expect(layer.latestTime()).toBe(3 * MIN);
    expect([0, 1, 2, 3].map((i) => layer.valueAt(i * MIN, 100.5))).toEqual([null, 2, 3, 4]);
    layer.appendColumn(new Float32Array([5, 5]));
    layer.appendColumn(new Float32Array([6, 6]));
    layer.appendColumn(new Float32Array([7, 7]));
    expect([3, 4, 5, 6].map((i) => layer.valueAt(i * MIN, 100.5))).toEqual([null, 5, 6, 7]);
    // setColumn counts from the oldest column still kept.
    layer.setColumn(2, new Float32Array([9, 9]));
    expect(layer.valueAt(6 * MIN, 101.5)).toBe(9);
  });
  it('restarts the ring with a new grid and leaves the caller’s grid description alone', () => {
    const layer = new HeatmapLayer();
    const g = grid();
    layer.setGrid(g);
    layer.appendColumn(new Float32Array([4, 4]));
    expect(g.time).toBe(0);
    layer.setGrid(grid());
    expect(layer.valueAt(0, 100.5)).toBe(1);
  });
});

describe('candle styles', () => {
  const M = 60_000_000;
  const bars = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ time: i * M, open: 100 + i, high: 103 + i, low: 98 + i, close: 101 + i }));
  it('Heikin Ashi bars are drawn and scaled, while lookups keep the real prices', () => {
    const layer = new CandleLayer({ interval: M, style: 'heikinAshi' });
    layer.setData(bars(2));
    // Bar 0: close (100+103+98+101)/4 = 100.5, open (100+101)/2 = 100.5.
    // Bar 1: close (101+104+99+102)/4 = 101.5, open (100.5+100.5)/2 = 100.5, low min(99, …) = 99.
    expect(layer.priceRange(0, 2 * M)).toEqual({ from: 98, to: 104 });
    expect(layer.valueAt(M)).toMatchObject({ open: 101, close: 102 });
    expect(layer.lastValue()?.value).toBe(102);
  });
  it('keeps Heikin Ashi bars right for live bars beyond the first allocation', () => {
    const layer = new CandleLayer({ interval: M, style: 'heikinAshi' });
    const all = bars(200);
    layer.setData(all.slice(0, 1));
    for (const bar of all.slice(1)) layer.update(bar);
    const whole = new CandleLayer({ interval: M, style: 'heikinAshi' });
    whole.setData(all);
    expect(layer.extremes(150 * M, 200 * M)).toEqual(whole.extremes(150 * M, 200 * M));
    expect(layer.priceRange(190 * M, 200 * M)).toEqual(whole.priceRange(190 * M, 200 * M));
  });
  it('the line styles scale to the closes, and switching style back restores the bars', () => {
    const layer = new CandleLayer({ interval: M, style: 'line' });
    layer.setData(bars(3));
    expect(layer.priceRange(0, 3 * M)).toEqual({ from: 101, to: 103 });
    expect(layer.extremes(0, 3 * M)?.high.value).toBe(103);
    layer.setOptions({ style: 'candles' });
    expect(layer.priceRange(0, 3 * M)).toEqual({ from: 98, to: 105 });
    layer.setOptions({ style: 'baseline', baseline: 101.5 });
    expect(layer.baselineValue()).toBe(101.5);
  });
});

describe('compared series', () => {
  it('a scaled view places v where v · factor sits, in linear and log mode', () => {
    for (const mode of ['linear', 'log'] as const) {
      const scale = new PriceScale();
      scale.mode = mode;
      scale.height = 400;
      scale.fit({ from: 60_000, to: 70_000 });
      const view = scale.scaled(20);
      expect(view.toY(3_300)).toBeCloseTo(scale.toY(66_000), 6);
      expect(view.fromY(scale.toY(64_000))).toBeCloseTo(3_200, 6);
      const a = view.affine(3_000, 2);
      const b = scale.affine(60_000, 2);
      // A GPU value stored relative to its origin lands on the same device pixel.
      const px = (affine: typeof a, v: number) =>
        affine.log
          ? Math.log((v + affine.log.origin) * affine.log.inv) * affine.scale + affine.offset
          : v * affine.scale + affine.offset;
      expect(px(a, 300)).toBeCloseTo(px(b, 6_000), 4);
      expect(scale.scaled(1)).toBe(scale);
      // Writing the view never moves the real scale.
      expect(scale.from).toBe(60_000);
    }
  });
});

describe('time gaps', () => {
  const H = 3_600_000_000;
  // Open 9–17 on two days; closed 17–9 overnight.
  const gaps = new TimeGaps([
    { from: 17 * H, to: 33 * H },
    { from: 41 * H, to: 57 * H },
  ]);
  it('maps real time to axis time and back', () => {
    expect(gaps.toAxis(10 * H)).toBe(10 * H);
    expect(gaps.toAxis(20 * H)).toBe(17 * H); // inside a gap: its start
    expect(gaps.toAxis(34 * H)).toBe(18 * H);
    expect(gaps.toAxis(60 * H)).toBe(28 * H);
    expect(gaps.toReal(17 * H)).toBe(33 * H); // the meeting point is the next open
    expect(gaps.toReal(18 * H)).toBe(34 * H);
    expect(gaps.toReal(28 * H)).toBe(60 * H);
    expect(gaps.contains(20 * H)).toBe(true);
    expect(gaps.contains(33 * H)).toBe(false);
  });
  it('lists the open sections of a range with their shifts', () => {
    expect(gaps.sections(10 * H, 60 * H)).toEqual([
      { from: 10 * H, to: 17 * H, shift: 0 },
      { from: 33 * H, to: 41 * H, shift: 16 * H },
      { from: 57 * H, to: 60 * H, shift: 32 * H },
    ]);
    expect(gaps.sections(20 * H, 35 * H)).toEqual([{ from: 33 * H, to: 35 * H, shift: 16 * H }]);
  });
  it('merges overlapping gaps and finds gaps between bars', () => {
    expect(
      new TimeGaps([
        { from: 0, to: 5 },
        { from: 3, to: 8 },
        { from: 9, to: 9 },
      ]).sections(0, 12),
    ).toEqual([{ from: 8, to: 12, shift: 8 }]);
    expect(gapsFromBars([0, 10, 20, 50, 60], 10)).toEqual([{ from: 30, to: 50 }]);
  });
  it('a time scale lays bars on either side of a gap next to each other, and pans on the axis', () => {
    const time = new TimeScale();
    time.gaps = gaps;
    time.width = 1000;
    time.set({ from: 9 * H, to: 41 * H }); // 16 h on the axis
    expect(time.axisSpan).toBe(16 * H);
    expect(time.toX(17 * H)).toBeCloseTo(500);
    expect(time.toX(33 * H)).toBeCloseTo(500);
    expect(time.fromX(750)).toBeCloseTo(37 * H);
    const moved = time.moved(2 * H);
    expect(moved).toEqual({ from: 11 * H, to: 59 * H }); // two hours past the second gap
    // The right edge sat on a gap point: it reads back as the gap end, the same place on the axis.
    expect(time.moved(0, 0.5, 1)).toEqual({ from: 33 * H, to: 57 * H });
    // GPU affine agrees with toX for values stored as axis seconds.
    const a = time.affine(10 * H, 1);
    expect(time.seconds(35 * H, 10 * H) * a.scale + a.offset).toBeCloseTo(time.toX(35 * H), 6);
  });
  it('ticks inside a gap: day ticks move to the open, time-of-day ticks go', () => {
    const ticks = ticksAcrossGaps(
      [
        { time: 12 * H, major: false, kind: 'time' },
        { time: 20 * H, major: false, kind: 'time' },
        { time: 24 * H, major: true, kind: 'day' },
        { time: 36 * H, major: false, kind: 'time' },
      ],
      gaps,
      (t) => (gaps.toAxis(t) / H) * 10,
      20,
    );
    expect(ticks.map((t) => [t.time / H, t.kind])).toEqual([
      [12, 'time'],
      [33, 'day'],
      [36, 'time'],
    ]);
  });
});
