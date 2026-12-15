import { parseColor, type RGBA } from '../core/color';
import type { PriceScale, TimeScale } from '../core/scale';
import { CircleBatch } from '../gl/circles';
import { Layer, type Frame, type LayerOptions } from './layer';

/** One disc, centred on a time (µs) and price. */
export type Circle<T = unknown> = {
  time: number;
  price: number;
  /** Radius in CSS px; markers keep their size while zooming. */
  radius: number;
  fill: string | RGBA;
  stroke?: string | RGBA;
  /** CSS px. */
  strokeWidth?: number;
  /** Short text above the marker; dropped when it would collide with another label. */
  label?: string;
  labelColor?: string;
  /** Returned by pick() for tooltips. */
  data?: T;
};

/**
 * Antialiased discs in data space with pixel radii. Drawn smallest-last is
 * up to the caller: items render in the given order.
 */
export class CirclesLayer<T = unknown> extends Layer {
  private items: Circle<T>[] = [];
  private origin = { time: 0, price: 0 };
  private batch: CircleBatch | null = null;
  private rebuild = true;
  private dpr = 1;
  private scales: { time: TimeScale; price: PriceScale } | null = null;

  constructor(options: LayerOptions = {}) {
    super({ autoscale: false, ...options });
  }

  /** Replace all items. They are drawn in the given order. */
  setData(items: readonly Circle<T>[]) {
    this.items = [...items];
    this.origin = { time: items[0]?.time ?? 0, price: items[0]?.price ?? 0 };
    this.rebuild = true;
    this.changed();
  }

  draw(frame: Frame) {
    this.scales = { time: frame.time, price: frame.price };
    if (!this.items.length) return;
    this.batch ??= new CircleBatch(frame.renderer.circles, this.items.length);
    if (frame.dpr !== this.dpr || this.gapsChanged(frame)) {
      this.dpr = frame.dpr;
      this.rebuild = true;
    }
    if (this.rebuild) {
      this.batch.count = this.items.length;
      this.items.forEach((c, i) => {
        const fill = typeof c.fill === 'string' ? parseColor(c.fill) : c.fill;
        const stroke = c.stroke === undefined ? fill : typeof c.stroke === 'string' ? parseColor(c.stroke) : c.stroke;
        this.batch!.set(
          i,
          this.sec(c.time, this.origin.time),
          c.price - this.origin.price,
          c.radius * this.dpr,
          (c.strokeWidth ?? 0) * this.dpr,
          fill,
          stroke,
        );
      });
      this.rebuild = false;
    }
    this.batch.draw(
      frame.time.affine(this.origin.time, frame.dpr),
      frame.price.affine(this.origin.price, frame.dpr),
      frame.width,
      frame.height,
    );
  }

  drawOverlay(frame: Frame) {
    const { overlay: ctx, time, price, theme } = frame;
    ctx.font = `600 ${theme.fontSize - 1}px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const placed: { x: number; y: number; w: number }[] = [];
    for (const c of this.items) {
      if (!c.label) continue;
      const x = time.toX(c.time);
      const y = price.toY(c.price) - c.radius - 10;
      const w = ctx.measureText(c.label).width + 10;
      const h = 16;
      if (x < 0 || x > time.width || y < h || y > price.height) continue;
      if (placed.some((p) => Math.abs(p.y - y) < h + 2 && Math.abs(p.x - x) < (p.w + w) / 2 + 4)) continue;
      placed.push({ x, y, w });
      ctx.fillStyle = theme.background;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = c.labelColor ?? theme.text;
      ctx.fillText(c.label, x, y + 0.5);
    }
  }

  /** Topmost item under a pane-local CSS pixel, with a small touch margin. */
  pick(x: number, y: number): Circle<T> | null {
    const s = this.scales;
    if (!s || !this.visible) return null;
    let best: Circle<T> | null = null;
    let score = Infinity;
    for (const c of this.items) {
      const d = Math.hypot(x - s.time.toX(c.time), y - s.price.toY(c.price));
      if (d <= c.radius + 4 && d / Math.max(1, c.radius) < score) {
        best = c;
        score = d / Math.max(1, c.radius);
      }
    }
    return best;
  }

  protected dispose() {
    this.batch?.dispose();
    this.batch = null;
    this.rebuild = true;
  }
}
