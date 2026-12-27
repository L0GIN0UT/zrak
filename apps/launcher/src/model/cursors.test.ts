import { describe, expect, it } from 'vitest';
import {
  globalSet,
  importErrorKey,
  parseCursorImport,
  parseCursorPicture,
  parseCursorSets,
  themeChoice,
} from './cursors';
import { CursorLibrary, type CursorShell } from './cursor-library';
import { wantsAccent } from './accent';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings-model';
import { diffSettings } from './settings-sync';
import type { Settings } from '../ipc';

const sets = parseCursorSets([
  { id: 'glyph', builtin: true, name_key: 'cursors.set.glyph' },
  { id: 'set-1', builtin: false, name: 'Mine' },
]);

describe('cursor settings', () => {
  it('fills missing and garbage fields with the defaults', () => {
    const missing = normalizeSettings({} as Settings);
    expect(missing.cursors).toEqual({ enabled: false, set: 'glyph' });
    expect(missing.themeCursors).toEqual({});
    const garbage = normalizeSettings({
      cursors: { enabled: 'yes', set: 7 },
      themeCursors: { eye: 'blade', rain: 5, skull: '' },
    } as unknown as Settings);
    expect(garbage.cursors).toEqual({ enabled: false, set: 'glyph' });
    expect(garbage.themeCursors).toEqual({ eye: 'blade' });
    for (const raw of [null, [], 'x', 3]) {
      const s = normalizeSettings({ cursors: raw, themeCursors: raw } as unknown as Settings);
      expect([s.cursors.enabled, s.themeCursors]).toEqual([false, {}]);
    }
  });

  it('never goes into a settings patch: the cursor commands write it', () => {
    const next = {
      ...DEFAULT_SETTINGS,
      cursors: { enabled: true, set: 'blade' },
      themeCursors: { eye: 'blade' },
    };
    expect(diffSettings(DEFAULT_SETTINGS, next)).toBeNull();
  });

  it('asks for the wallpaper colour when anything uses it', () => {
    expect(wantsAccent(DEFAULT_SETTINGS)).toBe(false);
    for (const on of [
      { systemAccent: 'accent' as const },
      { systemSelection: true },
      { cursors: { enabled: true, set: 'glyph' } },
    ]) {
      expect(wantsAccent({ ...DEFAULT_SETTINGS, ...on })).toBe(true);
    }
  });
});

describe('cursor sets', () => {
  it('keeps only well formed sets', () => {
    expect(
      parseCursorSets([
        { id: 'neon', builtin: true },
        { id: 'set-2', builtin: false },
        { id: '', builtin: false, name: 'x' },
        null,
      ]),
    ).toEqual([]);
    expect(parseCursorSets('no')).toEqual([]);
    expect(sets).toHaveLength(2);
  });

  it('checks an import answer and a picture', () => {
    expect(parseCursorImport({ id: 'set-1', name: 'Mine', roles: ['arrow', 3] })).toEqual({
      id: 'set-1',
      name: 'Mine',
      roles: ['arrow'],
      skipped: 0,
    });
    expect(() => parseCursorImport({})).toThrow();
    expect(parseCursorPicture({ width: 1, height: 1, rgba: [1, 2, 3, 4] }).rgba).toHaveLength(4);
    expect(() => parseCursorPicture({ width: 2, height: 2, rgba: [1] })).toThrow();
  });

  it('maps every import error; a closed dialog says nothing', () => {
    expect(importErrorKey('cancelled')).toBeNull();
    for (const code of ['empty', 'too-large', 'unreadable', 'limit', 'internal']) {
      expect(importErrorKey(code)).toBe(`cur.err.${code}`);
    }
    expect(importErrorKey('anything')).toBe('cur.err.internal');
  });

  it('falls back when a chosen set has disappeared', () => {
    expect(themeChoice({ eye: 'set-1' }, 'eye', sets)).toBe('set-1');
    expect(themeChoice({ eye: 'set-9' }, 'eye', sets)).toBeNull();
    expect(themeChoice({}, 'constructor', sets)).toBeNull();
    expect(globalSet({ enabled: true, set: 'set-1' }, sets)).toBe('set-1');
    expect(globalSet({ enabled: true, set: 'set-9' }, sets)).toBe('glyph');
  });

  it('runs one import at a time and retries a failed picture', async () => {
    let imports = 0;
    let pictures = 0;
    const shell: CursorShell = {
      cursorSets: () => Promise.resolve(sets),
      cursorPreview: () => {
        pictures++;
        return Promise.reject(new Error('no'));
      },
      cursorImport: () => {
        imports++;
        return Promise.resolve({ id: 'set-1', name: 'Mine', roles: [], skipped: 0 });
      },
      cursorRemove: () => Promise.resolve(),
    };
    const library = new CursorLibrary(shell, () => undefined);
    const [first, second] = await Promise.all([library.import(), library.import()]);
    expect([first?.id, second, imports, library.importing]).toEqual(['set-1', null, 1, false]);
    await expect(library.picture('glyph', 'arrow', 32)).rejects.toThrow();
    await expect(library.picture('glyph', 'arrow', 32)).rejects.toThrow();
    expect(pictures).toBe(2);
  });
});
