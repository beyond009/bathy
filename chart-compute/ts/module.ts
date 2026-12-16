import {
  ERR_ARGUMENT,
  ERR_OUTPUT_COUNT,
  ERR_UNKNOWN_ID,
  INPUT_COLUMNS,
  parseMeta,
  SUPPORTED_ABI_VERSIONS,
  windowBars,
  type IndicatorMeta,
  type ModuleMeta,
} from './abi';
import { encodeParams, resolveParams, type ParamValues } from './params';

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
const PAGE = 65_536;

/**
 * Sandbox limits for modules loaded from bytes (a URL or an upload). A module may not be larger
 * than `moduleBytes`, and its memory may never grow past `memoryBytes`: the cap is written into the
 * module's memory section before it is compiled, so an allocation beyond it fails inside the
 * module (the compute reports an error) instead of taking the page's memory. A compiled
 * `WebAssembly.Module` handed to `load` is trusted and not limited.
 */
export type ComputeLimits = { moduleBytes: number; memoryBytes: number };
export const DEFAULT_LIMITS: Readonly<ComputeLimits> = { moduleBytes: 2 * 1024 * 1024, memoryBytes: 256 * 1024 * 1024 };
const MAX_META_BYTES = 1024 * 1024;

/**
 * Input data for a compute call: named columns of `len` values each (any of
 * {@link STANDARD_INPUTS}, or other names a host offers); an indicator gets the ones its
 * `inputs` list. The classic form, six columns back to back (time, open, high, low, close,
 * volume) in one array, still works for indicators that read only those.
 */
export type InputColumns = Float64Array | Readonly<Record<string, ArrayLike<number>>>;

/** The inputs of `indicator` missing from `columns`; empty when it can run. */
export function missingInputs(indicator: IndicatorMeta, columns: InputColumns): string[] {
  if (columns instanceof Float64Array)
    return indicator.inputs.filter((name) => !(INPUT_COLUMNS as readonly string[]).includes(name));
  return indicator.inputs.filter((name) => !(name in columns));
}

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
  private exports: Exports | null;

  private constructor(
    private readonly compiled: WebAssembly.Module,
    exports: Exports,
    readonly meta: ModuleMeta,
    private readonly memoryCap: number | null,
  ) {
    this.exports = exports;
  }

  /**
   * Validate and instantiate a module. Bytes are checked against `limits` (see
   * {@link ComputeLimits}); a compiled module is taken as it is.
   */
  static async load(
    source: BufferSource | WebAssembly.Module,
    limits: Partial<ComputeLimits> = {},
  ): Promise<ComputeModule> {
    const { moduleBytes, memoryBytes } = { ...DEFAULT_LIMITS, ...limits };
    let module: WebAssembly.Module;
    let memoryCap: number | null = null;
    if (source instanceof WebAssembly.Module) module = source;
    else {
      const bytes = ArrayBuffer.isView(source)
        ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
        : new Uint8Array(source);
      if (bytes.length > moduleBytes)
        throw new ComputeError(`module is ${kib(bytes.length)}, above the ${kib(moduleBytes)} limit`);
      memoryCap = Math.floor(memoryBytes / PAGE) * PAGE;
      module = await WebAssembly.compile(capMemory(bytes, memoryCap / PAGE) as BufferSource);
    }
    for (const name of WebAssembly.Module.imports(module))
      throw new ComputeError(`module imports ${name.module}.${name.name}; compute modules must be pure`);
    const e = instantiate(module);
    const abi = e.cc_abi_version();
    if (!SUPPORTED_ABI_VERSIONS.includes(abi))
      throw new ComputeError(`module ABI ${abi} is not one of ${SUPPORTED_ABI_VERSIONS.join(', ')}`);
    const length = e.cc_meta_len();
    if (length > MAX_META_BYTES) throw new ComputeError(`module meta is ${kib(length)}, above ${kib(MAX_META_BYTES)}`);
    const bytes = new Uint8Array(e.memory.buffer, e.cc_meta_ptr(), length);
    const meta = parseMeta(new TextDecoder().decode(bytes));
    if (meta.abi !== abi) throw new ComputeError(`module reports ABI ${abi} but its meta says ${meta.abi}`);
    return new ComputeModule(module, e, meta, memoryCap);
  }

  indicator(id: string): IndicatorMeta | undefined {
    return this.meta.indicators.find((i) => i.id === id);
  }

  /**
   * Run indicator `id` over `len` bars of `columns` (see {@link InputColumns}). Returns one
   * array per output in `meta` order; non-finite values become NaN.
   *
   * With `from`, only the values of bars `from`..`len` are returned (each output is `len - from`
   * long). An indicator that declares a `window` then computes over just the bars those values
   * depend on; any other is computed in full and cut.
   *
   * A module that traps (a panic, running out of its memory) fails this call only: the next call
   * runs on a fresh instance.
   */
  compute(
    id: string,
    params: ParamValues | undefined,
    columns: InputColumns,
    len: number,
    options: { from?: number } = {},
  ): Float64Array[] {
    const indicator = this.indicator(id);
    if (!indicator) throw new ComputeError(`unknown indicator ${id}`, ERR_UNKNOWN_ID);
    if (!Number.isInteger(len) || len < 0 || len > MAX_BARS)
      throw new ComputeError(`bar count ${len} outside 0..${MAX_BARS}`, ERR_ARGUMENT);
    const from = options.from ?? 0;
    if (!Number.isInteger(from) || from < 0 || from > len)
      throw new ComputeError(`from ${from} outside 0..${len}`, ERR_ARGUMENT);
    const start = tailStart(indicator, params, from, this.meta);
    const input = gather(indicator, columns, len, start);
    const outputs = this.run(indicator, params, input, len - start);
    return start === from ? outputs : outputs.map((series) => series.slice(from - start));
  }

  private run(indicator: IndicatorMeta, params: ParamValues | undefined, input: Float64Array, len: number) {
    const { id } = indicator;
    const e = (this.exports ??= instantiate(this.compiled));
    const outputs = indicator.outputs.length;
    const encoded = new TextEncoder().encode(id);
    const values = encodeParams(indicator, params, this.meta);
    const sizes = {
      id: encoded.length,
      params: values.length * 8,
      input: input.length * 8,
      output: outputs * len * 8,
    };
    const ptr = { id: 0, params: 0, input: 0, output: 0 };
    let trapped = false;
    try {
      ptr.id = e.cc_alloc(sizes.id);
      ptr.params = e.cc_alloc(sizes.params);
      ptr.input = e.cc_alloc(sizes.input);
      ptr.output = e.cc_alloc(sizes.output);
      if (!ptr.id || !ptr.params || !ptr.input || !ptr.output)
        throw new ComputeError(
          `${id}: module out of memory${this.memoryCap !== null ? ` (limit ${kib(this.memoryCap)})` : ''}`,
        );
      // Views are taken after every allocation: growing memory detaches older buffers.
      new Uint8Array(e.memory.buffer, ptr.id, sizes.id).set(encoded);
      new Float64Array(e.memory.buffer, ptr.params, values.length).set(values);
      new Float64Array(e.memory.buffer, ptr.input, input.length).set(input);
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
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      // A trap leaves the module's heap in an unknown state: drop the instance, the next call gets a new one.
      trapped = true;
      this.exports = null;
      const reason = this.atCap(e) ? `hit the ${kib(this.memoryCap!)} memory limit` : error.message;
      throw new ComputeError(`${id}: module crashed (${reason})`);
    } finally {
      if (!trapped)
        for (const key of ['id', 'params', 'input', 'output'] as const) if (ptr[key]) e.cc_free(ptr[key], sizes[key]);
    }
  }

  /** Whether the module's memory is as large as the cap lets it grow (close enough that a request failed). */
  private atCap(e: Exports) {
    return this.memoryCap !== null && e.memory.buffer.byteLength + 16 * PAGE > this.memoryCap;
  }
}

/**
 * First bar a host must provide so the values of bars `from`.. come out exactly as a full
 * compute would give them: `from - window + 1` for an indicator with a `window`, else 0. A host
 * updating the newest bars can send only `columns[start..]` and ask for `from - start`.
 */
export function tailStart(
  indicator: IndicatorMeta,
  params: ParamValues | undefined,
  from: number,
  module: Pick<ModuleMeta, 'sources'>,
): number {
  if (from <= 0) return 0;
  const window = windowBars(indicator, resolveParams(indicator, params, module.sources));
  return window === null ? 0 : Math.max(0, from - window + 1);
}

function instantiate(module: WebAssembly.Module): Exports {
  // Synchronous: fine in a worker, and on a main thread for modules within the size limit.
  const exports = new WebAssembly.Instance(module, {}).exports as Partial<Exports>;
  for (const name of REQUIRED) if (!(name in exports)) throw new ComputeError(`module is missing export ${name}`);
  return exports as Exports;
}

const kib = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${+(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

/**
 * Copy of a module's bytes whose memory may grow to `maxPages` at most: the memory section's
 * maximum is set (or lowered) to the cap. Shared, 64-bit and multiple memories are refused, as
 * is a memory that starts above the cap. A module without a memory section comes back unchanged.
 */
export function capMemory(bytes: Uint8Array, maxPages: number): Uint8Array {
  const bad = (why: string): never => {
    throw new ComputeError(`invalid module: ${why}`);
  };
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d)
    bad('not WebAssembly');
  let at = 8;
  const leb = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      if (at >= bytes.length) return bad('truncated');
      const byte = bytes[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return value;
    }
    return bad('integer too long');
  };
  while (at < bytes.length) {
    const sectionStart = at;
    const id = bytes[at++]!;
    const size = leb();
    const body = at;
    const end = body + size;
    if (end > bytes.length) bad('truncated section');
    if (id !== 5) {
      at = end;
      continue;
    }
    if (leb() !== 1) bad('a compute module defines exactly one memory');
    const flags = leb();
    if (flags > 1) bad('shared or 64-bit memory');
    const initial = leb();
    const maximum = flags === 1 ? leb() : Infinity;
    if (at !== end) bad('memory section size');
    if (initial > maxPages)
      throw new ComputeError(
        `module starts with ${kib(initial * PAGE)} of memory, above the ${kib(maxPages * PAGE)} limit`,
      );
    const content = [1, 1, ...encodeLeb(initial), ...encodeLeb(Math.min(maximum, maxPages))];
    const out = new Uint8Array(
      sectionStart + 1 + encodeLeb(content.length).length + content.length + bytes.length - end,
    );
    out.set(bytes.subarray(0, sectionStart));
    let w = sectionStart;
    for (const b of [5, ...encodeLeb(content.length), ...content]) out[w++] = b;
    out.set(bytes.subarray(end), w);
    return out;
  }
  // No memory of its own: nothing to cap, and the import and export checks refuse the module.
  return bytes;
}

function encodeLeb(value: number): number[] {
  const out: number[] = [];
  do {
    let byte = value & 0x7f;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    out.push(byte);
  } while (value);
  return out;
}

/** The indicator's input columns for bars `start`..`len`, back to back in its `inputs` order. */
function gather(indicator: IndicatorMeta, columns: InputColumns, len: number, start: number): Float64Array {
  const classic = INPUT_COLUMNS as readonly string[];
  if (columns instanceof Float64Array) {
    if (columns.length !== classic.length * len)
      throw new ComputeError('input must hold six columns of len bars', ERR_ARGUMENT);
    // The classic layout is already what an indicator reading exactly the six columns gets.
    if (
      start === 0 &&
      indicator.inputs.length === classic.length &&
      indicator.inputs.every((name, k) => name === classic[k])
    )
      return columns;
  }
  const missing = missingInputs(indicator, columns);
  if (missing.length) throw new ComputeError(`${indicator.id}: input ${missing.join(', ')} not provided`, ERR_ARGUMENT);
  const n = len - start;
  const out = new Float64Array(indicator.inputs.length * n);
  indicator.inputs.forEach((name, k) => {
    let column: ArrayLike<number>;
    if (columns instanceof Float64Array) {
      const at = classic.indexOf(name) * len;
      column = columns.subarray(at, at + len);
    } else column = columns[name]!;
    if (column.length !== len) throw new ComputeError(`input ${name}: expected ${len} values`, ERR_ARGUMENT);
    if (start === 0) out.set(column, k * n);
    else if (ArrayBuffer.isView(column)) out.set((column as Float64Array).subarray(start), k * n);
    else for (let i = 0; i < n; i += 1) out[k * n + i] = column[start + i]!;
  });
  return out;
}
