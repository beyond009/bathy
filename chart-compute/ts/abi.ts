/**
 * chart-compute ABI v1: the module description (`meta`) and its validation.
 *
 * Built-in indicators and future community modules share this contract, so the
 * validation is strict: a module is untrusted input until it passes `parseMeta`.
 */

export const ABI_VERSION = 1;
/** Input columns every module receives, in order. */
export const INPUT_COLUMNS = ['time', 'open', 'high', 'low', 'close', 'volume'] as const;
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
export type OutputMeta = {
  key: string;
  label: string;
  /** `dots`: one dot per bar on the indicator's scale (Parabolic SAR); dots do not stretch a pane's scale. */
  style: 'line' | 'histogram' | 'dots';
  color: string;
  negativeColor?: string;
  offset?: OffsetMeta;
};
/** Shaded area between two outputs; `twoTone` paints it in `to`'s colour where `to` is above `from`. */
export type FillMeta = { from: string; to: string; color: string; opacity: number; twoTone?: boolean };
export type LevelMeta = { value: number; label?: string };
export type IndicatorMeta = {
  id: string;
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
};
export type ModuleMeta = { abi: 1; module: string; version: string; sources: string[]; indicators: IndicatorMeta[] };

const LIMITS = { indicators: 256, params: 32, outputs: 16, text: 120, offset: 1000 };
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

function indicator(v: unknown, sources: string[], where: string): IndicatorMeta {
  if (!isObject(v)) return fail(`${where}: expected an object`);
  const params = list(v.params ?? [], LIMITS.params, `${where}.params`).map((p, i) =>
    param(p, sources, `${where}.params[${i}]`),
  );
  const outputs = list(v.outputs, LIMITS.outputs, `${where}.outputs`).map((o, i): OutputMeta => {
    const at = `${where}.outputs[${i}]`;
    if (!isObject(o)) return fail(`${at}: expected an object`);
    if (o.style !== 'line' && o.style !== 'histogram' && o.style !== 'dots')
      fail(`${at}.style: expected line, histogram or dots`);
    return {
      key: key(o.key, `${at}.key`),
      label: text(o.label, `${at}.label`),
      style: o.style as OutputMeta['style'],
      color: color(o.color, `${at}.color`),
      ...(o.negativeColor !== undefined ? { negativeColor: color(o.negativeColor, `${at}.negativeColor`) } : {}),
      ...(o.offset !== undefined ? { offset: offset(o.offset, params, `${at}.offset`) } : {}),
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
    name: text(v.name, `${where}.name`),
    short: text(v.short, `${where}.short`),
    category: id(v.category, `${where}.category`),
    placement: v.placement as IndicatorMeta['placement'],
    params,
    outputs,
    ...(fills ? { fills } : {}),
    ...(levels ? { levels } : {}),
    ...(range ? { range } : {}),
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
  if (raw.abi !== ABI_VERSION) fail(`meta.abi: expected ${ABI_VERSION}`);
  const sources = list(raw.sources ?? [], 16, 'meta.sources').map((s, i) => id(s, `meta.sources[${i}]`));
  const indicators = list(raw.indicators, LIMITS.indicators, 'meta.indicators').map((v, i) =>
    indicator(v, sources, `meta.indicators[${i}]`),
  );
  if (new Set(indicators.map((i) => i.id)).size !== indicators.length) fail('meta.indicators: duplicate ids');
  return {
    abi: 1,
    module: id(raw.module, 'meta.module'),
    version: text(raw.version, 'meta.version'),
    sources,
    indicators,
  };
}

export function isMetaError(error: unknown): error is Error {
  return error instanceof MetaError;
}
