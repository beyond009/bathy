import { describe, expect, it } from 'vitest';
import { MarkersLayer } from '../src/layers/markers';
import type { Frame } from '../src/layers/layer';

/** A frame whose time is x and whose price is y, with a context that records text. */
function frame(drawn: string[]): Frame {
  const ctx = {
    font: '',
    textBaseline: '',
    textAlign: '',
    fillStyle: '',
    globalAlpha: 1,
    measureText: (text: string) => ({ width: text.length * 6 }),
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    roundRect() {},
    fillText: (text: string) => {
      drawn.push(text);
    },
  };
  return {
    overlay: ctx as unknown as CanvasRenderingContext2D,
    time: { toX: (t: number) => t, width: 400 },
    price: { toY: (p: number) => p, height: 300 },
    theme: { fontSize: 12, fontFamily: 'sans', background: '#000' },
  } as unknown as Frame;
}

describe('MarkersLayer', () => {
  it('draws an arrow under or over the price and is picked by its arrow or label', () => {
    const layer = new MarkersLayer<string>();
    const drawn: string[] = [];
    layer.setData([
      { time: 100, price: 150, side: 'below', color: '#0f0', label: 'Open long $2.4M', data: 'buy' },
      { time: 200, price: 100, side: 'above', color: '#f00', label: 'Close long $1.2M', data: 'sell' },
    ]);
    expect(layer.pick(100, 160)).toBeNull();
    layer.drawOverlay(frame(drawn));
    expect(drawn).toEqual(['Open long $2.4M', 'Close long $1.2M']);
    expect(layer.pick(100, 160)?.data).toBe('buy');
    expect(layer.pick(100, 176)?.data).toBe('buy');
    expect(layer.pick(100, 140)).toBeNull();
    expect(layer.pick(200, 90)?.data).toBe('sell');
    expect(layer.pick(200, 110)).toBeNull();
    expect(layer.pick(300, 160)).toBeNull();
  });

  it('steps a second marker of the same bar further away instead of covering the first', () => {
    const layer = new MarkersLayer<string>();
    layer.setData([
      { time: 100, price: 150, side: 'below', color: '#0f0', label: 'first', data: 'first' },
      { time: 100, price: 150, side: 'below', color: '#0f0', label: 'second', data: 'second' },
    ]);
    layer.drawOverlay(frame([]));
    expect(layer.pick(100, 160)?.data).toBe('first');
    expect(layer.pick(100, 190)?.data).toBe('second');
  });

  it('leaves out what is outside the pane', () => {
    const layer = new MarkersLayer<string>();
    const drawn: string[] = [];
    layer.setData([
      { time: 900, price: 150, side: 'below', color: '#0f0', label: 'right of the view' },
      { time: 100, price: 900, side: 'below', color: '#0f0', label: 'under the view' },
    ]);
    layer.drawOverlay(frame(drawn));
    expect(drawn).toEqual([]);
  });
});
