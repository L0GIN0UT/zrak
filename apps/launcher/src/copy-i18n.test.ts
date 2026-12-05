import { THEMES } from '@asci/themes';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COPIED_THEMES,
  LANGS,
  currentLanguage,
  decimalSeparator,
  dictionaryOf,
  plural,
  reactionList,
  reactionText,
  resolveLanguage,
  setLanguage,
  t,
  themeDescription,
  themeName,
  type CopyKey,
  type ThemeReactionId,
} from './copy';
import { formatBytes, formatEta, formatFps } from './ui/converter/format';

const cyrillic = /[\u0400-\u04FF]/;
const ALL: readonly ThemeReactionId[] = ['pointer', 'click', 'audio', 'typing', 'time', 'load'];
const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '');

// The language names are the one place both dictionaries hold the same (native) words.
const NATIVE = new Set<CopyKey>(['set.language', 'set.language.ru', 'set.language.en']);

afterEach(() => setLanguage('ru'));

describe('dictionaries', () => {
  it('have the same keys', () => {
    expect(Object.keys(dictionaryOf('en')).sort()).toEqual(Object.keys(dictionaryOf('ru')).sort());
  });

  it('give every key the same placeholders in both languages', () => {
    const ru = dictionaryOf('ru');
    const en = dictionaryOf('en');
    for (const key of Object.keys(ru) as CopyKey[]) {
      expect(placeholders(en[key]).sort(), key).toEqual(placeholders(ru[key]).sort());
    }
  });

  it('keep Cyrillic out of English and fill every Russian text', () => {
    const en = dictionaryOf('en');
    for (const key of Object.keys(en) as CopyKey[]) {
      expect(en[key].trim(), key).not.toBe('');
      if (!NATIVE.has(key)) expect(en[key], key).not.toMatch(cyrillic);
    }
  });
});

describe('language choice', () => {
  it('follows the system at first start and the stored value afterwards', () => {
    expect(resolveLanguage(null, 'ru-RU')).toBe('ru');
    expect(resolveLanguage(undefined, 'ru')).toBe('ru');
    expect(resolveLanguage(null, 'en-US')).toBe('en');
    expect(resolveLanguage(null, 'de-DE')).toBe('en');
    expect(resolveLanguage('en', 'ru-RU')).toBe('en');
    expect(resolveLanguage('ru', 'en-US')).toBe('ru');
    expect(resolveLanguage('xx', 'en-US')).toBe('en');
  });

  it('switches texts live and ignores unknown languages', () => {
    expect(t('tab.library')).toBe('Библиотека');
    setLanguage('en');
    expect(currentLanguage()).toBe('en');
    expect(t('tab.library')).toBe('Library');
    setLanguage('de');
    expect(currentLanguage()).toBe('en');
    expect(LANGS).toEqual(['ru', 'en']);
  });
});

describe('formatting follows the language', () => {
  it('plurals', () => {
    expect(plural(1, 'theme')).toBe('1 тема');
    expect(plural(5, 'theme')).toBe('5 тем');
    setLanguage('en');
    expect(plural(1, 'theme')).toBe('1 theme');
    expect(plural(2, 'theme')).toBe('2 themes');
    expect(plural(0, 'frame')).toBe('0 frames');
  });

  it('numbers and units', () => {
    expect(decimalSeparator()).toBe(',');
    expect(formatBytes(600_000)).toBe('0,6 МБ');
    expect(formatFps(29.97)).toBe('29,97 к/с');
    setLanguage('en');
    expect(decimalSeparator()).toBe('.');
    expect(formatBytes(600_000)).toBe('0.6 MB');
    expect(formatBytes(2_400_000_000)).toBe('2.4 GB');
    expect(formatFps(29.97)).toBe('29.97 fps');
    expect(formatEta(75)).toBe('≈ 1 min');
  });
});

describe('theme copy', () => {
  it('has the same themes, reactions and names in both languages', () => {
    for (const lang of LANGS) {
      setLanguage(lang);
      for (const [id, entry] of Object.entries(THEMES)) {
        expect(COPIED_THEMES, id).toContain(id);
        expect(themeName(id, 'registered'), `${lang}/${id}`).not.toBe('registered');
        expect(themeDescription(id), `${lang}/${id}`).not.toBeNull();
        for (const r of ALL) {
          const declared = entry.theme.reacts.includes(r);
          expect(reactionText(id, r) !== null, `${lang}/${id}/${r}`).toBe(declared);
        }
      }
    }
  });

  it('is English when the language is English', () => {
    setLanguage('en');
    expect(themeName('rain', 'x')).toBe('Rain');
    expect(themeDescription('rain')).not.toMatch(cyrillic);
    expect(reactionList(['pointer', 'click', 'audio'])).toBe('cursor, clicks, sound');
    expect(themeName('unknown-theme', 'Registered')).toBe('Registered');
  });
});
