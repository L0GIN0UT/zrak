import type { Settings, SettingsPatch } from '../ipc';
import type { ZoneConfig } from './zones';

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
  'setupDone',
  'systemAccent',
  'systemSelection',
  'frameRate',
  'batteryFps30',
  'batteryStopBelow',
  'checkUpdates',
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
  if (next.language !== null && base.language !== next.language) patch['language'] = next.language;
  const zones = diffZones(base.zones, next.zones);
  if (zones) patch['zones'] = zones;
  const themes = diffByKey(base.themeReactions, next.themeReactions);
  if (themes) patch['themeReactions'] = themes;
  const schemes = diffByKey(base.themeSchemes, next.themeSchemes);
  if (schemes) patch['themeSchemes'] = schemes;
  return Object.keys(patch).length === 0 ? null : patch;
}

/** The monitors whose layout differs (null = removed); null when none does. */
function diffZones(
  base: Settings['zones'] | undefined,
  next: Settings['zones'] | undefined,
): Record<string, ZoneConfig | null> | null {
  const a = base ?? {};
  const b = next ?? {};
  const out: Record<string, ZoneConfig | null> = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const was = a[key];
    const now = b[key];
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    out[key] = now ?? null;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/** JSON with the keys of every object sorted: equal values give equal text. */
const canonical = (value: unknown): string | undefined =>
  JSON.stringify(value, (_, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v,
  );

/** The keys whose value differs (null = removed); null when none does. */
function diffByKey<T>(
  base: Readonly<Record<string, T>> | undefined,
  next: Readonly<Record<string, T>> | undefined,
): Record<string, T | null> | null {
  const a = base ?? {};
  const b = next ?? {};
  const out: Record<string, T | null> = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (canonical(a[key]) === canonical(b[key])) continue;
    out[key] = b[key] ?? null;
  }
  return Object.keys(out).length === 0 ? null : out;
}

function mergeByKey<T>(
  current: Readonly<Record<string, T>> | undefined,
  patch: Record<string, T | null>,
): Record<string, T> {
  const out: Record<string, T> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out;
}

function mergeZones(
  zones: Settings['zones'] | undefined,
  patch: Record<string, ZoneConfig | null>,
): Settings['zones'] {
  const out: Record<string, ZoneConfig> = { ...zones };
  for (const [key, cfg] of Object.entries(patch)) {
    if (cfg === null) delete out[key];
    else out[key] = cfg;
  }
  return out;
}

/** `s` with the fields of `patch` replaced. Pure. */
export function applyPatch(s: Settings, patch: SettingsPatch | null): Settings {
  if (!patch) return s;
  const reactions: Reactions = { ...s.reactions, ...patch.reactions };
  return {
    ...s,
    ...(patch.lastTheme !== undefined ? { lastTheme: patch.lastTheme } : {}),
    ...(patch.language !== undefined ? { language: patch.language } : {}),
    reactions,
    typingAllowed: patch.typingAllowed ?? s.typingAllowed,
    audioAllowed: patch.audioAllowed ?? s.audioAllowed,
    pauseFullscreen: patch.pauseFullscreen ?? s.pauseFullscreen,
    askOnClose: patch.askOnClose ?? s.askOnClose,
    closeAction: patch.closeAction ?? s.closeAction,
    firstRunDone: patch.firstRunDone ?? s.firstRunDone,
    setupDone: patch.setupDone ?? s.setupDone,
    systemAccent: patch.systemAccent ?? s.systemAccent,
    systemSelection: patch.systemSelection ?? s.systemSelection,
    frameRate: patch.frameRate ?? s.frameRate,
    batteryFps30: patch.batteryFps30 ?? s.batteryFps30,
    batteryStopBelow: patch.batteryStopBelow ?? s.batteryStopBelow,
    checkUpdates: patch.checkUpdates ?? s.checkUpdates,
    zones: patch.zones ? mergeZones(s.zones, patch.zones) : (s.zones ?? {}),
    themeReactions: patch.themeReactions
      ? mergeByKey(s.themeReactions, patch.themeReactions)
      : (s.themeReactions ?? {}),
    themeSchemes: patch.themeSchemes
      ? mergeByKey(s.themeSchemes, patch.themeSchemes)
      : (s.themeSchemes ?? {}),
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
