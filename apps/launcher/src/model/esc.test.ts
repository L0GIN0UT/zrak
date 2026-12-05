import { describe, expect, it } from 'vitest';
import { escTarget, type EscContext } from './esc';

const none: EscContext = {
  dialogOpen: false,
  menuOpen: false,
  peekOpen: false,
  searchFocused: false,
  searchValue: '',
  clean: false,
};

describe('Escape priority', () => {
  it('does nothing when nothing is open', () => {
    expect(escTarget(none)).toBe('none');
  });

  it('follows the order dialog, menu, peek, search, clean', () => {
    const all: EscContext = {
      dialogOpen: true,
      menuOpen: true,
      peekOpen: true,
      searchFocused: true,
      searchValue: 'x',
      clean: true,
    };
    expect(escTarget(all)).toBe('dialog');
    expect(escTarget({ ...all, dialogOpen: false })).toBe('menu');
    expect(escTarget({ ...all, dialogOpen: false, menuOpen: false })).toBe('peek');
    expect(escTarget({ ...all, dialogOpen: false, menuOpen: false, peekOpen: false })).toBe(
      'search-clear',
    );
    expect(escTarget({ ...none, clean: true })).toBe('clean');
  });

  it('clears a search with text, leaves an empty one', () => {
    expect(escTarget({ ...none, searchFocused: true, searchValue: 'ab' })).toBe('search-clear');
    expect(escTarget({ ...none, searchFocused: true, searchValue: '' })).toBe('search-blur');
  });

  it('an unfocused search field does not take Escape', () => {
    expect(escTarget({ ...none, searchValue: 'ab', clean: true })).toBe('clean');
  });
});
