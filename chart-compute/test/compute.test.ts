import { readFileSync } from 'node:fs';
import {
  BUILTIN_META,
  ComputeClient,
  ComputeModule,
  createHandler,
  encodeParams,
  missingInputs,
  outputShift,
  paramSummary,
  parseMeta,
  resolveParams,
  splitScriptId,
  type WorkerRequest,
  type WorkerResponse,
} from '../ts';

const wasm = () => readFileSync(new URL('../dist/chart_compute.wasm', import.meta.url));
const bytes = (): ArrayBuffer => new Uint8Array(wasm()).slice().buffer;

/** Six columns back to back for a simple rising series. */
function columns(close: number[]) {
  const len = close.length;
  const out = new Float64Array(6 * len);
  close.forEach((c, i) => {
    out[i] = i * 60e6;
    out[len + i] = c;
    out[2 * len + i] = c + 1;
    out[3 * len + i] = c - 1;
    out[4 * len + i] = c;
    out[5 * len + i] = 10;
  });
  return out;
}

describe('built-in module', () => {
  it('describes every indicator through a valid meta', async () => {
    const module = await ComputeModule.load(wasm());
    expect(module.meta.module).toBe('builtin');
    expect(module.meta.indicators.map((i) => i.id)).toEqual([
      'sma',
      'ema',
      'wma',
      'bb',
      'kc',
      'dc',
      'rsi',
      'macd',
      'stoch',
      'stochrsi',
      'atr',
      'cci',
      'mfi',
      'obv',
      'willr',
      'adx',
      'hma',
      'vwma',
      'supertrend',
      'aroon',
      'roc',
      'mom',
      'ao',
      'bbpct',
      'bbw',
      'hv',
      'cmf',
      'ad',
      'psar',
      'ichimoku',
    ]);
    expect(module.indicator('rsi')).toMatchObject({ placement: 'pane', range: { min: 0, max: 100 } });
    // The synchronously imported copy is generated from this very module.
    expect(BUILTIN_META).toEqual(module.meta);
  });

  it('computes through the ABI with NaN warm-up and no leaked memory', async () => {
    const module = await ComputeModule.load(wasm());
    const close = Array.from({ length: 50 }, (_, i) => 100 + i);
    const [sma] = module.compute('sma', { length: 5 }, columns(close), close.length);
    expect(Number.isNaN(sma![3]!)).toBe(true);
    expect(sma![4]).toBe(102);
    const memory = (module as unknown as { exports: { memory: WebAssembly.Memory } }).exports.memory.buffer.byteLength;
    for (let i = 0; i < 200; i += 1) module.compute('macd', undefined, columns(close), close.length);
    expect((module as unknown as { exports: { memory: WebAssembly.Memory } }).exports.memory.buffer.byteLength).toBe(
      memory,
    );
    const [hist, line, signal] = module.compute('macd', undefined, columns(close), close.length);
    expect(hist![49]).toBeCloseTo(line![49]! - signal![49]!, 12);
  });

  it('takes named columns, and says which are missing', async () => {
    const module = await ComputeModule.load(wasm());
    const close = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i / 3) * 5);
    const classic = columns(close);
    const len = close.length;
    const named = Object.fromEntries(
      ['time', 'open', 'high', 'low', 'close', 'volume'].map((name, k) => [
        name,
        classic.slice(k * len, (k + 1) * len),
      ]),
    );
    expect(module.compute('rsi', undefined, named, len)).toEqual(module.compute('rsi', undefined, classic, len));
    const sma = module.indicator('sma')!;
    expect(missingInputs(sma, named)).toEqual([]);
    const noVolume = { ...named };
    delete noVolume.volume;
    expect(missingInputs(sma, noVolume)).toEqual(['volume']);
    expect(() => module.compute('sma', undefined, noVolume, len)).toThrow(/input volume not provided/);
    expect(() => module.compute('sma', undefined, { ...named, close: [1, 2] }, len)).toThrow(
      /input close: expected 40/,
    );
  });

  it('rejects unknown indicators and wrong input sizes', async () => {
    const module = await ComputeModule.load(wasm());
    expect(() => module.compute('nope', undefined, columns([1]), 1)).toThrow(/unknown indicator/);
    expect(() => module.compute('sma', undefined, new Float64Array(5), 1)).toThrow(/six columns/);
  });

  it('refuses modules that import anything', async () => {
    // A minimal module importing m.f: () => ().
    const importing = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 109, 1, 102, 0, 0]);
    await expect(ComputeModule.load(importing)).rejects.toThrow(/must be pure/);
  });
});

describe('a third-party module (examples/orderflow, built with the Rust SDK)', () => {
  const example = () => readFileSync(new URL('../dist/examples/orderflow.wasm', import.meta.url));
  const flow = { buy_volume: [3, 1, Number.NaN, 2], sell_volume: [1, 2, 1, 1] };

  it('loads with ABI 2 and its named inputs', async () => {
    const module = await ComputeModule.load(example());
    expect(module.meta.abi).toBe(2);
    expect(module.indicator('cvd')!.inputs).toEqual(['buy_volume', 'sell_volume']);
    expect(module.indicator('oi-price')!.inputs).toEqual(['close', 'open_interest']);
  });

  it('computes from the columns it asks for', async () => {
    const module = await ComputeModule.load(example());
    const [delta] = module.compute('delta', undefined, flow, 4);
    expect(Array.from(delta!.subarray(0, 2))).toEqual([2, -1]);
    const [cvd] = module.compute('cvd', { reset: 0 }, { ...flow, close: [1, 2, 3, 4] }, 4);
    expect(Array.from(cvd!)).toEqual([2, 1, Number.NaN, 2]);
  });

  it('signals with markers and colours bars', async () => {
    const module = await ComputeModule.load(example());
    expect(module.indicator('absorption')!.outputs[0]).toMatchObject({ style: 'markers', text: 'Abs' });
    expect(module.indicator('imbalance-bars')!.outputs[0]!.colors).toEqual(['#00c2ff', '#ff6bd6']);
    const [sides] = module.compute(
      'imbalance-bars',
      { ratio: 3 },
      { buy_volume: [9, 1, 1], sell_volume: [1, 9, 1] },
      3,
    );
    expect(Array.from(sides!)).toEqual([0, 1, Number.NaN]);
  });

  it('is not run on the classic columns, which lack order flow', async () => {
    const module = await ComputeModule.load(example());
    expect(missingInputs(module.indicator('cvd')!, columns([1, 2]))).toEqual(['buy_volume', 'sell_volume']);
    expect(() => module.compute('cvd', undefined, columns([1, 2]), 2)).toThrow(
      /input buy_volume, sell_volume not provided/,
    );
  });

  it('runs beside the built-in module in the worker', async () => {
    const handle = createHandler();
    await handle({ type: 'load', id: 1, moduleId: 'builtin', source: { bytes: bytes() } });
    await handle({
      type: 'load',
      id: 2,
      moduleId: 'orderflow',
      source: { bytes: new Uint8Array(example()).slice().buffer },
    });
    const close = [10, 11, 12, 13];
    const named = { ...flow, time: [0, 1, 2, 3], open: close, high: close, low: close, close, volume: [1, 1, 1, 1] };
    const { response } = await handle({
      type: 'compute',
      id: 3,
      columns: named,
      len: 4,
      jobs: [
        { key: 'a', scriptId: 'builtin:sma', params: { length: 2 } },
        { key: 'b', scriptId: 'orderflow:delta' },
        { key: 'c', scriptId: 'orderflow:oi-price' },
      ],
    });
    if (!response.ok || !('results' in response)) throw new Error('compute failed');
    const [a, b, c] = response.results;
    expect('outputs' in a! && Array.from(a.outputs[0]!).slice(1)).toEqual([10.5, 11.5, 12.5]);
    expect('outputs' in b! && b.outputs[0]![0]).toBe(2);
    expect(c).toEqual({ key: 'c', error: 'oi-price: input open_interest not provided' });
  });
});

describe('meta validation', () => {
  const valid = {
    abi: 1,
    module: 'community',
    version: '1.0',
    sources: ['close'],
    indicators: [
      {
        id: 'x',
        name: 'X',
        short: 'X',
        category: 'trend',
        placement: 'overlay',
        params: [{ key: 'n', label: 'N', kind: 'int', default: 3, min: 1, max: 9 }],
        outputs: [
          { key: 'a', label: 'A', style: 'line', color: '#AABBCC' },
          { key: 'b', label: 'B', style: 'line', color: '#000000' },
        ],
        fills: [{ from: 'a', to: 'b', color: '#ffffff', opacity: 2 }],
      },
    ],
  };
  it('accepts a well-formed module and normalises it', () => {
    const meta = parseMeta(JSON.stringify(valid));
    expect(meta.indicators[0]!.outputs[0]!.color).toBe('#aabbcc');
    expect(meta.indicators[0]!.fills![0]!.opacity).toBe(1);
    expect(meta.indicators[0]!.inputs).toEqual(['time', 'open', 'high', 'low', 'close', 'volume']);
  });
  it('reads markers and bar colours', () => {
    const withOutputs = (outputs: unknown[], fills?: unknown[]) =>
      JSON.stringify({ ...valid, indicators: [{ ...valid.indicators[0], outputs, fills }] });
    const markers = { key: 'm', label: 'M', style: 'markers', color: '#00ff00', text: 'Buy', negativeText: 'Sell' };
    const bars = { key: 'b', label: 'B', style: 'barColor', color: '#000000', colors: ['#FF0000', '#00ff00'] };
    const out = parseMeta(withOutputs([markers, bars])).indicators[0]!.outputs;
    expect(out[0]).toMatchObject({ style: 'markers', text: 'Buy', negativeText: 'Sell' });
    expect(out[1]!.colors).toEqual(['#ff0000', '#00ff00']);
    expect(() => parseMeta(withOutputs([{ ...markers, text: 'a long marker text' }]))).toThrow(/at most 12/);
    expect(() => parseMeta(withOutputs([{ ...bars, colors: undefined }]))).toThrow(/list colors/);
    expect(() => parseMeta(withOutputs([{ ...bars, colors: [] }]))).toThrow(/at least one colour/);
    expect(() => parseMeta(withOutputs([{ ...markers, style: 'line' }]))).toThrow(/text is for markers/);
    const line = { key: 'l', label: 'L', style: 'line', color: '#ffffff' };
    expect(() =>
      parseMeta(withOutputs([line, markers], [{ from: 'l', to: 'm', color: '#ffffff', opacity: 0.2 }])),
    ).toThrow(/fills join/);
  });

  it('reads named inputs in ABI 2', () => {
    const v2 = (inputs: unknown) =>
      JSON.stringify({ ...valid, abi: 2, indicators: [{ ...valid.indicators[0], inputs }] });
    expect(parseMeta(v2(['close', 'buy_volume'])).indicators[0]!.inputs).toEqual(['close', 'buy_volume']);
    expect(parseMeta(JSON.stringify({ ...valid, abi: 2 })).indicators[0]!.inputs).toHaveLength(6);
    expect(() => parseMeta(v2([]))).toThrow(/at least one input/);
    expect(() => parseMeta(v2(['close', 'close']))).toThrow(/duplicate inputs/);
    expect(() => parseMeta(v2(['Close']))).toThrow(/invalid input name/);
    expect(() => parseMeta(v2(Array.from({ length: 17 }, (_, i) => `c${i}`)))).toThrow(/at most 16/);
  });
  it.each([
    ['wrong abi', { ...valid, abi: 3 }, /abi/],
    ['inputs in ABI 1', { ...valid, indicators: [{ ...valid.indicators[0], inputs: ['close'] }] }, /inputs need ABI 2/],
    [
      'bad colour',
      {
        ...valid,
        indicators: [{ ...valid.indicators[0], outputs: [{ key: 'a', label: 'A', style: 'line', color: 'red' }] }],
      },
      /#rrggbb/,
    ],
    [
      'fill to nowhere',
      {
        ...valid,
        indicators: [{ ...valid.indicators[0], fills: [{ from: 'a', to: 'zzz', color: '#ffffff', opacity: 0.1 }] }],
      },
      /reference outputs/,
    ],
    [
      'default out of range',
      {
        ...valid,
        indicators: [
          { ...valid.indicators[0], params: [{ key: 'n', label: 'N', kind: 'int', default: 99, min: 1, max: 9 }] },
        ],
      },
      /default outside/,
    ],
    ['script-like id', { ...valid, indicators: [{ ...valid.indicators[0], id: '<script>' }] }, /invalid id/],
    [
      'unknown style',
      {
        ...valid,
        indicators: [
          { ...valid.indicators[0], outputs: [{ key: 'a', label: 'A', style: 'area', color: '#000000' }], fills: [] },
        ],
      },
      /expected one of line, histogram, dots, markers, barColor/,
    ],
    [
      'fractional offset',
      {
        ...valid,
        indicators: [
          {
            ...valid.indicators[0],
            outputs: [{ key: 'a', label: 'A', style: 'line', color: '#000000', offset: { bars: 1.5 } }],
            fills: [],
          },
        ],
      },
      /whole number/,
    ],
    [
      'offset by a missing parameter',
      {
        ...valid,
        indicators: [
          {
            ...valid.indicators[0],
            outputs: [{ key: 'a', label: 'A', style: 'line', color: '#000000', offset: { bars: 0, param: 'zz' } }],
            fills: [],
          },
        ],
      },
      /int parameter/,
    ],
    [
      'a fill across offsets',
      {
        ...valid,
        indicators: [
          {
            ...valid.indicators[0],
            outputs: [
              { key: 'a', label: 'A', style: 'line', color: '#000000', offset: { bars: 2 } },
              { key: 'b', label: 'B', style: 'line', color: '#000000' },
            ],
          },
        ],
      },
      /same offset/,
    ],
  ])('rejects %s', (_, meta, message) => {
    expect(() => parseMeta(JSON.stringify(meta))).toThrow(message);
  });
  it('reads offsets that follow a parameter', async () => {
    const module = await ComputeModule.load(wasm());
    const ichimoku = module.indicator('ichimoku')!;
    const params = resolveParams(ichimoku, { displacement: 30 }, module.meta.sources);
    expect(ichimoku.outputs.map((o) => outputShift(o, params))).toEqual([0, 0, -29, 29, 29]);
    expect(ichimoku.fills).toEqual([{ from: 'leadA', to: 'leadB', color: '#86efac', opacity: 0.12, twoTone: true }]);
    expect(module.indicator('psar')!.outputs[0]!.style).toBe('dots');
  });
});

describe('parameters', () => {
  it('fills defaults, clamps, rounds and encodes sources by index', async () => {
    const module = await ComputeModule.load(wasm());
    const bb = module.indicator('bb')!;
    expect(resolveParams(bb, { length: 2.6, mult: 99, source: 'evil' }, module.meta.sources)).toEqual({
      source: 'close',
      length: 3,
      mult: 10,
    });
    expect(Array.from(encodeParams(bb, { source: 'hlc3' }, module.meta))).toEqual([5, 20, 2]);
    expect(paramSummary(bb, { source: 'hlc3' }, module.meta.sources)).toBe('BB hlc3 20 2');
    expect(paramSummary(module.indicator('rsi')!, undefined, module.meta.sources)).toBe('RSI 14');
  });
  it('splits script ids', () => {
    expect(splitScriptId('builtin:rsi')).toEqual({ moduleId: 'builtin', indicatorId: 'rsi' });
    expect(splitScriptId('community:alice/trend@1.2:ema')).toEqual({
      moduleId: 'community',
      indicatorId: 'alice/trend@1.2:ema',
    });
    expect(splitScriptId('rsi')).toBeNull();
  });
});

describe('worker protocol and client', () => {
  /** A Worker stand-in running the real handler in order (like worker.ts), optionally never answering. */
  function fakeWorker(stall = () => false) {
    const handle = createHandler(() => Promise.resolve(bytes()));
    let queue: Promise<void> = Promise.resolve();
    const worker = {
      onmessage: null as ((event: MessageEvent<WorkerResponse>) => void) | null,
      terminated: false,
      postMessage(request: WorkerRequest) {
        if (stall()) return;
        queue = queue
          .then(() => handle(request))
          .then(({ response }) => {
            if (!worker.terminated) worker.onmessage?.({ data: response } as MessageEvent<WorkerResponse>);
          });
      },
      terminate() {
        worker.terminated = true;
      },
    };
    return worker;
  }

  it('loads a module and isolates failing jobs', async () => {
    const client = new ComputeClient({ createWorker: () => fakeWorker() });
    const meta = await client.loadModule('builtin', { url: 'builtin.wasm' });
    expect(meta.indicators).toHaveLength(30);
    const close = Array.from({ length: 40 }, (_, i) => 10 + i);
    const results = await client.compute(columns(close), close.length, [
      { key: 'a', scriptId: 'builtin:rsi' },
      { key: 'b', scriptId: 'builtin:nope' },
      { key: 'c', scriptId: 'other:rsi' },
    ]);
    expect('outputs' in results[0]! && results[0].outputs[0]![39]).toBe(100);
    expect((results[1] as { error: string }).error).toMatch(/unknown indicator/);
    expect((results[2] as { error: string }).error).toMatch(/not loaded/);
    client.dispose();
  });

  it('restarts a stuck worker and reloads its modules', async () => {
    let stalls = 0;
    const workers: ReturnType<typeof fakeWorker>[] = [];
    // The first worker answers the load, then hangs on everything else.
    const client = new ComputeClient({
      timeoutMs: 50,
      createWorker: () => {
        const index = workers.length;
        const w = fakeWorker(() => index === 0 && stalls++ > 0);
        workers.push(w);
        return w;
      },
    });
    await client.loadModule('builtin', { url: 'builtin.wasm' });
    const close = Array.from({ length: 20 }, (_, i) => i);
    await expect(client.compute(columns(close), close.length, [{ key: 'a', scriptId: 'builtin:sma' }])).rejects.toThrow(
      /timed out/,
    );
    expect(workers[0]!.terminated).toBe(true);
    const results = await client.compute(columns(close), close.length, [{ key: 'a', scriptId: 'builtin:sma' }]);
    expect(workers).toHaveLength(2);
    expect('outputs' in results[0]!).toBe(true);
    client.dispose();
  });
});
