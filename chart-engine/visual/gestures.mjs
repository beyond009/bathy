// Drives the engine demo (a static build, see build.mjs) through mouse, wheel and touch gestures with
// the page clock frozen, and returns a hash of the chart's pixels after each step.
// No flick: its speed comes from real event timestamps (test/input.test.ts covers it).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const launch = () =>
  chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function open(browser, dist, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    hasTouch: true,
    deviceScaleFactor: 1,
    ...options,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.route('http://demo.local/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(dist, path === '/' ? 'index.html' : path);
    return existsSync(file)
      ? route.fulfill({
          status: 200,
          contentType: types[extname(file)] ?? 'application/octet-stream',
          body: readFileSync(file),
        })
      : route.fulfill({ status: 404, body: '' });
  });
  return { context, page, errors };
}

/** @returns {Promise<{ steps: { label: string; hash: string }[]; errors: string[] }>} */
export async function gestures(dist) {
  const browser = await launch();
  const { context, page, errors } = await open(browser, dist);
  // A frozen clock: the same bars, the same bar-close countdown, and animations that advance only in `settle`.
  const T = Date.UTC(2026, 10, 20, 12, 0, 30);
  await page.clock.install({ time: T });
  await page.clock.pauseAt(T + 1000);
  await page.goto('http://demo.local/');
  await page.selectOption('#bars', '10000');
  // Let the newest bar close: its countdown on the price axis would otherwise change with every step.
  await page.clock.runFor(61_000);
  const chart = page.locator('#chart');
  const box = await chart.boundingBox();
  const at = (x, y) => [box.x + x, box.y + y];
  const W = box.width;
  const H = box.height;
  const plotW = W - 72;
  const timeY = H - 12;
  const settle = async () => {
    for (let i = 0; i < 8; i++) await page.clock.runFor(250);
  };
  const steps = [];
  const shot = async (label) => {
    await settle();
    const png = await chart.screenshot();
    // VISUAL_SHOTS=<dir> keeps each step's picture there, for looking at a change by eye.
    if (process.env.VISUAL_SHOTS)
      await writeFile(`${process.env.VISUAL_SHOTS}/${String(steps.length + 1).padStart(2, '0')} ${label}.png`, png);
    steps.push({ label, hash: createHash('sha256').update(png).digest('hex').slice(0, 16) });
  };
  const drag = async (from, to, steps = 6) => {
    await page.mouse.move(...at(...from));
    await page.mouse.down();
    for (let i = 1; i <= steps; i++)
      await page.mouse.move(
        ...at(from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps),
      );
    await page.waitForTimeout(150); // rest before the release: no flick
    await page.mouse.up();
  };
  const wheel = async (p, dx, dy, key) => {
    await page.mouse.move(...at(...p));
    if (key) await page.keyboard.down(key);
    await page.mouse.wheel(dx, dy);
    if (key) await page.keyboard.up(key);
  };
  // The separator is where the cursor turns into a row resize.
  const separatorY = async () => {
    for (let y = 100; y < H - 30; y += 1) {
      await page.mouse.move(...at(300, y));
      if (
        (await page
          .locator('#chart canvas')
          .last()
          .evaluate((el) => el.style.cursor)) === 'row-resize'
      )
        return y + 1;
    }
    return null;
  };

  await shot('loaded, following');
  await drag([600, 200], [350, 200]);
  await shot('drag the plot left');
  await drag([600, 200], [700, 290]);
  await shot('drag the plot down and right (price scale goes manual)');
  await page.mouse.move(...at(-50, -20));
  await shot('pointer away');
  await wheel([400, 200], 0, 400);
  await shot('wheel out at x=400');
  await wheel([800, 200], 0, -700);
  await shot('wheel in at x=800');
  await wheel([500, 200], 0, -40, 'Control');
  await shot('ctrl wheel (trackpad pinch)');
  await wheel([500, 200], 300, 0);
  await shot('sideways wheel');
  await wheel([500, 200], 0, 500, 'Shift');
  await shot('shift wheel: nothing');
  await wheel([plotW + 30, 200], 0, 250);
  await shot('wheel on the price axis');
  await drag([plotW + 30, 150], [plotW + 30, 260]);
  await shot('drag the price axis');
  await drag([500, timeY], [380, timeY]);
  await shot('drag the time axis');
  const sep = await separatorY();
  if (sep === null) errors.push('no pane separator found');
  if (sep !== null) {
    await drag([300, sep], [300, sep - 90]);
    await shot('drag the separator up');
  }
  await page.mouse.dblclick(...at(500, 200));
  await shot('double click the plot (auto-fit)');
  await page.mouse.dblclick(...at(plotW + 30, H - 80));
  await shot('double click the lower price axis');
  await page.mouse.move(...at(420, 260));
  await shot('crosshair at 420,260');
  await page.mouse.move(...at(420, H - 80));
  await shot('crosshair in the lower pane');
  await page.mouse.dblclick(...at(500, timeY));
  await shot('double click the time axis (back to latest)');
  await page.mouse.click(...at(300, 220));
  await shot('click');
  await page.mouse.move(...at(-50, -20));
  await shot('pointer away, again');

  // Touch: a pan, a long press that becomes a crosshair, a tap that puts it away, a pinch.
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([x, y], id) => ({ x: box.x + x, y: box.y + y, id })),
    });
  await touch('touchStart', [[600, 200]]);
  for (const x of [570, 520, 460, 400]) await touch('touchMove', [[x, 200]]);
  await page.waitForTimeout(150);
  await touch('touchEnd', []);
  await shot('finger pan');
  await touch('touchStart', [[500, 220]]);
  await page.clock.runFor(600);
  await shot('long press: crosshair');
  await touch('touchMove', [[380, 300]]);
  await shot('held finger moves the crosshair');
  await touch('touchEnd', []);
  await shot('finger lifted: crosshair stays');
  await touch('touchStart', [[700, 150]]);
  await touch('touchEnd', []);
  await shot('tap: crosshair gone');
  await touch('touchStart', [[450, 250]]);
  await touch('touchStart', [
    [450, 250],
    [650, 250],
  ]);
  await touch('touchMove', [
    [380, 250],
    [720, 250],
  ]);
  await touch('touchMove', [
    [330, 250],
    [830, 250],
  ]);
  await shot('pinch out');
  await touch('touchMove', [
    [480, 250],
    [620, 250],
  ]);
  await shot('pinch in');
  await touch('touchEnd', [[480, 250]]);
  await touch('touchMove', [[300, 250]]);
  await touch('touchEnd', []);
  await shot('fingers lifted one by one');
  // A heat map larger than the GPU's texture size is drawn in tiles: forcing tiny tiles must not
  // change a pixel (the demo grid, 2 000 × 400, becomes 16 × 4 tiles of at most 128 texels).
  await shot('heat map, one texture');
  await page.evaluate(() => {
    const layer = window.demo.chart().main.layers.find((l) => l.texture && l.grid);
    layer.texture.maxSize = 128;
    layer.setGrid(layer.grid);
  });
  await shot('heat map in tiles');
  // Live columns appended to a ring (wrapping across those tiles) draw as the same grid set whole.
  await page.evaluate(() => {
    const layer = window.demo.chart().main.layers.find((l) => l.texture && l.grid);
    if (!layer.appendColumn) return; // an older build (visual:compare against a ref without it)
    const rows = layer.grid.rows;
    // A fixed colour scale: 'auto' recomputes its percentile on setGrid but only rises on appends.
    layer.setStyle({ max: 200 });
    for (let c = 0; c < 300; c++) {
      const values = new Float32Array(rows);
      for (let r = 0; r < rows; r++) values[r] = ((c * 7 + r * 3) % 50) + (r % 37 === 0 ? 300 : 0);
      layer.appendColumn(values);
    }
  });
  await shot('heat map ring, appended');
  await page.evaluate(() => {
    const layer = window.demo.chart().main.layers.find((l) => l.texture && l.grid);
    if (!layer.appendColumn) return;
    const { columns, rows } = layer.grid;
    const values = new Float32Array(columns * rows);
    for (let c = 0; c < columns; c++)
      values.set(
        layer.grid.values.subarray(((c + layer.ring) % columns) * rows, (((c + layer.ring) % columns) + 1) * rows),
        c * rows,
      );
    layer.setGrid({ ...layer.grid, values });
  });
  await shot('heat map ring, set whole');
  // Half an hour left out of every two across the view: bars on either side meet.
  await page.evaluate(() => {
    const c = window.demo.chart();
    if (!c.setTimeGaps) return;
    const { from, to } = c.getVisibleRange();
    const HOUR = 3_600_000_000;
    const gaps = [];
    for (let t = Math.floor(from / (2 * HOUR)) * 2 * HOUR; t < to; t += 2 * HOUR)
      gaps.push({ from: t, to: t + HOUR / 2 });
    c.setTimeGaps(gaps);
  });
  await shot('time gaps set');
  await page.evaluate(() => window.demo.chart().setTimeGaps?.(null));
  await shot('time gaps cleared');
  // Appearance: own wick colours, a watermark, another background and no grid; then back.
  await page.evaluate(() => {
    const c = window.demo.chart();
    const k = c.main.layers.find((l) => 'candleStyle' in l);
    window.savedTheme = c.currentTheme;
    k.setOptions({ upColor: '#26a69a', downColor: '#ef5350', wickUpColor: '#e6edf3', wickDownColor: '#e6edf3' });
    c.setWatermark({ text: 'BTCUSDT\n1m' });
    c.setTheme({ ...c.currentTheme, background: '#131722', grid: 'transparent' });
  });
  await shot('appearance: wick colours, watermark, no grid');
  await page.evaluate(() => {
    const c = window.demo.chart();
    const k = c.main.layers.find((l) => 'candleStyle' in l);
    k.setOptions({ upColor: '#2ebd85', downColor: '#f6465d', wickUpColor: null, wickDownColor: null });
    c.setWatermark(null);
    c.setTheme(window.savedTheme);
  });
  await shot('appearance restored');
  // Bars painted by an indicator (e.g. order-flow imbalance), then cleared again.
  await page.evaluate(() => {
    const k = window.demo.chart().main.layers.find((l) => 'candleStyle' in l);
    const colors = new Map();
    for (let i = k.size - 40; i < k.size; i += 3) colors.set(k.timeAt(i), i % 2 ? '#00c2ff' : '#ff6bd6');
    k.setBarColors(colors);
  });
  await shot('bar colours set');
  await page.evaluate(() =>
    window.demo
      .chart()
      .main.layers.find((l) => 'candleStyle' in l)
      .setBarColors(null),
  );
  await shot('bar colours cleared');
  // The same chart through a WebGL context shared with others draws the same pixels.
  // Both builds get the same bars, all closed (no ticking countdown).
  await page.evaluate(() => {
    window.demo.setEnd?.(Math.floor(Date.now() / 60_000) * 60_000_000 - 120_000_000);
    window.demo.build(10000);
  });
  await shot('rebuilt with a context of its own');
  await page.evaluate(() => {
    window.demo.setShared?.(true);
    window.demo.build(10000);
  });
  await shot('rebuilt with a shared context');
  // A larger second chart through the same context grows its canvas; the first still draws the same.
  await page.evaluate(() => {
    const other = window.demo.second?.();
    if (other) other.capture(); // renders now: the shared canvas grows to its size
    const c = window.demo.chart();
    const before = c.stats.frames;
    c.capture(); // and the first chart draws again into the grown canvas
    if (c.stats.frames === before) throw new Error('capture did not render');
  });
  await shot('shared with a second, larger chart');
  await browser.close();
  return { steps, errors };
}

/** The demo's own pan benchmark (300 frames over 100 000 bars), with the real clock. */
export async function benchmark(dist) {
  const browser = await launch();
  const { page, errors } = await open(browser, dist);
  await page.goto('http://demo.local/');
  await page.waitForTimeout(1500);
  await page.click('#bench');
  const result = await (await page.waitForFunction(() => window.benchResult, null, { timeout: 120_000 })).jsonValue();
  await browser.close();
  return { result, errors };
}
