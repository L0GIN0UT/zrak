import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STYLE,
  MAX_PALETTE_STOPS,
  PRESETS,
  normalizeStyle,
  samplePalette,
  srgbEncode,
  toneMap,
  type PaletteStop,
} from './style';

const stops: PaletteStop[] = [
  { at: 0, color: [0, 0, 0] },
  { at: 0.5, color: [200, 0, 0] },
  { at: 1, color: [255, 255, 255] },
];

describe('samplePalette', () => {
  it('returns the stop colours at the stops and clamps outside', () => {
    expect(samplePalette(stops, 0, 1)).toEqual([0, 0, 0]);
    expect(samplePalette(stops, 0.5, 1)).toEqual([200, 0, 0]);
    expect(samplePalette(stops, 1, 1)).toEqual([255, 255, 255]);
    expect(samplePalette(stops, -1, 1)).toEqual([0, 0, 0]);
    expect(samplePalette(stops, 2, 1)).toEqual([255, 255, 255]);
  });

  it('blends linearly between stops when blend = 1', () => {
    expect(samplePalette(stops, 0.25, 1)).toEqual([100, 0, 0]);
    const c = samplePalette(stops, 0.75, 1);
    expect(c[0]).toBeCloseTo(227.5, 5);
    expect(c[1]).toBeCloseTo(127.5, 5);
  });

  it('gives hard steps when blend -> 0', () => {
    expect(samplePalette(stops, 0.2, 0)).toEqual([0, 0, 0]);
    expect(samplePalette(stops, 0.3, 0)).toEqual([200, 0, 0]);
  });

  it('handles a single stop', () => {
    expect(samplePalette([{ at: 0.3, color: [1, 2, 3] }], 0.9, 1)).toEqual([1, 2, 3]);
  });

  it('is monotonic along a luminance ramp for a monotonic palette', () => {
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const c = samplePalette(stops, i / 100, 0.4)[0];
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
  });
});

describe('toneMap', () => {
  const s = { ...DEFAULT_STYLE, blackThreshold: 0.1 };
  it('empties black and anything at or below the threshold', () => {
    expect(toneMap(0, s)).toBe(0);
    expect(toneMap(0.005, s)).toBe(0); // encoded ~0.06
  });
  it('maps white to 1 and is monotonic', () => {
    expect(toneMap(1, s)).toBeCloseTo(1, 10);
    let prev = 0;
    for (let i = 0; i <= 100; i++) {
      const q = toneMap(i / 100, s);
      expect(q).toBeGreaterThanOrEqual(prev);
      prev = q;
    }
  });
  it('starts just above zero right after the threshold', () => {
    const q = toneMap(0.02, s); // encoded ~0.15 > 0.1
    expect(q).toBeGreaterThan(0);
    expect(q).toBeLessThan(0.1);
  });
  it('exposure doubles linear light per stop', () => {
    const base = { ...s, blackThreshold: 0 };
    expect(toneMap(0.1, { ...base, exposure: 1 })).toBeCloseTo(toneMap(0.2, base), 10);
  });
  it('invert flips brightness', () => {
    const base = { ...s, blackThreshold: 0 };
    const y = 0.3;
    expect(toneMap(y, { ...base, invert: true })).toBeCloseTo(1 - toneMap(y, base), 10);
  });
  it('contrast pivots on encoded mid grey', () => {
    const mid = 0.21404; // srgbEncode(mid) = 0.5
    expect(srgbEncode(mid)).toBeCloseTo(0.5, 4);
    const base = { ...s, blackThreshold: 0 };
    expect(toneMap(mid, { ...base, contrast: 2 })).toBeCloseTo(0.5, 3);
  });
});

describe('normalizeStyle', () => {
  it('clamps numeric parameters to their ranges', () => {
    const s = normalizeStyle({
      exposure: 99,
      contrast: -5,
      gamma: 0,
      blackThreshold: 3,
    });
    expect(s.exposure).toBe(4);
    expect(s.contrast).toBe(0);
    expect(s.gamma).toBe(0.2);
    expect(s.blackThreshold).toBe(0.95);
  });

  it('keeps the base value for NaN, Infinity and wrong types', () => {
    const base = { ...DEFAULT_STYLE, exposure: 1, gamma: 2 };
    const s = normalizeStyle(
      {
        exposure: Number.NaN,
        gamma: Number.POSITIVE_INFINITY,
        invert: 'yes' as unknown as boolean,
      },
      base,
    );
    expect(s.exposure).toBe(1);
    expect(s.gamma).toBe(2);
    expect(s.invert).toBe(false);
  });

  it('keeps the base charset for an empty or blank charset', () => {
    expect(normalizeStyle({ charset: '  \n' }).charset).toBe(DEFAULT_STYLE.charset);
    expect(normalizeStyle({ charset: 'ab' }).charset).toBe('ab');
  });

  it('sorts, clamps and caps palette stops', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      at: 1 - i / 12,
      color: [300, -4, 12.4] as const,
    }));
    const s = normalizeStyle({ color: { mode: 'palette', stops: many, blend: 7 } });
    if (s.color.mode !== 'palette') throw new Error('mode');
    expect(s.color.stops).toHaveLength(MAX_PALETTE_STOPS);
    const ats = s.color.stops.map((t) => t.at);
    expect(ats).toEqual([...ats].sort((a, b) => a - b));
    expect(s.color.stops[0]?.color).toEqual([255, 0, 12]);
    expect(s.color.blend).toBe(1);
  });

  it('falls back to the base palette when no valid stop is given', () => {
    const s = normalizeStyle(
      { color: { mode: 'palette', stops: [], blend: 0.5 } },
      PRESETS.crimson,
    );
    if (s.color.mode !== 'palette') throw new Error('mode');
    expect(s.color.stops).toEqual(
      PRESETS.crimson.color.mode === 'palette' ? PRESETS.crimson.color.stops : [],
    );
    expect(s.color.blend).toBe(0.5);
  });

  it('clamps the source colour floor and does not mutate its input', () => {
    const s = normalizeStyle({ color: { mode: 'source', minLevel: 4 } });
    expect(s.color).toEqual({ mode: 'source', minLevel: 1 });
    expect(DEFAULT_STYLE.exposure).toBe(0);
  });

  it('presets are valid fixed points of normalizeStyle', () => {
    for (const p of Object.values(PRESETS)) expect(normalizeStyle(p)).toEqual(p);
  });
});
