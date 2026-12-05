import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OWN_STYLE,
  OWN_REACTS,
  isOwnId,
  normalizeOwnStyle,
  ownItem,
  parseOwnList,
  sameOwnStyle,
  withOwn,
} from './own';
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
    expect(item.reacts).toEqual(OWN_REACTS);
    expect(item.reacts).not.toContain('load');
    expect(item.own?.missing).toBe(false);
    expect(ownItem(b!).own?.missing).toBe(true);
    expect(item.grid.cols).toBe(168);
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
});
