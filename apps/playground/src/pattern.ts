import { lookupGlyph } from '@asci/engine';

/** Three-tone palette: black (empty cells), crimson, white. */
export const CRIMSON: readonly [number, number, number] = [196, 18, 48];
export const WHITE: readonly [number, number, number] = [255, 255, 255];

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Brightness 0..1 of the test pattern at cell (col, row) and time `t` seconds. Pure. */
export function patternBrightness(
  col: number,
  row: number,
  cols: number,
  rows: number,
  t: number,
): number {
  // Isotropic coordinates in units of rows: a cell is 1.5x as tall as it is wide.
  const x = (col + 0.5) * (2 / 3);
  const y = row + 0.5;
  const w = cols * (2 / 3);

  // Moving radial gradient: bright centre falling off to nothing.
  const cx = w * (0.5 + 0.28 * Math.sin(t * 0.7));
  const cy = rows * (0.5 + 0.25 * Math.sin(t * 0.9 + 1.3));
  const d = Math.hypot(x - cx, y - cy);
  let b = clamp01(1 - d / (rows * 0.62));
  b = b * b * (3 - 2 * b);

  // A faint travelling ripple so the mid ramp is exercised too.
  b = clamp01(b + 0.12 * Math.sin(d * 0.55 - t * 2.0) * smoothstep(0.02, 0.3, b));

  // Dark empty regions: three drifting ellipses cut the image to true black.
  for (let k = 0; k < 3; k++) {
    const hx = w * (0.5 + 0.42 * Math.sin(t * (0.35 + 0.11 * k) + k * 2.1));
    const hy = rows * (0.5 + 0.38 * Math.cos(t * (0.3 + 0.07 * k) + k * 1.7));
    const rx = rows * (0.16 + 0.04 * k);
    const ry = rows * (0.12 + 0.03 * k);
    const e = Math.hypot((x - hx) / rx, (y - hy) / ry);
    b *= smoothstep(0.85, 1.15, e);
  }
  return b < 0.05 ? 0 : b;
}

/** Fills the engine cell buffers for time `t`; `lut` is the ramp's brightness LUT. No allocations. */
export function fillTestPattern(
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  t: number,
  lut: Uint16Array,
): void {
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++, i++) {
      const b = patternBrightness(c, r, cols, rows, t);
      glyphs[i] = lookupGlyph(lut, b);
      // crimson in the mid tones, easing to white in the brightest cells
      const k = smoothstep(0.6, 0.9, b);
      const o = i * 3;
      colors[o] = CRIMSON[0] + (WHITE[0] - CRIMSON[0]) * k;
      colors[o + 1] = CRIMSON[1] + (WHITE[1] - CRIMSON[1]) * k;
      colors[o + 2] = CRIMSON[2] + (WHITE[2] - CRIMSON[2]) * k;
    }
  }
}
