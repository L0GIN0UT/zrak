import { describe, expect, it } from 'vitest';
import { buildGlyphLut, buildRamp, lookupGlyph, orderByCoverage, uniqueGlyphs } from './ramp';

describe('orderByCoverage', () => {
  it('sorts indices by ascending coverage', () => {
    expect(orderByCoverage([0.5, 0.1, 0.9, 0.3])).toEqual([1, 3, 0, 2]);
  });

  it('is stable for ties', () => {
    expect(orderByCoverage([0.2, 0.1, 0.2, 0.1, 0.2])).toEqual([1, 3, 0, 2, 4]);
  });

  it('handles empty input', () => {
    expect(orderByCoverage([])).toEqual([]);
  });
});

describe('uniqueGlyphs', () => {
  it('drops duplicates, whitespace and control characters, keeping first-seen order', () => {
    expect(uniqueGlyphs('ba b\ta\n.')).toEqual(['b', 'a', '.']);
  });

  it('treats astral code points as one glyph', () => {
    expect(uniqueGlyphs('a😀a')).toEqual(['a', '😀']);
  });
});

describe('buildRamp', () => {
  it('puts the empty cell first and orders the rest monotonically', () => {
    const ramp = buildRamp(['#', '.', '+', ':'], [0.9, 0.1, 0.5, 0.1]);
    expect(ramp.chars).toEqual([' ', '.', ':', '+', '#']);
    const c = Array.from(ramp.coverage);
    expect(c[0]).toBe(0);
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1] ?? 0);
  });

  it('drops glyphs that leave no ink', () => {
    const ramp = buildRamp(['a', 'b'], [0, 0.4]);
    expect(ramp.chars).toEqual([' ', 'b']);
  });

  it('rejects mismatched input', () => {
    expect(() => buildRamp(['a'], [])).toThrow();
  });
});

describe('buildGlyphLut', () => {
  const even = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
  // Uneven: a few light glyphs, then a big jump to the dense ones.
  const uneven = [0, 0.02, 0.04, 0.06, 0.5, 0.9];

  it('maps 0 to the empty cell and 255 to the densest glyph', () => {
    for (const cov of [even, uneven]) {
      const lut = buildGlyphLut(cov);
      expect(lut).toHaveLength(256);
      expect(lut[0]).toBe(0);
      expect(lut[255]).toBe(cov.length - 1);
    }
  });

  it('never uses the empty slot for non-zero brightness', () => {
    const lut = buildGlyphLut(uneven);
    for (let k = 1; k < 256; k++) expect(lut[k]).toBeGreaterThanOrEqual(1);
  });

  it('is monotonic', () => {
    for (const cov of [even, uneven]) {
      const lut = buildGlyphLut(cov);
      for (let k = 1; k < 256; k++) expect(lut[k]).toBeGreaterThanOrEqual(lut[k - 1] ?? 0);
    }
  });

  it('is linear in coverage, not in ramp index', () => {
    const lut = buildGlyphLut(uneven);
    // Half brightness targets 0.45 coverage: the 0.5 glyph (index 4), where an index-linear
    // map would pick round(0.5 * 5) = 3 (coverage 0.06).
    expect(lut[128]).toBe(4);
    // Every entry is the nearest glyph by coverage.
    for (let k = 1; k < 256; k++) {
      const target = (k / 255) * 0.9;
      const picked = uneven[lut[k] ?? 0] ?? 0;
      for (let i = 1; i < uneven.length; i++) {
        expect(Math.abs(picked - target)).toBeLessThanOrEqual(
          Math.abs((uneven[i] ?? 0) - target) + 1e-9,
        );
      }
    }
  });

  it('spreads an even ramp evenly', () => {
    const lut = buildGlyphLut(even);
    expect(lut[128]).toBe(3); // target 0.25 sits between 0.2 and 0.3; ties go denser
  });

  it('degenerates safely for tiny ramps', () => {
    expect(Array.from(buildGlyphLut([0])).every((v) => v === 0)).toBe(true);
    expect(Array.from(buildGlyphLut([])).every((v) => v === 0)).toBe(true);
    expect(buildGlyphLut([0, 0.3])[255]).toBe(1);
  });

  it('is part of every ramp', () => {
    const ramp = buildRamp(['#', '.', '+'], [0.9, 0.1, 0.5]);
    expect(ramp.lut[255]).toBe(3);
    expect(ramp.lut[0]).toBe(0);
  });
});

describe('lookupGlyph', () => {
  const lut = buildGlyphLut([0, 0.1, 0.2, 0.3, 0.4]);
  it('maps 0 to empty and 1 to the densest glyph', () => {
    expect(lookupGlyph(lut, 0)).toBe(0);
    expect(lookupGlyph(lut, 1)).toBe(4);
  });
  it('clamps out-of-range and invalid values', () => {
    expect(lookupGlyph(lut, -3)).toBe(0);
    expect(lookupGlyph(lut, 7)).toBe(4);
    expect(lookupGlyph(lut, Number.NaN)).toBe(0);
  });
});
