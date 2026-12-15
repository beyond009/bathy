import type { Range } from './scale';

/**
 * Stretches of time the axis leaves out (closed sessions, weekends, holidays), and the mapping
 * between real time and axis time: real time minus all the left-out time before it. A time inside
 * a gap maps to the gap's start, so its two sides meet at one x. With no gaps it is the identity.
 */
export class TimeGaps {
  /** The shared identity mapping. */
  static readonly none = new TimeGaps([]);
  private readonly starts: Float64Array;
  private readonly ends: Float64Array;
  /** Left-out time before gap i (sum of the lengths of gaps 0..i-1). */
  private readonly before: Float64Array;
  /** Axis time of gap i (its start minus `before[i]`). */
  private readonly at: Float64Array;

  /** `gaps` in µs, any order; overlapping or touching ones merge, empty ones are dropped. */
  constructor(gaps: readonly Range[]) {
    const sorted = gaps.filter((g) => g.to > g.from).sort((a, b) => a.from - b.from);
    const merged: Range[] = [];
    for (const g of sorted) {
      const last = merged.at(-1);
      if (last && g.from <= last.to) last.to = Math.max(last.to, g.to);
      else merged.push({ from: g.from, to: g.to });
    }
    const n = merged.length;
    this.starts = new Float64Array(n);
    this.ends = new Float64Array(n);
    this.before = new Float64Array(n);
    this.at = new Float64Array(n);
    let removed = 0;
    merged.forEach((g, i) => {
      this.starts[i] = g.from;
      this.ends[i] = g.to;
      this.before[i] = removed;
      this.at[i] = g.from - removed;
      removed += g.to - g.from;
    });
  }

  get count() {
    return this.starts.length;
  }

  /** Axis time of real time `t` (µs). */
  toAxis(t: number): number {
    const i = last(this.starts, t);
    if (i < 0) return t;
    return t < this.ends[i]! ? this.at[i]! : t - this.before[i]! - (this.ends[i]! - this.starts[i]!);
  }

  /** Real time of axis time `a`; the point where a gap was left out maps to the gap's end. */
  toReal(a: number): number {
    const i = last(this.at, a);
    return i < 0 ? a : a + this.before[i]! + (this.ends[i]! - this.starts[i]!);
  }

  /** Whether `t` falls inside a gap. */
  contains(t: number): boolean {
    const i = last(this.starts, t);
    return i >= 0 && t < this.ends[i]!;
  }

  /**
   * The open stretches within [from, to): where axis time runs with real time. Each carries the
   * left-out time before it (`shift`: axis = real − shift).
   */
  sections(from: number, to: number): { from: number; to: number; shift: number }[] {
    const out: { from: number; to: number; shift: number }[] = [];
    const n = this.count;
    const total = n ? this.before[n - 1]! + (this.ends[n - 1]! - this.starts[n - 1]!) : 0;
    // The first gap that ends after `from`; when `from` is inside it, start at its end.
    let i = last(this.ends, from) + 1;
    let start = from;
    if (i < n && this.starts[i]! <= from) start = this.ends[i++]!;
    while (start < to) {
      const end = i < n ? Math.min(to, this.starts[i]!) : to;
      if (end > start) out.push({ from: start, to: end, shift: i < n ? this.before[i]! : total });
      if (i >= n) break;
      start = this.ends[i++]!;
    }
    return out;
  }
}

/** Index of the last value ≤ target, or -1. */
function last(values: Float64Array, target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Gaps wherever consecutive bars are further apart than one bar (`interval` µs), so the axis runs
 * from bar to bar like an index axis: closed sessions, weekends and holidays drop out. A gap
 * shorter than `minGap` (default: one bar) is kept, so a single missing bar still shows.
 */
export function gapsFromBars(times: ArrayLike<number>, interval: number, minGap = interval): Range[] {
  const gaps: Range[] = [];
  for (let i = 1; i < times.length; i++) {
    const end = times[i - 1]! + interval;
    if (times[i]! - end >= minGap) gaps.push({ from: end, to: times[i]! });
  }
  return gaps;
}
