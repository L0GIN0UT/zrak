import { OPEN_GATE, sensitivityToGain, type InputGate } from '../input';
import type { Settings } from '../ipc';

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  version: 1,
  lastTheme: null,
  language: null,
  reactions: Object.freeze({
    cursor: true,
    clicks: true,
    audio: false,
    typing: false,
    time: true,
    load: true,
    battery: true,
    focus: false,
    audioSensitivity: 50,
  }),
  typingAllowed: true,
  audioAllowed: true,
  pauseFullscreen: true,
  askOnClose: true,
  closeAction: 'tray',
  firstRunDone: false,
  setupDone: false,
  systemAccent: 'off',
  systemSelection: false,
  frameRate: 60,
  batteryFps30: true,
  batteryStopBelow: 20,
  checkUpdates: true,
  zones: Object.freeze({}),
});

/**
 * What themes may see: a reaction needs its drawer toggle AND, for sound and typing, the master
 * switch of the Settings screen. Pure.
 */
export function gateFromSettings(s: Settings): InputGate {
  return {
    cursor: s.reactions.cursor,
    clicks: s.reactions.clicks,
    audio: s.audioAllowed && s.reactions.audio,
    typing: s.typingAllowed && s.reactions.typing,
    time: s.reactions.time,
    load: s.reactions.load,
    battery: s.reactions.battery,
    focus: s.reactions.focus,
    audioGain: sensitivityToGain(s.reactions.audioSensitivity),
  };
}

/** The gate of a window that shows no live input at all (the hover mini-preview). */
export const IDLE_GATE: InputGate = Object.freeze({
  cursor: false,
  clicks: false,
  audio: false,
  typing: false,
  time: false,
  load: false,
  battery: false,
  focus: false,
  audioGain: 1,
});

export { OPEN_GATE };

export type ReactionRow =
  'cursor' | 'clicks' | 'audio' | 'typing' | 'time' | 'load' | 'battery' | 'focus';

export interface RowState {
  checked: boolean;
  /** Kept for callers; every reaction can be switched, so this is always false. */
  disabled: boolean;
}

/**
 * State of a reaction switch, the same everywhere it is shown (drawer, first-start dialog, Settings).
 * Sound and typing count as on only when both the toggle and the master are on.
 */
export function rowState(s: Settings, row: ReactionRow): RowState {
  switch (row) {
    case 'cursor':
      return { checked: s.reactions.cursor, disabled: false };
    case 'clicks':
      return { checked: s.reactions.clicks, disabled: false };
    case 'audio':
      return { checked: s.audioAllowed && s.reactions.audio, disabled: false };
    case 'typing':
      return { checked: s.typingAllowed && s.reactions.typing, disabled: false };
    case 'time':
      return { checked: s.reactions.time, disabled: false };
    case 'load':
      return { checked: s.reactions.load, disabled: false };
    case 'battery':
      return { checked: s.reactions.battery, disabled: false };
    case 'focus':
      return { checked: s.reactions.focus, disabled: false };
  }
}

/** One switch, one setting: for sound and typing the toggle and the master move together. */
export function toggleReaction(s: Settings, row: ReactionRow): Settings {
  const next = !rowState(s, row).checked;
  const reactions = { ...s.reactions, [row]: next };
  if (row === 'audio') return { ...s, reactions, audioAllowed: next };
  if (row === 'typing') return { ...s, reactions, typingAllowed: next };
  return { ...s, reactions };
}

export function withSensitivity(s: Settings, value: number): Settings {
  const v = Number.isFinite(value) ? Math.round(Math.min(100, Math.max(0, value))) : 50;
  return { ...s, reactions: { ...s.reactions, audioSensitivity: v } };
}

/** Whether a reaction used by a theme is currently reaching it (for the strip's off-state). */
export function reactionActive(
  s: Settings,
  reaction: 'pointer' | 'click' | 'audio' | 'typing' | 'time' | 'load',
): boolean {
  const g = gateFromSettings(s);
  switch (reaction) {
    case 'pointer':
      return g.cursor;
    case 'click':
      return g.clicks;
    case 'audio':
      return g.audio;
    case 'typing':
      return g.typing;
    case 'time':
      return g.time;
    case 'load':
      return g.load;
  }
}

/**
 * Fills what an older settings file or shell answer lacks (the reactions added later) with the
 * defaults, so the page never sees `undefined` for a switch. Pure; unknown keys pass through.
 */
export function normalizeSettings(raw: Settings): Settings {
  const d = DEFAULT_SETTINGS.reactions;
  const r: Partial<Settings['reactions']> = raw.reactions ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    zones: raw.zones ?? {},
    reactions: {
      cursor: r.cursor ?? d.cursor,
      clicks: r.clicks ?? d.clicks,
      audio: r.audio ?? d.audio,
      typing: r.typing ?? d.typing,
      time: r.time ?? d.time,
      load: r.load ?? d.load,
      battery: r.battery ?? d.battery,
      focus: r.focus ?? d.focus,
      audioSensitivity: r.audioSensitivity ?? d.audioSensitivity,
    },
  };
}
