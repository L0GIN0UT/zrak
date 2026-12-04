import { describe, expect, it } from 'vitest';
import { cellOrigin, computeLayout, pixelToCellIndex } from './layout';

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
