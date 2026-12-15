import { parseMeta, type IndicatorMeta, type ModuleMeta } from './abi';
import { BUILTIN_META_JSON } from '../dist/builtin-meta';

/** Module id of the built-in indicators: script ids look like `builtin:rsi`. */
export const BUILTIN_MODULE = 'builtin';
/**
 * The built-in module's meta, available synchronously (generated from the WASM at
 * build time) so pickers and settings render before the worker has started.
 */
export const BUILTIN_META: ModuleMeta = parseMeta(BUILTIN_META_JSON);

/** Look up an indicator by script id among synchronously known modules. */
export function knownIndicator(scriptId: string): { module: ModuleMeta; indicator: IndicatorMeta } | null {
  const at = scriptId.indexOf(':');
  if (scriptId.slice(0, at) !== BUILTIN_MODULE) return null;
  const indicator = BUILTIN_META.indicators.find((i) => i.id === scriptId.slice(at + 1));
  return indicator ? { module: BUILTIN_META, indicator } : null;
}
