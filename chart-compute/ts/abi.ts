/**
 * chart-compute ABI: the module description (`meta`) and its validation.
 *
 * Built-in indicators and third-party modules share this contract, so the
 * validation is strict: a module is untrusted input until it passes `parseMeta`.
 *
 * v2 adds named inputs: each indicator lists the columns it reads (`inputs`) and
 * receives exactly those, in that order. v1 modules still load; their indicators
 * read the six classic columns.
 */

export const ABI_VERSION = 2;
/** ABI versions this host loads. */
export const SUPPORTED_ABI_VERSIONS: readonly number[] = [1, 2];
/** The classic columns: what a v1 indicator, or a v2 one without `inputs`, receives, in this order. */
export const INPUT_COLUMNS = ['time', 'open', 'high', 'low', 'close', 'volume'] as const;
/**
 * Conventional input names, so modules work across hosts. A host offers whichever it has, and
 * may offer others; an indicator asking for a column the host lacks is not run.
 */
export const STANDARD_INPUTS: Readonly<Record<string, string>> = {
  time: 'Bar open time, µs since the Unix epoch',
  open: 'Open price',
  high: 'High price',
  low: 'Low price',
  close: 'Close price',
  volume: 'Traded volume, base units',
  quote_volume: 'Traded value, quote units',
  trades: 'Number of trades',
  buy_volume: 'Volume of trades initiated by buyers (taker buys), base units',
  sell_volume: 'Volume of trades initiated by sellers (taker sells), base units',
  buy_quote_volume: 'Value of trades initiated by buyers (taker buys), quote units',
  sell_quote_volume: 'Value of trades initiated by sellers (taker sells), quote units',
  open_interest: 'Open interest at the bar close, base units',
  funding_rate: 'Funding rate in force at the bar close, as a fraction (0.0001 = 0.01 %)',
  liquidations_long: 'Value of long positions liquidated during the bar, quote units',
  liquidations_short: 'Value of short positions liquidated during the bar, quote units',
};
export const ERR_UNKNOWN_ID = -1;
export const ERR_OUTPUT_COUNT = -2;
export const ERR_ARGUMENT = -3;

export type ParamMeta =
  | { key: string; label: string; kind: 'int'; default: number; min: number; max: number }
  | { key: string; label: string; kind: 'float'; default: number; min: number; max: number; step?: number }
  | { key: string; label: string; kind: 'source'; default: string };
/**
 * Shift of an output along the bars: `bars` plus `scale` × the value of int parameter `param`.
 * Positive draws value i at bar i + shift (an Ichimoku cloud ahead of price), negative behind.
 */
export type OffsetMeta = { bars: number; param?: string; scale?: 1 | -1 };
/**
 * How an output is drawn.
 * - `line`, `histogram`: a series on the indicator's scale.
 * - `dots`: one dot per bar on the indicator's scale (Parabolic SAR); dots do not stretch a pane's scale.
 * - `markers`: signals on the price chart. A positive value puts an arrow under the bar (`color`,
 *   `text`), a negative one an arrow over it (`negativeColor`, `negativeText`); 0 and NaN mark nothing.
 * - `barColor`: paints the bar's candle `colors[value]`; NaN or a value outside the list leaves it as is.
 */
export type OutputStyle = 'line' | 'histogram' | 'dots' | 'markers' | 'barColor';
/** Styles drawn as a series on the indicator's own scale (the others mark the price chart). */
export const SERIES_STYLES: readonly OutputStyle[] = ['line', 'histogram', 'dots'];
export type OutputMeta = {
  key: string;
  label: string;
  style: OutputStyle;
  color: string;
  negativeColor?: string;
  offset?: OffsetMeta;
  /** `markers`: a short label next to the arrow of positive / negative values. */
  text?: string;
  negativeText?: string;
  /** `barColor`: the palette the values index into (1 to 8 colours). */
  colors?: string[];
};
/** Shaded area between two outputs; `twoTone` paints it in `to`'s colour where `to` is above `from`. */
export type FillMeta = { from: string; to: string; color: string; opacity: number; twoTone?: boolean };
export type LevelMeta = { value: number; label?: string };
/**
 * How far back each value looks: `bars` plus the sum of the int parameters named in `params`.
 * Declaring a window promises that value i depends only on input bars i - window + 1 ..= i, so a
 * host may recompute the newest values from a short tail of the data instead of the whole history
 * (see `tailStart`). Leave it out for indicators that carry state from the first bar (EMA, RSI,
 * cumulative sums): they are always computed in full. Overstating the window is safe; understating
 * it gives wrong values.
 */
export type WindowMeta = { bars: number; params?: string[] };
export type IndicatorMeta = {
  id: string;
  /** Input columns, in the order the module receives them (see {@link STANDARD_INPUTS}). */
  inputs: string[];
  name: string;
  short: string;
  category: string;
  /** `overlay` draws on the candles' price scale; `pane` gets its own pane below. */
  placement: 'overlay' | 'pane';
  params: ParamMeta[];
  outputs: OutputMeta[];
  fills?: FillMeta[];
  levels?: LevelMeta[];
  /** Fixed value range for a pane (e.g. 0–100 oscillators). */
  range?: { min: number; max: number };
  /** ABI 2: bars each value depends on, for incremental computing (see {@link WindowMeta}). */
  window?: WindowMeta;
};
export type ModuleMeta = {
  abi: 1 | 2;
  module: string;
  version: string;
  sources: string[];
  indicators: IndicatorMeta[];
};

const LIMITS = {
  indicators: 256,
  params: 32,
  outputs: 16,
  inputs: 16,
  text: 120,
  offset: 1000,
  marker: 12,
  colors: 8,
  window: 100_000,
};
const STYLES: readonly OutputStyle[] = ['line', 'histogram', 'dots', 'markers', 'barColor'];
/** Input names: lower-case identifiers. */
const INPUT = /^[a-z][a-z0-9_]{0,31}$/;
const ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** Parameter and output keys: identifiers (camelCase allowed). */
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const COLOR = /^#[0-9a-f]{6}$/i;

class MetaError extends Error {}
const fail = (message: string): never => {
  throw new MetaError(message);
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, what: string) =>
  typeof v === 'string' && v.length > 0 && v.length <= LIMITS.text ? v : fail(`${what}: expected a short string`);
const id = (v: unknown, what: string) => (typeof v === 'string' && ID.test(v) ? v : fail(`${what}: invalid id`));
const key = (v: unknown, what: string) => (typeof v === 'string' && KEY.test(v) ? v : fail(`${what}: invalid key`));
const num = (v: unknown, what: string) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fail(`${what}: expected a finite number`);
const color = (v: unknown, what: string) =>
  typeof v === 'string' && COLOR.test(v) ? v.toLowerCase() : fail(`${what}: expected #rrggbb`);
const list = (v: unknown, max: number, what: string) =>
  Array.isArray(v) && v.length <= max ? (v as unknown[]) : fail(`${what}: expected at most ${max} items`);

function param(v: unknown, sources: string[], where: string): ParamMeta {
  if (!isObject(v)) return fail(`${where}: expected an object`);
  const name = key(v.key, `${where}.key`);
  const label = text(v.label, `${where}.label`);
  if (v.kind === 'source') {
    const value = text(v.default, `${where}.default`);
    return sources.includes(value)
      ? { key: name, label, kind: 'source', default: value }
      : fail(`${where}.default: unknown source`);
  }
  if (v.kind !== 'int' && v.kind !== 'float') return fail(`${where}.kind: expected int, float or source`);
  const min = num(v.min, `${where}.min`);
  const max = num(v.max, `${where}.max`);
  const value = num(v.default, `${where}.default`);
  if (min > max || value < min || value > max) fail(`${where}: default outside min..max`);
  if (v.kind === 'int')
    return { key: name, label, kind: 'int', default: Math.round(value), min: Math.ceil(min), max: Math.floor(max) };
  return {
    key: name,
    label,
    kind: 'float',
    default: value,
    min,
    max,
    ...(v.step !== undefined ? { step: num(v.step, `${where}.step`) } : {}),
  };
}

function offset(v: unknown, params: ParamMeta[], where: string): OffsetMeta {
  if (!isObject(v)) return fail(`${where}: expected an object`);
  const bars = num(v.bars ?? 0, `${where}.bars`);
  if (!Number.isInteger(bars) || Math.abs(bars) > LIMITS.offset) fail(`${where}.bars: expected a whole number of bars`);
  if (v.param === undefined) return { bars };
  const name = key(v.param, `${where}.param`);
  const p = params.find((q) => q.key === name);
  if (p?.kind !== 'int' || Math.max(Math.abs(p.min), Math.abs(p.max)) + Math.abs(bars) > LIMITS.offset)
    fail(`${where}.param: expected an int parameter within ${LIMITS.offset} bars`);
  if (v.scale !== undefined && v.scale !== 1 && v.scale !== -1) fail(`${where}.scale: expected 1 or -1`);
  return { bars, param: name, scale: v.scale === -1 ? -1 : 1 };
}

/** Bars an output is shifted by for the given (resolved) parameter values. */
export function outputShift(output: OutputMeta, params: Readonly<Record<string, number | string>>): number {
  const o = output.offset;
  if (!o) return 0;
  const value = o.param === undefined ? 0 : Number(params[o.param]);
  return o.bars + (o.scale ?? 1) * (Number.isFinite(value) ? Math.round(value) : 0);
}

function windowMeta(v: unknown, params: ParamMeta[], abi: 1 | 2, where: string): WindowMeta {
  if (abi === 1) return fail(`${where}: window needs ABI 2`);
  if (!isObject(v)) return fail(`${where}: expected an object`);
  const bars = num(v.bars ?? 0, `${where}.bars`);
  if (!Number.isInteger(bars) || bars < 0) fail(`${where}.bars: expected a whole number of bars, 0 or more`);
  const names = list(v.params ?? [], 4, `${where}.params`).map((n, i) => key(n, `${where}.params[${i}]`));
  if (new Set(names).size !== names.length) fail(`${where}.params: duplicate parameters`);
  let least = bars;
  let most = bars;
  for (const name of names) {
    const p = params.find((q) => q.key === name);
    if (p?.kind !== 'int' || p.min < 0) return fail(`${where}.params: ${name} is not an int parameter of 0 or more`);
    least += p.min;
    most += p.max;
  }
  if (least < 1) fail(`${where}: a window covers at least one bar`);
  if (most > LIMITS.window) fail(`${where}: window above ${LIMITS.window} bars`);
  return names.length ? { bars, params: names } : { bars };
}

/** Bars each value of `indicator` depends on for the given (resolved) parameters; null without a window. */
export function windowBars(indicator: IndicatorMeta, params: Readonly<Record<string, number | string>>): number | null {
  const w = indicator.window;
  if (!w) return null;
  let bars = w.bars;
  for (const name of w.params ?? []) {
    const value = Number(params[name]);
    const p = indicator.params.find((q) => q.key === name);
    bars += Number.isFinite(value) ? Math.round(value) : p?.kind === 'int' ? p.default : 0;
  }
  return Math.max(1, bars);
}

function inputs(v: unknown, abi: 1 | 2, where: string): string[] {
  if (v === undefined) return [...INPUT_COLUMNS];
  if (abi === 1) return fail(`${where}: inputs need ABI 2`);
  const names = list(v, LIMITS.inputs, where).map((n, i) =>
    typeof n === 'string' && INPUT.test(n) ? n : fail(`${where}[${i}]: invalid input name`),
  );
  if (!names.length) fail(`${where}: at least one input`);
  if (new Set(names).size !== names.length) fail(`${where}: duplicate inputs`);
  return names;
}

function indicator(v: unknown, sources: string[], abi: 1 | 2, where: string): IndicatorMeta {
  if (!isObject(v)) return fail(`${where}: expected an object`);
  const params = list(v.params ?? [], LIMITS.params, `${where}.params`).map((p, i) =>
    param(p, sources, `${where}.params[${i}]`),
  );
  const outputs = list(v.outputs, LIMITS.outputs, `${where}.outputs`).map((o, i): OutputMeta => {
    const at = `${where}.outputs[${i}]`;
    if (!isObject(o)) return fail(`${at}: expected an object`);
    if (!STYLES.includes(o.style as OutputStyle)) fail(`${at}.style: expected one of ${STYLES.join(', ')}`);
    const style = o.style as OutputStyle;
    const marker = (v: unknown, what: string) =>
      typeof v === 'string' && v.length > 0 && v.length <= LIMITS.marker
        ? v
        : fail(`${what}: expected at most ${LIMITS.marker} characters`);
    if ((o.text !== undefined || o.negativeText !== undefined) && style !== 'markers')
      fail(`${at}: text is for markers`);
    if ((o.colors !== undefined) !== (style === 'barColor'))
      fail(`${at}: barColor outputs, and only they, list colors`);
    const colors =
      style === 'barColor'
        ? list(o.colors, LIMITS.colors, `${at}.colors`).map((c, k) => color(c, `${at}.colors[${k}]`))
        : undefined;
    if (colors && !colors.length) fail(`${at}.colors: at least one colour`);
    return {
      key: key(o.key, `${at}.key`),
      label: text(o.label, `${at}.label`),
      style,
      color: color(o.color, `${at}.color`),
      ...(o.negativeColor !== undefined ? { negativeColor: color(o.negativeColor, `${at}.negativeColor`) } : {}),
      ...(o.offset !== undefined ? { offset: offset(o.offset, params, `${at}.offset`) } : {}),
      ...(o.text !== undefined ? { text: marker(o.text, `${at}.text`) } : {}),
      ...(o.negativeText !== undefined ? { negativeText: marker(o.negativeText, `${at}.negativeText`) } : {}),
      ...(colors ? { colors } : {}),
    };
  });
  if (!outputs.length) fail(`${where}.outputs: at least one output`);
  const keys = new Set(outputs.map((o) => o.key));
  if (keys.size !== outputs.length || new Set(params.map((p) => p.key)).size !== params.length)
    fail(`${where}: duplicate keys`);
  const fills =
    v.fills === undefined
      ? undefined
      : list(v.fills, LIMITS.outputs, `${where}.fills`).map((f, i): FillMeta => {
          const at = `${where}.fills[${i}]`;
          if (!isObject(f)) return fail(`${at}: expected an object`);
          const from = key(f.from, `${at}.from`);
          const to = key(f.to, `${at}.to`);
          if (!keys.has(from) || !keys.has(to)) fail(`${at}: fills must reference outputs`);
          const series = (k: string) => SERIES_STYLES.includes(outputs.find((o) => o.key === k)!.style);
          if (!series(from) || !series(to)) fail(`${at}: fills join line, histogram or dots outputs`);
          const opacity = num(f.opacity, `${at}.opacity`);
          const shift = (k: string) => JSON.stringify(outputs.find((o) => o.key === k)?.offset ?? null);
          if (shift(from) !== shift(to)) fail(`${at}: a fill joins outputs with the same offset`);
          if (f.twoTone !== undefined && typeof f.twoTone !== 'boolean') fail(`${at}.twoTone: expected a boolean`);
          return {
            from,
            to,
            color: color(f.color, `${at}.color`),
            opacity: Math.min(1, Math.max(0, opacity)),
            ...(f.twoTone ? { twoTone: true } : {}),
          };
        });
  const levels =
    v.levels === undefined
      ? undefined
      : list(v.levels, LIMITS.outputs, `${where}.levels`).map((l, i): LevelMeta => {
          const at = `${where}.levels[${i}]`;
          if (!isObject(l)) return fail(`${at}: expected an object`);
          return {
            value: num(l.value, `${at}.value`),
            ...(l.label !== undefined ? { label: text(l.label, `${at}.label`) } : {}),
          };
        });
  let range: IndicatorMeta['range'];
  if (v.range !== undefined) {
    if (!isObject(v.range)) return fail(`${where}.range: expected an object`);
    range = { min: num(v.range.min, `${where}.range.min`), max: num(v.range.max, `${where}.range.max`) };
    if (range.min >= range.max) fail(`${where}.range: min must be below max`);
  }
  if (v.placement !== 'overlay' && v.placement !== 'pane') fail(`${where}.placement: expected overlay or pane`);
  return {
    id: id(v.id, `${where}.id`),
    inputs: inputs(v.inputs, abi, `${where}.inputs`),
    name: text(v.name, `${where}.name`),
    short: text(v.short, `${where}.short`),
    category: id(v.category, `${where}.category`),
    placement: v.placement as IndicatorMeta['placement'],
    params,
    outputs,
    ...(fills ? { fills } : {}),
    ...(levels ? { levels } : {}),
    ...(range ? { range } : {}),
    ...(v.window !== undefined ? { window: windowMeta(v.window, params, abi, `${where}.window`) } : {}),
  };
}

/** Parse and validate a module's `meta` JSON. Throws with the path of the first problem. */
export function parseMeta(json: string): ModuleMeta {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new MetaError('meta: invalid JSON');
  }
  if (!isObject(raw)) return fail('meta: expected an object');
  if (raw.abi !== 1 && raw.abi !== 2) fail(`meta.abi: expected one of ${SUPPORTED_ABI_VERSIONS.join(', ')}`);
  const abi = raw.abi as 1 | 2;
  const sources = list(raw.sources ?? [], 16, 'meta.sources').map((s, i) => id(s, `meta.sources[${i}]`));
  const indicators = list(raw.indicators, LIMITS.indicators, 'meta.indicators').map((v, i) =>
    indicator(v, sources, abi, `meta.indicators[${i}]`),
  );
  if (new Set(indicators.map((i) => i.id)).size !== indicators.length) fail('meta.indicators: duplicate ids');
  return {
    abi,
    module: id(raw.module, 'meta.module'),
    version: text(raw.version, 'meta.version'),
    sources,
    indicators,
  };
}

export function isMetaError(error: unknown): error is Error {
  return error instanceof MetaError;
}
