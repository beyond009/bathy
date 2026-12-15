import { Layer, type Frame, type LayerOptions } from './layer';

/** A horizontal line at a price, with an optional label. */
export type Level = {
  price: number;
  label?: string;
  color: string;
  /** Dash pattern in CSS px; empty for a solid line. */
  dash?: number[];
  /** Horizontal extent in µs; defaults to the whole plot. */
  from?: number;
  to?: number;
  /** Start at this fraction of the plot width instead (e.g. a docked profile's inner edge). */
  fromFraction?: number;
  /** Stop at this fraction of the plot width instead (e.g. just left of a docked profile). */
  toFraction?: number;
  /** Where the label sits along the line. */
  labelAt?: 'start' | 'end';
  /** Above or below the plot, keep the label in the top-right corner (with an arrow saying which way, no line) instead of hiding it. */
  pinOffscreen?: boolean;
};

/**
 * Labelled horizontal price levels (POC / VAH / VAL, session open, alerts).
 * Few items, so they are drawn on the Canvas2D overlay with crisp text.
 */
export class LevelsLayer extends Layer {
  private levels: Level[] = [];

  constructor(options: LayerOptions = {}) {
    super({ autoscale: false, ...options });
  }

  /** Replace all levels. */
  setData(levels: readonly Level[]) {
    this.levels = [...levels];
    this.changed();
  }

  draw() {
    /* overlay only */
  }

  drawOverlay(frame: Frame) {
    const { overlay: ctx, time, price, theme } = frame;
    ctx.font = `600 ${theme.fontSize - 1}px ${theme.fontFamily}`;
    ctx.textBaseline = 'bottom';
    ctx.lineWidth = 1;
    // Pinned labels stack in the top-right corner (the bottom holds volume and study readouts): those above
    // the plot first, nearest the top first, then those below, nearest the bottom first; each on a faint backdrop.
    const row = theme.fontSize + 4;
    const offscreen = this.levels
      .filter((l) => l.pinOffscreen && l.label)
      .map((l) => ({ l, y: price.toY(l.price) }))
      .filter((p) => p.y < 0 || p.y > price.height);
    const pinned = [
      ...offscreen
        .filter((p) => p.y < 0)
        .sort((a, b) => b.y - a.y)
        .map((p) => ({ ...p, text: `↑ ${p.l.label}` })),
      ...offscreen
        .filter((p) => p.y > price.height)
        .sort((a, b) => a.y - b.y)
        .map((p) => ({ ...p, text: `↓ ${p.l.label}` })),
    ];
    ctx.textAlign = 'right';
    pinned.forEach((p, i) => {
      const baseline = row * (i + 1);
      const width = ctx.measureText(p.text).width;
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = theme.background;
      ctx.fillRect(time.width - width - 8, baseline - row + 1, width + 8, row);
      ctx.globalAlpha = 1;
      ctx.fillStyle = p.l.color;
      ctx.fillText(p.text, time.width - 4, baseline - 1);
    });
    for (const level of this.levels) {
      const y = Math.round(price.toY(level.price)) + 0.5;
      if (y < 0 || y > price.height) continue;
      const x0 = Math.max(
        0,
        level.fromFraction !== undefined
          ? time.width * level.fromFraction
          : level.from === undefined
            ? 0
            : time.toX(level.from),
      );
      const x1 = Math.min(
        time.width,
        level.toFraction !== undefined
          ? time.width * level.toFraction
          : level.to === undefined
            ? time.width
            : time.toX(level.to),
      );
      if (x1 <= x0) continue;
      ctx.strokeStyle = level.color;
      ctx.setLineDash(level.dash ?? [4, 3]);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (level.label) {
        ctx.fillStyle = level.color;
        const end = level.labelAt !== 'start';
        ctx.textAlign = end ? 'right' : 'left';
        ctx.fillText(level.label, end ? x1 - 4 : x0 + 4, y - 2);
      }
    }
  }

  protected dispose() {
    /* no GPU state */
  }
}
