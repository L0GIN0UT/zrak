import { describe, expect, it } from 'vitest';
import { buildGlyphLut } from '@asci/engine';
import { fillTestPattern, patternBrightness } from './pattern';

const lut = buildGlyphLut([0, 0.1, 0.2, 0.4, 0.8]);

describe('test pattern', () => {
  it('is a pure function of time and position', () => {
    expect(patternBrightness(40, 20, 168, 74, 3.25)).toBe(patternBrightness(40, 20, 168, 74, 3.25));
    const a = { g: new Uint16Array(168 * 74), c: new Uint8Array(168 * 74 * 3) };
    const b = { g: new Uint16Array(168 * 74), c: new Uint8Array(168 * 74 * 3) };
    fillTestPattern(a.g, a.c, 168, 74, 1.5, lut);
    fillTestPattern(b.g, b.c, 168, 74, 1.5, lut);
    expect(a.g).toEqual(b.g);
    expect(a.c).toEqual(b.c);
  });

  it('stays within [0, 1] and contains both truly empty and dense cells', () => {
    let empty = 0;
    let dense = 0;
    for (let r = 0; r < 74; r++) {
      for (let c = 0; c < 168; c++) {
        const b = patternBrightness(c, r, 168, 74, 2);
        expect(b).toBeGreaterThanOrEqual(0);
        expect(b).toBeLessThanOrEqual(1);
        if (b === 0) empty++;
        if (b > 0.9) dense++;
      }
    }
    expect(empty).toBeGreaterThan(500);
    expect(dense).toBeGreaterThan(0);
  });
});
