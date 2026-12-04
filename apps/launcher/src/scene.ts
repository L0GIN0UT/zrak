import { lookupGlyph } from '@asci/engine';

const CRIMSON: readonly [number, number, number] = [196, 18, 48];
const WHITE: readonly [number, number, number] = [255, 255, 255];

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Eyelid opening 0..1: a short blink every four seconds. */
export function blink(t: number): number {
  const phase = t % 4;
  if (phase > 0.25) return 1;
  return Math.abs(phase - 0.125) / 0.125;
}

/**
 * Brightness 0..1 of an animated eye at cell (col, row): drifting gaze, rotating iris fibres and
 * a periodic blink, so every frame really changes. Black outside the lid. Pure.
 */
export function eyeBrightness(
  col: number,
  row: number,
  cols: number,
  rows: number,
  t: number,
): number {
  // Isotropic coordinates in units of rows (a cell is 1.5x as tall as wide).
  const x = (col + 0.5) * (2 / 3);
  const y = row + 0.5;
  const w = cols * (2 / 3);
  const cx = w * 0.5;
  const cy = rows * 0.5;

  const open = blink(t);
  const halfW = w * 0.42;
  const nx = (x - cx) / halfW;
  const lid = rows * 0.4 * open * Math.max(0, 1 - nx * nx);
  const dy = y - cy;
  if (Math.abs(dy) > lid + 0.6) return 0;
  const edge = smoothstep(lid - 1.2, lid + 0.4, Math.abs(dy));

  const gx = cx + Math.sin(t * 0.6) * rows * 0.1;
  const gy = cy + Math.cos(t * 0.45) * rows * 0.04;
  const ex = x - gx;
  const ey = y - gy;
  const d = Math.hypot(ex, ey);
  const a = Math.atan2(ey, ex);
  const irisR = rows * 0.3;
  const pupilR = rows * 0.11;

  let b = 0.12; // sclera
  if (d < irisR) {
    const fibres = 0.5 + 0.5 * Math.sin(a * 28 + t * 0.4 + d * 0.3);
    b = 0.35 + 0.45 * fibres * smoothstep(pupilR, irisR * 0.7, d);
    b = Math.max(b, 0.75 * smoothstep(irisR * 0.8, irisR, d)); // limbal ring
  }
  if (d < pupilR) b = 0;
  const hx = ex + rows * 0.08;
  const hy = ey + rows * 0.08;
  if (Math.hypot(hx, hy) < rows * 0.04) b = 1; // specular highlight
  return clamp01(Math.max(b, edge * 0.9));
}

/** Fills the engine cell buffers for time `t`; `lut` is the ramp's brightness LUT. No allocations. */
export function fillEye(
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
      const b = eyeBrightness(c, r, cols, rows, t);
      glyphs[i] = lookupGlyph(lut, b);
      const k = smoothstep(0.6, 0.95, b);
      const o = i * 3;
      colors[o] = CRIMSON[0] + (WHITE[0] - CRIMSON[0]) * k;
      colors[o + 1] = CRIMSON[1] + (WHITE[1] - CRIMSON[1]) * k;
      colors[o + 2] = CRIMSON[2] + (WHITE[2] - CRIMSON[2]) * k;
    }
  }
}

/** 5x7 bitmap letters for the debug marker label (rows top to bottom, bit 4 = leftmost column). */
const LETTERS: Readonly<Record<string, readonly number[]>> = {
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
};
const MARKER_LABEL = 'WALLPAPER';
const MARKER_FRAME = 2;
const MARKER_BLOCK_COLS = 3;
const MARKER_BLOCK_ROWS = 2;
const MARKER_GAP_COLS = 2;

function markerLabelPixel(col: number, row: number, cols: number, rows: number): boolean {
  const width =
    MARKER_LABEL.length * 5 * MARKER_BLOCK_COLS + (MARKER_LABEL.length - 1) * MARKER_GAP_COLS;
  const left = Math.floor((cols - width) / 2);
  const top = Math.floor((rows - 7 * MARKER_BLOCK_ROWS) / 2);
  const x = col - left;
  const y = row - top;
  if (x < 0 || y < 0 || x >= width || y >= 7 * MARKER_BLOCK_ROWS) return false;
  const pitch = 5 * MARKER_BLOCK_COLS + MARKER_GAP_COLS;
  const letter = LETTERS[MARKER_LABEL.charAt(Math.floor(x / pitch))];
  const within = x % pitch;
  if (!letter || within >= 5 * MARKER_BLOCK_COLS) return false;
  const bits = letter[Math.floor(y / MARKER_BLOCK_ROWS)] ?? 0;
  return ((bits >> (4 - Math.floor(within / MARKER_BLOCK_COLS))) & 1) === 1;
}

/**
 * Debug marker for checking wallpaper placement by looking: a bright frame on the grid edge, a big
 * label and a solid dark-blue field, all in the densest glyph. Unmistakably not a desktop picture.
 * Pure; no allocations.
 */
export function fillMarker(
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  lut: Uint16Array,
): void {
  const solid = lookupGlyph(lut, 1);
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++, i++) {
      const frame =
        r < MARKER_FRAME ||
        c < MARKER_FRAME ||
        r >= rows - MARKER_FRAME ||
        c >= cols - MARKER_FRAME;
      const label = markerLabelPixel(c, r, cols, rows);
      glyphs[i] = solid;
      const o = i * 3;
      const [red, green, blue] = frame ? [255, 225, 0] : label ? [255, 255, 255] : [0, 36, 96];
      colors[o] = red;
      colors[o + 1] = green;
      colors[o + 2] = blue;
    }
  }
}
