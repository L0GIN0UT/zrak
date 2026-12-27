import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  gateFromSettings,
  normalizeSettings,
  reactionActive,
  rowState,
  reactionsFor,
  themeSwitch,
  toggleReaction,
  withReactionOff,
  withSensitivity,
} from './settings-model';
import type { Settings } from '../ipc';

describe('time of day and PC load switches', () => {
  it('are on by default and reach the gate', () => {
    expect(DEFAULT_SETTINGS.reactions).toMatchObject({ time: true, load: true });
    expect(gateFromSettings(DEFAULT_SETTINGS)).toMatchObject({ time: true, load: true });
  });

  it('toggle one setting each, the same everywhere', () => {
    const off = toggleReaction(DEFAULT_SETTINGS, 'load');
    expect(rowState(off, 'load').checked).toBe(false);
    expect(rowState(off, 'time').checked).toBe(true);
    expect(gateFromSettings(off)).toMatchObject({ time: true, load: false });
    expect(rowState(toggleReaction(off, 'load'), 'load').checked).toBe(true);
  });

  it('an older settings object without the new keys gets the defaults', () => {
    const old = {
      ...DEFAULT_SETTINGS,
      reactions: { cursor: false, clicks: true, audio: true, typing: false, audioSensitivity: 70 },
    } as unknown as Settings;
    const s = normalizeSettings(old);
    expect(s.reactions).toEqual({
      cursor: false,
      clicks: true,
      audio: true,
      typing: false,
      time: true,
      load: true,
      battery: true,
      focus: false,
      audioSensitivity: 70,
    });
    expect(normalizeSettings(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('battery and focus switches', () => {
  it('start with the battery on and the foreground flag off, and reach the gate', () => {
    expect(DEFAULT_SETTINGS.reactions).toMatchObject({ battery: true, focus: false });
    expect(gateFromSettings(DEFAULT_SETTINGS)).toMatchObject({ battery: true, focus: false });
  });

  it('toggle one setting each', () => {
    const on = toggleReaction(DEFAULT_SETTINGS, 'focus');
    expect(rowState(on, 'focus').checked).toBe(true);
    expect(gateFromSettings(on).focus).toBe(true);
    const off = toggleReaction(on, 'battery');
    expect(rowState(off, 'battery').checked).toBe(false);
    expect(gateFromSettings(off)).toMatchObject({ battery: false, focus: true });
  });

  it('power settings default to 30 frames on battery and a stop below 20 %', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ batteryFps30: true, batteryStopBelow: 20 });
  });
});

describe('settings gate', () => {
  it('starts with sound and typing off and cursor and clicks on, at gain 1', () => {
    expect(gateFromSettings(DEFAULT_SETTINGS)).toEqual({
      cursor: true,
      clicks: true,
      audio: false,
      typing: false,
      time: true,
      load: true,
      battery: true,
      focus: false,
      audioGain: 1,
    });
  });

  it('needs the drawer toggle and the Settings master for sound and typing', () => {
    const on = {
      ...DEFAULT_SETTINGS,
      reactions: { ...DEFAULT_SETTINGS.reactions, audio: true, typing: true },
    };
    expect(gateFromSettings(on)).toMatchObject({ typing: true, audio: true });
    const noMaster = { ...on, typingAllowed: false, audioAllowed: false };
    expect(gateFromSettings(noMaster)).toMatchObject({ typing: false, audio: false, cursor: true });
    const noToggle = {
      ...DEFAULT_SETTINGS,
      reactions: { ...DEFAULT_SETTINGS.reactions, typing: false, audio: false },
    };
    expect(gateFromSettings(noToggle)).toMatchObject({ typing: false, audio: false });
  });

  it('one switch moves both the toggle and the master, so every place shows the same state', () => {
    const on = toggleReaction(DEFAULT_SETTINGS, 'audio');
    expect(on.reactions.audio).toBe(true);
    expect(on.audioAllowed).toBe(true);
    expect(rowState(on, 'audio').checked).toBe(true);
    const off = toggleReaction(on, 'audio');
    expect(rowState(off, 'audio').checked).toBe(false);
    expect(off.audioAllowed).toBe(false);
    // An old file with the toggle on but the master off reads as off, and one click turns both on.
    const old = { ...on, audioAllowed: false };
    expect(rowState(old, 'audio').checked).toBe(false);
    const fixed = toggleReaction(old, 'audio');
    expect(fixed.reactions.audio && fixed.audioAllowed).toBe(true);
  });

  it('toggles a reaction and keeps the rest', () => {
    const s = toggleReaction(DEFAULT_SETTINGS, 'cursor');
    expect(s.reactions.cursor).toBe(false);
    expect(s.reactions.clicks).toBe(true);
    expect(reactionActive(s, 'pointer')).toBe(false);
    expect(reactionActive(s, 'click')).toBe(true);
  });

  it('clamps the sensitivity and turns it into a gain', () => {
    expect(withSensitivity(DEFAULT_SETTINGS, 150).reactions.audioSensitivity).toBe(100);
    expect(withSensitivity(DEFAULT_SETTINGS, Number.NaN).reactions.audioSensitivity).toBe(50);
    expect(gateFromSettings(withSensitivity(DEFAULT_SETTINGS, 100)).audioGain).toBeCloseTo(4);
  });
});

describe('reactions of one theme', () => {
  it('a switch flipped for a theme changes that theme only', () => {
    const s = toggleReaction(DEFAULT_SETTINGS, 'cursor', 'skull');
    expect(rowState(s, 'cursor', 'skull').checked).toBe(false);
    expect(rowState(s, 'cursor', 'eye').checked).toBe(true);
    expect(rowState(s, 'cursor').checked).toBe(true); // the switch for all themes
    expect(gateFromSettings(s, 'skull').cursor).toBe(false);
    expect(gateFromSettings(s, 'eye').cursor).toBe(true);
    expect(reactionsFor(s, 'skull').clicks).toBe(true); // what it did not touch follows the rest
    expect(s.reactions).toEqual(DEFAULT_SETTINGS.reactions);
  });

  it('sound switched on for one theme opens the master and leaves the other themes silent', () => {
    const off = { ...DEFAULT_SETTINGS, audioAllowed: false };
    const s = toggleReaction(off, 'audio', 'signal');
    expect(s.audioAllowed).toBe(true);
    expect(gateFromSettings(s, 'signal').audio).toBe(true);
    expect(gateFromSettings(s, 'eye').audio).toBe(false);
    // Off again for that theme: the master stays, nothing else changes.
    const back = toggleReaction(s, 'audio', 'signal');
    expect(gateFromSettings(back, 'signal').audio).toBe(false);
    expect(back.audioAllowed).toBe(true);
  });

  it('the switch for all themes also resets every theme’s own choice of that reaction', () => {
    let s = toggleReaction(DEFAULT_SETTINGS, 'time', 'skull'); // off for one theme
    s = toggleReaction(s, 'clicks', 'skull');
    expect(rowState(s, 'time', 'skull').checked).toBe(false);
    s = toggleReaction(s, 'time'); // for all: off
    s = toggleReaction(s, 'time'); // for all: on again
    expect(rowState(s, 'time', 'skull').checked).toBe(true);
    expect(s.themeReactions['skull']).toEqual({ clicks: false }); // the other choice stays
  });

  it('the sound sensitivity is a theme’s own', () => {
    const s = withSensitivity(DEFAULT_SETTINGS, 80, 'signal');
    expect(reactionsFor(s, 'signal').audioSensitivity).toBe(80);
    expect(reactionsFor(s, 'eye').audioSensitivity).toBe(50);
    expect(withSensitivity(s, 20).themeReactions).toEqual({}); // for all: one value again
  });
});

describe('the sound switch for all themes', () => {
  it('back on keeps which themes asked for sound', () => {
    const wanted = toggleReaction(DEFAULT_SETTINGS, 'audio', 'signal');
    const back = toggleReaction(toggleReaction(wanted, 'audio'), 'audio');
    expect(back.audioAllowed).toBe(true);
    expect(back.themeReactions['signal']).toEqual({ audio: true });
    expect(back.reactions.audio).toBe(DEFAULT_SETTINGS.reactions.audio);
    expect(gateFromSettings(back, 'signal').audio).toBe(true);
  });

  it('on with no theme asking switches the reaction on for all themes', () => {
    const silent = {
      ...DEFAULT_SETTINGS,
      audioAllowed: false,
      reactions: { ...DEFAULT_SETTINGS.reactions, audio: false },
    };
    const on = toggleReaction(silent, 'audio');
    expect(on.audioAllowed && on.reactions.audio).toBe(true);
    expect(gateFromSettings(on, 'eye').audio).toBe(true);
  });
});

describe('a theme reaction as its switch shows it', () => {
  it('is off without a line while the reaction was never wanted', () => {
    expect(themeSwitch(DEFAULT_SETTINGS, 'audio', 'signal')).toEqual({
      on: false,
      offInSettings: false,
    });
  });

  it('says the input is off only after it was switched off for all themes', () => {
    const wanted = toggleReaction(DEFAULT_SETTINGS, 'audio', 'signal');
    expect(themeSwitch(wanted, 'audio', 'signal')).toEqual({ on: true, offInSettings: false });
    expect(rowState(wanted, 'audio').checked).toBe(true); // Settings shows the app is listening
    const global = toggleReaction(wanted, 'audio'); // and one click there stops it
    expect(global.audioAllowed).toBe(false);
    expect(rowState(global, 'audio').checked).toBe(false);
    expect(themeSwitch(global, 'audio', 'signal')).toEqual({ on: true, offInSettings: true });
    const dropped = withReactionOff(global, 'audio', 'signal');
    expect(dropped.audioAllowed).toBe(false);
    expect(themeSwitch(dropped, 'audio', 'signal')).toEqual({ on: false, offInSettings: false });
  });
});
