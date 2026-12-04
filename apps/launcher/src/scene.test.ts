import { describe, expect, it } from 'vitest';
import { fillMarker } from './scene';

describe('debug marker', () => {
  it('draws the debug marker: bright frame, label in the middle, no empty cells', () => {
    const cols = 168;
    const rows = 74;
    const glyphs = new Uint16Array(cols * rows);
    const colors = new Uint8Array(cols * rows * 3);
    fillMarker(glyphs, colors, cols, rows, new Uint16Array(256).fill(9));
    expect(glyphs.every((g) => g === 9)).toBe(true);
    expect([colors[0], colors[1], colors[2]]).toEqual([255, 225, 0]); // frame corner
    const field = (2 * cols + 2) * 3;
    expect([colors[field], colors[field + 1], colors[field + 2]]).toEqual([0, 36, 96]);
    let label = 0;
    for (let i = 0; i < cols * rows; i++) if (colors[i * 3 + 2] === 255) label++;
    expect(label).toBeGreaterThan(300);
  });
});
