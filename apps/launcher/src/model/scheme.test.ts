import { SCHEME_PRESETS, THEMES } from '@asci/themes';
import { describe, expect, it } from 'vitest';
import { contrast, hexToHsv, hsvToHex, normalizeHex } from './color';
import {
  NO_SCHEME_THEMES,
  SCHEME_IDS,
  matchingPreset,
  parseSchemes,
  presetChoice,
  schemeSupported,
  shownColors,
  themeBackground,
  themeScheme,
  withScheme,
  withTone,
} from './scheme';

describe('colour text', () => {
  it('accepts the short and the full form and nothing else', () => {
    expect(normalizeHex('#C81E3C')).toBe('#c81e3c');
    expect(normalizeHex('abc')).toBe('#aabbcc');
    for (const bad of ['#ab', '#abcd', 'red', 'url(x)', 5, null]) {
      expect(normalizeHex(bad)).toBeNull();
    }
  });

  it('round-trips through hue, saturation and value', () => {
    for (const hex of ['#c81e3c', '#000000', '#ffffff', '#3ec6e0', '#808080', '#9a5cf0']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
  });

  it('measures contrast', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#123456', '#123456')).toBe(1);
  });
});

describe('theme schemes', () => {
  it('drops what is not a scheme and keeps the rest', () => {
    const got = parseSchemes({
      eye: { main: '#F0A020', shadows: '#111111', extra: 1 },
      signal: { main: 'red' },
      skull: { shadows: '#111111' },
      swarm: { main: '#f0a020', background: 'x' },
      statue: 7,
    });
    expect(got).toEqual({ eye: { main: '#f0a020', shadows: '#111111' } });
    expect(parseSchemes([1])).toEqual({});
    expect(parseSchemes(undefined)).toEqual({});
  });

  it('gives no scheme to rain, code themes and own files', () => {
    expect(Object.keys(NO_SCHEME_THEMES)).toEqual(['rain']);
    for (const id of Object.keys(THEMES)) expect(schemeSupported(id)).toBe(id !== 'rain');
    expect(schemeSupported('own-000000000001')).toBe(false);
    expect(schemeSupported('constructor')).toBe(false);
    expect(themeScheme({ rain: { main: '#f0a020' } }, 'rain')).toBeNull();
    expect(themeScheme({ eye: { main: '#f0a020' } }, 'eye')?.main).toEqual([240, 160, 32]);
  });

  it('stores nothing for the theme as designed', () => {
    expect(presetChoice('carmine')).toBeNull();
    expect(matchingPreset(undefined)).toBe('carmine');
    for (const id of SCHEME_IDS) {
      expect(matchingPreset(presetChoice(id) ?? undefined)).toBe(id);
    }
    expect(matchingPreset({ main: '#f0a020', shadows: '#000000' })).toBeNull();
    expect(matchingPreset({ main: '#123456' })).toBeNull();
  });

  it('sets and clears a single tone', () => {
    const set = withTone(undefined, 'background', '#101010');
    expect(set).toEqual({ main: '#c81e3c', background: '#101010' });
    expect(withTone(set ?? undefined, 'background', null)).toBeNull();
    expect(withTone({ main: '#f0a020' }, 'main', null)).toEqual({ main: '#f0a020' });
    expect(withScheme({ eye: { main: '#f0a020' } }, 'eye', null)).toEqual({});
  });

  it('shows the chosen colours and derives the others', () => {
    const shown = shownColors({ eye: { main: '#3ec6e0', highlights: '#ffffff' } }, 'eye');
    expect(shown.main).toBe('#3ec6e0');
    expect(shown.highlights).toBe('#ffffff');
    expect(shown.background).toBe('#000000');
    expect(shownColors({}, 'eye').main).toBe('#c81e3c');
    expect(SCHEME_PRESETS.carmine.main).toEqual([200, 30, 60]);
  });

  it('paints behind the glyphs with the chosen background', () => {
    expect(themeBackground({ eye: { main: '#3ec6e0', background: '#102030' } }, 'eye')).toEqual([
      16, 32, 48,
    ]);
    expect(themeBackground({}, 'eye')).toEqual(THEMES['eye']?.theme.background ?? [0, 0, 0]);
  });
});
