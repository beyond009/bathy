import { describe, expect, it } from 'vitest';
import { AvatarsLayer, mergedAvatarStacks, type Avatar } from '../src/layers/avatars';
import type { Frame } from '../src/layers/layer';

function frame(drawn: string[]): Frame {
  const ctx = {
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    measureText: (text: string) => ({ width: text.length * 6 }),
    beginPath() {},
    arc() {},
    fill() {},
    stroke() {},
    fillRect() {},
    roundRect() {},
    fillText: (text: string) => {
      drawn.push(text);
    },
  };
  return {
    overlay: ctx as unknown as CanvasRenderingContext2D,
    time: { toX: (t: number) => t, width: 400 },
    price: { toY: (p: number) => p, height: 300 },
    theme: { fontSize: 12, fontFamily: 'sans', background: '#000', text: '#fff', mutedText: '#888' },
  } as unknown as Frame;
}
const avatar = (data: string, weight: number, size = 18): Avatar<string> => ({
  glyph: { kind: 'text', text: data },
  ring: '#0f0',
  size,
  weight,
  data,
});

describe('AvatarsLayer', () => {
  it('piles avatars away from the bar, counts the rest and picks the one under the pointer', () => {
    const layer = new AvatarsLayer<string>();
    const drawn: string[] = [];
    layer.setData([
      { time: 100, price: 150, side: 'below', avatars: ['a', 'b', 'c', 'd', 'e'].map((d, i) => avatar(d, 10 - i)) },
    ]);
    layer.drawOverlay(frame(drawn));
    expect(drawn).toEqual(['c', 'b', 'a', '+2']);
    // First avatar: centre 150 + 5 + 9 = 164.
    expect(layer.pick(100, 164)?.avatar?.data).toBe('a');
    expect(layer.pick(100, 140)).toBeNull();
    const pill = layer.pick(100, 164 + 2 * 0.66 * 18 + 9 + 2 + 7);
    expect(pill?.avatar).toBeNull();
    expect(pill?.stack.avatars).toHaveLength(5);
  });

  it('merges stacks of a side that are closer than an avatar, heaviest first, from the farthest price', () => {
    const out = mergedAvatarStacks(
      [
        { time: 100, price: 150, side: 'below', avatars: [avatar('a', 1)] },
        { time: 110, price: 140, side: 'below', avatars: [avatar('b', 5)] },
        { time: 200, price: 150, side: 'below', avatars: [avatar('c', 1)] },
        { time: 105, price: 90, side: 'above', avatars: [avatar('d', 1)] },
      ],
      (t) => t,
    );
    const below = out.filter((s) => s.side === 'below');
    expect(below.map((s) => s.avatars.map((a) => a.data))).toEqual([['b', 'a'], ['c']]);
    expect(below[0]).toMatchObject({ time: 110, price: 140 });
    expect(out.filter((s) => s.side === 'above')).toHaveLength(1);
  });
});
