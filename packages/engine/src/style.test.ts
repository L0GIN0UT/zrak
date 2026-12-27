import { describe, expect, it } from 'vitest';
import { buildRamp, uniqueGlyphs } from './ramp';
import {
  CHARSETS,
  customPalette,
  shiftColor,
  type ColorMode,
  type RGB,
  DEFAULT_STYLE,
  DETAIL_LOCAL,
  DETAIL_THIN,
  MAX_PALETTE_STOPS,
  BAYER_4X4,
  PRESETS,
  SHOULDER_GAIN,
  SHOULDER_POWER,
  applyDetail,
  applyShoulder,
  bayerOffset,
  ditherBrightness,
  normalizeStyle,
  paletteCoord,
  samplePalette,
  saturationOf,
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
  it('extended is a strict superset of symbols with unique glyphs', () => {
    const ext = uniqueGlyphs(CHARSETS.extended);
    expect(new Set(ext).size).toBe(ext.length);
    for (const ch of uniqueGlyphs(CHARSETS.symbols)) expect(ext).toContain(ch);
    expect(ext.length).toBeGreaterThan(uniqueGlyphs(CHARSETS.symbols).length);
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

describe('shoulder', () => {
  it('is the identity at 0, fixes the endpoints and is monotonic for every strength', () => {
    for (let i = 0; i <= 100; i++) expect(applyShoulder(i / 100, 0)).toBe(i / 100);
    for (let k = 0; k <= 10; k++) {
      const s = k / 10;
      expect(applyShoulder(0, s)).toBe(0);
      expect(applyShoulder(1, s)).toBe(1);
      let prev = -1;
      for (let i = 0; i <= 1000; i++) {
        const v = applyShoulder(i / 1000, s);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    }
  });
  it('matches the closed form and pulls bright values down, leaving the lower half nearly alone', () => {
    const v = 0.9;
    expect(applyShoulder(v, 1)).toBeCloseTo(
      v - SHOULDER_GAIN * Math.pow(v, SHOULDER_POWER) * (1 - v),
      12,
    );
    expect(applyShoulder(0.9, 1)).toBeLessThan(0.7);
    expect(applyShoulder(0.3, 1)).toBeGreaterThan(0.29);
  });
  it('toneMap applies it: strength lowers a highlight but not white', () => {
    const base = { ...DEFAULT_STYLE, detail: 0 };
    expect(toneMap(0.8, { ...base, shoulder: 1 })).toBeLessThan(toneMap(0.8, base));
    expect(toneMap(1, { ...base, shoulder: 1 })).toBeCloseTo(1, 10);
  });
});

describe('dither', () => {
  it('uses a zero-mean Bayer pattern: mean offset over any 4x4 block is 0', () => {
    expect(BAYER_4X4).toHaveLength(16);
    for (const [x0, y0] of [
      [0, 0],
      [4, 8],
      [5, 3],
    ] as const) {
      let sum = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) sum += bayerOffset(x0 + x, y0 + y);
      expect(sum).toBeCloseTo(0, 12);
    }
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) expect(Math.abs(bayerOffset(x, y))).toBeLessThan(0.5);
    }
  });
  it('is static: the same cell always gets the same offset and value', () => {
    for (let i = 0; i < 5; i++) {
      expect(bayerOffset(37, 12)).toBe(bayerOffset(37, 12));
      expect(ditherBrightness(0.4, 37, 12, 0.7, 0.1)).toBe(ditherBrightness(0.4, 37, 12, 0.7, 0.1));
    }
    expect(bayerOffset(5, 6)).toBe(bayerOffset(1, 2)); // period 4
  });
  it('changes nothing at dither 0 and offsets by at most half a step', () => {
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        expect(ditherBrightness(0.37, x, y, 0, 0.1)).toBe(0.37);
        expect(Math.abs(ditherBrightness(0.5, x, y, 1, 0.1) - 0.5)).toBeLessThanOrEqual(0.05);
      }
    }
  });
  it('never lifts a sub-threshold (empty) cell above empty', () => {
    const s = { ...DEFAULT_STYLE, detail: 0, blackThreshold: 0.2, dither: 1 };
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const q = toneMap(0.005, s);
        expect(q).toBe(0);
        expect(ditherBrightness(q, x, y, 1, 0.5)).toBe(0);
      }
    }
    expect(ditherBrightness(1, 0, 0, 1, 0.5)).toBeLessThanOrEqual(1);
  });
  it('mean dithered brightness over a block equals the input (unclamped range)', () => {
    let sum = 0;
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) sum += ditherBrightness(0.5, x, y, 1, 0.2);
    expect(sum / 16).toBeCloseTo(0.5, 12);
  });
});

describe('saturation-driven palette coordinate', () => {
  it('measures HSV saturation', () => {
    expect(saturationOf(1, 1, 1)).toBe(0);
    expect(saturationOf(0, 0, 0)).toBe(0);
    expect(saturationOf(1, 0, 0)).toBeCloseTo(1, 3);
    expect(saturationOf(0.8, 0.4, 0.4)).toBeCloseTo(0.5, 12);
  });
  it('colorBy 0 is luminance only; saturation pulls the coordinate down', () => {
    expect(paletteCoord(0.7, 0.9, 0)).toBe(0.7);
    expect(paletteCoord(0.7, 0, 0.8)).toBe(0.7);
    expect(paletteCoord(0.7, 0.9, 0.8)).toBeLessThan(paletteCoord(0.7, 0.1, 0.8));
    expect(paletteCoord(0.7, 1, 1)).toBeCloseTo(0, 12);
  });
  it('crimson: a saturated bright cell is crimson, a desaturated bright cell is white', () => {
    const c = PRESETS.crimson.color;
    if (c.mode !== 'palette') throw new Error('mode');
    const by = c.colorBy ?? 0;
    expect(by).toBeGreaterThan(0);
    // Values measured on the eye test image: iris fibre vs sclera plateau.
    const red = samplePalette(c.stops, paletteCoord(0.45, 0.7, by), c.blend);
    const white = samplePalette(c.stops, paletteCoord(0.65, 0.07, by), c.blend);
    // The sclera must sit clear of the white stop, or flat highlights flicker between tones.
    const whiteStop = Math.max(...c.stops.map((s) => s.at));
    expect(paletteCoord(0.65, 0.07, by) - whiteStop).toBeGreaterThan(0.1);
    expect(red[1]).toBeLessThan(30); // crimson: low green
    expect(white[1]).toBeGreaterThan(220); // near white
  });
  it('normalizeStyle accepts luma / saturation / numbers, clamps and keeps the base', () => {
    const pal = (colorBy: unknown): number | undefined => {
      const s = normalizeStyle({
        color: {
          mode: 'palette',
          stops: [{ at: 0, color: [1, 1, 1] }],
          blend: 1,
          colorBy,
        } as never,
      });
      return s.color.mode === 'palette' ? s.color.colorBy : undefined;
    };
    expect(pal('luma')).toBe(0);
    expect(pal('saturation')).toBe(1);
    expect(pal(0.4)).toBe(0.4);
    expect(pal(9)).toBe(1);
    expect(pal(Number.NaN)).toBe(0);
    expect(pal('nonsense')).toBe(0);
  });
});

describe('new style parameters', () => {
  it('shoulder and dither are clamped, validated and serialisable', () => {
    const s = normalizeStyle({ shoulder: 5, dither: -2 });
    expect(s.shoulder).toBe(1);
    expect(s.dither).toBe(0);
    const base = normalizeStyle({ shoulder: 0.3, dither: 0.4 });
    const kept = normalizeStyle({ shoulder: Number.NaN, dither: 'x' as never }, base);
    expect([kept.shoulder, kept.dither]).toEqual([0.3, 0.4]);
    expect(normalizeStyle(JSON.parse(JSON.stringify(PRESETS.crimson)) as never)).toMatchObject(
      PRESETS.crimson,
    );
  });
  it('defaults leave the look unchanged', () => {
    expect(DEFAULT_STYLE.shoulder).toBe(0);
    expect(DEFAULT_STYLE.dither).toBe(0);
  });
  it('amber has a cream top tone', () => {
    const c = PRESETS.amber.color;
    if (c.mode !== 'palette') throw new Error('mode');
    expect(c.stops).toHaveLength(3);
    expect(c.stops[2]?.color).toEqual([255, 226, 176]);
  });
});

describe('background', () => {
  it('defaults to black', () => {
    expect(DEFAULT_STYLE.background).toEqual([0, 0, 0]);
    expect(normalizeStyle({}).background).toEqual([0, 0, 0]);
  });

  it('clamps, rounds and ignores invalid values', () => {
    expect(normalizeStyle({ background: [300, -5, 20.4] }).background).toEqual([255, 0, 20]);
    const base = normalizeStyle({ background: [10, 0, 5] });
    expect(normalizeStyle({ background: [Number.NaN, 1, 2] }, base).background).toEqual([10, 1, 2]);
    expect(normalizeStyle({ background: [1, 2] as never }, base).background).toEqual([10, 0, 5]);
  });

  it('is not part of a preset, so applying one keeps the current background', () => {
    const base = normalizeStyle({ background: [14, 5, 7] });
    for (const preset of Object.values(PRESETS)) {
      expect('background' in preset).toBe(false);
      expect(normalizeStyle(preset, base).background).toEqual([14, 5, 7]);
    }
  });

  it('survives a JSON round trip', () => {
    const s = normalizeStyle({ background: [28, 4, 8] });
    expect(normalizeStyle(JSON.parse(JSON.stringify(s)) as Partial<typeof s>).background).toEqual([
      28, 4, 8,
    ]);
  });
});

describe('source colour shift', () => {
  const close = (actual: number[], expected: number[]): void => {
    actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i] as number, 10));
  };
  const source = (color: unknown): unknown => normalizeStyle({ color: color as ColorMode }).color;

  it('keeps the plain source object when hue and saturation are neutral', () => {
    const plain = normalizeStyle({ color: { mode: 'source' } }).color;
    expect(plain).toBe(PRESETS.source.color);
    expect(source({ mode: 'source', hue: 0, saturation: 1 })).toBe(plain);
    expect(source({ mode: 'source', hue: '90', saturation: Number.NaN })).toBe(plain);
    expect(source({ mode: 'source', hue: Infinity, saturation: null })).toBe(plain);
  });
  it('clamps, fills the missing field and freezes', () => {
    const s = source({ mode: 'source', hue: 720 });
    expect(s).toEqual({ mode: 'source', hue: 180, saturation: 1 });
    expect(Object.isFrozen(s)).toBe(true);
    expect(source({ mode: 'source', hue: -999, saturation: 9 })).toEqual({
      mode: 'source',
      hue: -180,
      saturation: 2,
    });
    expect(source({ mode: 'source', saturation: -1 })).toEqual({
      mode: 'source',
      hue: 0,
      saturation: 0,
    });
  });
  it('does not inherit the shift of the base style', () => {
    const base = normalizeStyle({ color: { mode: 'source', hue: 90 } });
    expect(normalizeStyle({ color: { mode: 'source' } }, base).color).toBe(PRESETS.source.color);
    expect(normalizeStyle({ gamma: 2 }, base).color).toEqual(base.color);
  });
  it('is the identity at hue 0 and saturation 1', () => {
    for (const c of [
      [1, 0.4, 0.1],
      [0.2, 1, 0.7],
      [0.6, 0.3, 1],
      [1, 1, 1],
      [0, 0, 0],
    ] as const) {
      close(shiftColor(c[0], c[1], c[2], 0, 1), [...c]);
    }
  });
  it('rotates the hue and keeps the brightest channel', () => {
    close(shiftColor(1, 0, 0, 120, 1), [0, 1, 0]);
    close(shiftColor(1, 0, 0, -120, 1), [0, 0, 1]);
    close(shiftColor(1, 0.5, 0.25, 180, 1), [0.25, 0.75, 1]);
    close(shiftColor(1, 0.5, 0.25, -180, 1), [0.25, 0.75, 1]);
    for (let hue = -180; hue <= 180; hue += 15) {
      expect(Math.max(...shiftColor(1, 0.5, 0.25, hue, 1.4))).toBeCloseTo(1, 10);
    }
  });
  it('scales the saturation: 0 is neutral, above 1 is capped at full', () => {
    close(shiftColor(1, 0.5, 0.25, 0, 0), [1, 1, 1]);
    close(shiftColor(1, 0.5, 0.25, 77, 0), [1, 1, 1]);
    close(shiftColor(1, 0.8, 0.6, 0, 2), [1, 0.6, 0.2]);
    close(shiftColor(1, 0.5, 0.25, 0, 2), [1, 1 / 3, 0]);
  });
  it('leaves grey and black alone', () => {
    close(shiftColor(1, 1, 1, 120, 2), [1, 1, 1]);
    close(shiftColor(0, 0, 0, 120, 0), [0, 0, 0]);
  });
});

describe('customPalette', () => {
  it('builds three blended luminance-driven stops that survive normalisation', () => {
    const color = customPalette([16, 24, 48], [62, 198, 224], [244, 244, 244]);
    if (color.mode !== 'palette') throw new Error('mode');
    expect(color.stops.map((s) => s.color)).toEqual([
      [16, 24, 48],
      [62, 198, 224],
      [244, 244, 244],
    ]);
    expect(color.stops.map((s) => s.at)).toEqual([0.1, 0.5, 0.85]);
    expect(color.blend).toBe(1);
    expect(color.colorBy).toBe(0);
    expect(Object.isFrozen(color.stops[0]?.color)).toBe(true);
    expect(normalizeStyle({ ...PRESETS.mono, color }).color).toEqual(color);
  });
  it('clamps channels, turns garbage into white and leaves the input alone', () => {
    const dark: [number, number, number] = [-5, 300, 10.6];
    const color = customPalette(dark, 'red' as unknown as RGB, [Number.NaN, 0, 0]);
    if (color.mode !== 'palette') throw new Error('mode');
    expect(color.stops.map((s) => s.color)).toEqual([
      [0, 255, 11],
      [255, 255, 255],
      [255, 0, 0],
    ]);
    expect(Object.isFrozen(dark)).toBe(false);
  });
});
