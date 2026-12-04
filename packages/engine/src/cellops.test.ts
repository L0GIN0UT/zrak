import { describe, expect, it } from 'vitest';
import { flipRowsInPlace, resampleCells, type CellArrays } from './cellops';

const image = (w: number, h: number, offset = 0): Uint8Array => {
  const buf = new Uint8Array(offset + w * h * 4);
  const view = buf.subarray(offset);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w * 4; x++) view[y * w * 4 + x] = y * 16 + (x % 16);
  return view;
};

const rowOf = (img: Uint8Array, w: number, y: number): number[] =>
  Array.from(img.subarray(y * w * 4, (y + 1) * w * 4));

describe('flipRowsInPlace', () => {
  it('reverses even heights (aligned)', () => {
    const img = image(3, 4);
    const before = [0, 1, 2, 3].map((y) => rowOf(img, 3, y));
    flipRowsInPlace(img, 3, 4);
    expect([0, 1, 2, 3].map((y) => rowOf(img, 3, y))).toEqual([...before].reverse());
  });
  it('keeps the middle row of an odd height', () => {
    const img = image(5, 3);
    const before = [0, 1, 2].map((y) => rowOf(img, 5, y));
    flipRowsInPlace(img, 5, 3);
    expect(rowOf(img, 5, 1)).toEqual(before[1]);
    expect(rowOf(img, 5, 0)).toEqual(before[2]);
    expect(rowOf(img, 5, 2)).toEqual(before[0]);
  });
  it('handles an unaligned byteOffset', () => {
    for (const offset of [1, 2, 3]) {
      const img = image(2, 5, offset);
      expect(img.byteOffset % 4).toBe(offset);
      const before = [0, 1, 2, 3, 4].map((y) => rowOf(img, 2, y));
      flipRowsInPlace(img, 2, 5);
      expect([0, 1, 2, 3, 4].map((y) => rowOf(img, 2, y))).toEqual([...before].reverse());
    }
  });
  it('is a no-op for one row and its own inverse', () => {
    const one = image(4, 1);
    const copy = one.slice();
    flipRowsInPlace(one, 4, 1);
    expect(one).toEqual(copy);
    const img = image(3, 6);
    const orig = img.slice();
    flipRowsInPlace(img, 3, 6);
    flipRowsInPlace(img, 3, 6);
    expect(img).toEqual(orig);
  });
  it('rejects a buffer that is too small', () => {
    expect(() => flipRowsInPlace(new Uint8Array(8), 2, 2)).toThrow();
  });
});

const grid = (cols: number, rows: number): CellArrays => {
  const glyphs = new Uint16Array(cols * rows);
  const colors = new Uint8Array(cols * rows * 3);
  for (let i = 0; i < cols * rows; i++) {
    glyphs[i] = i + 1;
    colors[i * 3] = i;
    colors[i * 3 + 1] = i + 100;
    colors[i * 3 + 2] = i + 200;
  }
  return { cols, rows, glyphs, colors };
};

describe('resampleCells', () => {
  it('1x1 source fills any size', () => {
    const r = resampleCells(grid(1, 1), 3, 2);
    expect(Array.from(r.glyphs)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(r.colors.length).toBe(18);
    expect(Array.from(r.colors.subarray(0, 3))).toEqual([0, 100, 200]);
  });
  it('shrinks to 1x1 taking the top-left cell', () => {
    const r = resampleCells(grid(4, 3), 1, 1);
    expect(Array.from(r.glyphs)).toEqual([1]);
  });
  it('upsampling repeats cells nearest-neighbour', () => {
    const r = resampleCells(grid(2, 2), 4, 4);
    expect(Array.from(r.glyphs)).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 3, 3, 4, 4, 3, 3, 4, 4]);
  });
  it('downsampling picks source cells and keeps colour triplets together', () => {
    const src = grid(4, 4);
    const r = resampleCells(src, 2, 2);
    expect(Array.from(r.glyphs)).toEqual([1, 3, 9, 11]);
    expect(Array.from(r.colors.subarray(3, 6))).toEqual([2, 102, 202]);
  });
  it('odd sizes stay inside the source', () => {
    const r = resampleCells(grid(3, 5), 7, 3);
    expect(r.glyphs.length).toBe(21);
    for (const g of r.glyphs) expect(g).toBeGreaterThanOrEqual(1);
    for (const g of r.glyphs) expect(g).toBeLessThanOrEqual(15);
  });
  it('does not modify the source', () => {
    const src = grid(2, 2);
    const copy = src.glyphs.slice();
    resampleCells(src, 5, 5);
    expect(src.glyphs).toEqual(copy);
  });
});
