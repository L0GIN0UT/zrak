import { THEMES } from '@asci/themes';
import { describe, expect, it } from 'vitest';
import { COPIED_THEMES, reactionText, themeDescription, type ThemeReactionId } from './copy';

const ALL: readonly ThemeReactionId[] = ['pointer', 'click', 'audio', 'typing', 'time', 'load'];

describe('per-theme copy', () => {
  it('every registered theme has a description and a line for each reaction it declares', () => {
    for (const [id, entry] of Object.entries(THEMES)) {
      expect(COPIED_THEMES, `no copy for ${id}`).toContain(id);
      expect(themeDescription(id), id).not.toBeNull();
      for (const r of entry.theme.reacts) expect(reactionText(id, r), `${id}/${r}`).not.toBeNull();
    }
  });

  it('a reaction the theme does not declare has no line (no text for something it does not do)', () => {
    for (const [id, entry] of Object.entries(THEMES)) {
      for (const r of ALL.filter((x) => !entry.theme.reacts.includes(x))) {
        expect(reactionText(id, r), `${id}/${r}`).toBeNull();
      }
    }
  });

  it('the classic eye says nothing about sound or typing', () => {
    expect(reactionText('eye', 'audio')).toBeNull();
    expect(reactionText('eye', 'typing')).toBeNull();
  });

  it("an unknown theme gets no text, never another theme's", () => {
    for (const r of ALL) expect(reactionText('future-theme', r)).toBeNull();
    expect(themeDescription('future-theme')).toBeNull();
  });

  it('two themes never share a line by accident of lookup (each id has its own table)', () => {
    expect(reactionText('signal', 'pointer')).not.toBe(reactionText('eye', 'pointer'));
  });
});
