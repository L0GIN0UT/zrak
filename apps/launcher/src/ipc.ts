import type { LockShellState } from './model/lockscreen';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { AUDIO_BANDS, type ThemeReaction } from '@asci/themes';
import type { SourceInfo } from './convert/backend';
import {
  normalizeOwnStyle,
  parseCodeMeta,
  parseOwnList,
  type OwnStyle,
  type OwnView,
} from './model/own';
import { defaultLinks, normalizeLinks, type ReactionLink } from './model/reactions';
import { routeOwnSound } from './own-sound';
import { parseSummary, type SetupKind, type SetupSummary, type ShareInfo } from './model/setup';
import type { ZoneConfig } from './model/zones';
import type { SchemeChoice, SchemeChoices } from './model/scheme';
import {
  PREVIEW_TINT,
  parseCursorImport,
  parseCursorPicture,
  parseCursorSets,
  type CursorChoice,
  type CursorImport,
  type CursorPicture,
  type CursorRole,
  type CursorSet,
} from './model/cursors';

type Invoker = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let override: Invoker | null = null;

/** Development only: the browser preview has no Tauri bridge and installs a mock here. */
export function installIpcOverride(fn: Invoker): void {
  override = fn;
}

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (override ? override(cmd, args) : tauriInvoke(cmd, args)) as Promise<T>;
}

/** The app's own commands for modules outside this file (the converter backend). */
export const invokeApp = invoke;

/** How the Rust side was started; decides nothing in the page except what it reports. */
export interface LaunchInfo {
  /** The launcher window, or a theme window (separate window or wallpaper). */
  role: 'launcher' | 'theme' | 'player';
  /** Theme windows: which theme to run. */
  themeId: string | null;
  /** This theme window is a wallpaper. */
  wallpaper: boolean;
  /** 1-based monitor of a wallpaper (it keys the zones); null for other windows. */
  monitor?: number | null;
  selftest: boolean;
  /** Draw a solid marker instead of the test scene (placement checks by eye). */
  debugMarker: boolean;
  /** Theme id from `--theme`, shape-checked by Rust; null when absent. */
  theme: string | null;
  /** Something the user should be told, e.g. why wallpaper mode did not start. */
  notice: string | null;
  /** The launcher window is hidden (started for the wallpapers): heavy work waits until it is shown. */
  hidden?: boolean;
  /** A player (a shared program): the name of the setup it shows. */
  playerName?: string | null;
}

/** Aggregate frame statistics the page pushes to Rust (no input data, only render numbers). */
export interface StatsReport {
  /** Frames drawn since page start. */
  frames: number;
  /** Average FPS over the rolling window. */
  fps: number;
  /** 1 % low FPS (1000 / 99th percentile frame time) over the rolling window. */
  low1: number;
  avgMs: number;
  worstMs: number;
  /** Length of the rolling window the numbers above cover. */
  windowMs: number;
  visibility: DocumentVisibilityState;
  /** The frame loop is stopped because nobody can see the window. */
  paused: boolean;
  canvasWidth: number;
  canvasHeight: number;
  cols: number;
  rows: number;
  devicePixelRatio: number;
  gpu: string;
  /** The page's own size in CSS pixels (what the webview really gives it). */
  innerWidth?: number;
  innerHeight?: number;
  /** Wall-clock time (ms since the Unix epoch) of the first drawn frame. */
  firstFrameEpochMs: number | null;
}

export const launchInfo = (): Promise<LaunchInfo> => invoke<LaunchInfo>('launch_info');

export const reportStats = (report: StatsReport): Promise<void> =>
  invoke<undefined>('report_stats', { report });

/** Result of the one-off check that every command is reachable over IPC (selftest only). */
export interface ProbeReport {
  pointer: boolean;
  audio: boolean;
  wallpaper: boolean;
  ffmpegUnknownJobRejected: boolean;
  /** How many themes the library page lists (the self-test wants at least one). */
  libraryThemes: number;
  errors: string[];
}

export const reportProbe = (probe: ProbeReport): Promise<void> =>
  invoke<undefined>('report_probe', { probe });

/** Runs each command once through the real IPC bridge. Aggregate booleans only. */
export async function probeCommands(libraryThemes = 0): Promise<ProbeReport> {
  const errors: string[] = [];
  const attempt = async (name: string, call: () => Promise<unknown>): Promise<boolean> => {
    try {
      await call();
      return true;
    } catch (err) {
      errors.push(`${name}: ${String(err)}`);
      return false;
    }
  };
  const pointer = await attempt('pointer_sample', async () => {
    if (!hasInputFields(await invoke('pointer_sample'))) throw new Error('unexpected sample shape');
  });
  const audio = await attempt('audio_peak', () => invoke('audio_peak'));
  const wallpaper = await attempt('wallpaper_state', () => invoke('wallpaper_state'));
  let ffmpegUnknownJobRejected = false;
  try {
    await invoke('ffmpeg_status', { id: 0 });
  } catch {
    ffmpegUnknownJobRejected = true; // an unknown job id must be an error, not a crash
  }
  return { pointer, audio, wallpaper, ffmpegUnknownJobRejected, libraryThemes, errors };
}

/**
 * One combined reading: the global pointer (physical pixels on the virtual screen), the system
 * output level and the running count of key presses.
 */
export interface InputSample {
  x: number;
  y: number;
  /** Physical buttons. */
  left: boolean;
  right: boolean;
  middle: boolean;
  /** The user's primary / secondary buttons (swapped when "switch primary and secondary" is on). */
  primary: boolean;
  secondary: boolean;
  inVirtualScreen: boolean;
  /** The window's client area in the same coordinates; null when it cannot be read. */
  client: { x: number; y: number; width: number; height: number } | null;
  /** The cursor is over this window and nothing covers it there; absent = not known (counts as over). */
  over?: boolean;
  /** Peak level of the default output device, 0..1 (0 without a device). */
  audioPeak: number;
  /**
   * Spectrum of the output mix: `AUDIO_BANDS` levels 0..255 (low to high pitch). Absent when
   * unavailable (no device, `--no-audio`, capture not started yet).
   */
  audioBands?: number[];
  /** Key presses counted since start (a number only, never which keys); 0 with `--no-keys`. */
  keyPresses: number;
  /** Smoothed overall PC load 0..1; null / absent when the reaction is off or it is unavailable. */
  load?: number | null;
  /** Battery charge 0..1; null / absent on a PC without a battery or while the reaction is off. */
  battery?: number | null;
  /** 0 = the desktop is in front, 1 = some application; null / absent while the reaction is off. */
  focus?: number | null;
}

/** One sample, shape-checked at runtime: a malformed answer is an error, like a failed request. */
export async function pointerSample(): Promise<InputSample> {
  const sample = await invoke<unknown>('pointer_sample');
  if (!hasInputFields(sample)) throw new Error('pointer_sample: unexpected sample shape');
  return sample as InputSample;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isClientRect(v: unknown): boolean {
  if (v === null) return true;
  if (typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return (
    isFiniteNumber(c.x) &&
    isFiniteNumber(c.y) &&
    isFiniteNumber(c.width) &&
    isFiniteNumber(c.height)
  );
}

const isUnitOrAbsent = (v: unknown): boolean =>
  v == null || (isFiniteNumber(v) && v >= 0 && v <= 1);

/** True for an absent spectrum or exactly `AUDIO_BANDS` integers in 0..=255. */
export function isBandArray(v: unknown): boolean {
  if (v === undefined) return true;
  return (
    Array.isArray(v) &&
    v.length === AUDIO_BANDS &&
    v.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 255)
  );
}

/** True when `v` has the shape the Rust side promises for an [`InputSample`]. */
export function hasInputFields(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    isFiniteNumber(s.x) &&
    isFiniteNumber(s.y) &&
    typeof s.inVirtualScreen === 'boolean' &&
    isClientRect(s.client) &&
    isFiniteNumber(s.audioPeak) &&
    s.audioPeak >= 0 &&
    s.audioPeak <= 1 &&
    isBandArray(s.audioBands) &&
    isUnitOrAbsent(s.load) &&
    isUnitOrAbsent(s.battery) &&
    isUnitOrAbsent(s.focus) &&
    Number.isInteger(s.keyPresses) &&
    (s.keyPresses as number) >= 0 &&
    typeof s.primary === 'boolean' &&
    typeof s.secondary === 'boolean'
  );
}

// --- settings, run state, windows --------------------------------------------------------------

/** Mirrors `Settings` in `settings.rs` (preferences only, never anything about user input). */
export interface Settings {
  version: 1;
  lastTheme: string | null;
  /** Interface language; null until the first start has stored the system's. */
  language: 'ru' | 'en' | null;
  reactions: {
    cursor: boolean;
    clicks: boolean;
    audio: boolean;
    typing: boolean;
    /** Time of day (a clock read on the page). */
    time: boolean;
    /** Overall CPU / GPU load percentage. */
    load: boolean;
    /** Battery charge in percent (a PC without a battery has none). */
    battery: boolean;
    /** Whether the desktop or an application is in front: one 0/1 number, never a name. */
    focus: boolean;
    /** 0..100, 50 = unchanged. */
    audioSensitivity: number;
  };
  /**
   * A theme's own reaction choices (key = theme id): only the switches the user set for that
   * theme; everything else follows `reactions`, the choices for all themes.
   */
  themeReactions: Readonly<Record<string, ThemeReactions>>;
  /** Colour schemes of built-in themes (key = theme id); absent = as designed. */
  themeSchemes: SchemeChoices;
  /** Settings screen master switches. */
  typingAllowed: boolean;
  audioAllowed: boolean;
  pauseFullscreen: boolean;
  askOnClose: boolean;
  closeAction: 'tray' | 'quit';
  /** The first-run card (what sound and typing analysis do) was dismissed. */
  firstRunDone: boolean;
  /** The first-start setup (language, reactions, start with Windows, colours) was finished. */
  setupDone: boolean;
  /**
   * The Windows accent colour follows the running wallpaper: never, the accent only, or the accent
   * also shown on the taskbar, Start and title bars.
   */
  systemAccent: SystemAccent;
  /** The Windows selection colour (the frame dragged on the desktop, selected items) follows it too. */
  systemSelection: boolean;
  /** The cursor set applied while a wallpaper runs (written by the cursor commands only). */
  cursors: CursorChoice;
  /** A theme's own cursor set (theme id to set id). */
  themeCursors: Readonly<Record<string, string>>;
  /** Frame rate cap of previews, theme windows and wallpapers: 0 = the display's. */
  frameRate: 0 | 30 | 60;
  /** On battery, draw at most 30 frames per second. */
  batteryFps30: boolean;
  /** On battery below this charge (percent) wallpapers pause; 0 = never. */
  batteryStopBelow: number;
  /** Look for a new version when the app starts (does nothing until releases have an update source). */
  checkUpdates: boolean;
  /** Wallpaper zones per monitor (key = 1-based monitor number); a monitor without one has none. */
  zones: Readonly<Record<string, ZoneConfig>>;
}

export type SystemAccent = 'off' | 'accent' | 'all';
/** Some of the reaction switches: a theme's own choices. */
export type ThemeReactions = Partial<Settings['reactions']>;

/** The fields of `Settings` that changed (what `settings_save` takes; see `SettingsPatch` in Rust). */
export interface SettingsPatch {
  lastTheme?: string;
  language?: 'ru' | 'en';
  reactions?: Partial<Settings['reactions']>;
  /** Changed themes only (the whole set of a theme's own choices); null removes them. */
  themeReactions?: Record<string, ThemeReactions | null>;
  /** Changed themes only; null returns a theme to its own colours. */
  themeSchemes?: Record<string, SchemeChoice | null>;
  typingAllowed?: boolean;
  audioAllowed?: boolean;
  pauseFullscreen?: boolean;
  askOnClose?: boolean;
  closeAction?: 'tray' | 'quit';
  firstRunDone?: boolean;
  setupDone?: boolean;
  systemAccent?: SystemAccent;
  systemSelection?: boolean;
  frameRate?: 0 | 30 | 60;
  batteryFps30?: boolean;
  batteryStopBelow?: number;
  checkUpdates?: boolean;
  /** Changed monitors only; null removes a monitor's layout. */
  zones?: Record<string, ZoneConfig | null>;
}

export interface MonitorInfo {
  /** 1-based. */
  index: number;
  primary: boolean;
  rect: [number, number, number, number];
}

export interface RunView {
  themeId: string;
  kind: 'window' | 'wallpaper';
  /** 1-based monitor of a wallpaper. */
  monitor: number | null;
}

export interface Snapshot {
  runs: RunView[];
}

export interface Bootstrap {
  settings: Settings;
  monitors: MonitorInfo[];
  snapshot: Snapshot;
  maximized: boolean;
}

/** What Rust pushes to a page (through `window.__asciEmit`). */
export type ShellEvent =
  | { type: 'runtime'; snapshot: Snapshot }
  | { type: 'settings'; settings: Settings }
  | { type: 'window'; maximized: boolean }
  | { type: 'close-requested'; themes: string[]; id: number; export?: boolean; quit?: boolean }
  | { type: 'monitors'; monitors: MonitorInfo[] }
  | { type: 'wallpaper-failed'; themeId: string; monitor: number | null }
  | { type: 'monitor-lost'; themeId: string; monitor: number | null }
  | { type: 'notice'; text: string }
  /** The set of wallpapers changed: a wallpaper page tells the colour of its picture again. */
  | { type: 'accent-ask' }
  /** A check for updates finished: the newer version that waits, or null when there is none. */
  | { type: 'update-available'; version: string | null }
  /** The tray asked for one of the launcher's sections. */
  | { type: 'open-tab'; tab: 'library' | 'converter' | 'settings' }
  | { type: 'setup-staged'; summary: unknown }
  | { type: 'setup-failed'; message: string }
  | { type: 'sound-owner'; entry: string; owner: string | null }
  | { type: 'own-sound'; entry: string; sound: boolean; volume: number }
  /** An own theme's saved look changed: windows that show it take it over. */
  | { type: 'own-look'; entry: string; style: unknown };

export const bootstrap = (): Promise<Bootstrap> => invoke<Bootstrap>('bootstrap');
export const settingsGet = (): Promise<Settings> => invoke<Settings>('settings_get');
export const settingsSave = (patch: SettingsPatch): Promise<void> =>
  invoke<undefined>('settings_save', { patch });
/** Whether the app starts with Windows, as the system really treats it (read from the registry). */
export const autostartGet = (): Promise<boolean> => invoke<boolean>('autostart_get');
/** Turns start with Windows on or off; answers the state read back. */
export const autostartSet = (enabled: boolean): Promise<boolean> =>
  invoke<boolean>('autostart_set', { enabled });
/** Whether Windows starts the app through its task scheduler (earlier than the usual queue). */
export const autostartFastGet = (): Promise<boolean> => invoke<boolean>('autostart_fast_get');
/**
 * Switches the early start on or off; answers the state read back. Switching it on makes Windows
 * ask for an administrator's consent once; a refusal rejects (`cancelled` when the user said no).
 */
export const autostartFastSet = (enabled: boolean): Promise<boolean> =>
  invoke<boolean>('autostart_fast_set', { enabled });
/** A wallpaper page reports one colour of its picture (the shell ignores it while the setting is off). */
export const accentReport = (r: number, g: number, b: number): Promise<void> =>
  invoke<undefined>('accent_report', { r, g, b });
/** Whether the lock screen shows a frame of ours, and whether the previous picture is kept. */
export const lockscreenState = (): Promise<LockShellState> =>
  invoke<LockShellState>('lockscreen_state');
/** Puts a still frame of a theme (JPEG bytes) on the Windows lock screen. */
export const lockscreenSet = (themeId: string, data: number[]): Promise<LockShellState> =>
  invoke<LockShellState>('lockscreen_set', { themeId, data });
/** Puts back the picture the lock screen had before the first frame. */
export const lockscreenRestore = (): Promise<LockShellState> =>
  invoke<LockShellState>('lockscreen_restore');
export const closeAck = (id: number): Promise<void> => invoke<undefined>('close_ack', { id });
/** Tells the shell each theme's display name (for the tray and dialogs). */
export const themeTitlesSet = (titles: Record<string, string>): Promise<void> =>
  invoke<undefined>('theme_titles_set', { titles });
export const themeStartWindow = (themeId: string, title: string): Promise<Snapshot> =>
  invoke<Snapshot>('theme_start_window', { themeId, title });
/** `monitor` null = every monitor. */
export const themeStartWallpaper = (
  themeId: string,
  monitor: number | null,
  title: string,
): Promise<Snapshot> => invoke<Snapshot>('theme_start_wallpaper', { themeId, monitor, title });
export const themeStop = (themeId: string): Promise<Snapshot> =>
  invoke<Snapshot>('theme_stop', { themeId });
export const wallpapersStopAll = (): Promise<Snapshot> => invoke<Snapshot>('wallpapers_stop_all');
export const closeDecision = (
  action: 'tray' | 'quit' | 'cancel',
  remember: boolean,
): Promise<void> => invoke<undefined>('close_decision', { action, remember });
export const windowMinimize = (): Promise<void> => invoke<undefined>('window_minimize');
export const windowToggleMaximize = (): Promise<void> =>
  invoke<undefined>('window_toggle_maximize');
export const windowDrag = (): Promise<void> => invoke<undefined>('window_drag');
export const windowClose = (): Promise<void> => invoke<undefined>('window_close');

declare global {
  interface Window {
    /** Called by the Rust side only: an event for this page. */
    __asciEmit?: (event: unknown) => void;
  }
}

/** Receives Rust's events; the shape is checked, anything else is dropped. */
export function onShellEvent(handler: (event: ShellEvent) => void): void {
  window.__asciEmit = (raw: unknown): void => {
    if (typeof raw !== 'object' || raw === null) return;
    const type = (raw as { type?: unknown }).type;
    if (typeof type !== 'string') return;
    routeOwnSound(raw); // the views of own videos listen to the sound events themselves
    handler(raw as ShellEvent);
  };
}

declare global {
  interface Window {
    /** Called by the Rust side only: stop or resume the frame loop. */
    __asciPause?: (paused: boolean) => void;
  }
}

/**
 * The shell knows when the window is minimised, hidden or covered (WebView2 keeps the page
 * "visible"); it calls this to stop and resume the drawing.
 */
export function installPause(handler: (paused: boolean) => void): void {
  window.__asciPause = handler;
}

/** What the battery saver does, as the shell reports it to every page. */
export interface PowerSaver {
  /** On battery with the 30 frames limit switched on. */
  capped: boolean;
  /** On battery below the user's limit: wallpapers are paused. */
  stopped: boolean;
  /** Charge in percent while on battery, else null. */
  charge: number | null;
}

declare global {
  interface Window {
    /** Called by the Rust side only: the battery saver changed (and once per new window). */
    __asciPower?: (saver: PowerSaver) => void;
  }
}

/** The shell tells each page when the battery saver changes; the shape is checked. */
export function installPower(handler: (saver: PowerSaver) => void): void {
  window.__asciPower = (raw: PowerSaver): void => {
    const c = (raw as Partial<PowerSaver> | null)?.charge;
    handler({
      capped: raw?.capped === true,
      stopped: raw?.stopped === true,
      charge: typeof c === 'number' && Number.isFinite(c) ? Math.min(100, Math.max(0, c)) : null,
    });
  };
}

// --- own photos and videos as library themes (paths stay in the shell) -------------------------

/** Texts of the native file dialog (the page's own words). */
export interface OwnDialogLabels {
  media: string;
  allFiles: string;
}

export const ownList = async (): Promise<OwnView[]> => parseOwnList(await invoke('own_list'));

/** Native picker; null when cancelled. An unreadable file rejects with a `code: text` string. */
export type OwnAdded = { kind: 'added'; view: OwnView } | { kind: 'staged'; summary: SetupSummary };

/** A `.zrak` file picked here is only checked and described (`staged`); it is added on confirm. */
export async function ownAdd(labels: OwnDialogLabels): Promise<OwnAdded | null> {
  const raw = await invoke<unknown>('own_add', { labels });
  if (!isObj(raw)) return null;
  if (raw['kind'] === 'staged') {
    const summary = parseSummary(raw['summary']);
    return summary ? { kind: 'staged', summary } : null;
  }
  const view = parseOwnList([raw['view']])[0];
  return view ? { kind: 'added', view } : null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Sizes for the share dialog; rejects `source-gone: ...` / `unsupported: ...` for a file that cannot go. */
export async function setupShareInfo(id: string): Promise<ShareInfo> {
  const raw = await invoke<Record<string, unknown>>('setup_share_info', { id });
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const kind = raw['kind'];
  return {
    kind: (kind === 'image' || kind === 'video' || kind === 'code'
      ? kind
      : 'builtin') satisfies SetupKind,
    mediaBytes: num(raw['mediaBytes']),
    limitBytes: num(raw['limitBytes']),
    htmlLimitBytes: num(raw['htmlLimitBytes']),
    exeBytes: num(raw['exeBytes']),
  };
}

/** Save dialog and write, both in Rust; null when the user cancels. */
export async function setupExport(
  id: string,
  format: 'zrak' | 'html' | 'exe',
  name: string,
  template: string | null,
  output: string,
): Promise<{ name: string; bytes: number } | null> {
  const raw = await invoke<{ name?: unknown; bytes?: unknown } | null>('setup_export', {
    id,
    format,
    name,
    template,
    labels: { output },
  });
  if (!raw) return null;
  return {
    name: typeof raw.name === 'string' ? raw.name : '',
    bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
  };
}

export type ImportDone = { kind: 'builtin'; themeId: string } | { kind: 'media'; view: OwnView };

export async function setupImportConfirm(token: string): Promise<ImportDone> {
  const raw = await invoke<unknown>('setup_import_confirm', { token });
  if (isObj(raw) && raw['kind'] === 'builtin' && typeof raw['themeId'] === 'string') {
    return { kind: 'builtin', themeId: raw['themeId'] };
  }
  const view = isObj(raw) ? parseOwnList([raw['view']])[0] : undefined;
  if (!view) throw new Error('internal: unexpected answer');
  return { kind: 'media', view };
}

export const setupImportCancel = (token: string): Promise<void> =>
  invoke<undefined>('setup_import_cancel', { token });

/** Picks another file for an entry whose file is gone. */
export const ownRelink = async (id: string, labels: OwnDialogLabels): Promise<OwnView | null> =>
  parseOwnList([await invoke('own_relink', { id, labels })])[0] ?? null;

/** Gives a card another name; answers the list. */
export const ownRename = async (id: string, name: string): Promise<OwnView[]> =>
  parseOwnList(await invoke('own_rename', { id, name }));
/** Returns the list without the entry; `ownUndoRemove` brings the last removed one back. */
export const ownRemove = async (id: string): Promise<OwnView[]> =>
  parseOwnList(await invoke('own_remove', { id }));
export const ownUndoRemove = async (): Promise<OwnView[]> =>
  parseOwnList(await invoke('own_undo_remove'));
export const ownStyleSet = (id: string, style: OwnStyle): Promise<void> =>
  invoke<undefined>('own_style_set', { id, style });

/**
 * A view asks to play the sound of an entry; answers its holder id. Which holder is audible comes
 * as a `sound-owner` event. Only one view of an entry plays at a time.
 */
export const soundClaim = (view: number, entry: string): Promise<string> =>
  invoke<string>('sound_claim', { view, entry });
export const soundRelease = (view: number): Promise<void> =>
  invoke<undefined>('sound_release', { view });

export const ownLinksSet = (id: string, links: readonly ReactionLink[]): Promise<void> =>
  invoke<undefined>('own_links_set', { id, links });

/** The entry's source (token, preview URL), look and links; rejects `source-gone: ...` when the file is gone. */
export interface OwnOpened {
  /** The picture or video; null for a code theme. */
  info: SourceInfo | null;
  /** The source of a code theme and what its manifest declares; null for a picture or video. */
  code: { source: string; reacts: ThemeReaction[] } | null;
  style: OwnStyle;
  links: ReactionLink[];
}

export async function ownOpen(id: string): Promise<OwnOpened> {
  const raw = await invoke<{
    info?: SourceInfo;
    codeSource?: unknown;
    code?: unknown;
    style: unknown;
    links?: unknown;
  }>('own_open', { id });
  const meta = parseCodeMeta(raw.code);
  return {
    info: raw.info ?? null,
    code:
      typeof raw.codeSource === 'string' && meta
        ? { source: raw.codeSource, reacts: meta.reacts }
        : null,
    style: normalizeOwnStyle(raw.style),
    links: normalizeLinks(raw.links) ?? defaultLinks(),
  };
}

/** The player's «На обои» / «Вернуть обои»; the shell adds the tray (the way out) when needed. */
export const playerWallpaper = (on: boolean): Promise<void> =>
  invoke<undefined>('player_wallpaper', { on });

export const playerFullscreen = (on: boolean): Promise<void> =>
  invoke<undefined>('player_fullscreen', { on });

// --- ffmpeg, updates, About -----------------------------------------------------------------------

/** Whether the converter can use ffmpeg + ffprobe (found on PATH or at a path the user chose). */
export interface FfmpegInfo {
  available: boolean;
  source: 'path' | 'custom' | 'none';
  version: string | null;
  /** The user has chosen an ffmpeg.exe before. */
  customSet: boolean;
}

export const ffmpegDetect = (): Promise<FfmpegInfo> => invoke<FfmpegInfo>('ffmpeg_detect');

/**
 * Native file dialog for ffmpeg.exe, owned by the shell; null when cancelled. Rejects with
 * `not-ffmpeg: ...`, `no-ffprobe: ...` or `unreadable: ...` for a file that does not work.
 */
export const ffmpegPickPath = (labels: {
  title: string;
  programs: string;
}): Promise<FfmpegInfo | null> => invoke<FfmpegInfo | null>('ffmpeg_pick_path', { labels });

/** What the consent line before "Download ffmpeg" says (one pinned build, see ffmpeg_download.rs). */
export interface FfmpegDownloadInfo {
  host: string;
  version: string;
  bytes: number;
  unpackedBytes: number;
}

export interface FfmpegDownloadStatus {
  phase: 'idle' | 'downloading' | 'verifying' | 'unpacking' | 'checking' | 'done' | 'failed';
  downloaded: number;
  /** 0 when the host did not announce a size. */
  total: number;
  /** With `failed`: cancelled, network, too-big, hash, archive, disk, not-ffmpeg. */
  error: string | null;
}

export interface UpdaterInfo {
  /** `inert`: this release has no update source yet. `exporting`: nothing is checked during an export. */
  state: 'inert' | 'idle' | 'latest' | 'available' | 'failed' | 'exporting';
  current: string;
  available: string | null;
  /** Release notes of `available`, plain text. */
  notes?: string | null;
  /** The installer is being downloaded or run. */
  installing?: boolean;
  downloaded?: number;
  total?: number;
}

export const updaterStatus = (): Promise<UpdaterInfo> => invoke<UpdaterInfo>('updater_status');
export const updaterCheck = (): Promise<UpdaterInfo> => invoke<UpdaterInfo>('updater_check');
export const updaterInstall = (): Promise<void> => invoke<undefined>('updater_install');

export interface AboutInfo {
  version: string;
  license: string;
  /** Shown as text: the page cannot open links. */
  repository: string;
  /** `THIRD-PARTY.md`; empty when the file is missing. */
  notices: string;
}

export const aboutInfo = (): Promise<AboutInfo> => invoke<AboutInfo>('about_info');

/** Plain text about this PC's displays and wallpaper windows (geometry and numbers only). */
export const stateReport = (): Promise<string> => invoke<string>('state_report');

/** What the scene of a player is doing (`running`, `failed: ...`); only checks read it. */
export const playerStatus = (scene: string): Promise<void> =>
  invoke<undefined>('player_status', { scene });

// --- cursor sets ----------------------------------------------------------------------------------

export const cursorSets = async (): Promise<CursorSet[]> =>
  parseCursorSets(await invoke('cursor_sets'));
/** The first frame of one cursor of a set, `size` pixels square. */
export const cursorPreview = async (
  set: string,
  role: CursorRole,
  size: number,
): Promise<CursorPicture> =>
  parseCursorPicture(await invoke('cursor_preview', { set, role, size, tint: PREVIEW_TINT }));
export const cursorSettingsSet = (enabled: boolean, set: string): Promise<void> =>
  invoke<undefined>('cursor_settings_set', { enabled, set });
/** `set` null removes the theme's own choice. */
export const themeCursorSet = (theme: string, set: string | null): Promise<void> =>
  invoke<undefined>('theme_cursor_set', { theme, set });
/** The shell opens the file dialog; rejects with `code: text`. */
export const cursorImport = async (): Promise<CursorImport> =>
  parseCursorImport(await invoke('cursor_import'));
export const cursorRemove = (id: string): Promise<void> =>
  invoke<undefined>('cursor_remove', { id });
