/** RGBA with 0–255 channels; the GPU receives these as normalized u8. */
export type RGBA = readonly [number, number, number, number];

const cache = new Map<string, RGBA>();

/**
 * Parse `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`.
 * Anything else resolves to opaque magenta so mistakes are visible, not silent.
 */
export function parseColor(input: string): RGBA {
  const hit = cache.get(input);
  if (hit) return hit;
  const value = input.trim().toLowerCase();
  let out: RGBA = [255, 0, 255, 255];
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (value === 'transparent') out = [0, 0, 0, 0];
  else if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
    const n = (i: number) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16);
    out = [n(0), n(1), n(2), full.length === 8 ? n(3) : 255];
  } else {
    const fn = /^rgba?\(([^)]+)\)$/.exec(value)?.[1];
    if (fn) {
      // Percent means 0–255 for channels but 0–1 for alpha.
      const parts = fn
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map((p, i) => (!p.endsWith('%') ? Number.parseFloat(p) : Number.parseFloat(p) * (i === 3 ? 0.01 : 2.55)));
      if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
        const alpha = parts[3] === undefined ? 1 : parts[3] > 1 ? parts[3] / 255 : parts[3];
        out = [clamp255(parts[0]!), clamp255(parts[1]!), clamp255(parts[2]!), clamp255(alpha * 255)];
      }
    }
  }
  cache.set(input, out);
  return out;
}

/** The same colour with alpha `alpha` (0–1). */
export const withAlpha = (color: RGBA, alpha: number): RGBA => [color[0], color[1], color[2], clamp255(alpha * 255)];
/** CSS `rgba()` text for a colour. */
export const toCss = (c: RGBA) => `rgba(${c[0]},${c[1]},${c[2]},${(c[3] / 255).toFixed(3)})`;
const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
