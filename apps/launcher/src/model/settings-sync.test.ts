import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings-model';
import { withTone, type SchemeChoice } from './scheme';
import { SettingsSync, applyPatch, diffSettings } from './settings-sync';

describe('settings patches', () => {
  it('names only what changed', () => {
    expect(diffSettings(DEFAULT_SETTINGS, DEFAULT_SETTINGS)).toBeNull();
    const next = {
      ...DEFAULT_SETTINGS,
      pauseFullscreen: false,
      reactions: { ...DEFAULT_SETTINGS.reactions, audioSensitivity: 70 },
    };
    expect(diffSettings(DEFAULT_SETTINGS, next)).toEqual({
      pauseFullscreen: false,
      reactions: { audioSensitivity: 70 },
    });
  });

  it('carries the clock and load switches in a patch', () => {
    const next = {
      ...DEFAULT_SETTINGS,
      reactions: { ...DEFAULT_SETTINGS.reactions, time: false, load: false },
    };
    expect(diffSettings(DEFAULT_SETTINGS, next)).toEqual({
      reactions: { time: false, load: false },
    });
    expect(applyPatch(DEFAULT_SETTINGS, { reactions: { load: false } }).reactions.load).toBe(false);
  });

  it('carries the battery settings in a patch', () => {
    const next = {
      ...DEFAULT_SETTINGS,
      batteryFps30: false,
      batteryStopBelow: 0,
      reactions: { ...DEFAULT_SETTINGS.reactions, focus: true },
    };
    const patch = diffSettings(DEFAULT_SETTINGS, next);
    expect(patch).toEqual({
      batteryFps30: false,
      batteryStopBelow: 0,
      reactions: { focus: true },
    });
    expect(applyPatch(DEFAULT_SETTINGS, patch)).toEqual(next);
  });

  it('carries the update check switch, on by default', () => {
    expect(DEFAULT_SETTINGS.checkUpdates).toBe(true);
    const next = { ...DEFAULT_SETTINGS, checkUpdates: false };
    const patch = diffSettings(DEFAULT_SETTINGS, next);
    expect(patch).toEqual({ checkUpdates: false });
    expect(applyPatch(DEFAULT_SETTINGS, patch)).toEqual(next);
  });

  it('applies a patch without touching the other fields', () => {
    const out = applyPatch(DEFAULT_SETTINGS, { reactions: { audio: true }, askOnClose: false });
    expect(out.reactions.audio).toBe(true);
    expect(out.reactions.cursor).toBe(true);
    expect(out.askOnClose).toBe(false);
    expect(out.pauseFullscreen).toBe(true);
  });

  it('a remembered close answer survives a page save made from an older copy', () => {
    const sync = new SettingsSync(DEFAULT_SETTINGS);
    // The page changed the sensitivity but has not saved it yet.
    const local = {
      ...DEFAULT_SETTINGS,
      reactions: { ...DEFAULT_SETTINGS.reactions, audioSensitivity: 70 },
    };
    // The shell stores the close dialog's "do not ask again" and reports it.
    const fresh = { ...DEFAULT_SETTINGS, askOnClose: false, closeAction: 'quit' as const };
    const shown = sync.receive(fresh, local);
    expect(shown.askOnClose).toBe(false);
    expect(shown.reactions.audioSensitivity).toBe(70);
    // The save that follows names only the page's own field, so it cannot undo the answer.
    expect(sync.pending(shown)).toEqual({ reactions: { audioSensitivity: 70 } });
  });

  it("an echo of the page's own save leaves nothing pending", () => {
    const sync = new SettingsSync(DEFAULT_SETTINGS);
    const local = { ...DEFAULT_SETTINGS, firstRunDone: true };
    const shown = sync.receive(local, local);
    expect(shown).toEqual(local);
    expect(sync.pending(shown)).toBeNull();
  });
});

describe('theme colour schemes in a patch', () => {
  it('only the changed theme travels, and null returns it to its own colours', () => {
    const one = { ...DEFAULT_SETTINGS, themeSchemes: { eye: { main: '#3ec6e0' } } };
    expect(diffSettings(DEFAULT_SETTINGS, one)).toEqual({
      themeSchemes: { eye: { main: '#3ec6e0' } },
    });
    expect(diffSettings(one, DEFAULT_SETTINGS)).toEqual({ themeSchemes: { eye: null } });
    expect(applyPatch(one, { themeSchemes: { eye: null } }).themeSchemes).toEqual({});
  });
});

describe('a theme’s own reaction choices in a patch', () => {
  it('only the changed theme travels, and a theme without choices is removed', () => {
    const one = { ...DEFAULT_SETTINGS, themeReactions: { skull: { cursor: false } } };
    expect(diffSettings(DEFAULT_SETTINGS, one)).toEqual({
      themeReactions: { skull: { cursor: false } },
    });
    const two = { ...one, themeReactions: { skull: { cursor: false }, eye: { audio: true } } };
    expect(diffSettings(one, two)).toEqual({ themeReactions: { eye: { audio: true } } });
    expect(diffSettings(two, one)).toEqual({ themeReactions: { eye: null } });
    expect(applyPatch(two, { themeReactions: { eye: null } }).themeReactions).toEqual({
      skull: { cursor: false },
    });
    expect(applyPatch(DEFAULT_SETTINGS, null).themeReactions).toEqual({});
  });
});

describe('a scheme edited tone by tone', () => {
  it('is saved once, echoed by the shell, and then gives way to an outside change', () => {
    let choice = withTone(undefined, 'background', '#101010');
    choice = withTone(choice ?? undefined, 'shadows', '#202020');
    expect(Object.keys(choice ?? {})).toEqual(['main', 'shadows', 'background']);
    const local = { ...DEFAULT_SETTINGS, themeSchemes: { eye: choice as SchemeChoice } };
    const sync = new SettingsSync(DEFAULT_SETTINGS);
    const echo = {
      ...DEFAULT_SETTINGS,
      themeSchemes: { eye: { main: choice!.main, shadows: '#202020', background: '#101010' } },
    };
    const shown = sync.receive(echo, local);
    expect(sync.pending(shown)).toBeNull();
    const outside = { ...echo, themeSchemes: { eye: { main: '#00ff00' } } };
    expect(sync.receive(outside, shown).themeSchemes).toEqual(outside.themeSchemes);
  });

  it('does not take another key order for a change', () => {
    const a = { main: '#111111', shadows: '#222222', background: '#333333' };
    const b = { main: '#111111', background: '#333333', shadows: '#222222' };
    expect(
      diffSettings(
        { ...DEFAULT_SETTINGS, themeSchemes: { eye: a } },
        { ...DEFAULT_SETTINGS, themeSchemes: { eye: b } },
      ),
    ).toBeNull();
  });
});
