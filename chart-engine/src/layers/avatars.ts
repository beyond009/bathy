import { Layer, type Frame, type LayerOptions } from './layer';

/** What fills an avatar: a short text (an emoji, an initial) or a pattern drawn from a seed. */
export type AvatarGlyph = { kind: 'text'; text: string } | { kind: 'pattern'; seed: number };

/** One round avatar in a stack. */
export type Avatar<T = unknown> = {
  glyph: AvatarGlyph;
  /** Colour of the ring around it. */
  ring: string;
  /** Diameter in CSS pixels. */
  size: number;
  /** Drawn see-through: a lesser kind of item. */
  faded?: boolean;
  /** Order inside a stack and between merged stacks: the largest is nearest the bar. */
  weight: number;
  data?: T;
};

/** Avatars piled beside one bar, on one side of it. */
export type AvatarStack<T = unknown> = {
  time: number;
  /** The price the stack starts from: the bar's low for `below`, its high for `above`. */
  price: number;
  side: 'above' | 'below';
  avatars: Avatar<T>[];
};

/** What pick() found: the stack as drawn (stacks close together are merged), and the avatar under the pointer if any. */
export type AvatarHit<T = unknown> = { stack: AvatarStack<T>; avatar: Avatar<T> | null };

/** Distance between the price and the first avatar. */
const GAP = 5;
/** Avatars drawn per stack; the rest are counted. */
const SHOWN = 3;
/** Each next avatar steps away by this share of its diameter, so they overlap like a pile. */
const STEP = 0.66;
const PILL = 14;

type Placed<T> = {
  x: number;
  y: number;
  r: number;
  avatar: Avatar<T> | null;
  stack: AvatarStack<T>;
  box?: { left: number; right: number; top: number; bottom: number };
};

/**
 * Small round avatars piled beside a bar, like faces in a chat: who acted there, and nothing
 * else until hovered. Stacks of one side closer than an avatar's width are drawn as one, so a
 * zoomed-out chart keeps a few piles instead of a wall. Drawn on the Canvas2D overlay.
 */
export class AvatarsLayer<T = unknown> extends Layer {
  private stacks: AvatarStack<T>[] = [];
  private placed: Placed<T>[] = [];

  constructor(options: LayerOptions = {}) {
    super({ autoscale: false, ...options });
  }

  /** Replace all stacks. */
  setData(stacks: readonly AvatarStack<T>[]) {
    this.stacks = stacks.filter((s) => s.avatars.length);
    this.placed = [];
    this.changed();
  }

  draw() {
    /* overlay only */
  }

  drawOverlay(frame: Frame) {
    const { overlay: ctx, time, price, theme } = frame;
    this.placed = [];
    if (!this.stacks.length) return;
    for (const stack of mergedAvatarStacks(this.stacks, (t) => time.toX(t))) {
      const x = time.toX(stack.time);
      const largest = Math.max(...stack.avatars.map((a) => a.size));
      if (x < -largest || x > time.width + largest) continue;
      const away = stack.side === 'below' ? 1 : -1;
      const shown = stack.avatars.slice(0, SHOWN);
      const rest = stack.avatars.length - shown.length;
      // Centres from the bar outward.
      const centres: number[] = [];
      shown.forEach((a, i) => {
        const r = a.size / 2;
        const before = shown[i - 1];
        centres.push(
          before ? centres[i - 1]! + away * STEP * (before.size / 2 + r) : price.toY(stack.price) + away * (GAP + r),
        );
      });
      const edge = centres.at(-1)! + away * (shown.at(-1)!.size / 2);
      const outer = edge + away * (rest > 0 ? PILL + 2 : 0);
      const from = price.toY(stack.price);
      if (Math.max(from, outer) < 0 || Math.min(from, outer) > price.height) continue;
      // The farthest first, so the one nearest the bar (the largest) lies on top.
      for (let i = shown.length - 1; i >= 0; i -= 1) {
        const a = shown[i]!;
        const y = centres[i]!;
        const r = a.size / 2;
        drawAvatar(ctx, a, x, y, r, theme, this.opacity);
        this.placed.push({ x, y, r, avatar: a, stack });
      }
      if (rest > 0) {
        const text = `+${rest}`;
        ctx.font = `600 ${theme.fontSize - 2}px ${theme.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const width = ctx.measureText(text).width + 8;
        const y = edge + away * (2 + PILL / 2);
        ctx.globalAlpha = 0.88 * this.opacity;
        ctx.fillStyle = theme.background;
        ctx.beginPath();
        ctx.roundRect(x - width / 2, y - PILL / 2, width, PILL, PILL / 2);
        ctx.fill();
        ctx.globalAlpha = this.opacity;
        ctx.fillStyle = theme.mutedText;
        ctx.fillText(text, x, y + 0.5);
        ctx.globalAlpha = 1;
        this.placed.push({
          x,
          y,
          r: 0,
          avatar: null,
          stack,
          box: { left: x - width / 2, right: x + width / 2, top: y - PILL / 2, bottom: y + PILL / 2 },
        });
      }
    }
  }

  /** The stack under a pane-local CSS pixel, and the avatar there (null over its "+n"). Nearest the bar wins where avatars overlap. */
  pick(x: number, y: number): AvatarHit<T> | null {
    if (!this.visible) return null;
    for (let i = this.placed.length - 1; i >= 0; i -= 1) {
      const p = this.placed[i]!;
      if (
        p.box
          ? x >= p.box.left - 2 && x <= p.box.right + 2 && y >= p.box.top - 2 && y <= p.box.bottom + 2
          : (x - p.x) ** 2 + (y - p.y) ** 2 <= (p.r + 2) ** 2
      )
        return { stack: p.stack, avatar: p.avatar };
    }
    return null;
  }

  protected dispose() {
    /* no GPU state */
  }
}

/**
 * Stacks of one side whose x lie within the larger avatar of each other become one, at the x
 * of its heaviest avatar and starting from the farthest price of those merged (so it clears
 * every bar it stands for). Avatars keep their weight order.
 */
export function mergedAvatarStacks<T>(
  stacks: readonly AvatarStack<T>[],
  toX: (time: number) => number,
): AvatarStack<T>[] {
  const out: AvatarStack<T>[] = [];
  for (const side of ['below', 'above'] as const) {
    const sorted = stacks
      .filter((s) => s.side === side)
      .map((s) => ({
        s,
        x: toX(s.time),
        w: Math.max(...s.avatars.map((a) => a.weight)),
        size: Math.max(...s.avatars.map((a) => a.size)),
      }))
      .sort((a, b) => a.x - b.x);
    let group: typeof sorted = [];
    const flush = () => {
      if (!group.length) return;
      const anchor = group.reduce((a, b) => (b.w > a.w ? b : a));
      out.push({
        time: anchor.s.time,
        side,
        price: side === 'below' ? Math.min(...group.map((g) => g.s.price)) : Math.max(...group.map((g) => g.s.price)),
        avatars:
          group.length === 1 ? anchor.s.avatars : group.flatMap((g) => g.s.avatars).sort((a, b) => b.weight - a.weight),
      });
      group = [];
    };
    for (const item of sorted) {
      const first = group[0];
      if (first && item.x - first.x >= Math.max(first.size, item.size)) flush();
      group.push(item);
    }
    flush();
  }
  return out;
}

function drawAvatar(
  ctx: CanvasRenderingContext2D,
  a: Avatar<unknown>,
  x: number,
  y: number,
  r: number,
  theme: Frame['theme'],
  opacity: number,
) {
  const alpha = (a.faded ? 0.5 : 1) * opacity;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = theme.background;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  if (a.glyph.kind === 'text') {
    ctx.fillStyle = theme.text;
    ctx.font = `600 ${Math.round(r * 1.05)}px ${theme.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(a.glyph.text, x, y + 0.5);
  } else {
    // A 5×5 pattern mirrored left to right, inside the circle.
    const cell = (r * 1.2) / 5;
    const left = x - cell * 2.5;
    const top = y - cell * 2.5;
    ctx.fillStyle = theme.mutedText;
    for (let row = 0; row < 5; row += 1)
      for (let col = 0; col < 3; col += 1) {
        if (!((a.glyph.seed >>> (row * 3 + col)) & 1)) continue;
        ctx.fillRect(left + col * cell, top + row * cell, cell, cell);
        if (col < 2) ctx.fillRect(left + (4 - col) * cell, top + row * cell, cell, cell);
      }
  }
  ctx.strokeStyle = a.ring;
  ctx.lineWidth = a.faded ? 1 : 1.6;
  ctx.beginPath();
  ctx.arc(x, y, r - 0.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
}
