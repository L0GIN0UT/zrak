/** Pure CPU helpers of the renderer, split out so they can be unit-tested without a GL context. */

/** Row-major cell arrays: one glyph index and three colour bytes per cell. */
export interface CellArrays {
  readonly cols: number;
  readonly rows: number;
  readonly glyphs: Uint16Array;
  readonly colors: Uint8Array;
}

/**
 * Reverses the row order of a tightly packed RGBA8 image in place (GL reads rows bottom to top).
 * Works for any `byteOffset` (a 32-bit view is used only when the offset is 4-aligned) and any
 * height; the middle row of an odd height stays put.
 */
export function flipRowsInPlace(pixels: Uint8Array, width: number, height: number): void {
  const rowBytes = width * 4;
  if (pixels.length < rowBytes * height) throw new Error('Pixel buffer is too small');
  if (pixels.byteOffset % 4 === 0) {
    const px = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
    for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
      const a = top * width;
      const b = bottom * width;
      for (let x = 0; x < width; x++) {
        const t = px[a + x] as number;
        px[a + x] = px[b + x] as number;
        px[b + x] = t;
      }
    }
  } else {
    for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
      const a = top * rowBytes;
      const b = bottom * rowBytes;
      for (let x = 0; x < rowBytes; x++) {
        const t = pixels[a + x] as number;
        pixels[a + x] = pixels[b + x] as number;
        pixels[b + x] = t;
      }
    }
  }
}

/**
 * Nearest-neighbour resample of a cell grid to a new size (up or down). The result is a new
 * grid with new arrays; the source is untouched.
 */
export function resampleCells(old: CellArrays, cols: number, rows: number): CellArrays {
  const glyphs = new Uint16Array(cols * rows);
  const colors = new Uint8Array(cols * rows * 3);
  for (let y = 0; y < rows; y++) {
    const sy = Math.min(old.rows - 1, Math.floor((y * old.rows) / rows));
    for (let x = 0; x < cols; x++) {
      const sx = Math.min(old.cols - 1, Math.floor((x * old.cols) / cols));
      const si = sy * old.cols + sx;
      const di = y * cols + x;
      glyphs[di] = old.glyphs[si] ?? 0;
      colors[di * 3] = old.colors[si * 3] ?? 0;
      colors[di * 3 + 1] = old.colors[si * 3 + 1] ?? 0;
      colors[di * 3 + 2] = old.colors[si * 3 + 2] ?? 0;
    }
  }
  return { cols, rows, glyphs, colors };
}
