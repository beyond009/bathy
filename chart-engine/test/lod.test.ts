import { describe, expect, it } from 'vitest';
import { Buckets, lodLevel, MinMaxIndex } from '../src/core/lod';
import { MICROS_PER_SECOND } from '../src/core/scale';
import { CandleLayer } from '../src/layers/candles';
import { HistogramLayer } from '../src/layers/histogram';
import { LineLayer } from '../src/layers/line';

const MIN = 60 * MICROS_PER_SECOND;

describe('level of detail', () => {
  it('merges only bars narrower than two device pixels, in powers of two', () => {
    expect(lodLevel(MIN, 3 / MIN, 1)).toBe(0);
    expect(lodLevel(MIN, 1 / MIN, 2)).toBe(0);
    expect(lodLevel(MIN, 1 / MIN, 1)).toBe(1);
    expect(lodLevel(MIN, 0.3 / MIN, 1)).toBe(3);
    expect(lodLevel(MIN, 0, 1)).toBe(0);
  });

  it('groups bars by absolute time and regroups only from the changed bucket', () => {
    const times = [0, 1, 2, 3, 5, 9, 10].map((m) => m * MIN);
    const b = new Buckets(4 * MIN);
    expect(b.sync(times, 6)).toBe(0);
    expect(Array.from(b.time.subarray(0, b.count))).toEqual([0, 4 * MIN, 8 * MIN]);
    expect(Array.from(b.first.subarray(0, b.count))).toEqual([0, 4, 5]);
    expect(b.sync(times, 6)).toBe(3); // nothing changed
    b.invalidate(6);
    expect(b.sync(times, 7)).toBe(2);
    expect(b.count).toBe(3);
    expect(b.end(2, 7)).toBe(7);
    // Bucket edges do not depend on where the data starts.
    const later = new Buckets(4 * MIN);
    later.sync(times.slice(2), 5);
    expect(Array.from(later.time.subarray(0, later.count))).toEqual([0, 4 * MIN, 8 * MIN]);
  });

  it('answers range min/max like a scan, across blocks and after edits', () => {
    const n = 1000;
    const values = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 0.37) * 100 + (i % 97 === 0 ? NaN : 0));
    const index = new MinMaxIndex();
    const scan = (a: number, b: number) => {
      let lo = -1;
      let hi = -1;
      for (let i = a; i < b; i++) {
        if (!Number.isFinite(values[i])) continue;
        if (lo < 0 || values[i]! < values[lo]!) lo = i;
        if (hi < 0 || values[i]! > values[hi]!) hi = i;
      }
      return { low: lo, high: hi };
    };
    for (const [a, b] of [
      [0, n],
      [5, 70],
      [63, 64],
      [64, 128],
      [100, 900],
      [999, 1000],
      [10, 10],
    ] as const)
      expect(index.query(values, values, n, a, b)).toEqual(scan(a, b));
    values[500] = 1e6;
    index.invalidate(500);
    expect(index.query(values, values, n, 0, n).high).toBe(500);
  });
});

describe('layers in wide views', () => {
  const bars = Array.from({ length: 300 }, (_, i) => ({
    time: i * MIN,
    open: 100 + i,
    high: 110 + i + (i === 150 ? 500 : 0),
    low: 90 + i,
    close: 101 + i,
  }));

  it('candle extremes and price range match the bars', () => {
    const layer = new CandleLayer({ interval: MIN });
    layer.setData(bars);
    expect(layer.priceRange(0, 299 * MIN)).toEqual({ from: 90, to: 760 });
    expect(layer.extremes(0, 100 * MIN)).toEqual({
      high: { time: 99.5 * MIN, value: 209 },
      low: { time: 0.5 * MIN, value: 90 },
    });
    layer.update({ time: 299 * MIN, open: 1, high: 2000, low: 1, close: 2 });
    expect(layer.priceRange(200 * MIN, 400 * MIN)).toEqual({ from: 1, to: 2000 });
  });

  it('histogram range keeps the base and the extremes on both sides', () => {
    const layer = new HistogramLayer({ interval: MIN });
    layer.setData([3, -2, 8, -9, 1].map((value, i) => ({ time: i * MIN, value })));
    expect(layer.priceRange(0, 10 * MIN)).toEqual({ from: -9, to: 8 });
    expect(layer.priceRange(MIN, MIN)).toEqual({ from: -2, to: 3 }); // includes the bar ending inside the view
    layer.update({ time: 4 * MIN, value: 20 });
    expect(layer.priceRange(4 * MIN, 4 * MIN)).toEqual({ from: -9, to: 20 });
  });

  it('line range skips NaN and follows updates', () => {
    const layer = new LineLayer();
    layer.setData([1, NaN, 5, 2].map((value, i) => ({ time: i * MIN, value })));
    expect(layer.priceRange(0, 3 * MIN)).toEqual({ from: 1, to: 5 });
    layer.update({ time: 3 * MIN, value: -4 });
    expect(layer.priceRange(0, 3 * MIN)).toEqual({ from: -4, to: 5 });
  });
});

describe('Buckets growth', () => {
  it('keeps every bucket when the arrays grow during the first sync (more than 64 buckets)', () => {
    const times = Array.from({ length: 2465 }, (_, i) => i * 10);
    const buckets = new Buckets(320);
    buckets.sync(times, times.length);
    expect(buckets.count).toBe(Math.ceil(2465 / 32));
    for (let j = 0; j < buckets.count; j++) {
      expect(buckets.first[j]).toBe(j * 32);
      expect(buckets.time[j]).toBe(j * 320);
    }
  });
  it('keeps buckets regrouped in a later sync when the arrays grow again', () => {
    const times = Array.from({ length: 100 }, (_, i) => i * 10);
    const buckets = new Buckets(10);
    buckets.sync(times, times.length);
    const more = Array.from({ length: 1000 }, (_, i) => i * 10);
    buckets.invalidate(0);
    buckets.sync(more, more.length);
    expect(buckets.count).toBe(1000);
    expect([...buckets.first.subarray(0, 1000)].every((f, j) => f === j)).toBe(true);
  });
});
