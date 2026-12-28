import { describe, expect, it } from 'vitest';
import { cellOrigin, computeLayout, fillSurface, fixedLayout, pixelToCellIndex } from './layout';

describe('computeLayout', () => {
  it('fits 168x74 into 1920x1080 with integer cells and centred letterbox', () => {
    const l = computeLayout(1920, 1080, 168, 74);
    expect(l.cellH).toBe(14);
    expect(l.cellW).toBe(9);
    expect(l.width).toBe(168 * 9);
    expect(l.height).toBe(74 * 14);
    expect(l.originX).toBe(Math.floor((1920 - l.width) / 2));
    expect(l.originY).toBe(Math.floor((1080 - l.height) / 2));
  });

  it('letterboxes vertically in a wide-short window and horizontally in a narrow one', () => {
    const wide = computeLayout(4000, 800, 168, 74);
    expect(wide.height).toBeLessThanOrEqual(800);
    expect(wide.originX).toBeGreaterThan(0);
    const tall = computeLayout(700, 4000, 168, 74);
    expect(tall.width).toBeLessThanOrEqual(700);
    expect(tall.originY).toBeGreaterThan(0);
  });

  it('never overflows the canvas and keeps the cell aspect close to 2:3', () => {
    for (const [w, h] of [
      [1920, 1080],
      [2560, 1440],
      [3840, 2160],
      [1280, 720],
      [999, 777],
    ] as const) {
      const l = computeLayout(w, h, 168, 74);
      expect(l.width).toBeLessThanOrEqual(w);
      expect(l.height).toBeLessThanOrEqual(h);
      expect(Math.abs(l.cellW / l.cellH - 2 / 3)).toBeLessThan(0.1);
    }
  });

  it('never returns cells smaller than 1x1', () => {
    const l = computeLayout(10, 10, 168, 74);
    expect(l.cellW).toBe(1);
    expect(l.cellH).toBe(1);
    expect(l.originX).toBe(0);
  });
});

describe('default cell proportions', () => {
  it('makes a 168x74 grid about 3:2 on screen', () => {
    const l = computeLayout(1920, 1080, 168, 74);
    expect(Math.abs(l.width / l.height - 1.5)).toBeLessThan(0.1);
  });
});

describe('pixelToCellIndex / cellOrigin', () => {
  const cols = 168;
  const rows = 74;
  const l = computeLayout(1920, 1080, cols, rows);

  it('returns -1 in the letterbox', () => {
    expect(pixelToCellIndex(l, cols, rows, 0, 0)).toBe(-1);
    expect(pixelToCellIndex(l, cols, rows, l.originX - 1, l.originY)).toBe(-1);
    expect(pixelToCellIndex(l, cols, rows, l.originX + l.width, l.originY)).toBe(-1);
    expect(pixelToCellIndex(l, cols, rows, l.originX, l.originY + l.height)).toBe(-1);
  });

  it('maps grid corners to the first and last cell', () => {
    expect(pixelToCellIndex(l, cols, rows, l.originX, l.originY)).toBe(0);
    expect(pixelToCellIndex(l, cols, rows, l.originX + l.width - 1, l.originY + l.height - 1)).toBe(
      cols * rows - 1,
    );
  });

  it('round-trips with cellOrigin for every cell edge', () => {
    for (const [c, r] of [
      [0, 0],
      [5, 3],
      [167, 73],
      [80, 40],
    ] as const) {
      const o = cellOrigin(l, c, r);
      const idx = r * cols + c;
      expect(pixelToCellIndex(l, cols, rows, o.x, o.y)).toBe(idx);
      expect(pixelToCellIndex(l, cols, rows, o.x + l.cellW - 1, o.y + l.cellH - 1)).toBe(idx);
    }
  });
});

describe('fixedLayout', () => {
  it('fills a canvas made of whole cells exactly', () => {
    const l = fixedLayout(168 * 11, 74 * 14, 168, 74, 11, 14);
    expect(l).toEqual({ cellW: 11, cellH: 14, originX: 0, originY: 0, width: 1848, height: 1036 });
  });

  it('centres a grid larger than the canvas, its edges outside on both sides alike', () => {
    const l = fixedLayout(2352, 900, 168, 74, 14, 18);
    expect(l.originX).toBe(0);
    expect(l.originY).toBe(-216);
    expect(l.originY + l.height - 900).toBe(216);
    // every canvas pixel is inside the grid
    expect(pixelToCellIndex(l, 168, 74, 0, 0)).toBe(12 * 168);
    expect(pixelToCellIndex(l, 168, 74, 2351, 899)).toBeGreaterThan(0);
  });

  it('never makes cells smaller than one pixel', () => {
    const l = fixedLayout(10, 10, 4, 4, 0, Number.NaN);
    expect([l.cellW, l.cellH]).toEqual([1, 1]);
  });
});

describe('fillSurface', () => {
  const STRETCH = 0.13;
  /** Columns and rows of a 168 x 74 grid of 0.7 cells left outside a box, and the cell shape seen. */
  const fill = (w: number, h: number) => {
    const s = fillSurface(w, h, 168, 74, 0.7, STRETCH);
    const l = fixedLayout(s.width, s.height, 168, 74, s.cellW, s.cellH);
    const seenCols = s.width / s.cellW;
    const seenRows = s.height / s.cellH;
    return {
      s,
      l,
      cutCols: 168 - seenCols,
      cutRows: 74 - seenRows,
      // the canvas is stretched over the box: this is the cell as the eye gets it
      seen: w / seenCols / (h / seenRows) / 0.7,
    };
  };

  it('shows the whole grid on 16:9, 16:10 and 3:2 screens: no bars, nothing cut off', () => {
    for (const [w, h] of [
      [1920, 1080],
      [2066, 1162], // 2560 x 1440 after the pixel cap
      [1366, 768],
      [1920, 1200],
      [1960, 1225],
      [2160, 1440],
      [640, 360],
      [300, 169],
    ] as const) {
      const f = fill(w, h);
      expect([f.cutCols, f.cutRows]).toEqual([0, 0]);
      expect([f.l.originX, f.l.originY]).toEqual([0, 0]);
      expect([f.l.width, f.l.height]).toEqual([f.s.width, f.s.height]);
      expect(Math.abs(f.seen - 1)).toBeLessThanOrEqual(STRETCH);
    }
  });

  it('never asks for a canvas larger than the box', () => {
    for (const [w, h] of [
      [1920, 1080],
      [2394, 1002],
      [1080, 1920],
      [100, 60],
      [1, 1],
    ] as const) {
      const { s } = fill(w, h);
      expect(s.width).toBeGreaterThanOrEqual(1);
      expect(s.height).toBeGreaterThanOrEqual(1);
      expect(s.width).toBeLessThanOrEqual(w);
      expect(s.height).toBeLessThanOrEqual(h);
    }
  });

  it('a very wide box keeps every column and loses rows, with cells at the limit', () => {
    const f = fill(2394, 1002); // 3440 x 1440 after the pixel cap
    expect(f.cutCols).toBe(0);
    expect(f.cutRows).toBeGreaterThan(10);
    expect(f.cutRows).toBeLessThan(20);
    expect(f.seen).toBeCloseTo(1 + STRETCH, 2);
    expect(f.l.originX).toBe(0);
    expect(f.l.originY).toBeLessThan(0);
  });

  it('a tall box keeps every row and loses columns', () => {
    const f = fill(1080, 1920);
    expect(f.cutRows).toBe(0);
    expect(f.cutCols).toBeGreaterThan(80);
    expect(f.seen).toBeCloseTo(1 / (1 + STRETCH), 2);
    expect(f.l.originY).toBe(0);
    expect(f.l.originX).toBeLessThan(0);
  });

  it('a grid made for the shape of the box is shown whole at any density', () => {
    // An own picture: the rows follow the box, whatever number of columns the user picked.
    for (const cols of [40, 60, 97, 120, 168, 211, 240]) {
      const rows = Math.max(1, Math.round((cols * (2 / 3)) / (16 / 9)));
      const s = fillSurface(2066, 1162, cols, rows, 2 / 3, STRETCH);
      expect([s.width, s.height]).toEqual([cols * s.cellW, rows * s.cellH]);
    }
  });

  it('without a stretch the cells keep their shape and the rest is cut', () => {
    const s = fillSurface(1920, 1080, 168, 74, 0.7);
    const seen = 1920 / (s.width / s.cellW) / (1080 / (s.height / s.cellH)) / 0.7;
    expect(seen).toBeCloseTo(1, 2);
    expect(s.height / s.cellH).toBeLessThan(70);
  });
});
