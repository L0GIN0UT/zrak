import { describe, expect, it } from 'vitest';
import { buildRamp, uniqueGlyphs } from './ramp';
import {
  CHARSETS,
  DEFAULT_STYLE,
  DETAIL_LOCAL,
  DETAIL_THIN,
  MAX_PALETTE_STOPS,
  PRESETS,
  applyDetail,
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

describe('toneMap edge cases', () => {
  const ys = [0, 0.001, 0.01, 0.05, 0.2, 0.5, 1];
  const check = (style: typeof DEFAULT_STYLE): number[] => {
    const out = ys.map((y) => toneMap(y, style));
    for (const q of out) {
      expect(Number.isFinite(q)).toBe(true);
      expect(q).toBeGreaterThanOrEqual(0);
      expect(q).toBeLessThanOrEqual(1);
    }
    return out;
  };
  const base = { ...DEFAULT_STYLE, detail: 0 };

  it('threshold 0: only true black is empty, white is 1', () => {
    const out = check({ ...base, blackThreshold: 0 });
    expect(out[0]).toBe(0);
    expect(out[1]).toBeGreaterThan(0);
    expect(out[6]).toBeCloseTo(1, 10);
  });
  it('threshold 0.95: nearly everything is empty, white still maps to 1', () => {
    const out = check({ ...base, blackThreshold: 0.95 });
    expect(out.slice(0, 6).every((q) => q === 0)).toBe(true);
    expect(out[6]).toBeCloseTo(1, 10);
  });
  it('gamma 0.2 darkens and gamma 5 brightens mid tones; both stay monotonic', () => {
    const lo = check({ ...base, blackThreshold: 0, gamma: 0.2 });
    const hi = check({ ...base, blackThreshold: 0, gamma: 5 });
    expect(lo[5] ?? 1).toBeLessThan(hi[5] ?? 0);
    for (const out of [lo, hi]) expect([...out].sort((a, b) => a - b)).toEqual(out);
  });
  it('contrast 0 flattens every input to one value, contrast 4 stays in range', () => {
    const flat = check({ ...base, blackThreshold: 0, contrast: 0 });
    expect(new Set(flat).size).toBe(1);
    check({ ...base, contrast: 4 });
  });
  it('invert + threshold: black becomes the brightest, white is empty at threshold > 0', () => {
    const out = check({ ...base, invert: true, blackThreshold: 0.1 });
    expect(out[0]).toBeCloseTo(1, 10);
    expect(out[6]).toBe(0);
    expect([...out].sort((a, b) => b - a)).toEqual(out);
  });
});

describe('applyDetail', () => {
  it('is the identity for flat areas and for detail 0', () => {
    expect(applyDetail(0.4, 0.4, 0.4, 1)).toBeCloseTo(0.4, 12);
    expect(applyDetail(0.4, 0.9, 0.1, 0)).toBe(0.4);
  });
  it('pulls the mean toward the brightest tap (thin lines)', () => {
    const v = applyDetail(0.3, 0.9, 0.3, 1);
    expect(v).toBeCloseTo(0.3 + DETAIL_THIN * 0.6, 12);
  });
  it('adds local contrast against the neighbourhood and clamps', () => {
    expect(applyDetail(0.5, 0.5, 0.3, 0.5)).toBeCloseTo(0.5 + DETAIL_LOCAL * 0.5 * 0.2, 12);
    expect(applyDetail(0.9, 1, 0, 1)).toBe(1);
    expect(applyDetail(0.1, 0.1, 0.9, 1)).toBe(0);
  });
  it('is monotonic in detail when the tap max exceeds the mean', () => {
    let prev = -1;
    for (let d = 0; d <= 10; d++) {
      const v = applyDetail(0.4, 0.8, 0.4, d / 10);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it('toneMap feeds detail through: a bright thin line survives', () => {
    const s = { ...DEFAULT_STYLE, blackThreshold: 0.1 };
    expect(toneMap(0.02, s, 0.6, 0.02)).toBeGreaterThan(toneMap(0.02, s));
  });
});

describe('charsets and presets', () => {
  it('named charsets have unique glyphs and start with the empty cell', () => {
    for (const set of Object.values(CHARSETS)) {
      expect(set[0]).toBe(' ');
      const glyphs = uniqueGlyphs(set);
      expect(glyphs.length).toBe(set.length - 1);
      expect(
        buildRamp(
          glyphs,
          glyphs.map((_, i) => i + 1),
        ).chars[0],
      ).toBe(' ');
    }
    expect(CHARSETS.symbols).toBe(' .:-=+*#%@');
    expect(DEFAULT_STYLE.charset).toBe(CHARSETS.symbols);
    expect(uniqueGlyphs(CHARSETS.ascii)).toHaveLength(94);
  });
  it('presets carry no charset, so applying one keeps a custom charset', () => {
    for (const p of Object.values(PRESETS)) expect('charset' in p).toBe(false);
    const custom = normalizeStyle({ charset: 'abc' });
    expect(normalizeStyle(PRESETS.crimson, custom).charset).toBe('abc');
  });
  it('presets, defaults and normalised styles are frozen', () => {
    expect(Object.isFrozen(PRESETS.crimson)).toBe(true);
    expect(Object.isFrozen(PRESETS.crimson.color)).toBe(true);
    if (PRESETS.crimson.color.mode !== 'palette') throw new Error('mode');
    expect(Object.isFrozen(PRESETS.crimson.color.stops[0])).toBe(true);
    expect(Object.isFrozen(DEFAULT_STYLE)).toBe(true);
    expect(Object.isFrozen(normalizeStyle({ exposure: 1 }))).toBe(true);
    expect(() => {
      (PRESETS.crimson as { gamma: number }).gamma = 3;
    }).toThrow();
  });
});

describe('normalizeStyle', () => {
  it('clamps numeric parameters to their ranges', () => {
    const s = normalizeStyle({
      exposure: 99,
      contrast: -5,
      gamma: 0,
      blackThreshold: 3,
      detail: 7,
    });
    expect(s.detail).toBe(1);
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
      { ...DEFAULT_STYLE, ...PRESETS.crimson },
    );
    if (s.color.mode !== 'palette') throw new Error('mode');
    expect(s.color.stops).toEqual(
      PRESETS.crimson.color.mode === 'palette' ? PRESETS.crimson.color.stops : [],
    );
    expect(s.color.blend).toBe(0.5);
  });

  it('accepts the source colour mode and does not mutate defaults', () => {
    const s = normalizeStyle({ color: { mode: 'source' } });
    expect(s.color).toEqual({ mode: 'source' });
    expect(DEFAULT_STYLE.exposure).toBe(0);
  });

  it('presets are valid fixed points of normalizeStyle', () => {
    for (const p of Object.values(PRESETS)) expect(normalizeStyle(p)).toMatchObject(p);
  });
});
