import type { IndicatorMeta, ModuleMeta } from './abi';

/** Saved parameter values, keyed by `ParamMeta.key`. Unknown or invalid values fall back to defaults. */
export type ParamValues = Record<string, number | string>;

/** The value each parameter will actually use: defaults filled in, numbers clamped, ints rounded. */
export function resolveParams(
  indicator: IndicatorMeta,
  values: ParamValues | undefined,
  sources: readonly string[],
): ParamValues {
  const out: ParamValues = {};
  for (const p of indicator.params) {
    const v = values?.[p.key];
    if (p.kind === 'source') out[p.key] = typeof v === 'string' && sources.includes(v) ? v : p.default;
    else {
      const n = typeof v === 'number' && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.default;
      out[p.key] = p.kind === 'int' ? Math.round(n) : n;
    }
  }
  return out;
}

/** The f64 parameter array `cc_compute` expects, in `meta` order (sources as their index). */
export function encodeParams(
  indicator: IndicatorMeta,
  values: ParamValues | undefined,
  module: Pick<ModuleMeta, 'sources'>,
): Float64Array {
  const resolved = resolveParams(indicator, values, module.sources);
  return Float64Array.from(
    indicator.params.map((p) => {
      const v = resolved[p.key]!;
      return p.kind === 'source' ? Math.max(0, module.sources.indexOf(v as string)) : (v as number);
    }),
  );
}

/** Compact legend text: "RSI 14", "BB 20 2 hlc3". The default source is left out. */
export function paramSummary(
  indicator: IndicatorMeta,
  values: ParamValues | undefined,
  sources: readonly string[],
): string {
  const resolved = resolveParams(indicator, values, sources);
  const parts = indicator.params
    .filter((p) => !(p.kind === 'source' && resolved[p.key] === 'close'))
    .map((p) => String(resolved[p.key]));
  return [indicator.short, ...parts].join(' ');
}
