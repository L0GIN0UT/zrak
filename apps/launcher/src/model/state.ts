import type { MonitorInfo, PowerSaver, RunView, Settings } from '../ipc';
import { NO_SAVER } from './power';
import {
  filterItems,
  reconcileSelection,
  sortItems,
  type LibraryFilter,
  type SortKey,
  type ThemeItem,
} from './library';
import type { LibraryMode, LibraryPlace } from './library-view';
import {
  applyMonitorLost,
  applyStartWallpaper,
  applyStartWindow,
  applyStop,
  applyStopWallpapers,
  themeRunState,
  wallpaperRuns,
  windowRuns,
} from './run-state';
import { withOwn, type OwnView } from './own';
import { DEFAULT_SETTINGS } from './settings-model';
import { effectiveRuns } from './zones';

export type Tab = 'library' | 'converter' | 'settings';

/**
 * `close`: closing the launcher while wallpapers run. `export`: closing (or quitting from the tray,
 * `quit`) while an export runs.
 */
export type DialogState =
  | null
  | { kind: 'close'; themes: string[] }
  | { kind: 'export'; quit: boolean }
  | { kind: 'setup' };

export interface AppState {
  tab: Tab;
  themes: readonly ThemeItem[];
  selectedId: string | null;
  query: string;
  filter: LibraryFilter;
  sort: SortKey;
  /** The library's grid of cards, or the preview grown to the centre with the cards in a strip. */
  view: LibraryMode;
  /** The last change of view or clean mode came from the keyboard: applied without motion. */
  instant: boolean;
  /** The shell's list of runs (mirrored; replaced wholesale by `runs`). */
  runs: readonly RunView[];
  /** A wallpaper is being attached (shown as "attaching", the control is inactive). */
  attaching: { themeId: string; monitors: number[] } | null;
  /** Themes whose last wallpaper attempt failed (the banner shows for the selected one). */
  failures: Readonly<Record<string, true>>;
  monitors: readonly MonitorInfo[];
  /** Target of "On wallpaper": one monitor (1-based) or all. */
  monitorChoice: 'all' | number;
  settings: Settings;
  clean: boolean;
  /** Theme shown in the hover mini-preview. */
  peekId: string | null;
  dialog: DialogState;
  maximized: boolean;
  /** The zone selected in the zones panel (0-based), and whether the panel is open. */
  zoneSelected: number;
  zonesOpen: boolean;
  /** A monitor that went away while a wallpaper ran on it. */
  lostMonitor: number | null;
  notice: string | null;
  /** The notice reports something that went well (shown calm, not as a warning). */
  noticeDone: boolean;
  /** What the battery saver does now (told by the shell). */
  power: PowerSaver;
}

export const initialState: AppState = {
  tab: 'library',
  themes: [],
  selectedId: null,
  query: '',
  filter: 'all',
  sort: 'recent',
  view: 'grid',
  instant: false,
  runs: [],
  attaching: null,
  failures: {},
  monitors: [],
  monitorChoice: 1,
  settings: DEFAULT_SETTINGS,
  clean: false,
  peekId: null,
  dialog: null,
  maximized: false,
  zoneSelected: 0,
  zonesOpen: false,
  lostMonitor: null,
  notice: null,
  noticeDone: false,
  power: NO_SAVER,
};

export type Action =
  | {
      type: 'boot';
      themes: readonly ThemeItem[];
      selectedId: string | null;
      settings: Settings;
      monitors: readonly MonitorInfo[];
      runs: readonly RunView[];
      maximized: boolean;
    }
  | { type: 'own'; own: readonly OwnView[] }
  | { type: 'tab'; tab: Tab }
  | { type: 'select'; id: string }
  | { type: 'query'; value: string }
  | { type: 'filter'; value: LibraryFilter }
  | { type: 'sort'; value: SortKey }
  | { type: 'view'; view: LibraryMode; instant?: boolean }
  | { type: 'restore-place'; place: LibraryPlace }
  | { type: 'clean'; on: boolean; instant?: boolean }
  | { type: 'runs'; runs: readonly RunView[] }
  | { type: 'start-window'; themeId: string }
  | { type: 'attach-begin'; themeId: string; monitors: number[] }
  | { type: 'attach-done'; themeId: string; monitors: number[]; runs: readonly RunView[] }
  | { type: 'attach-failed'; themeId: string }
  | { type: 'stop'; themeId: string }
  | { type: 'stop-wallpapers' }
  | { type: 'monitor-choice'; value: 'all' | number }
  | { type: 'monitor-lost'; monitor: number }
  | { type: 'monitors'; monitors: readonly MonitorInfo[] }
  | { type: 'dismiss-failure'; themeId: string }
  | { type: 'settings'; settings: Settings }
  | { type: 'dialog'; dialog: DialogState }
  | { type: 'peek'; id: string | null }
  | { type: 'maximized'; value: boolean }
  | { type: 'notice'; text: string | null; done?: boolean }
  | { type: 'power'; saver: PowerSaver }
  | { type: 'zone-select'; zone: number }
  | { type: 'zones-open'; open: boolean };

// --- selectors ---------------------------------------------------------------------------------

/** The cards of the grid (and the strip): filtered, then sorted. */
export const visibleItems = (s: AppState): ThemeItem[] =>
  sortItems(
    filterItems(s.themes, s.query, s.filter),
    s.sort,
    new Set(effRuns(s).map((r) => r.themeId)),
  );

export const selectedItem = (s: AppState): ThemeItem | null =>
  s.themes.find((i) => i.id === s.selectedId) ?? null;

/** What runs where, with zones counted: a theme is on a wallpaper when any zone of it runs it. */
export const effRuns = (s: AppState): RunView[] => effectiveRuns(s.runs, s.settings.zones);

export const hasWallpaper = (s: AppState): boolean => wallpaperRuns(s.runs).length > 0;

/** Monitor numbers a "On wallpaper" press targets. */
export function targetMonitors(s: AppState): number[] {
  if (s.monitorChoice === 'all') return s.monitors.map((m) => m.index);
  return [s.monitorChoice];
}

export type Status =
  | { kind: 'attaching' }
  | { kind: 'failed' }
  | { kind: 'lost'; monitor: number }
  | { kind: 'wallpaper'; themeIds: string[]; monitor: number | null }
  | { kind: 'window'; themeIds: string[] }
  | { kind: 'idle' };

/** The one line of the status bar. `monitor` is set when a single wallpaper runs on a multi-monitor PC. */
export function statusOf(s: AppState): Status {
  if (s.attaching) return { kind: 'attaching' };
  if (s.selectedId !== null && s.failures[s.selectedId]) return { kind: 'failed' };
  if (s.lostMonitor !== null) return { kind: 'lost', monitor: s.lostMonitor };
  const walls = wallpaperRuns(effRuns(s));
  if (walls.length > 0) {
    const themeIds = [...new Set(walls.map((r) => r.themeId))];
    const only = walls.length === 1 && s.monitors.length >= 2 ? (walls[0]?.monitor ?? null) : null;
    return { kind: 'wallpaper', themeIds, monitor: only };
  }
  const wins = windowRuns(s.runs);
  if (wins.length > 0) return { kind: 'window', themeIds: wins.map((r) => r.themeId) };
  return { kind: 'idle' };
}

// --- reducer -----------------------------------------------------------------------------------

/** The monitor choice that shows where `themeId` runs (or keeps `current`). */
function choiceFor(
  runs: readonly RunView[],
  themeId: string | null,
  monitors: readonly MonitorInfo[],
  current: 'all' | number,
): 'all' | number {
  const valid = (c: 'all' | number): boolean =>
    c === 'all' ? monitors.length >= 2 : monitors.some((m) => m.index === c);
  if (themeId !== null) {
    const st = themeRunState(runs, themeId);
    if (st.kind === 'wallpaper') {
      if (st.monitors.length >= 2 && st.monitors.length === monitors.length) return 'all';
      const first = st.monitors[0];
      if (first !== undefined) return first;
    }
  }
  if (valid(current)) return current;
  return monitors.find((m) => m.primary)?.index ?? monitors[0]?.index ?? 1;
}

function withoutFailure(
  failures: Readonly<Record<string, true>>,
  themeId: string,
): Readonly<Record<string, true>> {
  if (!failures[themeId]) return failures;
  const rest: Record<string, true> = {};
  for (const [id, v] of Object.entries(failures)) if (id !== themeId) rest[id] = v;
  return rest;
}

/**
 * Who takes the selection of a removed entry: the next working card after it in the order that was
 * on screen, else the one before; a card whose file is gone only when there is no other.
 */
function successor(
  before: readonly ThemeItem[],
  after: readonly ThemeItem[],
  removed: string | null,
): string | null {
  const at = before.findIndex((i) => i.id === removed);
  const order = [...before.slice(at + 1), ...before.slice(0, Math.max(0, at)).reverse()];
  const working = new Set(after.filter((i) => i.own?.missing !== true).map((i) => i.id));
  const near = order.find((i) => working.has(i.id))?.id;
  return (
    near ??
    reconcileSelection(
      after.filter((i) => working.has(i.id)),
      null,
    ) ??
    after[0]?.id ??
    null
  );
}

export function reduce(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'boot': {
      const selectedId =
        a.selectedId !== null && a.themes.some((t) => t.id === a.selectedId)
          ? a.selectedId
          : (a.themes[0]?.id ?? null);
      return {
        ...s,
        themes: a.themes,
        selectedId,
        settings: a.settings,
        monitors: a.monitors,
        runs: a.runs,
        maximized: a.maximized,
        // A stored split layout opens its panel: what runs where is the point of the screen.
        zonesOpen: Object.values(a.settings.zones ?? {}).some((c) => c.preset !== 'one'),
        monitorChoice: choiceFor(
          effectiveRuns(a.runs, a.settings.zones),
          selectedId,
          a.monitors,
          s.monitorChoice,
        ),
      };
    }
    case 'own': {
      const next = { ...s, themes: withOwn(s.themes, a.own), peekId: null };
      // A removed entry hands the selection to the first card still shown.
      const shown = visibleItems(next);
      if (next.themes.some((t) => t.id === s.selectedId)) return next;
      const pool = shown.length > 0 ? shown : next.themes;
      return { ...next, selectedId: successor(visibleItems(s), pool, s.selectedId) };
    }
    case 'tab':
      return s.tab === a.tab ? s : { ...s, tab: a.tab, clean: false, peekId: null };
    case 'select': {
      if (a.id === s.selectedId || !s.themes.some((t) => t.id === a.id)) return s;
      return {
        ...s,
        selectedId: a.id,
        failures: {},
        peekId: null,
        monitorChoice: choiceFor(effRuns(s), a.id, s.monitors, s.monitorChoice),
      };
    }
    // Searching and filtering never change the selection: the panel keeps showing it.
    case 'query':
      return { ...s, query: a.value, peekId: null };
    case 'filter':
      return s.filter === a.value ? s : { ...s, filter: a.value, peekId: null };
    case 'sort':
      return s.sort === a.value ? s : { ...s, sort: a.value, peekId: null };
    case 'view':
      return s.view === a.view
        ? s
        : { ...s, view: a.view, instant: a.instant ?? false, clean: false, peekId: null };
    case 'restore-place':
      return {
        ...s,
        query: a.place.query,
        filter: a.place.filter,
        sort: a.place.sort,
        view: a.place.view,
        instant: true,
      };
    case 'clean':
      return s.clean === a.on
        ? s
        : { ...s, clean: a.on, instant: a.instant ?? false, peekId: null };
    case 'runs':
      return {
        ...s,
        runs: a.runs,
        monitorChoice: choiceFor(
          effectiveRuns(a.runs, s.settings.zones),
          s.selectedId,
          s.monitors,
          s.monitorChoice,
        ),
      };
    case 'start-window':
      return {
        ...s,
        runs: applyStartWindow(s.runs, a.themeId),
        failures: withoutFailure(s.failures, a.themeId),
      };
    case 'attach-begin':
      return {
        ...s,
        attaching: { themeId: a.themeId, monitors: a.monitors },
        failures: withoutFailure(s.failures, a.themeId),
        lostMonitor: null,
      };
    case 'attach-done':
      return {
        ...s,
        attaching: null,
        runs: a.runs.length > 0 ? a.runs : applyStartWallpaper(s.runs, a.themeId, a.monitors),
        failures: withoutFailure(s.failures, a.themeId),
      };
    case 'attach-failed':
      return { ...s, attaching: null, failures: { ...s.failures, [a.themeId]: true } };
    case 'stop':
      return {
        ...s,
        runs: applyStop(s.runs, a.themeId),
        failures: withoutFailure(s.failures, a.themeId),
      };
    case 'stop-wallpapers':
      return { ...s, runs: applyStopWallpapers(s.runs) };
    case 'monitor-choice':
      return s.monitorChoice === a.value ? s : { ...s, monitorChoice: a.value, zoneSelected: 0 };
    case 'zone-select':
      return s.zoneSelected === a.zone ? s : { ...s, zoneSelected: a.zone };
    case 'zones-open':
      return s.zonesOpen === a.open ? s : { ...s, zonesOpen: a.open };
    case 'monitor-lost':
      return { ...s, runs: applyMonitorLost(s.runs, a.monitor), lostMonitor: a.monitor };
    case 'monitors':
      return {
        ...s,
        monitors: a.monitors,
        monitorChoice: choiceFor(effRuns(s), s.selectedId, a.monitors, s.monitorChoice),
      };
    case 'dismiss-failure':
      return { ...s, failures: withoutFailure(s.failures, a.themeId) };
    case 'settings':
      return { ...s, settings: a.settings };
    case 'dialog':
      return { ...s, dialog: a.dialog };
    case 'peek':
      return s.peekId === a.id ? s : { ...s, peekId: a.id };
    case 'maximized':
      return s.maximized === a.value ? s : { ...s, maximized: a.value };
    case 'notice':
      return s.notice === a.text && s.noticeDone === (a.done ?? false)
        ? s
        : { ...s, notice: a.text, noticeDone: a.done ?? false };
    case 'power':
      return s.power.capped === a.saver.capped &&
        s.power.stopped === a.saver.stopped &&
        s.power.charge === a.saver.charge
        ? s
        : { ...s, power: a.saver };
  }
}
