import type { TimeGaps } from './gaps';
import type { PriceScale, Range } from './scale';

/** 1, 2, 2.5 or 5 × 10^n, the smallest not below `raw`. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const base = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * base >= raw * (1 - 1e-9)) return m * base;
  return 10 * base;
}

/** Decimals needed to print every multiple of `step` exactly (0.25 → 2, 25 → 0). */
export function decimalsFor(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) return 0;
  const exponent = Math.floor(Math.log10(step) + 1e-9);
  const mantissa = step / 10 ** exponent;
  const extra = Math.abs(mantissa - 2.5) < 1e-6 ? 1 : 0;
  return Math.max(0, Math.min(12, -exponent + extra));
}

export type PriceTicks = { step: number; decimals: number; values: number[] };

export function priceTicks(range: Range, heightPx: number, minSpacingPx = 36): PriceTicks {
  const span = range.to - range.from;
  if (!(span > 0) || !(heightPx > 0)) return { step: 1, decimals: 0, values: [] };
  const step = niceStep((span * minSpacingPx) / heightPx);
  const values: number[] = [];
  for (let v = Math.ceil(range.from / step) * step; v <= range.to && values.length < 200; v += step)
    values.push(+v.toPrecision(12));
  return { step, decimals: decimalsFor(step), values };
}

/**
 * Axis ticks of a price scale, about `minSpacingPx` apart. A linear scale gets even round
 * steps; a log scale gets round values whose step grows with the price (10, 20, 50, 100,
 * 200…); a percent scale gets round percentages of its base (`decimals` is then for the
 * percentage). Values are always prices.
 */
export function scaleTicks(scale: PriceScale, minSpacingPx = 36): PriceTicks {
  const { height } = scale;
  if (scale.mode === 'percent' && scale.base) {
    const base = scale.base;
    const pct = (v: number) => (v / base - 1) * 100;
    const t = priceTicks({ from: pct(scale.from), to: pct(scale.to) }, height, minSpacingPx);
    return { step: t.step, decimals: t.decimals, values: t.values.map((p) => base * (1 + p / 100)) };
  }
  if (!scale.isLog) return priceTicks(scale, height, minSpacingPx);
  // Walk up the axis in pixel steps and round each price to a step that suits its size.
  const values: number[] = [];
  let decimals = 0;
  let smallest = Infinity;
  for (let y = height; y >= 0 && values.length < 200; y -= minSpacingPx) {
    const price = scale.fromY(y);
    const next = scale.fromY(y - minSpacingPx);
    const step = niceStep(Math.max(next - price, Number.MIN_VALUE));
    const value = +(Math.round(price / step) * step).toPrecision(12);
    if (value < scale.from || value > scale.to || value === values.at(-1)) continue;
    values.push(value);
    if (step < smallest) {
      smallest = step;
      decimals = decimalsFor(step);
    }
  }
  return { step: smallest === Infinity ? 1 : smallest, decimals, values };
}

const SECOND = 1_000_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Wall-clock fields of an instant in a time zone. `month` is 1–12. */
export type WallTime = { year: number; month: number; day: number; hour: number; minute: number; second: number };

/**
 * A time zone for axis labels and tick placement: an IANA name such as `UTC` or
 * `America/New_York`, or the browser's own zone when the name is undefined.
 */
export class TimeZone {
  private readonly format: Intl.DateTimeFormat | null;

  constructor(readonly name?: string) {
    this.format = name
      ? new Intl.DateTimeFormat('en-US', {
          timeZone: name,
          hourCycle: 'h23',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
          second: 'numeric',
        })
      : null;
  }

  /** Wall-clock fields of `micros` (µs since the Unix epoch) in this zone. */
  wall(micros: number): WallTime {
    const ms = Math.floor(micros / 1000);
    if (!this.format) {
      const d = new Date(ms);
      return {
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        day: d.getDate(),
        hour: d.getHours(),
        minute: d.getMinutes(),
        second: d.getSeconds(),
      };
    }
    const out: WallTime = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
    for (const part of this.format.formatToParts(ms))
      if (part.type in out) out[part.type as keyof WallTime] = Number(part.value);
    return out;
  }

  /** Offset from UTC at `micros`, µs (east positive). */
  offset(micros: number): number {
    if (!this.format) return -new Date(Math.floor(micros / 1000)).getTimezoneOffset() * MINUTE;
    const w = this.wall(micros);
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) * 1000;
    return asUtc - Math.floor(micros / SECOND) * SECOND;
  }

  /** The instant (µs) of a wall-clock time in this zone. Months and days may overflow (month 13 = next January). */
  instant(year: number, month: number, day = 1, hour = 0, minute = 0): number {
    const wall = Date.UTC(year, month - 1, day, hour, minute) * 1000;
    let t = wall - this.offset(wall);
    t = wall - this.offset(t);
    return t;
  }
}

/** The browser's own time zone. */
export const LOCAL_ZONE = new TimeZone();

/** What a time label shows; passed to a custom `formatTime`. */
export type TimeLabelKind = 'year' | 'month' | 'day' | 'time' | 'seconds' | 'crosshair';

export type TimeTick = { time: number; major: boolean; kind: Exclude<TimeLabelKind, 'crosshair'> };

/** Candidate steps: fixed durations up to two weeks, then calendar months and years. */
type Step = { size: number; months?: number };
const MONTH = 30.44 * DAY;
export const TIME_STEPS: readonly Step[] = [
  ...[1, 5, 15, 30].map((s) => ({ size: s * SECOND })),
  ...[1, 5, 15, 30].map((m) => ({ size: m * MINUTE })),
  ...[1, 2, 4, 6, 12].map((h) => ({ size: h * HOUR })),
  ...[1, 2, 7, 14].map((d) => ({ size: d * DAY })),
  ...[1, 3, 6, 12, 24, 60, 120].map((n) => ({ size: n * MONTH, months: n })),
];

/** Label kind of a tick at local midnight: the first of January shows the year, the first of a month its name. */
const midnightKind = (w: WallTime): TimeTick['kind'] => (w.day === 1 ? (w.month === 1 ? 'year' : 'month') : 'day');

/**
 * Ticks on wall-clock boundaries of `zone`, at least `minSpacingPx` apart. Below a day
 * they fall on round times (midnight is major); above, on days, months and years of the
 * calendar. `step` is the chosen spacing in µs (approximate for months).
 */
export function timeTicks(
  range: Range,
  widthPx: number,
  zone: TimeZone = LOCAL_ZONE,
  minSpacingPx = 84,
  /** Visible duration used to pick the step; on an axis with gaps, the span without them. */
  span = range.to - range.from,
): { step: number; ticks: TimeTick[] } {
  if (!(span > 0) || !(widthPx > 0)) return { step: DAY, ticks: [] };
  const chosen = TIME_STEPS.find((s) => (s.size * widthPx) / span >= minSpacingPx) ?? TIME_STEPS.at(-1)!;
  const ticks: TimeTick[] = [];
  if (chosen.months) {
    const n = chosen.months;
    const start = zone.wall(range.from);
    // Month index counted from year 0, rounded down to a multiple of the step.
    let index = Math.floor((start.year * 12 + start.month - 1) / n) * n;
    for (; ticks.length < 400; index += n) {
      const t = zone.instant(Math.floor(index / 12), (index % 12) + 1);
      if (t > range.to) break;
      if (t < range.from) continue;
      const january = index % 12 === 0;
      ticks.push({ time: t, major: january, kind: january ? 'year' : 'month' });
    }
    return { step: chosen.size, ticks };
  }
  const step = chosen.size;
  // Walk wall-clock times and map each back to an instant with the offset in force there,
  // so ticks stay on round local times across daylight-saving changes.
  let offset = zone.offset(range.from);
  for (let wall = Math.ceil((range.from + offset) / step) * step; ticks.length < 400; wall += step) {
    let t = wall - offset;
    const actual = zone.offset(t);
    if (actual !== offset) {
      offset = actual;
      t = wall - offset;
    }
    if (t > range.to) break;
    if (t < range.from) continue;
    if (wall % DAY !== 0) {
      ticks.push({ time: t, major: false, kind: step < MINUTE ? 'seconds' : 'time' });
      continue;
    }
    const kind = midnightKind(zone.wall(t));
    ticks.push({ time: t, major: step < DAY || kind !== 'day', kind });
  }
  return { step, ticks };
}

const pad = (n: number) => String(n).padStart(2, '0');
const monthNames = new Map<string, Intl.DateTimeFormat>();

/**
 * Default text of a time label: the year, the short month name in `locale`, `M/D`,
 * `HH:mm` or `HH:mm:ss`; the crosshair shows `YYYY-MM-DD HH:mm`.
 */
export function formatTimeLabel(
  micros: number,
  kind: TimeLabelKind,
  zone: TimeZone = LOCAL_ZONE,
  locale?: string,
): string {
  const w = zone.wall(micros);
  switch (kind) {
    case 'year':
      return String(w.year);
    case 'month': {
      const key = `${locale ?? ''}|${zone.name ?? ''}`;
      let format = monthNames.get(key);
      if (!format) {
        format = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: zone.name });
        monthNames.set(key, format);
      }
      return format.format(Math.floor(micros / 1000));
    }
    case 'day':
      return `${w.month}/${w.day}`;
    case 'time':
      return `${pad(w.hour)}:${pad(w.minute)}`;
    case 'seconds':
      return `${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`;
    case 'crosshair':
      return `${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)}`;
  }
}

const RANK: Record<TimeTick['kind'], number> = { seconds: 0, time: 1, day: 2, month: 3, year: 4 };

/**
 * Ticks on an axis with time gaps. A day, month or year tick inside a gap moves to the gap's end
 * (the session it opens is labelled with its date); a time-of-day tick inside one is dropped. Of
 * ticks closer than `minPx`, the higher-ranked one stays (year, month, day, time).
 */
export function ticksAcrossGaps(
  ticks: TimeTick[],
  gaps: TimeGaps,
  toX: (t: number) => number,
  minPx: number,
): TimeTick[] {
  const out: { tick: TimeTick; x: number }[] = [];
  for (const tick of ticks) {
    const inside = gaps.contains(tick.time);
    if (inside && RANK[tick.kind] < RANK.day) continue;
    const time = inside ? gaps.toReal(gaps.toAxis(tick.time)) : tick.time;
    const moved = { ...tick, time };
    const x = toX(time);
    const last = out.at(-1);
    if (last && x - last.x < minPx) {
      if (RANK[moved.kind] > RANK[last.tick.kind]) out[out.length - 1] = { tick: moved, x };
      continue;
    }
    out.push({ tick: moved, x });
  }
  return out.map((o) => o.tick);
}
