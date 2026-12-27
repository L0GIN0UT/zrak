import { describe, expect, it } from 'vitest';
import {
  countKinds,
  declaredReactions,
  filterItems,
  gridMove,
  reconcileSelection,
  sortItems,
  splitName,
  type ThemeItem,
} from './library';
import { ownItem, DEFAULT_OWN_STYLE } from './own';

const item = (id: string, name: string): ThemeItem => ({
  id,
  name,
  reacts: [],
  grid: { cols: 10, rows: 5 },
});
const own = (id: string, name: string): ThemeItem =>
  ownItem({
    id,
    name,
    missing: false,
    style: DEFAULT_OWN_STYLE,
    links: [],
    hasAudio: false,
  });
const items = [
  item('eye', 'Глаз — классика'),
  item('signal', 'Сигнал'),
  own('own-1', 'Алтай'),
  own('own-2', 'Берег'),
];
const ids = (list: ThemeItem[]): string[] => list.map((i) => i.id);
const none = new Set<string>();

describe('filtering', () => {
  it('matches names and ids case-insensitively and trims', () => {
    expect(ids(filterItems(items, '  ГЛАЗ '))).toEqual(['eye']);
    expect(ids(filterItems(items, 'signal'))).toEqual(['signal']);
    expect(filterItems(items, 'зебра')).toEqual([]);
  });

  it('separates built-in themes from own files, and counts them', () => {
    expect(ids(filterItems(items, '', 'builtin'))).toEqual(['eye', 'signal']);
    expect(ids(filterItems(items, '', 'own'))).toEqual(['own-1', 'own-2']);
    expect(ids(filterItems(items, 'бер', 'own'))).toEqual(['own-2']);
    expect(filterItems(items, 'бер', 'builtin')).toEqual([]);
    expect(countKinds(items)).toEqual({ all: 4, builtin: 2, own: 2 });
  });
});

describe('sorting', () => {
  it('recent: the last added own file first, then the built-ins as registered', () => {
    expect(ids(sortItems(items, 'recent', none))).toEqual(['own-2', 'own-1', 'eye', 'signal']);
  });

  it('by name', () => {
    expect(ids(sortItems(items, 'name', none))).toEqual(['own-1', 'own-2', 'eye', 'signal']);
  });

  it('running first, the rest as recent', () => {
    expect(ids(sortItems(items, 'running', new Set(['signal'])))).toEqual([
      'signal',
      'own-2',
      'own-1',
      'eye',
    ]);
  });
});

describe('grid movement', () => {
  // 3 columns, 8 cards: rows 0-2, 3-5, 6-7.
  const move = (at: number, m: Parameters<typeof gridMove>[1], page = 2): number =>
    gridMove(at, m, 3, 8, page);

  it('moves in two dimensions without wrapping', () => {
    expect(move(4, 'left')).toBe(3);
    expect(move(4, 'right')).toBe(5);
    expect(move(4, 'up')).toBe(1);
    expect(move(1, 'up')).toBe(1);
    expect(move(1, 'down')).toBe(4);
    expect(move(0, 'left')).toBe(0);
    expect(move(7, 'right')).toBe(7);
  });

  it('lands on the last card under a short row and stays on the last row', () => {
    expect(move(5, 'down')).toBe(7);
    expect(move(6, 'down')).toBe(6);
  });

  it('jumps by screens and to the ends', () => {
    expect(move(1, 'page-down')).toBe(7);
    expect(move(7, 'page-up')).toBe(1);
    expect(move(5, 'home')).toBe(0);
    expect(move(2, 'end')).toBe(7);
    expect(gridMove(0, 'down', 1, 0, 1)).toBe(-1);
  });

  it('one column (the strip) goes card by card', () => {
    expect(gridMove(2, 'down', 1, 5, 3)).toBe(3);
    expect(gridMove(2, 'up', 1, 5, 3)).toBe(1);
  });
});

describe('long names', () => {
  it('keeps the tail of a long name', () => {
    expect(splitName('кот')).toEqual(['кот', '']);
    expect(splitName('отпуск на алтае финал_v7')).toEqual(['отпуск на алтае ', 'финал_v7']);
  });

  it('never cuts a surrogate pair in half', () => {
    const [head, tail] = splitName('a'.repeat(10) + '🎉'.repeat(8));
    expect(head).toBe('a'.repeat(10));
    expect(tail).toBe('🎉'.repeat(8));
  });
});

describe('selection', () => {
  it('keeps a present selection and falls back to the first', () => {
    expect(reconcileSelection(items, 'signal')).toBe('signal');
    expect(reconcileSelection(items.slice(0, 1), 'signal')).toBe('eye');
    expect(reconcileSelection([], 'signal')).toBeNull();
  });
});

describe('reaction rows follow the theme', () => {
  const fake = (reacts: ThemeItem['reacts']): ThemeItem => ({ ...item('fake', 'Фейк'), reacts });

  it('lists only what the theme declares, in list order', () => {
    expect(declaredReactions(fake(['load', 'pointer', 'time']))).toEqual([
      'pointer',
      'time',
      'load',
    ]);
    expect(declaredReactions(fake([]))).toEqual([]);
    expect(declaredReactions(null)).toEqual([]);
  });
});
