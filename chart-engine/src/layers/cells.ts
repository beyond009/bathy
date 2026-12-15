import { parseColor, type RGBA } from '../core/color';
import { lowerBound, type PriceScale, type Range, type TimeScale } from '../core/scale';
import { RectBatch } from '../gl/rects';
import { Layer, type Frame, type LayerOptions } from './layer';

/** One rectangle in data space, with optional text. */
export type Cell = {
  /** Time span in µs. */
  x0: number;
  x1: number;
  /** Price span. */
  y0: number;
  y1: number;
  color: string | RGBA;
  /** Text drawn inside the cell when it fits. */
  label?: string;
  labelAlign?: 'left' | 'center' | 'right';
  labelColor?: string;
  /** Outline drawn inside the cell edge (imbalance, POC). */
  border?: string | RGBA;
  /** Returned by pick() for tooltips. */
  data?: unknown;
};

/** Options for a {@link CellsLayer}. */
export type CellsOptions = LayerOptions & {
  /** Font size in CSS px for labels; labels hide when the cell is shorter. */
  fontSize?: number;
  labelColor?: string;
  /** Upper bound on labels per frame so a zoomed-out view stays fast. */
  maxLabels?: number;
  /** Outline width in CSS px. */
  borderWidth?: number;
};

/**
 * Generic rectangles with optional text: footprint cells, volume/TPO profile
 * rows, matrices. The application decides what each cell means; the engine
 * only draws them (GPU fills, Canvas2D labels for cells big enough to read).
 */
export class CellsLayer extends Layer {
  private cells: Cell[] = [];
  private starts: number[] = [];
  private maxWidth = 0;
  /** Median cell height in price units, to decide when outlines are legible. */
  private typicalHeight = 0;
  private origin = { time: 0, price: 0 };
  private fontSize: number;
  private labelColor: string;
  private maxLabels: number;
  private batch: RectBatch | null = null;
  private rebuild = true;
  private borders: RectBatch | null = null;
  /** x0 of the cell behind each outline edge (4 per outlined cell), for view slicing. */
  private borderStarts: number[] = [];
  private borderWidth: number;
  private dpr = 1;
  private scales: { time: TimeScale; price: PriceScale } | null = null;

  constructor(options: CellsOptions = {}) {
    super(options);
    this.fontSize = options.fontSize ?? 10;
    this.labelColor = options.labelColor ?? '#f1f5f9';
    this.maxLabels = options.maxLabels ?? 6000;
    this.borderWidth = options.borderWidth ?? 1;
  }

  /** Change label options; options not given keep their values. */
  setOptions(options: Partial<Pick<CellsOptions, 'fontSize' | 'labelColor' | 'maxLabels'>>) {
    if (options.fontSize !== undefined) this.fontSize = options.fontSize;
    if (options.labelColor) this.labelColor = options.labelColor;
    if (options.maxLabels !== undefined) this.maxLabels = options.maxLabels;
    this.changed();
  }

  /** Replace all cells (any order). */
  setData(cells: readonly Cell[]) {
    this.cells = [...cells].sort((a, b) => a.x0 - b.x0);
    this.starts = this.cells.map((c) => c.x0);
    this.maxWidth = this.cells.reduce((m, c) => Math.max(m, c.x1 - c.x0), 0);
    // Median height from an even sample: it only decides whether labels fit, and sorting
    // every cell a second time was a visible share of a large footprint's update.
    const stride = Math.max(1, Math.floor(this.cells.length / 512));
    const heights: number[] = [];
    for (let i = 0; i < this.cells.length; i += stride) heights.push(Math.abs(this.cells[i]!.y1 - this.cells[i]!.y0));
    heights.sort((a, b) => a - b);
    this.typicalHeight = heights[Math.floor(heights.length / 2)] ?? 0;
    this.origin = { time: this.cells[0]?.x0 ?? 0, price: this.cells[0]?.y0 ?? 0 };
    this.rebuild = true;
    this.changed();
  }

  latestTime() {
    return this.cells.length ? this.starts.at(-1)! : null;
  }

  priceRange(from: number, to: number): Range | null {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = lowerBound(this.starts, from - this.maxWidth); i < this.cells.length && this.starts[i]! <= to; i++) {
      const c = this.cells[i]!;
      if (c.x1 < from) continue;
      lo = Math.min(lo, c.y0, c.y1);
      hi = Math.max(hi, c.y0, c.y1);
    }
    return lo <= hi ? { from: lo, to: hi } : null;
  }

  draw(frame: Frame) {
    this.scales = { time: frame.time, price: frame.price };
    if (!this.cells.length) return;
    this.batch ??= new RectBatch(frame.renderer.rects, this.cells.length);
    this.borders ??= new RectBatch(frame.renderer.rects, 64);
    if (frame.dpr !== this.dpr || this.gapsChanged(frame)) {
      this.dpr = frame.dpr;
      this.rebuild = true;
    }
    const t0 = this.origin.time;
    const p0 = this.origin.price;
    const sec = (t: number) => this.sec(t, t0);
    if (this.rebuild) {
      this.batch.count = this.cells.length;
      this.cells.forEach((c, i) =>
        this.batch!.set(
          i,
          sec(c.x0),
          sec(c.x1),
          c.y0 - p0,
          c.y1 - p0,
          0,
          0,
          typeof c.color === 'string' ? parseColor(c.color) : c.color,
        ),
      );
      const outlined = this.cells.filter((c) => c.border);
      const edge = -Math.max(1, Math.round(this.borderWidth * this.dpr));
      this.borders.count = outlined.length * 4;
      this.borderStarts = [];
      outlined.forEach((c, i) => {
        const color = typeof c.border === 'string' ? parseColor(c.border) : c.border!;
        const lo = Math.min(c.y0, c.y1) - p0;
        const hi = Math.max(c.y0, c.y1) - p0;
        this.borders!.set(i * 4, sec(c.x0), sec(c.x0), lo, hi, edge, 0, color);
        this.borders!.set(i * 4 + 1, sec(c.x1), sec(c.x1), lo, hi, edge, 0, color);
        this.borders!.set(i * 4 + 2, sec(c.x0), sec(c.x1), hi, hi, 0, edge, color);
        this.borders!.set(i * 4 + 3, sec(c.x0), sec(c.x1), lo, lo, 0, edge, color);
        this.borderStarts.push(c.x0, c.x0, c.x0, c.x0);
      });
      this.rebuild = false;
    }
    const x = frame.time.affine(t0, frame.dpr);
    const y = frame.price.affine(p0, frame.dpr);
    const from = frame.time.from - this.maxWidth;
    const to = frame.time.to + 1;
    const first = lowerBound(this.starts, from);
    const end = lowerBound(this.starts, to);
    this.batch.draw(x, y, frame.width, frame.height, first, end - first);
    // Outlines need room: on short rows they would read as solid bars, so skip them until rows are tall enough.
    const rowPx = (this.typicalHeight * Math.abs(y.scale)) / frame.dpr;
    if (rowPx < 6) return;
    const bFirst = lowerBound(this.borderStarts, from);
    const bEnd = lowerBound(this.borderStarts, to);
    this.borders.draw(x, y, frame.width, frame.height, bFirst, bEnd - bFirst);
  }

  drawOverlay(frame: Frame) {
    const { overlay: ctx, time, price } = frame;
    const font = this.fontSize;
    const charWidth = font * 0.62;
    ctx.font = `${font}px ${frame.theme.fontFamily}`;
    ctx.textBaseline = 'middle';
    let drawn = 0;
    for (
      let i = lowerBound(this.starts, time.from - this.maxWidth);
      i < this.cells.length && this.starts[i]! <= time.to && drawn < this.maxLabels;
      i++
    ) {
      const c = this.cells[i]!;
      if (!c.label) continue;
      const left = time.toX(c.x0);
      const right = time.toX(c.x1);
      const top = price.toY(Math.max(c.y0, c.y1));
      const bottom = price.toY(Math.min(c.y0, c.y1));
      if (bottom - top < font || right < 0 || left > time.width || bottom < 0 || top > price.height) continue;
      if (c.label.length * charWidth + 4 > right - left) continue;
      const align = c.labelAlign ?? 'center';
      ctx.textAlign = align;
      ctx.fillStyle = c.labelColor ?? this.labelColor;
      ctx.fillText(
        c.label,
        align === 'left' ? left + 2 : align === 'right' ? right - 2 : (left + right) / 2,
        (top + bottom) / 2,
      );
      drawn++;
    }
  }

  /** The cell under a pane-local CSS pixel (last drawn wins). */
  pick(x: number, y: number): Cell | null {
    const s = this.scales;
    if (!s || !this.visible) return null;
    const time = s.time.fromX(x);
    const price = s.price.fromY(y);
    for (let i = lowerBound(this.starts, time + 1) - 1; i >= 0 && this.starts[i]! >= time - this.maxWidth; i--) {
      const c = this.cells[i]!;
      if (time >= c.x0 && time <= c.x1 && price >= Math.min(c.y0, c.y1) && price <= Math.max(c.y0, c.y1)) return c;
    }
    return null;
  }

  protected dispose() {
    this.batch?.dispose();
    this.borders?.dispose();
    this.batch = null;
    this.borders = null;
    this.rebuild = true;
  }
}
