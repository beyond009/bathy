import { readFileSync } from 'node:fs';
import {
  capMemory,
  ComputeModule,
  createHandler,
  INPUT_COLUMNS,
  parseMeta,
  tailStart,
  windowBars,
  type IndicatorMeta,
  type ParamValues,
} from '../ts';

const builtin = () => readFileSync(new URL('../dist/chart_compute.wasm', import.meta.url));
const example = () => readFileSync(new URL('../dist/examples/orderflow.wasm', import.meta.url));

/** Deterministic random walk with every column the example module reads. */
function market(len: number): Record<string, Float64Array> {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const out: Record<string, Float64Array> = {};
  for (const name of [...INPUT_COLUMNS, 'buy_volume', 'sell_volume', 'open_interest'])
    out[name] = new Float64Array(len);
  let price = 100;
  let oi = 5000;
  for (let i = 0; i < len; i += 1) {
    const open = price;
    price *= 1 + (random() - 0.5) * 0.02;
    oi *= 1 + (random() - 0.5) * 0.01;
    out.time![i] = i * 60e6;
    out.open![i] = open;
    out.close![i] = price;
    out.high![i] = Math.max(open, price) * (1 + random() * 0.005);
    out.low![i] = Math.min(open, price) * (1 - random() * 0.005);
    out.volume![i] = 10 + random() * 90;
    out.buy_volume![i] = out.volume![i]! * random();
    out.sell_volume![i] = out.volume![i]! - out.buy_volume![i]!;
    out.open_interest![i] = oi;
  }
  return out;
}

const tail = (columns: Record<string, Float64Array>, start: number) =>
  Object.fromEntries(Object.entries(columns).map(([name, column]) => [name, column.subarray(start)]));

function expectSame(actual: Float64Array, expected: Float64Array, what: string) {
  expect(actual.length, what).toBe(expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    const [a, b] = [actual[i]!, expected[i]!];
    if (Number.isNaN(b)) expect(a, `${what} [${i}]`).toBeNaN();
    else expect(Math.abs(a - b), `${what} [${i}]: ${a} vs ${b}`).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(b)));
  }
}

/** Defaults, and every int parameter doubled (within its range). */
function paramSets(indicator: IndicatorMeta): ParamValues[] {
  const doubled: ParamValues = {};
  for (const p of indicator.params) if (p.kind === 'int') doubled[p.key] = Math.min(p.max, p.default * 2 + 1);
  return [{}, doubled];
}

describe('incremental compute', () => {
  const len = 600;
  const data = market(len);

  it.each([
    ['built-in', builtin],
    ['example', example],
  ])('a %s indicator gives the same newest values from a tail as from the whole history', async (_, wasm) => {
    const module = await ComputeModule.load(wasm());
    const windowed = module.meta.indicators.filter((i) => i.window);
    expect(windowed.length).toBeGreaterThan(2);
    for (const indicator of windowed)
      for (const params of paramSets(indicator)) {
        const full = module.compute(indicator.id, params, data, len);
        for (const from of [len - 1, len - 40]) {
          const what = `${indicator.id} ${JSON.stringify(params)} from ${from}`;
          const newest = module.compute(indicator.id, params, data, len, { from });
          // What a host sends when it ships only the bars the window needs.
          const start = tailStart(indicator, params, from, module.meta);
          expect(start, what).toBeGreaterThan(0);
          const shipped = module.compute(indicator.id, params, tail(data, start), len - start, { from: from - start });
          full.forEach((series, k) => {
            expectSame(newest[k]!, series.slice(from), what);
            expectSame(shipped[k]!, series.slice(from), `${what} (shipped)`);
          });
        }
      }
  });

  it('computes indicators without a window in full, and still returns only the newest values', async () => {
    const module = await ComputeModule.load(builtin());
    const ema = module.indicator('ema')!;
    expect(ema.window).toBeUndefined();
    expect(tailStart(ema, {}, len - 1, module.meta)).toBe(0);
    const full = module.compute('ema', {}, data, len)[0]!;
    expect(module.compute('ema', {}, data, len, { from: len - 3 })[0]).toEqual(full.slice(len - 3));
    expect(() => module.compute('ema', {}, data, len, { from: len + 1 })).toThrow(/from/);
  });

  it('works over the worker protocol', async () => {
    const handle = createHandler();
    await handle({
      type: 'load',
      id: 1,
      moduleId: 'builtin',
      source: { bytes: new Uint8Array(builtin()).slice().buffer },
    });
    const { response } = await handle({
      type: 'compute',
      id: 2,
      columns: data,
      len,
      jobs: [{ key: 'a', scriptId: 'builtin:sma', params: { length: 10 }, from: len - 2 }],
    });
    expect('results' in response && response.results[0]).toMatchObject({ key: 'a' });
    const result = 'results' in response ? response.results[0]! : null;
    expect(result && 'outputs' in result && result.outputs[0]!.length).toBe(2);
  });
});

describe('window meta', () => {
  const indicator = {
    id: 'x',
    name: 'X',
    short: 'X',
    category: 'trend',
    placement: 'overlay',
    params: [
      { key: 'n', label: 'N', kind: 'int', default: 3, min: 1, max: 9 },
      { key: 'k', label: 'K', kind: 'float', default: 1, min: 0, max: 2 },
    ],
    outputs: [{ key: 'a', label: 'A', style: 'line', color: '#000000' }],
  };
  const meta = (window: unknown, abi = 2) =>
    JSON.stringify({ abi, module: 'm', version: '1', indicators: [{ ...indicator, window }] });

  it('reads bars plus int parameters', () => {
    const parsed = parseMeta(meta({ bars: 1, params: ['n'] })).indicators[0]!;
    expect(parsed.window).toEqual({ bars: 1, params: ['n'] });
    expect(windowBars(parsed, { n: 5 })).toBe(6);
    expect(windowBars(parsed, {})).toBe(4);
    expect(windowBars({ ...parsed, window: undefined }, { n: 5 })).toBeNull();
  });

  it.each([
    ['in ABI 1', meta({ bars: 1 }, 1), /window needs ABI 2/],
    ['of no bars', meta({ bars: 0 }), /at least one bar/],
    ['naming a float parameter', meta({ params: ['k'] }), /not an int parameter/],
    ['naming an unknown parameter', meta({ params: ['z'] }), /not an int parameter/],
    ['of fractional bars', meta({ bars: 1.5 }), /whole number/],
    ['too long', meta({ bars: 100_000, params: ['n'] }), /above/],
  ])('rejects a window %s', (_, json, message) => {
    expect(() => parseMeta(json)).toThrow(message);
  });
});

describe('sandbox limits', () => {
  it('refuses a module above the size limit', async () => {
    await expect(ComputeModule.load(builtin(), { moduleBytes: 10_000 })).rejects.toThrow(/above the 10 KB limit/);
  });

  it('refuses a module whose memory starts above the memory limit', async () => {
    await expect(ComputeModule.load(builtin(), { memoryBytes: 65_536 })).rejects.toThrow(/starts with .* above/);
  });

  it('caps the memory section', () => {
    const capped = capMemory(new Uint8Array(builtin()), 100);
    const memory = (wasm: Uint8Array) => {
      // Walk the sections to the memory section (id 5) and return its body.
      let at = 8;
      const leb = () => {
        let value = 0;
        for (let shift = 0; ; shift += 7) {
          const byte = wasm[at++]!;
          value += (byte & 0x7f) * 2 ** shift;
          if (!(byte & 0x80)) return value;
        }
      };
      for (;;) {
        const id = wasm[at++]!;
        const size = leb();
        if (id === 5) {
          leb();
          const flags = leb();
          return { flags, initial: leb(), maximum: flags ? leb() : null };
        }
        at += size;
      }
    };
    expect(memory(new Uint8Array(builtin())).maximum).toBeNull();
    expect(memory(capped)).toMatchObject({ flags: 1, maximum: 100 });
    expect(() => capMemory(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 100)).toThrow(/not WebAssembly/);
  });

  it('fails a compute that needs more memory than the limit, and the next one runs', async () => {
    const module = await ComputeModule.load(builtin(), { memoryBytes: 3 * 1024 * 1024 });
    // The input fits, the indicator's own buffers do not: the module traps and is replaced.
    const len = 20_000;
    const data = market(len);
    expect(() => module.compute('ichimoku', {}, data, len)).toThrow(/crashed \(hit the 3 MB memory limit\)/);
    // Here the input alone is too large: the module's allocator refuses it.
    const big = market(100_000);
    expect(() => module.compute('ichimoku', {}, big, 100_000)).toThrow(/out of memory \(limit 3 MB\)/);
    const small = market(50);
    expect(module.compute('sma', { length: 5 }, small, 50)[0]![49]).toBeCloseTo(
      Array.from(small.close!.subarray(45)).reduce((a, b) => a + b) / 5,
    );
    // The same large compute runs once the limit allows it.
    const roomy = await ComputeModule.load(builtin());
    expect(roomy.compute('ichimoku', {}, big, 100_000)).toHaveLength(5);
  });
});
