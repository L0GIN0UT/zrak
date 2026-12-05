import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OWN_STYLE,
  OWN_REACTS,
  isOwnId,
  normalizeOwnStyle,
  ownItem,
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
    });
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
