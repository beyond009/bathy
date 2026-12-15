import { parseColor, type RGBA } from '../core/color';
import { RectBatch } from '../gl/rects';
import { Layer, type Frame, type LayerOptions } from './layer';

/** A rectangle placed by plot fraction horizontally and by price vertically. */
export type DockedRect = {
  /** Horizontal span as a fraction of the plot width (0 = left edge, 1 = right edge). */
  x0: number;
  x1: number;
  /** Price span. */
  y0: number;
  y1: number;
  color: string | RGBA;
  /**
   * Height floor in CSS px; negative means exactly |h| px centred on the span
   * (POC / value-area lines).
   */
  minHeight?: number;
};

/**
 * Rectangles pinned to the plot's edges instead of to time: volume profiles,
 * TPO, strike profiles. They stay put while the time axis pans.
 */
export class DockedLayer extends Layer {
  private rects: DockedRect[] = [];
  private origin = 0;
  private batch: RectBatch | null = null;
  private rebuild = true;
  private dpr = 1;

  constructor(options: LayerOptions = {}) {
    super({ autoscale: false, ...options });
  }

  /** Replace all rectangles. */
  setData(rects: readonly DockedRect[]) {
    this.rects = [...rects];
    this.origin = rects[0]?.y0 ?? 0;
    this.rebuild = true;
    this.changed();
  }

  draw(frame: Frame) {
    if (!this.rects.length) return;
    this.batch ??= new RectBatch(frame.renderer.rects, this.rects.length);
    if (frame.dpr !== this.dpr) {
      this.dpr = frame.dpr;
      this.rebuild = true;
    }
    if (this.rebuild) {
      this.batch.count = this.rects.length;
      this.rects.forEach((r, i) =>
        this.batch!.set(
          i,
          r.x0,
          r.x1,
          r.y0 - this.origin,
          r.y1 - this.origin,
          0,
          (r.minHeight ?? 0) * this.dpr,
          typeof r.color === 'string' ? parseColor(r.color) : r.color,
        ),
      );
      this.rebuild = false;
    }
    this.batch.draw(
      { scale: frame.width, offset: 0 },
      frame.price.affine(this.origin, frame.dpr),
      frame.width,
      frame.height,
    );
  }

  protected dispose() {
    this.batch?.dispose();
    this.batch = null;
    this.rebuild = true;
  }
}
