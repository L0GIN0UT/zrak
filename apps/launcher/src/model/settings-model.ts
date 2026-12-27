import { OPEN_GATE, sensitivityToGain, type InputGate } from '../input';
import type { Settings } from '../ipc';
import { DEFAULT_CURSORS, parseCursorChoice, parseThemeCursors } from './cursors';
import { parseSchemes } from './scheme';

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
  themeReactions: Object.freeze({}),
  themeSchemes: Object.freeze({}),
  typingAllowed: true,
  audioAllowed: true,
  pauseFullscreen: true,
  askOnClose: true,
  closeAction: 'tray',
  firstRunDone: false,
  setupDone: false,
  systemAccent: 'off',
  systemSelection: false,
  cursors: DEFAULT_CURSORS,
  themeCursors: Object.freeze({}),
  frameRate: 60,
  batteryFps30: true,
  batteryStopBelow: 20,
  checkUpdates: true,
  zones: Object.freeze({}),
});

type Reactions = Settings['reactions'];

/**
 * The reaction choices that hold for a theme: its own where the user made one, else the choices
 * for all themes. Without a theme: the choices for all themes. Pure.
 */
export function reactionsFor(s: Settings, themeId?: string | null): Reactions {
  const own = themeId ? s.themeReactions[themeId] : undefined;
  return own ? { ...s.reactions, ...own } : s.reactions;
}

/**
 * What a theme may see: a reaction needs its toggle (the theme's own, or the one for all themes)
 * AND, for sound and typing, the master switch of the Settings screen. Pure.
 */
export function gateFromSettings(s: Settings, themeId?: string | null): InputGate {
  const r = reactionsFor(s, themeId);
  return {
    cursor: r.cursor,
    clicks: r.clicks,
    audio: s.audioAllowed && r.audio,
    typing: s.typingAllowed && r.typing,
    time: r.time,
    load: r.load,
    battery: r.battery,
    focus: r.focus,
    audioGain: sensitivityToGain(r.audioSensitivity),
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

/** Whether a theme asks for that reaction on its own, apart from the choice for all themes. */
function wantedByATheme(s: Settings, row: ReactionRow): boolean {
  return Object.values(s.themeReactions).some((own) => own[row] === true);
}

/**
 * State of a reaction switch. With a theme: that theme's switch (the drawer). Without: the switch
 * for all themes (the first-start dialog, Settings). Sound and typing count as on only when both
 * the toggle and the master are on; their switch for all themes is on whenever the app takes that
 * input at all, which one theme asking for it is enough for.
 */
export function rowState(s: Settings, row: ReactionRow, themeId?: string | null): RowState {
  const r = reactionsFor(s, themeId);
  if (row !== 'audio' && row !== 'typing') return { checked: r[row], disabled: false };
  const master = row === 'audio' ? s.audioAllowed : s.typingAllowed;
  const wanted = r[row] || (!themeId && wantedByATheme(s, row));
  return { checked: master && wanted, disabled: false };
}

/**
 * A theme's reaction switch as shown. `on`: the theme's reaction is wanted (its own choice, else
 * the one for all themes). `offInSettings`: wanted, but its input is switched off for all themes.
 */
export function themeSwitch(
  s: Settings,
  row: ReactionRow,
  themeId?: string | null,
): { on: boolean; offInSettings: boolean } {
  const on = reactionsFor(s, themeId)[row];
  return { on, offInSettings: on && !rowState(s, row, themeId).checked };
}

/** Switches one theme's reaction off, whether or not its input is on. */
export function withReactionOff(s: Settings, row: ReactionRow, themeId: string): Settings {
  const own = { ...s.themeReactions[themeId], [row]: false };
  return { ...s, themeReactions: { ...s.themeReactions, [themeId]: own } };
}

/** `themes` without `key` in any theme's own choices (and without themes left with none). */
function withoutOwn(
  themes: Settings['themeReactions'],
  key: keyof Reactions,
): Settings['themeReactions'] {
  const out: Record<string, Partial<Reactions>> = {};
  for (const [id, own] of Object.entries(themes)) {
    const rest: Partial<Reactions> = { ...own };
    delete rest[key];
    if (Object.keys(rest).length > 0) out[id] = rest;
  }
  return out;
}

/**
 * Flips a reaction switch.
 *
 * With a theme (the drawer): only that theme's choice changes. Switching sound or typing on also
 * switches the master of the Settings screen on, since without it the theme would get nothing.
 *
 * Without a theme (Settings, the first-start dialog): the switch is for all themes, so it also
 * takes that reaction out of every theme's own choices. Sound and typing are different: their
 * switch is the master. Off moves only the master, so a theme that had the reaction on still says
 * so and can point to Settings; on opens the master and, when no theme asks for the input yet,
 * switches the reaction on for all themes.
 */
export function toggleReaction(s: Settings, row: ReactionRow, themeId?: string | null): Settings {
  const next = !rowState(s, row, themeId).checked;
  if (themeId) {
    const own = { ...s.themeReactions[themeId], [row]: next };
    const out: Settings = { ...s, themeReactions: { ...s.themeReactions, [themeId]: own } };
    if (next && row === 'audio') return { ...out, audioAllowed: true };
    if (next && row === 'typing') return { ...out, typingAllowed: true };
    return out;
  }
  if (row === 'audio' || row === 'typing') {
    const master = row === 'audio' ? { audioAllowed: next } : { typingAllowed: next };
    if (!next || s.reactions[row] || wantedByATheme(s, row)) return { ...s, ...master };
    return { ...s, ...master, reactions: { ...s.reactions, [row]: true } };
  }
  const reactions = { ...s.reactions, [row]: next };
  return { ...s, reactions, themeReactions: withoutOwn(s.themeReactions, row) };
}

/** The sound sensitivity: a theme's own with a theme, else the one for all themes. */
export function withSensitivity(s: Settings, value: number, themeId?: string | null): Settings {
  const v = Number.isFinite(value) ? Math.round(Math.min(100, Math.max(0, value))) : 50;
  if (themeId) {
    const own = { ...s.themeReactions[themeId], audioSensitivity: v };
    return { ...s, themeReactions: { ...s.themeReactions, [themeId]: own } };
  }
  return {
    ...s,
    reactions: { ...s.reactions, audioSensitivity: v },
    themeReactions: withoutOwn(s.themeReactions, 'audioSensitivity'),
  };
}

/** Whether a reaction used by a theme is currently reaching it (for the strip's off-state). */
export function reactionActive(
  s: Settings,
  reaction: 'pointer' | 'click' | 'audio' | 'typing' | 'time' | 'load',
  themeId?: string | null,
): boolean {
  const g = gateFromSettings(s, themeId);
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
    themeReactions: raw.themeReactions ?? {},
    themeSchemes: parseSchemes(raw.themeSchemes),
    cursors: parseCursorChoice(raw.cursors),
    themeCursors: parseThemeCursors(raw.themeCursors),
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
