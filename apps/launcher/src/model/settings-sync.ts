import type { Settings, SettingsPatch } from '../ipc';

type Reactions = Settings['reactions'];
const REACTION_KEYS = [
  'cursor',
  'clicks',
  'audio',
  'typing',
  'time',
  'load',
  'battery',
  'focus',
  'audioSensitivity',
] as const;
const FLAT_KEYS = [
  'typingAllowed',
  'audioAllowed',
  'pauseFullscreen',
  'askOnClose',
  'closeAction',
  'firstRunDone',
  'frameRate',
  'batteryFps30',
  'batteryStopBelow',
] as const;

/** The fields whose value differs between `base` and `next`; null when nothing differs. Pure. */
export function diffSettings(base: Settings, next: Settings): SettingsPatch | null {
  const patch: Record<string, unknown> = {};
  const reactions: Record<string, unknown> = {};
  for (const k of REACTION_KEYS) {
    if (base.reactions[k] !== next.reactions[k]) reactions[k] = next.reactions[k];
  }
  if (Object.keys(reactions).length > 0) patch['reactions'] = reactions;
  for (const k of FLAT_KEYS) {
    if (base[k] !== next[k]) patch[k] = next[k];
  }
  if (next.lastTheme !== null && base.lastTheme !== next.lastTheme)
    patch['lastTheme'] = next.lastTheme;
  return Object.keys(patch).length === 0 ? null : patch;
}

/** `s` with the fields of `patch` replaced. Pure. */
export function applyPatch(s: Settings, patch: SettingsPatch | null): Settings {
  if (!patch) return s;
  const reactions: Reactions = { ...s.reactions, ...patch.reactions };
  return {
    ...s,
    ...(patch.lastTheme !== undefined ? { lastTheme: patch.lastTheme } : {}),
    reactions,
    typingAllowed: patch.typingAllowed ?? s.typingAllowed,
    audioAllowed: patch.audioAllowed ?? s.audioAllowed,
    pauseFullscreen: patch.pauseFullscreen ?? s.pauseFullscreen,
    askOnClose: patch.askOnClose ?? s.askOnClose,
    closeAction: patch.closeAction ?? s.closeAction,
    firstRunDone: patch.firstRunDone ?? s.firstRunDone,
    frameRate: patch.frameRate ?? s.frameRate,
    batteryFps30: patch.batteryFps30 ?? s.batteryFps30,
    batteryStopBelow: patch.batteryStopBelow ?? s.batteryStopBelow,
  };
}

/**
 * Keeps the page's copy of the settings in step with the shell's. `server` is the last state the
 * shell reported, `local` what the page shows (it may be ahead by changes not saved yet). A new
 * state from the shell replaces `server`; the page's unsaved changes are laid on top of it, so a
 * value set elsewhere (the close dialog's "do not ask again") is neither lost nor overwritten.
 */
export class SettingsSync {
  constructor(private server: Settings) {}

  get base(): Settings {
    return this.server;
  }

  /** What to save for the page's current state (null: nothing). */
  pending(local: Settings): SettingsPatch | null {
    return diffSettings(this.server, local);
  }

  /** The shell reported `fresh`: returns what the page should show now. */
  receive(fresh: Settings, local: Settings): Settings {
    const unsaved = diffSettings(this.server, local);
    this.server = fresh;
    return applyPatch(fresh, unsaved);
  }
}
