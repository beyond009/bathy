/**
 * Level of detail for wide views. When a bar is narrower than LOD_MIN_PX
 * device pixels, layers draw time-aligned buckets of 2^level bars instead
 * (high/low envelope for candles, the largest bar for histograms, first/min/
 * max/last for lines), so a million bars cost about one instance per pixel
 * column. Buckets are aligned to absolute time, not to the first bar, so they
 * do not shimmer while panning or when history is prepended.
 */
export const LOD_MIN_PX = 2;

/** 0 = draw every bar; otherwise buckets are `step · 2^level` µs wide. */
export function lodLevel(step: number, density: number, dpr: number): number {
  const px = step * density * dpr;
  if (!(px > 0) || px >= LOD_MIN_PX) return 0;
  return Math.min(30, Math.ceil(Math.log2(LOD_MIN_PX / px)));
}

/**
 * Consecutive bars grouped by `floor(time / width)`. Regrouping restarts at the
 * bucket holding the first changed bar, so a live update of the newest bar only
 * touches the last bucket.
 */
export class Buckets {
  /** Bucket start time (µs). */
  time = new Float64Array(0);
  /** Index of the bucket's first bar. */
  first = new Int32Array(0);
  count = 0;
  private stale = 0;

  constructor(readonly width: number) {}

  /** Bar `index` (or a newer one) changed or was appended. */
  invalidate(index: number) {
    this.stale = Math.min(this.stale, index);
  }

  /** Regroup from the first changed bar. Returns the first bucket that changed (`count` when none did). */
  sync(times: ArrayLike<number>, length: number): number {
    if (this.stale === Infinity) return this.count;
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.first[mid]! <= this.stale) lo = mid + 1;
      else hi = mid;
    }
    let j = Math.max(0, lo - 1);
    let i = j < this.count ? this.first[j]! : 0;
    if (j >= this.count) j = 0;
    let c = j;
    while (i < length) {
      const key = Math.floor(times[i]! / this.width);
      // Keep the c buckets regrouped so far (this.count is still the previous total).
      if (c >= this.time.length) this.grow(Math.max(64, c * 2, Math.ceil((length / Math.max(1, i)) * c) + 1), c);
      this.time[c] = key * this.width;
      this.first[c] = i;
      c++;
      while (i < length && Math.floor(times[i]! / this.width) === key) i++;
    }
    this.count = c;
    this.stale = Infinity;
    return j;
  }

  /** One past the last bar of bucket `j`. */
  end(j: number, length: number) {
    return j + 1 < this.count ? this.first[j + 1]! : length;
  }

  private grow(size: number, used: number) {
    const time = new Float64Array(size);
    time.set(this.time.subarray(0, used));
    this.time = time;
    const first = new Int32Array(size);
    first.set(this.first.subarray(0, used));
    this.first = first;
  }
}

const BLOCK = 64;

/**
 * Min/max over index ranges in O(range / 64 + 128): per-block extremes, kept
 * in sync from the first changed index. Auto-scaling asks for the visible
 * range every frame, which would otherwise be a scan over every visible bar.
 */
export class MinMaxIndex {
  private lowAt = new Int32Array(0);
  private highAt = new Int32Array(0);
  private blocks = 0;
  private stale = 0;

  invalidate(index: number) {
    this.stale = Math.min(this.stale, index);
  }

  /**
   * Indices of the lowest `low` and highest `high` in [start, end); non-finite
   * values are skipped. -1 when the range has none.
   */
  query(
    low: ArrayLike<number>,
    high: ArrayLike<number>,
    length: number,
    start: number,
    end: number,
  ): { low: number; high: number } {
    this.sync(low, high, length);
    start = Math.max(0, start);
    end = Math.min(length, end);
    let lo = -1;
    let hi = -1;
    const take = (l: number, h: number) => {
      if (l >= 0 && (lo < 0 || low[l]! < low[lo]!)) lo = l;
      if (h >= 0 && (hi < 0 || high[h]! > high[hi]!)) hi = h;
    };
    const scan = (from: number, to: number) => {
      for (let i = from; i < to; i++) {
        if (Number.isFinite(low[i]) && (lo < 0 || low[i]! < low[lo]!)) lo = i;
        if (Number.isFinite(high[i]) && (hi < 0 || high[i]! > high[hi]!)) hi = i;
      }
    };
    const firstBlock = Math.ceil(start / BLOCK);
    const lastBlock = Math.floor(end / BLOCK);
    if (firstBlock >= lastBlock) {
      scan(start, end);
      return { low: lo, high: hi };
    }
    scan(start, firstBlock * BLOCK);
    for (let b = firstBlock; b < lastBlock; b++) take(this.lowAt[b]!, this.highAt[b]!);
    scan(lastBlock * BLOCK, end);
    return { low: lo, high: hi };
  }

  private sync(low: ArrayLike<number>, high: ArrayLike<number>, length: number) {
    const blocks = Math.ceil(length / BLOCK);
    if (this.stale === Infinity && blocks === this.blocks) return;
    if (blocks > this.lowAt.length) {
      const size = Math.max(blocks, this.lowAt.length * 2, 16);
      const l = new Int32Array(size);
      l.set(this.lowAt);
      this.lowAt = l;
      const h = new Int32Array(size);
      h.set(this.highAt);
      this.highAt = h;
    }
    const from = Math.min(Math.floor(Math.min(this.stale, length) / BLOCK), this.blocks);
    for (let b = from; b < blocks; b++) {
      let lo = -1;
      let hi = -1;
      for (let i = b * BLOCK, e = Math.min(length, i + BLOCK); i < e; i++) {
        if (Number.isFinite(low[i]) && (lo < 0 || low[i]! < low[lo]!)) lo = i;
        if (Number.isFinite(high[i]) && (hi < 0 || high[i]! > high[hi]!)) hi = i;
      }
      this.lowAt[b] = lo;
      this.highAt[b] = hi;
    }
    this.blocks = blocks;
    this.stale = Infinity;
  }
}
