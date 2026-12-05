import { describe, expect, it } from 'vitest';
import {
  SEARCH_FROM,
  declaredReactions,
  filterItems,
  moveSelection,
  reconcileSelection,
  searchVisible,
  type ThemeItem,
} from './library';

const item = (id: string, name: string): ThemeItem => ({
  id,
  name,
  reacts: [],
  grid: { cols: 10, rows: 5 },
});
const items = [
  item('eye', 'Глаз — классика'),
  item('eye-photo', 'Глаз — фото'),
  item('signal', 'Сигнал'),
];

describe('library search', () => {
  it('matches names case-insensitively and trims', () => {
    expect(filterItems(items, '  ГЛАЗ ').map((i) => i.id)).toEqual(['eye', 'eye-photo']);
    expect(filterItems(items, 'сигн').map((i) => i.id)).toEqual(['signal']);
    expect(filterItems(items, '')).toHaveLength(3);
  });

  it('finds by id too and reports nothing for a miss', () => {
    expect(filterItems(items, 'photo').map((i) => i.id)).toEqual(['eye-photo']);
    expect(filterItems(items, 'зебра')).toEqual([]);
  });

  it('shows the field from nine items or when asked', () => {
    expect(searchVisible(SEARCH_FROM - 1, false)).toBe(false);
    expect(searchVisible(SEARCH_FROM, false)).toBe(true);
    expect(searchVisible(2, true)).toBe(true);
  });
});

describe('list selection', () => {
  it('moves without wrapping', () => {
    expect(moveSelection(items, 'eye', 'down')).toBe('eye-photo');
    expect(moveSelection(items, 'signal', 'down')).toBe('signal');
    expect(moveSelection(items, 'eye', 'up')).toBe('eye');
    expect(moveSelection(items, 'eye-photo', 'end')).toBe('signal');
    expect(moveSelection(items, 'signal', 'home')).toBe('eye');
  });

  it('starts from an end when nothing is selected, and handles an empty list', () => {
    expect(moveSelection(items, null, 'down')).toBe('eye');
    expect(moveSelection(items, 'gone', 'up')).toBe('signal');
    expect(moveSelection([], 'eye', 'down')).toBeNull();
  });

  it('keeps a visible selection and falls back to the first visible one', () => {
    expect(reconcileSelection(items, 'signal')).toBe('signal');
    expect(reconcileSelection(items.slice(0, 2), 'signal')).toBe('eye');
    expect(reconcileSelection([], 'signal')).toBeNull();
  });
});

describe('drawer groups follow the theme', () => {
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

  it('a theme without time and load never gets those rows', () => {
    const shown = declaredReactions(fake(['pointer', 'click', 'audio', 'typing']));
    expect(shown).not.toContain('time');
    expect(shown).not.toContain('load');
  });
});
