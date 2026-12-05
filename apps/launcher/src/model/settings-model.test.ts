import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  gateFromSettings,
  reactionActive,
  rowState,
  toggleReaction,
  withSensitivity,
} from './settings-model';

describe('settings gate', () => {
  it('starts with sound and typing off and cursor and clicks on, at gain 1', () => {
    expect(gateFromSettings(DEFAULT_SETTINGS)).toEqual({
      cursor: true,
      clicks: true,
      audio: false,
      typing: false,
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
