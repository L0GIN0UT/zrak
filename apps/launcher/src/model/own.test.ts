import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OWN_STYLE,
  OWN_REACTS,
  audibleGain,
  canHaveSound,
  clampVolume,
  isOwnId,
  lookKey,
  volumeGain,
  normalizeOwnStyle,
  ownItem,
  ownRenderConfig,
  parseOwnList,
  reactsOf,
  sameOwnStyle,
  withOwn,
} from './own';
import { defaultLinks, presetLinks } from './reactions';
import { initialState, reduce } from './state';
import type { ThemeItem } from './library';

const builtin: ThemeItem = {
  id: 'eye',
  name: 'Eye',
  reacts: ['pointer'],
  grid: { cols: 168, rows: 74 },
};
const raw = (id: string, over: Record<string, unknown> = {}): unknown => ({
  id,
  name: 'clip',
  missing: false,
  style: DEFAULT_OWN_STYLE,
  ...over,
});

describe('own entries', () => {
  it('ids are recognised by their prefix', () => {
    expect(isOwnId('own-0123')).toBe(true);
    expect(isOwnId('eye-photo')).toBe(false);
  });

  it('a style from the shell falls back to defaults field by field', () => {
    expect(normalizeOwnStyle(undefined)).toEqual(DEFAULT_OWN_STYLE);
    const s = normalizeOwnStyle({
      palette: 'amber',
      cols: 9999,
      charset: 'nope',
      weight: 600,
      fit: 'contain',
    });
    expect(s).toEqual({
      palette: 'amber',
      cols: 240,
      charset: 'symbols',
      weight: 600,
      fit: 'contain',
      sound: false,
      volume: 50,
      custom: DEFAULT_OWN_STYLE.custom,
      hue: 0,
      saturation: 100,
      strength: 100,
    });
  });

  it('sound is off at half volume by default and bad values are normalised', () => {
    expect(DEFAULT_OWN_STYLE.sound).toBe(false);
    expect(DEFAULT_OWN_STYLE.volume).toBe(50);
    // An entry saved before the fields existed.
    expect(normalizeOwnStyle({ palette: 'mono' })).toMatchObject({ sound: false, volume: 50 });
    expect(normalizeOwnStyle({ sound: true, volume: 80 })).toMatchObject({
      sound: true,
      volume: 80,
    });
    expect(normalizeOwnStyle({ sound: 'yes' }).sound).toBe(false);
    expect(normalizeOwnStyle({ volume: 300 }).volume).toBe(100);
    expect(normalizeOwnStyle({ volume: -5 }).volume).toBe(0);
    expect(normalizeOwnStyle({ volume: 33.6 }).volume).toBe(34);
    expect(normalizeOwnStyle({ volume: Number.NaN }).volume).toBe(50);
    expect(normalizeOwnStyle({ volume: '70' }).volume).toBe(50);
    expect(clampVolume(undefined)).toBe(50);
    expect(volumeGain(100)).toBe(1);
    expect(volumeGain(25)).toBe(0.25);
    expect(volumeGain(1e9)).toBe(1);
  });

  it('the sound switch and volume do not restart a card', () => {
    const loud = { ...DEFAULT_OWN_STYLE, sound: true, volume: 90 };
    expect(lookKey(loud)).toBe(lookKey(DEFAULT_OWN_STYLE));
    expect(lookKey({ ...loud, fit: 'contain' })).not.toBe(lookKey(DEFAULT_OWN_STYLE));
  });

  it('sound controls show only for a video that really has an audio track', () => {
    const [video, silent, gone, code, photo] = parseOwnList([
      raw('own-a', { hasAudio: true }),
      raw('own-b', { hasAudio: false }),
      raw('own-c', { hasAudio: true, missing: true }),
      raw('own-d', { hasAudio: true, code: { reacts: [], cols: 90, rows: 40 } }),
      raw('own-e'), // flag unknown or absent (a photo, or not probed yet)
    ]);
    expect(canHaveSound(video!)).toBe(true);
    expect(canHaveSound(silent!)).toBe(false);
    expect(canHaveSound(gone!)).toBe(false);
    expect(canHaveSound(code!)).toBe(false);
    expect(canHaveSound(photo!)).toBe(false);
    expect(ownItem(video!).own?.hasAudio).toBe(true);
    expect(ownItem(silent!).own?.hasAudio).toBe(false);
    expect(ownItem(code!).own?.hasAudio).toBe(false);
  });

  it('exactly one view is audible: the owner the shell names, at the entry volume, while running', () => {
    expect(audibleGain(true, 40, true, 'wall-1#1', 'wall-1#1')).toBe(0.4);
    // Another view owns the entry's sound.
    expect(audibleGain(true, 40, true, 'main#1', 'wall-1#1')).toBeNull();
    // Nobody owns it yet, or this view has no claim yet.
    expect(audibleGain(true, 40, true, 'main#1', null)).toBeNull();
    expect(audibleGain(true, 40, true, null, 'main#1')).toBeNull();
    // Switch off, or paused / covered / hidden.
    expect(audibleGain(false, 40, true, 'main#1', 'main#1')).toBeNull();
    expect(audibleGain(true, 40, false, 'main#1', 'main#1')).toBeNull();
    // Volume 0 is silent but still "owned".
    expect(audibleGain(true, 0, true, 'main#1', 'main#1')).toBe(0);
  });

  it('a list round-trips through the shell shape and drops malformed entries', () => {
    const list = parseOwnList([
      raw('own-a'),
      raw('eye'),
      { id: 'own-b' },
      raw('own-a'),
      raw('own-c', { missing: true }),
    ]);
    expect(list.map((e) => e.id)).toEqual(['own-a', 'own-c']);
    expect(list[1]?.missing).toBe(true);
    expect(parseOwnList(JSON.parse(JSON.stringify(list)))).toEqual(list);
    expect(parseOwnList('nope')).toEqual([]);
  });

  it('an entry becomes a card that says what it reacts to and whether the file is there', () => {
    const [a, b] = parseOwnList([raw('own-a'), raw('own-b', { missing: true })]);
    const item = ownItem(a!);
    // An entry saved before the links existed reacts to what the old fixed mapping did.
    expect(item.reacts).toEqual(['pointer', 'click', 'audio', 'typing', 'time']);
    expect(OWN_REACTS).toContain('load');
    expect(item.own?.missing).toBe(false);
    expect(ownItem(b!).own?.missing).toBe(true);
    expect(item.grid.cols).toBe(168);
  });

  it('an entry from before the links gets the "Живой" list, an edited one keeps its own', () => {
    const [old, edited, empty, damaged] = parseOwnList([
      raw('own-a'),
      raw('own-b', { links: presetLinks('music') }),
      raw('own-c', { links: [] }),
      raw('own-d', { links: [{ id: 'x', source: 'nope' }] }),
    ]);
    expect(old?.links).toEqual(defaultLinks());
    expect(old?.links).toEqual(presetLinks('alive'));
    expect(edited?.links).toEqual(presetLinks('music'));
    expect(empty?.links).toEqual([]); // deliberately none: the plain picture
    expect(damaged?.links).toEqual([]); // a list with only bad entries is a list, not "never edited"
  });

  it('a card says only what its enabled links react to', () => {
    const calm = ownItem({ ...parseOwnList([raw('own-a')])[0]!, links: presetLinks('calm') });
    expect(calm.reacts).toEqual(['pointer', 'time']);
    const off = presetLinks('calm').map((l) => ({ ...l, enabled: false }));
    expect(reactsOf(off)).toEqual([]);
    expect(reactsOf([{ ...presetLinks('music')[0]!, source: 'load' }])).toEqual(['load']);
  });

  it('the list keeps registered themes first and replaces the own ones', () => {
    const one = withOwn([builtin], parseOwnList([raw('own-a')]));
    expect(one.map((i) => i.id)).toEqual(['eye', 'own-a']);
    const two = withOwn(one, parseOwnList([raw('own-b')]));
    expect(two.map((i) => i.id)).toEqual(['eye', 'own-b']);
  });

  it('removing the selected card selects a neighbour, not nothing', () => {
    let s = reduce(initialState, {
      type: 'boot',
      themes: withOwn([builtin], parseOwnList([raw('own-a')])),
      selectedId: 'own-a',
      settings: initialState.settings,
      monitors: [],
      runs: [],
      maximized: false,
    });
    s = reduce(s, { type: 'own', own: [] });
    expect(s.selectedId).toBe('eye');
  });

  it('a look is compared field by field', () => {
    expect(sameOwnStyle(DEFAULT_OWN_STYLE, { ...DEFAULT_OWN_STYLE })).toBe(true);
    expect(sameOwnStyle(DEFAULT_OWN_STYLE, { ...DEFAULT_OWN_STYLE, fit: 'contain' })).toBe(false);
  });

  it('colour settings of a record without them are the defaults, bad ones are clamped', () => {
    const old = normalizeOwnStyle({ palette: 'mono', cols: 120 });
    expect([old.hue, old.saturation, old.custom]).toEqual([0, 100, DEFAULT_OWN_STYLE.custom]);
    const bad = normalizeOwnStyle({
      palette: 'custom',
      hue: 999,
      saturation: -5,
      custom: { dark: 'x', mid: '#ABC' },
    });
    expect([bad.palette, bad.hue, bad.saturation]).toEqual(['custom', 180, 0]);
    expect(bad.custom.dark).toBe(DEFAULT_OWN_STYLE.custom.dark);
    expect(bad.custom.mid).toBe('#aabbcc');
  });

  it('a colour change makes another look', () => {
    for (const patch of [
      { hue: 10 },
      { saturation: 50 },
      { custom: { ...DEFAULT_OWN_STYLE.custom, light: '#000000' } },
    ]) {
      const next = { ...DEFAULT_OWN_STYLE, ...patch };
      expect(sameOwnStyle(DEFAULT_OWN_STYLE, next)).toBe(false);
      expect(lookKey(next)).not.toBe(lookKey(DEFAULT_OWN_STYLE));
    }
  });

  it('draws file colours shifted and a custom palette over its own background', () => {
    const frame = { width: 16, height: 9 };
    const source = ownRenderConfig({ ...DEFAULT_OWN_STYLE, hue: 90, saturation: 50 }, frame);
    expect(source.style.color).toEqual({ mode: 'source', hue: 90, saturation: 0.5 });
    const custom = ownRenderConfig(
      {
        ...DEFAULT_OWN_STYLE,
        palette: 'custom',
        custom: { dark: '#100000', mid: '#200000', light: '#300000', background: '#000010' },
      },
      frame,
    );
    expect(custom.style.background).toEqual([0, 0, 16]);
    expect(custom.style.color?.mode).toBe('palette');
  });

  it('a code theme reacts to what its manifest says, not to links', () => {
    const [v] = parseOwnList([
      raw('own-code', { code: { reacts: ['audio', 'bogus', 'pointer'], cols: 90, rows: 40 } }),
    ]);
    expect(v?.code).toEqual({ reacts: ['pointer', 'audio'], cols: 90, rows: 40 });
    const item = ownItem(v!);
    expect(item.reacts).toEqual(['pointer', 'audio']);
    expect(item.grid).toEqual({ cols: 90, rows: 40 });
    expect(item.own?.code).toBeDefined();
  });

  it('a manifest with an impossible grid is no code theme at all', () => {
    for (const code of [
      { reacts: [], cols: 0, rows: 5 },
      { reacts: [], cols: 5, rows: 1e6 },
      { cols: 5, rows: 5 },
      'x',
    ]) {
      expect(parseOwnList([raw('own-c', { code })])[0]?.code).toBeUndefined();
    }
  });
});

describe('reaction strength of an own entry', () => {
  it('is full for a record without it and stays within its range', () => {
    expect(normalizeOwnStyle({ palette: 'mono' }).strength).toBe(100);
    expect(normalizeOwnStyle({ strength: 40.4 }).strength).toBe(40);
    expect(normalizeOwnStyle({ strength: 500 }).strength).toBe(100);
    expect(normalizeOwnStyle({ strength: -3 }).strength).toBe(0);
    expect(normalizeOwnStyle({ strength: 'much' }).strength).toBe(100);
  });

  it('changes live: it is no new look', () => {
    const weak = { ...DEFAULT_OWN_STYLE, strength: 10 };
    expect(lookKey(weak)).toBe(lookKey(DEFAULT_OWN_STYLE));
    expect(sameOwnStyle(weak, DEFAULT_OWN_STYLE)).toBe(true);
  });
});
