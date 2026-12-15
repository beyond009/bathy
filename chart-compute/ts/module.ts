import {
  ABI_VERSION,
  ERR_ARGUMENT,
  ERR_OUTPUT_COUNT,
  ERR_UNKNOWN_ID,
  INPUT_COLUMNS,
  parseMeta,
  type IndicatorMeta,
  type ModuleMeta,
} from './abi';
import { encodeParams, type ParamValues } from './params';

type Exports = {
  memory: WebAssembly.Memory;
  cc_abi_version: () => number;
  cc_alloc: (bytes: number) => number;
  cc_free: (ptr: number, bytes: number) => void;
  cc_meta_ptr: () => number;
  cc_meta_len: () => number;
  cc_compute: (
    idPtr: number,
    idLen: number,
    params: number,
    nParams: number,
    input: number,
    len: number,
    output: number,
    nOutputs: number,
  ) => number;
};
const REQUIRED = [
  'memory',
  'cc_abi_version',
  'cc_alloc',
  'cc_free',
  'cc_meta_ptr',
  'cc_meta_len',
  'cc_compute',
] as const;
/** Upper bound on bars per call: keeps one call's buffers to a few MB. */
export const MAX_BARS = 200_000;

export class ComputeError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/**
 * One instantiated compute module (built-in or community). Pure: no imports are
 * offered, so a module cannot reach the network, the DOM or other state.
 */
export class ComputeModule {
  private constructor(
    private readonly exports: Exports,
    readonly meta: ModuleMeta,
  ) {}

  static async load(source: BufferSource | WebAssembly.Module): Promise<ComputeModule> {
    const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
    for (const name of WebAssembly.Module.imports(module))
      throw new ComputeError(`module imports ${name.module}.${name.name}; compute modules must be pure`);
    const instance = await WebAssembly.instantiate(module, {});
    const exports = instance.exports as Partial<Exports>;
    for (const name of REQUIRED) if (!(name in exports)) throw new ComputeError(`module is missing export ${name}`);
    const e = exports as Exports;
    if (e.cc_abi_version() !== ABI_VERSION)
      throw new ComputeError(`module ABI ${e.cc_abi_version()} is not ${ABI_VERSION}`);
    const bytes = new Uint8Array(e.memory.buffer, e.cc_meta_ptr(), e.cc_meta_len());
    return new ComputeModule(e, parseMeta(new TextDecoder().decode(bytes)));
  }

  indicator(id: string): IndicatorMeta | undefined {
    return this.meta.indicators.find((i) => i.id === id);
  }

  /**
   * Run indicator `id` over `len` bars. `columns` holds the six input columns
   * back to back (time, open, high, low, close, volume). Returns one array per
   * output in `meta` order; non-finite values become NaN.
   */
  compute(id: string, params: ParamValues | undefined, columns: Float64Array, len: number): Float64Array[] {
    const indicator = this.indicator(id);
    if (!indicator) throw new ComputeError(`unknown indicator ${id}`, ERR_UNKNOWN_ID);
    if (!Number.isInteger(len) || len < 0 || len > MAX_BARS)
      throw new ComputeError(`bar count ${len} outside 0..${MAX_BARS}`, ERR_ARGUMENT);
    if (columns.length !== INPUT_COLUMNS.length * len)
      throw new ComputeError('input must hold six columns of len bars', ERR_ARGUMENT);
    const e = this.exports;
    const outputs = indicator.outputs.length;
    const encoded = new TextEncoder().encode(id);
    const values = encodeParams(indicator, params, this.meta);
    const sizes = {
      id: encoded.length,
      params: values.length * 8,
      input: columns.length * 8,
      output: outputs * len * 8,
    };
    const ptr = {
      id: e.cc_alloc(sizes.id),
      params: e.cc_alloc(sizes.params),
      input: e.cc_alloc(sizes.input),
      output: e.cc_alloc(sizes.output),
    };
    try {
      if (!ptr.id || !ptr.params || !ptr.input || !ptr.output) throw new ComputeError('module out of memory');
      // Views are taken after every allocation: growing memory detaches older buffers.
      new Uint8Array(e.memory.buffer, ptr.id, sizes.id).set(encoded);
      new Float64Array(e.memory.buffer, ptr.params, values.length).set(values);
      new Float64Array(e.memory.buffer, ptr.input, columns.length).set(columns);
      const status = e.cc_compute(ptr.id, sizes.id, ptr.params, values.length, ptr.input, len, ptr.output, outputs);
      if (status !== outputs) {
        throw new ComputeError(
          status === ERR_OUTPUT_COUNT
            ? `${id}: output count differs from meta`
            : status === ERR_UNKNOWN_ID
              ? `${id}: not implemented by the module`
              : `${id}: compute failed (${status})`,
          status,
        );
      }
      const all = new Float64Array(e.memory.buffer, ptr.output, outputs * len);
      return Array.from({ length: outputs }, (_, k) => {
        const series = all.slice(k * len, (k + 1) * len);
        for (let i = 0; i < series.length; i += 1) if (!Number.isFinite(series[i]!)) series[i] = Number.NaN;
        return series;
      });
    } finally {
      for (const key of ['id', 'params', 'input', 'output'] as const) if (ptr[key]) e.cc_free(ptr[key], sizes[key]);
    }
  }
}
