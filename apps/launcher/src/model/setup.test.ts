import { describe, expect, it } from 'vitest';
import { t, type CopyKey } from '../copy';
import { setupErrorText } from '../setup-errors';
import { defaultLinks } from './reactions';
import {
  SETUP_ERROR_CODES,
  asSetupErrorCode,
  describeLinks,
  parseHeader,
  parseSummary,
  shareSizes,
} from './setup';
import { fillTemplate, type PlayerParts } from './setup-html';

const cyrillic = /[\u0400-\u04FF]/;

describe('incoming summary', () => {
  const good = { token: 'a', name: 'n', kind: 'image', themeId: null, links: null, bytes: 10 };
  it('accepts what the shell sends and nothing else', () => {
    expect(parseSummary(good)?.kind).toBe('image');
    expect(parseSummary({ ...good, kind: 'script' })).toBeNull();
    expect(parseSummary({ ...good, bytes: 'x' })).toBeNull();
    expect(parseSummary({ ...good, token: 4 })).toBeNull();
    expect(parseSummary(null)).toBeNull();
  });

  it('a never-edited setup reads as the default list, and says what it reacts to', () => {
    const d = describeLinks(null);
    expect(d.count).toBe(defaultLinks().length);
    expect(d.reacts.length).toBeGreaterThan(0);
  });

  it('counts only enabled links as reactions', () => {
    const link = (source: string, enabled: boolean) => ({
      id: source,
      source,
      target: 'zoom',
      amount: 0.5,
      smooth: 0.3,
      enabled,
    });
    const d = describeLinks([link('bass', true), link('click', false)]);
    expect(d.count).toBe(2);
    expect(d.reacts).toEqual(['audio']);
    expect(describeLinks([])).toEqual({ count: 0, reacts: [] });
  });
});

describe('page header', () => {
  it('reads built-in and media headers, refuses the rest', () => {
    expect(parseHeader({ name: 'a', kind: 'builtin', themeId: 'eye' })?.themeId).toBe('eye');
    const m = parseHeader({
      name: 'a',
      kind: 'media',
      media: { mime: 'image/png', kind: 'image' },
    });
    expect(m?.media?.kind).toBe('image');
    const builtin = { name: 'a', kind: 'builtin', themeId: 'eye' };
    expect(parseHeader({ ...builtin, scheme: { main: '#3EC6E0' } })?.scheme).toEqual({
      main: '#3ec6e0',
    });
    expect(parseHeader({ ...builtin, scheme: { main: 'red' } })).toEqual(builtin);
    expect(parseHeader({ name: 'a', kind: 'builtin' })).toBeNull();
    expect(parseHeader({ name: 'a', kind: 'media', media: { mime: 'x', kind: 'exe' } })).toBeNull();
    expect(parseHeader({ kind: 'builtin', themeId: 'eye' })).toBeNull();
    expect(parseHeader('x')).toBeNull();
  });
});

describe('sizes before saving', () => {
  const info = {
    kind: 'video' as const,
    mediaBytes: 100e6,
    limitBytes: 200 * 2 ** 20,
    htmlLimitBytes: 64 * 2 ** 20,
    exeBytes: 12e6,
  };
  it('the page is base64 plus the player, and has its own, lower limit', () => {
    const s = shareSizes(info, 900_000);
    expect(s.zrak.ok).toBe(true);
    expect(s.html.ok).toBe(false);
    expect(s.html.bytes).toBeGreaterThan(133e6);
    expect(shareSizes({ ...info, mediaBytes: 30e6 }, 900_000).html.ok).toBe(true);
    expect(shareSizes({ ...info, mediaBytes: 250 * 2 ** 20 }, 0).zrak.ok).toBe(false);
  });
  it('a program is this program plus the setup; a code theme has no page', () => {
    expect(shareSizes(info, 0).exe.bytes).toBeGreaterThan(112e6);
    expect(shareSizes({ ...info, mediaBytes: 250 * 2 ** 20 }, 0).exe.ok).toBe(false);
    expect(shareSizes({ ...info, kind: 'code', mediaBytes: 4000 }, 0).html.ok).toBe(false);
    expect(shareSizes({ ...info, kind: 'code', mediaBytes: 4000 }, 0).zrak.ok).toBe(true);
  });
});

describe('page template', () => {
  const parts: PlayerParts = {
    template:
      '<style>/*ZRAK:FONTS*/body{}</style><!--ZRAK:LICENCES--><!--ZRAK:SETUP--><script>run()</script>',
    fonts: { '500': 'AAAA', '600': 'BBBB' },
    ofl: 'OFL text --> with a comment end',
    credits: { rain: 'Photo by someone, CC0 https://example.test/x' },
  };
  it('embeds only the weight the setup uses', () => {
    const page = fillTemplate(parts, { weight: 600 });
    expect(page).toContain('BBBB');
    expect(page).not.toContain('AAAA');
    expect(page).toContain('font-weight:600');
    expect(page).toContain('<!--ZRAK:SETUP-->'); // the shell fills this one
  });
  it('credits only the theme that has them, and cannot close the comment early', () => {
    expect(fillTemplate(parts, { weight: 500 })).not.toContain('CC0');
    const page = fillTemplate(parts, { weight: 500, themeId: 'rain' });
    expect(page).toContain('Photo by someone');
    const comment = /<!--\n([\s\S]*?)\n-->/.exec(page)?.[1] ?? '';
    expect(comment).toContain('OFL text');
    expect(comment).not.toContain('-->');
  });
  it('refuses a weight it has no font for', () => {
    expect(() => fillTemplate(parts, { weight: 700 })).toThrow();
  });
});

describe('setup error copy', () => {
  it('every code has a Russian sentence', () => {
    for (const code of SETUP_ERROR_CODES) {
      const text = t(`setup.err.${code}` as CopyKey);
      expect(text, code).toMatch(cyrillic);
      expect(text, code).not.toMatch(/^setup\./);
    }
  });
  it('maps the picker prefix and unknown codes', () => {
    expect(setupErrorText('setup-too-large: big')).toBe(t('setup.err.too-large'));
    expect(setupErrorText('truncated: cut')).toBe(t('setup.err.truncated'));
    expect(setupErrorText('weird: x')).toBe(t('setup.err.internal'));
    expect(asSetupErrorCode('nope')).toBe('internal');
  });
});
