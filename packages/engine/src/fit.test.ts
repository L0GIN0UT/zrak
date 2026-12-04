import { describe, expect, it } from 'vitest';
import { fitSourceRect, sourceLod } from './fit';
import { computeLayout, gridAspect } from './layout';

const G = 1.5; // 168x74 grid at cell aspect 2/3

describe('fitSourceRect', () => {
  it('cover crops the longer axis of a wider source', () => {
    const r = fitSourceRect(1920, 1080, G, 'cover');
    expect(r.dv).toBe(1);
    expect(r.du).toBeCloseTo(1.5 / (16 / 9), 10);
    expect(r.u0).toBeCloseTo((1 - r.du) / 2, 10);
    expect(r.v0).toBe(0);
  });

  it('cover crops the vertical axis of a taller source', () => {
    const r = fitSourceRect(1000, 2000, G, 'cover');
    expect(r.du).toBe(1);
    expect(r.dv).toBeCloseTo(0.5 / 1.5, 10);
    expect(r.v0).toBeCloseTo((1 - r.dv) / 2, 10);
  });

  it('contain letterboxes: the grid maps beyond the source on one axis', () => {
    const wide = fitSourceRect(1920, 1080, G, 'contain');
    expect(wide.du).toBe(1);
    expect(wide.dv).toBeCloseTo(16 / 9 / 1.5, 10);
    expect(wide.v0).toBeLessThan(0);
    const tall = fitSourceRect(1000, 2000, G, 'contain');
    expect(tall.dv).toBe(1);
    expect(tall.du).toBeCloseTo(1.5 / 0.5, 10);
    expect(tall.u0).toBeLessThan(0);
  });

  it('is an identity when source and grid aspects match', () => {
    for (const mode of ['cover', 'contain'] as const) {
      const r = fitSourceRect(1500, 1000, G, mode);
      expect(r).toEqual({ u0: 0, v0: 0, du: 1, dv: 1 });
    }
  });

  it('centres the image', () => {
    for (const mode of ['cover', 'contain'] as const) {
      const r = fitSourceRect(1920, 1080, G, mode);
      expect(r.u0 + r.du / 2).toBeCloseTo(0.5, 10);
      expect(r.v0 + r.dv / 2).toBeCloseTo(0.5, 10);
    }
  });

  it('rejects invalid sizes', () => {
    expect(() => fitSourceRect(0, 10, G, 'cover')).toThrow();
    expect(() => fitSourceRect(10, 10, 0, 'cover')).toThrow();
  });
});

describe('sourceLod', () => {
  it('is 0 for small sources and grows with the downscale factor', () => {
    const r = fitSourceRect(100, 100, 1, 'cover');
    expect(sourceLod(100, 100, r, 168, 74, 4)).toBe(0);
    const big = fitSourceRect(4096, 2731, G, 'cover');
    const lod = sourceLod(4096, 2731, big, 168, 74, 4);
    expect(lod).toBeGreaterThan(1);
    expect(lod).toBeLessThanOrEqual(12);
  });
});

describe('fit with the real layout aspect', () => {
  it('integer cells change the grid aspect, and the fit follows it', () => {
    const layout = computeLayout(400, 200, 168, 74); // 1x2 px cells: far from 2/3
    const real = gridAspect(layout);
    const nominal = (168 * (2 / 3)) / 74;
    expect(real).toBeCloseTo((168 * layout.cellW) / (74 * layout.cellH), 12);
    expect(Math.abs(real - nominal) / nominal).toBeGreaterThan(0.1);
    // A source with exactly the on-screen aspect is shown unstretched and uncropped.
    const exact = fitSourceRect(real * 1000, 1000, real, 'cover');
    expect(exact).toEqual({ u0: 0, v0: 0, du: 1, dv: 1 });
    // Using the nominal aspect instead would crop it.
    expect(fitSourceRect(real * 1000, 1000, nominal, 'cover').dv).toBeLessThan(1);
  });
});
