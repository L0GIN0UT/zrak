import { describe, expect, it } from 'vitest';
import { brightnessToGlyphIndex, buildRamp, orderByCoverage, uniqueGlyphs } from './ramp';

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

describe('brightnessToGlyphIndex', () => {
  const n = 10;
  it('maps 0 to the empty cell and 1 to the densest glyph', () => {
    expect(brightnessToGlyphIndex(0, n)).toBe(0);
    expect(brightnessToGlyphIndex(1, n)).toBe(n - 1);
  });

  it('clamps out-of-range and invalid values', () => {
    expect(brightnessToGlyphIndex(-3, n)).toBe(0);
    expect(brightnessToGlyphIndex(7, n)).toBe(n - 1);
    expect(brightnessToGlyphIndex(Number.NaN, n)).toBe(0);
  });

  it('is monotonic', () => {
    let prev = 0;
    for (let i = 0; i <= 100; i++) {
      const idx = brightnessToGlyphIndex(i / 100, n);
      expect(idx).toBeGreaterThanOrEqual(prev);
      prev = idx;
    }
  });

  it('degenerates safely for tiny ramps', () => {
    expect(brightnessToGlyphIndex(1, 1)).toBe(0);
    expect(brightnessToGlyphIndex(1, 0)).toBe(0);
  });
});
