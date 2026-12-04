import { describe, expect, it } from 'vitest';
import { blink, eyeBrightness, fillMarker } from './scene';

describe('eye scene', () => {
  it('stays within 0..1 over the whole grid', () => {
    for (const t of [0, 0.1, 1.3, 7.7]) {
      for (let r = 0; r < 74; r += 3) {
        for (let c = 0; c < 168; c += 3) {
          const b = eyeBrightness(c, r, 168, 74, t);
          expect(b).toBeGreaterThanOrEqual(0);
          expect(b).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('keeps the corners black and animates between frames', () => {
    expect(eyeBrightness(0, 0, 168, 74, 1)).toBe(0);
    let diff = 0;
    for (let c = 0; c < 168; c++) {
      diff += Math.abs(eyeBrightness(c, 37, 168, 74, 1) - eyeBrightness(c, 37, 168, 74, 1.5));
    }
    expect(diff).toBeGreaterThan(0.1);
  });

  it('blinks closed and reopens', () => {
    expect(blink(0.125)).toBeCloseTo(0, 5);
    expect(blink(2)).toBe(1);
  });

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
