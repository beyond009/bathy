import { Chart, gapsFromBars, SharedContext, type Candle, type Cell } from '../src';

const MIN = 60_000_000;
const root = document.getElementById('chart')!;
const stats = document.getElementById('stats')!;
const $ = (id: string) => document.getElementById(id) as HTMLButtonElement;

/** Deterministic PRNG so runs are comparable. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** When set, the newest generated bar opens here instead of at the current minute. */
let fixedEnd: number | null = null;

function generate(count: number) {
  const random = rng(7);
  const end = fixedEnd ?? Math.floor((Date.now() * 1000) / MIN) * MIN;
  const start = end - (count - 1) * MIN;
  const bars: Candle[] = [];
  const volume: { time: number; value: number; color: string }[] = [];
  let price = 60_000;
  let pv = 0;
  let vol = 0;
  const vwap: { time: number; value: number }[] = [];
  const cvd: { time: number; value: number }[] = [];
  const delta: { time: number; value: number; color: string }[] = [];
  let c = 0;
  for (let i = 0; i < count; i++) {
    const time = start + i * MIN;
    const open = price;
    price = Math.max(1000, price + (random() - 0.5) * 60 + Math.sin(i / 700) * 4);
    const high = Math.max(open, price) + random() * 25;
    const low = Math.min(open, price) - random() * 25;
    const v = 5 + random() * 40 * (1 + Math.abs(price - open) / 30);
    bars.push({ time, open, high, low, close: price });
    volume.push({ time, value: v, color: price >= open ? 'rgba(46,189,133,0.35)' : 'rgba(246,70,93,0.35)' });
    if (i % 1440 === 0) {
      pv = 0;
      vol = 0;
      vwap.push({ time, value: NaN });
    }
    pv += ((high + low + price) / 3) * v;
    vol += v;
    vwap.push({ time: time + MIN / 2, value: pv / vol });
    const d = ((price - open) / 30) * v * (0.6 + random() * 0.4);
    c += d;
    cvd.push({ time: time + MIN / 2, value: c });
    delta.push({ time, value: d, color: d >= 0 ? '#2ebd85' : '#f6465d' });
  }
  return { bars, volume, vwap, cvd, delta, start, end };
}

function footprintCells(bars: Candle[], random: () => number): Cell[] {
  const cells: Cell[] = [];
  const row = 5;
  for (const bar of bars) {
    for (let p = Math.floor(bar.low / row) * row; p < bar.high; p += row) {
      const sell = random() * 30;
      const buy = random() * 30;
      const max = 30;
      const mid = bar.time + MIN / 2;
      cells.push({
        x0: bar.time + MIN * 0.06,
        x1: mid - MIN * 0.03,
        y0: p,
        y1: p + row * 0.9,
        color: `rgba(246,70,93,${(0.15 + (0.75 * sell) / max).toFixed(2)})`,
        label: sell.toFixed(1),
        labelAlign: 'right',
      });
      cells.push({
        x0: mid + MIN * 0.03,
        x1: bar.time + MIN * 0.94,
        y0: p,
        y1: p + row * 0.9,
        color: `rgba(46,189,133,${(0.15 + (0.75 * buy) / max).toFixed(2)})`,
        label: buy.toFixed(1),
        labelAlign: 'left',
      });
    }
  }
  return cells;
}

function heatmap(bars: Candle[], columns: number, rows: number, row: number) {
  const random = rng(3);
  const tail = bars.slice(-columns);
  const values = new Float32Array(columns * rows);
  const mid = tail.reduce((s, b) => s + b.close, 0) / tail.length;
  const base = Math.floor((mid - (rows * row) / 2) / row) * row;
  const walls = Array.from({ length: 24 }, () => ({
    at: Math.floor(random() * rows),
    size: 50 + random() * 400,
    life: Math.floor(random() * columns),
  }));
  tail.forEach((bar, c) => {
    for (let r = 0; r < rows; r++) {
      const price = base + r * row;
      const distance = Math.abs(price - bar.close) / row;
      let v = distance < 1 ? 0 : (40 / (1 + distance * 0.08)) * (0.4 + random());
      for (const w of walls) if (w.at === r && c <= w.life) v += w.size;
      values[c * rows + r] = v;
    }
  });
  return { time: tail[0]!.time, columnWidth: MIN, price: base, rowHeight: row, columns: tail.length, rows, values };
}

let chart: Chart | null = null;
/** Stock-market hours: weekdays 14:30–21:00 UTC; the rest is left out of the axis. */
let sessions = false;
/** Draw through the page's shared WebGL context instead of one of the chart's own. */
let shared = false;
const DAY = 1440 * MIN;
const inSession = (t: number) => {
  const weekday = new Date(t / 1000).getUTCDay();
  const minute = (((t % DAY) + DAY) % DAY) / MIN;
  return weekday !== 0 && weekday !== 6 && minute >= 870 && minute < 1260;
};
let liveTimer: ReturnType<typeof setInterval> | null = null;

function build(count: number) {
  chart?.destroy();
  if (liveTimer) clearInterval(liveTimer);
  liveTimer = null;
  $('live').setAttribute('aria-pressed', 'false');
  const t0 = performance.now();
  const data = generate(count);
  const heatBars = data.bars;
  if (sessions) {
    const open = (t: number) => inSession(Math.floor(t / MIN) * MIN);
    data.bars = data.bars.filter((b) => open(b.time));
    data.volume = data.volume.filter((p) => open(p.time));
    data.vwap = data.vwap.filter((p) => open(p.time));
    data.cvd = data.cvd.filter((p) => open(p.time));
    data.delta = data.delta.filter((p) => open(p.time));
  }
  const chartInstance = new Chart(root, {
    earliest: data.start,
    minSpan: 10 * MIN,
    maxSpan: 1000 * 24 * 60 * MIN,
    context: shared ? SharedContext.page() : undefined,
  });
  chart = chartInstance;
  const main = chartInstance.main;
  const heat = main.addHeatmap({ opacity: 0.85 });
  // Built over every minute: with sessions on, its closed-hours columns fall inside the gaps.
  const grid = heatmap(heatBars, Math.min(2000, count), 400, 5);
  heat.setGrid(grid);
  const volume = main.addHistogram({ interval: MIN, scaleId: 'volume' });
  main.scale('volume', { top: 0.82, bottom: 0 });
  volume.setData(data.volume);
  const candles = main.addCandles({ interval: MIN });
  const fpBars = data.bars.slice(-60);
  candles.setData(data.bars.map((b, i) => (i >= data.bars.length - 60 ? { ...b, bodyWidth: 3 } : b)));
  const cells = main.addCells({ fontSize: 10 });
  cells.setData(footprintCells(fpBars, rng(11)));
  const vwap = main.addLine({ color: '#f5b83d', width: 1.6, maxGap: 2 * MIN, axisLabel: true });
  vwap.setData(data.vwap);
  const flow = chartInstance.addPane({ weight: 1, id: 'flow' });
  const deltaBars = flow.addHistogram({ interval: MIN, scaleId: 'delta' });
  flow.scale('delta', { top: 0.55, bottom: 0 });
  deltaBars.setData(data.delta);
  const cvd = flow.addLine({ color: '#60a5fa', width: 1.4, axisLabel: true });
  cvd.setData(data.cvd);
  if (sessions)
    chartInstance.setTimeGaps(
      gapsFromBars(
        data.bars.map((b) => b.time),
        MIN,
      ),
    );
  chartInstance.setVisibleRange({ from: data.end - 300 * MIN, to: data.end + 20 * MIN });
  chartInstance.scrollToLatest();
  const built = performance.now() - t0;

  let frames = 0;
  let last = performance.now();
  let fps = 0;
  const tick = () => {
    if (chart !== chartInstance) return;
    frames++;
    const now = performance.now();
    if (now - last >= 500) {
      fps = (frames * 1000) / (now - last);
      frames = 0;
      last = now;
    }
    stats.textContent = `${count.toLocaleString()} bars · build ${built.toFixed(0)} ms · frame CPU ${chartInstance.stats.frameMs.toFixed(2)} ms · ${chartInstance.stats.frames} frames · rAF ${fps.toFixed(0)} fps${chartInstance.isFollowing ? ' · following' : ''}`;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  $('latest').onclick = () => chartInstance.scrollToLatest();
  $('footprint').onclick = () => chartInstance.setVisibleRange({ from: data.end - 24 * MIN, to: data.end + 2 * MIN });
  $('live').onclick = () => {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
      $('live').setAttribute('aria-pressed', 'false');
      return;
    }
    $('live').setAttribute('aria-pressed', 'true');
    const random = rng(99);
    let bar = { ...data.bars.at(-1)! };
    let ticks = 0;
    liveTimer = setInterval(() => {
      ticks++;
      if (ticks % 50 === 0) {
        bar = { time: bar.time + MIN, open: bar.close, high: bar.close, low: bar.close, close: bar.close };
      }
      bar.close += (random() - 0.5) * 12;
      bar.high = Math.max(bar.high, bar.close);
      bar.low = Math.min(bar.low, bar.close);
      candles.update(bar);
      volume.update({
        time: bar.time,
        value: 10 + (ticks % 50),
        color: bar.close >= bar.open ? 'rgba(46,189,133,0.35)' : 'rgba(246,70,93,0.35)',
      });
      const values = new Float32Array(grid.rows);
      for (let r = 0; r < grid.rows; r++)
        values[r] = Math.abs(grid.price + r * 5 - bar.close) < 5 ? 0 : 30 * random() + (r % 37 === 0 ? 300 : 0);
      // A new bar starts a new heat column (the oldest drops off); within a bar the column updates.
      if (ticks % 50 === 0) heat.appendColumn(values);
      else heat.setColumn(grid.columns - 1, values);
    }, 100);
  };
  $('bench').onclick = () => runBenchmark(chartInstance);
  $('wide').onclick = () => {
    const total = data.end - data.start;
    chartInstance.setVisibleRange({ from: data.start + total * 0.3, to: data.end });
    requestAnimationFrame(() => runBenchmark(chartInstance, 0.001));
  };
}

/** Pan across the history for 300 frames (`rate` of the span per frame) and report frame intervals. */
function runBenchmark(c: Chart, rate = 0.02) {
  const start = c.getVisibleRange();
  const span = start.to - start.from;
  const intervals: number[] = [];
  const cpu: number[] = [];
  let i = 0;
  let last = performance.now();
  const step = () => {
    const now = performance.now();
    if (i > 0) {
      intervals.push(now - last);
      cpu.push(c.stats.frameMs);
    }
    last = now;
    if (i++ >= 300) {
      const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
      const p = (xs: number[], q: number) => sorted(xs)[Math.floor(xs.length * q)]!.toFixed(2);
      const result = {
        frameP50: p(intervals, 0.5),
        frameP95: p(intervals, 0.95),
        cpuP50: p(cpu, 0.5),
        cpuP95: p(cpu, 0.95),
        dropped: intervals.filter((x) => x > 20).length,
      };
      console.log('BENCH ' + JSON.stringify(result));
      (window as unknown as { benchResult: unknown }).benchResult = result;
      document.getElementById('bench')!.textContent =
        `Benchmark: frame p50 ${result.frameP50} / p95 ${result.frameP95} ms · CPU p95 ${result.cpuP95} ms · dropped ${result.dropped}/300`;
      c.setVisibleRange(start);
      return;
    }
    const shift = -i * span * rate;
    c.setVisibleRange({ from: start.from + shift, to: start.to + shift });
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

$('sessions').onclick = () => {
  sessions = !sessions;
  $('sessions').setAttribute('aria-pressed', String(sessions));
  build(Number(select.value));
};
const select = document.getElementById('bars') as HTMLSelectElement;
select.onchange = () => build(Number(select.value));
build(Number(select.value));
/** A second chart through the shared context, larger than the first, so the shared canvas grows. */
function second(): Chart {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:0;top:0;width:1400px;height:900px;visibility:hidden';
  document.body.appendChild(box);
  const other = new Chart(box, { context: SharedContext.page() });
  const data = generate(2000);
  other.main.addCandles({ interval: MIN, upColor: '#5b9cf6' }).setData(data.bars);
  return other;
}

(window as unknown as { demo: unknown }).demo = {
  build,
  chart: () => chart,
  setShared: (on: boolean) => (shared = on),
  setEnd: (micros: number | null) => (fixedEnd = micros),
  second,
};
