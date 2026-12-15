import { Layer, type Frame, type LayerOptions } from './layer';

/** An arrow next to a bar, with an optional label. */
export type Marker<T = unknown> = {
  time: number;
  /** The price the arrow points at: the bar's low for `below`, its high for `above`. */
  price: number;
  /** `below`: an arrow pointing up under the price. `above`: an arrow pointing down over it. */
  side: 'above' | 'below';
  color: string;
  /** Short text on the far side of the arrow. */
  label?: string;
  /** Returned by pick() for tooltips and clicks. */
  data?: T;
};

type Box = { left: number; top: number; right: number; bottom: number };

const ARROW = 9;
const HALF = 5.5;
const GAP = 6;
const TEXT = 15;
const TRIES = 6;

/**
 * Arrows with a label, next to a bar. Few items, so they are drawn on the Canvas2D
 * overlay with crisp text. Items are placed in the given order: a later one that
 * would cover an earlier one steps further away from the bar, so pass the most
 * important first.
 */
export class MarkersLayer<T = unknown> extends Layer {
  private items: Marker<T>[] = [];
  private placed: { box: Box; item: Marker<T> }[] = [];

  constructor(options: LayerOptions = {}) {
    super({ autoscale: false, ...options });
  }

  /** Replace all markers, most important first. */
  setData(items: readonly Marker<T>[]) {
    this.items = [...items];
    this.placed = [];
    this.changed();
  }

  draw() {
    /* overlay only */
  }

  drawOverlay(frame: Frame) {
    const { overlay: ctx, time, price, theme } = frame;
    this.placed = [];
    if (!this.items.length) return;
    ctx.font = `600 ${theme.fontSize - 1}px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (const item of this.items) {
      const x = time.toX(item.time);
      if (x < -HALF || x > time.width + HALF) continue;
      const away = item.side === 'below' ? 1 : -1;
      const width = Math.max(2 * HALF, item.label ? ctx.measureText(item.label).width + 8 : 0);
      const height = ARROW + (item.label ? 2 + TEXT : 0);
      let tip = price.toY(item.price) + away * GAP;
      const boxAt = (at: number): Box => ({
        left: x - width / 2,
        right: x + width / 2,
        top: away > 0 ? at : at - height,
        bottom: away > 0 ? at + height : at,
      });
      let box = boxAt(tip);
      for (let i = 0; i < TRIES && this.placed.some((p) => overlaps(p.box, box)); i += 1) {
        tip += away * (height + 3);
        box = boxAt(tip);
      }
      if (box.bottom < 0 || box.top > price.height) continue;
      this.placed.push({ box, item });
      ctx.globalAlpha = this.opacity;
      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.moveTo(x, tip);
      ctx.lineTo(x - HALF, tip + away * ARROW);
      ctx.lineTo(x + HALF, tip + away * ARROW);
      ctx.closePath();
      ctx.fill();
      if (item.label) {
        const y = tip + away * (ARROW + 2 + TEXT / 2);
        ctx.fillStyle = theme.background;
        ctx.globalAlpha = 0.88 * this.opacity;
        ctx.beginPath();
        ctx.roundRect(x - width / 2, y - TEXT / 2, width, TEXT, 4);
        ctx.fill();
        ctx.globalAlpha = this.opacity;
        ctx.fillStyle = item.color;
        ctx.fillText(item.label, x, y + 0.5);
      }
      ctx.globalAlpha = 1;
    }
  }

  /** The marker drawn under a pane-local CSS pixel (its arrow or its label), topmost first. */
  pick(x: number, y: number): Marker<T> | null {
    if (!this.visible) return null;
    for (let i = this.placed.length - 1; i >= 0; i -= 1) {
      const { box, item } = this.placed[i]!;
      if (x >= box.left - 3 && x <= box.right + 3 && y >= box.top - 3 && y <= box.bottom + 3) return item;
    }
    return null;
  }

  protected dispose() {
    /* no GPU state */
  }
}

function overlaps(a: Box, b: Box) {
  return a.left < b.right + 2 && b.left < a.right + 2 && a.top < b.bottom + 2 && b.top < a.bottom + 2;
}
