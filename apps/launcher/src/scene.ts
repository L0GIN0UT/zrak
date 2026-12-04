import { lookupGlyph } from '@asci/engine';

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
