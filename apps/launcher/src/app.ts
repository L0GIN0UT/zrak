import { THEMES } from '@asci/themes';
import { currentLanguage, plural, t, themeName, type CopyKey, type Lang } from './copy';
import {
  bootstrap,
  autostartGet,
  cursorImport,
  cursorPreview,
  cursorRemove,
  cursorSets,
  cursorSettingsSet,
  themeCursorSet,
  settingsGet,
  lockscreenRestore,
  lockscreenSet,
  lockscreenState,
  aboutInfo,
  stateReport,
  updaterCheck,
  updaterInstall,
  updaterStatus,
  autostartSet,
  autostartFastGet,
  autostartFastSet,
  closeAck,
  closeDecision,
  installPause,
  installPower,
  onShellEvent,
  probeCommands,
  reportProbe,
  reportStats,
  settingsSave,
  themeTitlesSet,
  themeStartWallpaper,
  themeStartWindow,
  themeStop,
  wallpapersStopAll,
  windowClose,
  windowDrag,
  windowMinimize,
  windowToggleMaximize,
  ownAdd,
  ownList,
  ownRelink,
  ownLinksSet,
  ownRemove,
  ownRename,
  ownStyleSet,
  ownUndoRemove,
  type LaunchInfo,
  type Settings,
  type ShellEvent,
  type Snapshot,
} from './ipc';
import { CursorLibrary } from './model/cursor-library';
import { globalSet, importErrorKey, type CursorChoice } from './model/cursors';
import { escTarget } from './model/esc';
import { themeOnMonitor, themeRunState } from './model/run-state';
import {
  assignZone,
  changePreset,
  emptyConfig,
  monitorKey,
  moveDivider,
  placeTheme,
  removeTheme,
  zoneCount,
  zoneThemes,
  type ZonePreset,
  type ZoneConfig,
} from './model/zones';
import { SettingsSync } from './model/settings-sync';
import { LockScreenModel } from './model/lockscreen';
import { renderLockFrame } from './lock-frame';
import { StartupModel } from './model/startup';
import { withScheme } from './model/scheme';
import type { ThemeItem } from './model/library';
import { withOwn, type OwnStyle, type OwnView } from './model/own';
import { routeOwnSound } from './own-sound';
import { parseSummary } from './model/setup';
import type { ReactionLink } from './model/reactions';
import { parseBackendError } from './convert/spec';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  toggleReaction,
  withReactionOff,
  withSensitivity,
  type ReactionRow,
} from './model/settings-model';
import {
  effRuns,
  hasWallpaper,
  initialState,
  reduce,
  targetMonitors,
  type Action,
  type AppState,
} from './model/state';
import { Store } from './model/store';
import { gpuName } from './theme-view';
import { createSetupFlow } from './setup-flow';
import { setupErrorText } from './setup-errors';
import { DEFAULT_THEME_ID, resolveThemeId } from './theme-select';
import {
  CloseDialog,
  ExportCloseDialog,
  StatusBar,
  TitleBar,
  applyBodyState,
  type ChromeActions,
} from './ui/chrome';
import { byId, isTyping } from './ui/dom';
import { installSprite } from './ui/icons';
import { fadeIn } from './ui/motion';
import { LibraryView } from './ui/library/view';
import type { ConverterBackend } from './convert/backend';
import { ConverterView } from './ui/converter/view';
import { SettingsView } from './ui/pages';
import { FirstSetup } from './ui/first-setup';

/** The real backend; in a dev browser tab `?mock=ui` swaps in the generated one (no Rust, no files). */
async function converterBackend(): Promise<ConverterBackend> {
  if (import.meta.env.DEV && new URLSearchParams(location.search).get('mock') === 'ui') {
    const { createDevBackend } = await import('./ui/converter/dev-backend');
    return createDevBackend();
  }
  const { createBackend } = await import('./convert/backend');
  return createBackend();
}

const REPORT_EVERY_MS = 250;
const RESUME_TAB_KEY = 'zrak.resumeTab';
// After a language change the window reloads straight into where the language was changed (the
// Settings tab, or the first-start setup): nothing is shown until that is on screen again, so the
// window never shows itself being rebuilt in between.
const RESUME_AT = sessionStorage.getItem(RESUME_TAB_KEY);
const RESUMING = RESUME_AT === 'settings' || RESUME_AT === 'setup';
/** Shows the window again with a short fade; the tab switch itself is not animated. */
function revealAfterResume(): void {
  const body = document.body;
  if (!body.classList.contains('lang-swap')) return;
  // Two frames: the Settings tab is laid out with transitions off, then only the fade plays.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      body.classList.remove('lang-swap');
      body.classList.add('lang-in');
      setTimeout(() => body.classList.remove('lang-in'), 260);
    }),
  );
}
if (RESUMING) {
  document.body.classList.add('lang-swap');
  // Whatever happens during start, the window never stays blank.
  setTimeout(revealAfterResume, 1500);
}
const SAVE_DELAY_MS = 200;
/** How long a notice stays before it hides by itself: good news, a problem, and the re-check. */
const NOTICE_DONE_MS = 4000;
const NOTICE_PROBLEM_MS = 8000;
const NOTICE_RECHECK_MS = 2000;

function themeItems(): ThemeItem[] {
  return Object.entries(THEMES).map(([id, entry]) => ({
    id,
    name: themeName(id, entry.theme.name),
    reacts: entry.theme.reacts,
    grid: { cols: entry.theme.grid.cols, rows: entry.theme.grid.rows },
  }));
}

/** The launcher window: library, converter (empty state), settings. */
export async function startLauncher(info: LaunchInfo): Promise<void> {
  installSprite();
  const root = byId('app');
  const store = new Store<AppState, Action>(initialState, reduce);
  const dispatch = (a: Action): void => store.dispatch(a);
  const names = (item: ThemeItem): string => item.name;
  const nameOf = (id: string): string => {
    const own = store.state.themes.find((i) => i.id === id);
    if (own?.own) return own.name;
    const entry = THEMES[id];
    return entry ? themeName(id, entry.theme.name) : id;
  };

  // ---- shell actions ---------------------------------------------------------------------------

  const applySnapshot = (snap: Snapshot): void => dispatch({ type: 'runs', runs: snap.runs });
  const fail = (err: unknown): void => {
    console.error(err);
    dispatch({
      type: 'notice',
      text: `${t('notice.prefix')}: ${err instanceof Error ? err.message : String(err)}`,
    });
  };

  // Settings are saved as patches (only the fields the page changed), so a value the shell stored
  // meanwhile (the close dialog's "do not ask again") is never overwritten by an older copy.
  let sync = new SettingsSync(DEFAULT_SETTINGS);
  let saveTimer = 0;
  const flushSave = (): void => {
    saveTimer = 0;
    const patch = sync.pending(store.state.settings);
    if (patch) settingsSave(patch).catch(fail);
  };
  const persist = (): void => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushSave, SAVE_DELAY_MS);
  };
  const changeSettings = (patch: (s: Settings) => Settings): void => {
    const next = patch(store.state.settings);
    if (next === store.state.settings) return;
    dispatch({ type: 'settings', settings: next });
    persist();
  };
  /** Writes what is pending now and resolves when the shell has it (a stop must see it). */
  const saveNow = (): Promise<void> => {
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    const patch = sync.pending(store.state.settings);
    return patch ? settingsSave(patch) : Promise.resolve();
  };

  // ---- cursor sets -----------------------------------------------------------------------------

  const cursors = new CursorLibrary(
    { cursorSets, cursorPreview, cursorImport, cursorRemove },
    fail,
  );
  /** The page shows the new choice at once; a refusal brings back what the shell has. */
  const sendCursors = (sent: Promise<void>): void => {
    sent.catch((err: unknown) => {
      console.error(err);
      dispatch({ type: 'notice', text: t('cur.err.internal') });
      settingsGet()
        .then((fresh) =>
          dispatch({
            type: 'settings',
            settings: sync.receive(normalizeSettings(fresh), store.state.settings),
          }),
        )
        .catch(fail);
    });
  };
  const setCursors = (choice: CursorChoice): void => {
    changeSettings((s) => ({ ...s, cursors: choice }));
    sendCursors(cursorSettingsSet(choice.enabled, choice.set));
  };
  const enableCursors = (): void => {
    const choice = store.state.settings.cursors;
    const set = cursors.sets.length > 0 ? globalSet(choice, cursors.sets) : choice.set;
    setCursors({ enabled: true, set });
  };
  const setThemeCursor = (id: string, set: string | null): void => {
    changeSettings((s) => {
      const themeCursors: Record<string, string> = { ...s.themeCursors };
      if (set === null) delete themeCursors[id];
      else themeCursors[id] = set;
      return { ...s, themeCursors };
    });
    sendCursors(themeCursorSet(id, set));
  };
  const importCursors = async (): Promise<string | null> => {
    try {
      const done = await cursors.import();
      if (!done) return null;
      const added = t('cur.added', {
        name: done.name,
        cursors: plural(done.roles.length, 'cursor'),
      });
      const skipped = done.skipped > 0 ? t('cur.added.skipped', { k: done.skipped }) : '';
      dispatch({ type: 'notice', text: added + skipped, done: true });
      return done.id;
    } catch (err) {
      console.error(err);
      const key = importErrorKey(parseBackendError(err).code);
      if (key) dispatch({ type: 'notice', text: t(key) });
      return null;
    }
  };
  const removeCursors = (id: string): void => {
    cursors.remove(id).catch(fail);
  };

  // ---- zones -----------------------------------------------------------------------------------

  /** A divider drag is sent at most this often, so the wallpaper follows it while it moves. */
  const ZONE_SAVE_MS = 120;
  const zoneMonitor = (s: AppState): number | null =>
    s.monitorChoice === 'all' ? null : s.monitorChoice;
  const zonesOf = (monitor: number): ZoneConfig | undefined =>
    store.state.settings.zones[monitorKey(monitor)];
  /** Stores a monitor's layout (null removes it); the wallpaper page follows through the shell. */
  const setZones = (monitor: number, cfg: ZoneConfig | null, soon = false): void => {
    const key = monitorKey(monitor);
    changeSettings((s) => {
      if (JSON.stringify(s.zones[key] ?? null) === JSON.stringify(cfg)) return s;
      const zones = { ...s.zones };
      if (cfg) zones[key] = cfg;
      else delete zones[key];
      return { ...s, zones };
    });
    if (soon) {
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(flushSave, ZONE_SAVE_MS);
    }
  };
  const wallOn = (monitor: number): boolean => themeOnMonitor(store.state.runs, monitor) !== null;
  /** Stops the wallpaper window of a monitor (its zones hold nothing any more). */
  const stopMonitor = (monitor: number): Promise<void> => {
    const label = themeOnMonitor(store.state.runs, monitor);
    if (label === null) return Promise.resolve();
    return saveNow()
      .then(() => themeStop(label))
      .then(applySnapshot)
      .catch(fail);
  };
  const zonePreset = (preset: ZonePreset): void => {
    const s = store.state;
    const monitor = zoneMonitor(s);
    if (monitor === null) return;
    const cfg = zonesOf(monitor);
    if (preset === 'one' && !wallOn(monitor)) {
      setZones(monitor, null); // nothing runs: back to the plain wallpaper, nothing stored
    } else {
      const running = themeOnMonitor(s.runs, monitor);
      const seed = cfg ?? { ...emptyConfig('one'), themes: [running] };
      let next = changePreset(seed, preset);
      if (preset === 'one') {
        // One zone keeps one theme: the first one that was running.
        next = { ...next, themes: [zoneThemes(seed)[0] ?? null] };
      }
      setZones(monitor, next);
    }
    dispatch({ type: 'zone-select', zone: Math.min(s.zoneSelected, zoneCount(preset) - 1) });
  };
  const zoneMove = (index: number, value: number): void => {
    const monitor = zoneMonitor(store.state);
    const cfg = monitor === null ? undefined : zonesOf(monitor);
    if (monitor === null || !cfg) return;
    setZones(monitor, moveDivider(cfg, index, value), true);
  };
  /** A theme whose file is gone cannot be started or put into a zone; says so. */
  const refuseMissing = (id: string): boolean => {
    const missing = store.state.themes.find((i) => i.id === id)?.own?.missing === true;
    if (missing) dispatch({ type: 'notice', text: t('own.missing.title') });
    return missing;
  };
  const zoneAssign = (zone: number, themeId: string): void => {
    const monitor = zoneMonitor(store.state);
    const cfg = monitor === null ? undefined : zonesOf(monitor);
    if (monitor === null || !cfg || refuseMissing(themeId)) return;
    setZones(monitor, assignZone(cfg, zone, themeId));
    dispatch({ type: 'zone-select', zone });
  };
  const zoneClear = (zone: number): void => {
    const monitor = zoneMonitor(store.state);
    const cfg = monitor === null ? undefined : zonesOf(monitor);
    if (monitor === null || !cfg) return;
    const next = assignZone(cfg, zone, null);
    setZones(monitor, next);
    if (zoneThemes(next).length === 0) void stopMonitor(monitor);
  };

  const runWindow = (): void => {
    const s = store.state;
    const id = s.selectedId;
    if (!id || s.attaching || refuseMissing(id)) return;
    const before = s.runs;
    dispatch({ type: 'start-window', themeId: id });
    themeStartWindow(id, nameOf(id))
      .then(applySnapshot)
      .catch((err: unknown) => {
        console.error(err);
        dispatch({ type: 'runs', runs: before });
        dispatch({ type: 'notice', text: t('fail.windowStart') });
      });
  };

  const runWallpaper = (): void => {
    const s = store.state;
    const id = s.selectedId;
    if (!id || s.attaching || refuseMissing(id)) return;
    const monitors = targetMonitors(s);
    // A monitor with a stored layout takes the theme into a zone (the selected one on a single
    // monitor) and, when its wallpaper already runs, follows live without a new window.
    let launchId = id;
    const live: number[] = [];
    for (const m of monitors) {
      const cfg = zonesOf(m);
      if (!cfg) continue;
      const placed = placeTheme(cfg, id, monitors.length === 1 ? s.zoneSelected : null);
      setZones(m, placed);
      if (monitors.length === 1) launchId = zoneThemes(placed)[0] ?? id;
      if (wallOn(m)) live.push(m);
    }
    if (live.length === monitors.length) return; // nothing to attach: the zones changed live
    dispatch({ type: 'attach-begin', themeId: launchId, monitors });
    const monitor = s.monitorChoice === 'all' ? null : s.monitorChoice;
    void saveNow()
      .then(() => themeStartWallpaper(launchId, monitor, nameOf(launchId)))
      .then((snap) => {
        dispatch({ type: 'attach-done', themeId: launchId, monitors, runs: snap.runs });
      })
      .catch((err: unknown) => {
        console.error(err);
        dispatch({ type: 'attach-failed', themeId: launchId });
      });
  };

  /**
   * Stops a theme everywhere: its window, and every zone that runs it. A monitor whose zones end
   * up empty loses its wallpaper; the others keep running (the shell keeps a wallpaper whose zones
   * still hold a theme, which is why the settings are written first).
   */
  const stopTheme = (id: string): void => {
    const touched = Object.entries(store.state.settings.zones).filter(([, c]) =>
      c.themes.includes(id),
    );
    const labels: string[] = [];
    for (const [key, cfg] of touched) {
      const monitor = Number(key);
      const next = removeTheme(cfg, id);
      setZones(monitor, next);
      const label = themeOnMonitor(store.state.runs, monitor);
      if (zoneThemes(next).length === 0 && label !== null) labels.push(label);
    }
    if (touched.length === 0) dispatch({ type: 'stop', themeId: id });
    void saveNow()
      .then(() => Promise.all([id, ...labels].map((x) => themeStop(x))))
      .then((snaps) => {
        const last = snaps[snaps.length - 1];
        if (last) applySnapshot(last);
      })
      .catch(fail);
  };
  const runStop = (): void => {
    const id = store.state.selectedId;
    if (id) stopTheme(id);
  };

  const stopWallpapers = (): void => {
    if (!hasWallpaper(store.state)) return;
    dispatch({ type: 'stop-wallpapers' });
    wallpapersStopAll().then(applySnapshot).catch(fail);
  };

  // ---- own photos and videos -------------------------------------------------------------------

  const ownLabels = { media: t('own.dialog.media'), allFiles: t('own.dialog.all') };
  const pushTitles = (): void => {
    const titles = Object.fromEntries(store.state.themes.map((i) => [i.id, i.name]));
    void themeTitlesSet(titles).catch(() => undefined);
  };
  const applyOwn = (list: readonly OwnView[]): void => {
    dispatch({ type: 'own', own: list });
    pushTitles();
  };
  const ownViews = (): OwnView[] =>
    store.state.themes.flatMap((i) =>
      i.own
        ? [
            {
              id: i.id,
              name: i.name,
              missing: i.own.missing,
              style: i.own.style,
              links: i.own.links,
              hasAudio: i.own.hasAudio,
              ...(i.own.code ? { code: i.own.code } : {}),
            },
          ]
        : [],
    );
  /** A sentence for a failed pick, from the code the shell rejected with. */
  const ownFailed = (err: unknown): void => {
    const e = parseBackendError(err);
    const known = ['unreadable', 'not-a-file', 'unsupported', 'too-large', 'source-gone'];
    // Without ffmpeg a video cannot be read at all: that is not a broken file, and it says where to go.
    const noTool = e.code === 'no-ffmpeg' || e.code === 'no-ffprobe';
    const why = noTool
      ? t('own.err.noFfmpeg')
      : t((known.includes(e.code) ? `conv.bad.${e.code}` : 'conv.bad.body') as CopyKey);
    dispatch({ type: 'notice', text: `${t('own.addFailed')}. ${why}` });
  };
  const setupFlow = createSetupFlow({
    items: () => store.state.themes,
    setOpen: (open) => dispatch({ type: 'dialog', dialog: open ? { kind: 'setup' } : null }),
    added: (view) => {
      void ownList().then((list) => {
        applyOwn(list);
        dispatch({ type: 'select', id: view.id });
        library.focusItem(view.id);
      });
    },
    select: (id) => {
      dispatch({ type: 'select', id });
      library.focusItem(id);
    },
  });
  const addOwn = (): void => {
    void ownAdd(ownLabels)
      .then(async (added) => {
        if (!added) return;
        if (added.kind === 'staged') return setupFlow.staged(added.summary);
        applyOwn(await ownList());
        dispatch({ type: 'select', id: added.view.id });
        library.focusItem(added.view.id);
      })
      .catch((err: unknown) => {
        if (parseBackendError(err).code.startsWith('setup-')) {
          dispatch({ type: 'notice', text: `${t('imp.failed')}. ${setupErrorText(err)}` });
        } else ownFailed(err);
      });
  };
  const removeOwn = (id: string): void => {
    const item = store.state.themes.find((i) => i.id === id);
    if (!item?.own) return;
    if (themeRunState(effRuns(store.state), id).kind !== 'stopped') stopTheme(id);
    ownRemove(id)
      .then((list) => {
        applyOwn(list);
        library.showRemoved(id, item.name);
        // A removed theme does not stay on the lock screen: the previous picture comes back.
        if (lockModel.state.themeId === id) restoreLock();
      })
      .catch(fail);
  };
  const undoRemoveOwn = (id: string): void => {
    ownUndoRemove()
      .then((list) => {
        applyOwn(list);
        dispatch({ type: 'select', id });
        library.focusItem(id);
      })
      .catch(fail);
  };
  const renameOwn = (id: string, name: string): void => {
    ownRename(id, name).then(applyOwn).catch(fail);
  };
  const relinkOwn = (id: string): void => {
    void ownRelink(id, ownLabels)
      .then(async (view) => {
        if (view) applyOwn(await ownList());
      })
      .catch(ownFailed);
  };
  const LINKS_SAVE_MS = 300;
  /** Changed by dragging: written once the drag has settled. */
  const SETTLE_FIRST = new Set<keyof OwnStyle>([
    'volume',
    'cols',
    'custom',
    'hue',
    'saturation',
    'strength',
  ]);
  const styleSaves = new Map<string, number>();
  const setOwnStyle = (id: string, patch: Partial<OwnStyle>): void => {
    const list = ownViews().map((v) =>
      v.id === id ? { ...v, style: { ...v.style, ...patch } } : v,
    );
    const next = list.find((v) => v.id === id);
    if (!next) return;
    dispatch({ type: 'own', own: list });
    const keys = Object.keys(patch);
    if (keys.includes('sound') || keys.includes('volume')) {
      // The launcher's own preview follows at once; the shell tells the other windows after saving.
      routeOwnSound({
        type: 'own-sound',
        entry: id,
        sound: next.style.sound,
        volume: next.style.volume,
      });
    }
    window.clearTimeout(styleSaves.get(id));
    if (keys.length === 1 && SETTLE_FIRST.has(keys[0] as keyof OwnStyle)) {
      // A slider drag: the file is written once it has settled.
      styleSaves.set(
        id,
        window.setTimeout(() => {
          styleSaves.delete(id);
          ownStyleSet(id, next.style).catch(fail);
        }, LINKS_SAVE_MS),
      );
    } else {
      styleSaves.delete(id);
      ownStyleSet(id, next.style).catch(fail);
    }
  };
  // The list changes the picture at once; the file is written once a slider drag has settled.
  const linkSaves = new Map<string, number>();
  const setOwnLinks = (id: string, links: ReactionLink[]): void => {
    const list = ownViews().map((v) => (v.id === id ? { ...v, links } : v));
    if (!list.some((v) => v.id === id)) return;
    dispatch({ type: 'own', own: list });
    window.clearTimeout(linkSaves.get(id));
    linkSaves.set(
      id,
      window.setTimeout(() => {
        linkSaves.delete(id);
        ownLinksSet(id, links).catch(fail);
      }, LINKS_SAVE_MS),
    );
  };

  const chromeActions: ChromeActions = {
    tab: (tab) => {
      // Clicking the library tab while in clean mode is a way out of it.
      if (tab === 'library' && store.state.clean) dispatch({ type: 'clean', on: false });
      dispatch({ type: 'tab', tab });
    },
    stopWallpapers,
    showUpdates: () => settings.scrollToUpdates(),
    minimize: () => void windowMinimize().catch(fail),
    toggleMaximize: () => void windowToggleMaximize().catch(fail),
    close: () => void windowClose().catch(fail),
    drag: () => void windowDrag().catch(() => undefined),
    closeAnswer: (action, remember) => {
      dispatch({ type: 'dialog', dialog: null });
      void closeDecision(action, remember).catch(fail);
    },
    exportCloseAnswer: (action) => {
      const d = store.state.dialog;
      const quit = d?.kind === 'export' && d.quit;
      dispatch({ type: 'dialog', dialog: null });
      // What closing means once the export is out of the way: the tray's "Выйти" quits for good,
      // the window's cross goes through the normal close path (which may ask about wallpapers).
      const proceed = (): void =>
        void (quit ? closeDecision('quit', false) : windowClose()).catch(fail);
      if (action === 'wait') converter.closeAfterExport(proceed);
      else if (action === 'cancel-export') void converter.cancelExport().then(proceed);
      else converter.closeAfterExport(null);
    },
    dismissNotice: () => dispatch({ type: 'notice', text: null }),
  };

  // The lock screen picture is not a stored setting: the shell knows what it gave Windows.
  const lockModel = new LockScreenModel({ lockscreenState, lockscreenSet, lockscreenRestore });

  // ---- views -----------------------------------------------------------------------------------

  const titleBar = new TitleBar(chromeActions);
  const statusBar = new StatusBar(nameOf);
  const dialog = new CloseDialog(chromeActions);
  const exportDialog = new ExportCloseDialog(chromeActions);
  const library = new LibraryView(
    {
      dispatch,
      runStop,
      runWindow,
      runWallpaper,
      zonePreset,
      zoneMove,
      zoneClear,
      zoneAssign,
      // The panel belongs to the selected theme: its switches change that theme only.
      toggleReaction: (row: ReactionRow) =>
        changeSettings((s) => toggleReaction(s, row, store.state.selectedId)),
      switchReactionOff: (row: ReactionRow) => {
        const id = store.state.selectedId;
        if (id) changeSettings((s) => withReactionOff(s, row, id));
      },
      setSensitivity: (v) => changeSettings((s) => withSensitivity(s, v, store.state.selectedId)),
      cursors,
      setThemeCursor,
      enableCursors,
      themeError: fail,
      addOwn,
      removeOwn,
      undoRemoveOwn,
      relinkOwn,
      renameOwn,
      shareSetup: setupFlow.share,
      setLockScreen: (id) => setLockScreen(id),
      clearLockScreen: () => restoreLock(),
      lock: lockModel,
      setOwnStyle,
      setOwnLinks,
      setScheme: (id, choice) =>
        changeSettings((s) =>
          JSON.stringify(s.themeSchemes[id] ?? null) === JSON.stringify(choice)
            ? s
            : { ...s, themeSchemes: withScheme(s.themeSchemes, id, choice) },
        ),
    },
    names,
  );
  // Started hidden (by Windows, for the wallpapers): the page waits with its heavy work.
  if (info.hidden) library.sleepUntilShown();
  const converter = new ConverterView(await converterBackend(), {
    showConverter: () => dispatch({ type: 'tab', tab: 'converter' }),
  });
  exportDialog.percent = () => converter.exportPercent;
  statusBar.root.append(converter.chip);
  // Start with Windows is not a stored setting: the shell reads the real state from the registry.
  const setLockScreen = (id: string): void => {
    const item = store.state.themes.find((i) => i.id === id);
    if (!item) return;
    const screen = store.state.monitors.find((m) => m.primary) ?? store.state.monitors[0];
    const [, , width, height] = screen?.rect ?? [0, 0, 1920, 1080];
    void lockModel
      .put(id, () =>
        renderLockFrame({
          themeId: id,
          own: item.own?.style,
          schemes: store.state.settings.themeSchemes,
          width,
          height,
        }),
      )
      .then((outcome) => {
        if (outcome === 'busy') return;
        if (outcome === 'done') {
          const key = lockModel.state.canRestore ? 'lock.done' : 'lock.doneNoWayBack';
          dispatch({ type: 'notice', text: t(key, { name: item.name }), done: true });
        } else {
          dispatch({
            type: 'notice',
            text: t(outcome === 'no-frame' ? 'lock.noFrame' : 'lock.failed'),
          });
        }
      });
  };
  const restoreLock = (): void => {
    void lockModel.restore().then((outcome) => {
      if (outcome === 'busy') return;
      dispatch({
        type: 'notice',
        text: t(outcome === 'done' ? 'lock.restored' : 'lock.restoreFailed'),
        done: outcome === 'done',
      });
    });
  };
  const startup = new StartupModel(
    { autostartGet, autostartSet, autostartFastGet, autostartFastSet },
    fail,
  );
  /**
   * Stores the language and reloads the page, which is how a new language is applied (every view
   * builds its texts once). `tab` is the tab to come back to; running themes are the shell's and
   * are not touched.
   */
  const changeLanguage = (next: Lang, resume: 'settings' | 'setup'): void => {
    if (next === currentLanguage()) return;
    if (converter.busy) {
      dispatch({ type: 'notice', text: t('set.language.busy') });
      return;
    }
    changeSettings((s) => ({ ...s, language: next }));
    void saveNow()
      .then(() => {
        sessionStorage.setItem(RESUME_TAB_KEY, resume);
        library.stash(); // the library keeps its stills and its place across the reload
        // The old language fades out, the new one fades in: no reload is seen.
        document.body.classList.add('lang-out');
        setTimeout(() => location.reload(), 150);
      })
      .catch(fail);
  };
  const settings = new SettingsView({
    host: {
      about: aboutInfo,
      stateReport,
      updaterStatus,
      updaterCheck,
      updaterInstall,
    },
    change: changeSettings,
    cursors,
    setCursors,
    importCursors,
    removeCursors,
    dismissNotice: () => dispatch({ type: 'notice', text: null }),
    setLanguage: (next: Lang) => changeLanguage(next, 'settings'),
    startup,
    lock: lockModel,
    restoreLock,
    // A theme that is no longer in the library has no name to show.
    themeName: (id) => (store.state.themes.some((i) => i.id === id) ? nameOf(id) : null),
  });
  const firstSetup = new FirstSetup({
    change: changeSettings,
    toggleReaction: (row: ReactionRow) => changeSettings((s) => toggleReaction(s, row)),
    setLanguage: (next: Lang) => changeLanguage(next, 'setup'),
    startup,
  });

  const win = document.createElement('div');
  win.className = 'win';
  win.append(titleBar.root, library.root, converter.root, settings.root, statusBar.root);
  root.append(win, dialog.root, exportDialog.root, setupFlow.dialog.root, firstSetup.root);

  /** A newer version waits: marked on the Settings tab and in its Updates section. */
  const showUpdate = (version: string | null): void => {
    titleBar.setUpdate(version);
    settings.setUpdate(version);
  };
  let setupResume = RESUME_AT === 'setup';
  let pagePaused = false;
  const pages = { library: library.root, converter: converter.root, settings: settings.root };
  const render = (s: AppState, prev: AppState | null): void => {
    if (prev !== null && (s.clean !== prev.clean || s.view !== prev.view)) {
      library.captureLayout(s); // before the DOM changes
    }
    applyBodyState(s);
    library.root.hidden = s.tab !== 'library';
    converter.root.hidden = s.tab !== 'converter';
    settings.root.hidden = s.tab !== 'settings';
    if (prev && prev.tab !== s.tab) fadeIn(pages[s.tab]);
    titleBar.render(s, prev);
    statusBar.render(s);
    library.render(s, prev);
    settings.render(s);
    converter.setActive(s.tab === 'converter' && !pagePaused);
    // While the dialog is open nothing behind it can take focus (not even by a click).
    firstSetup.render(s);
    // Back from a language change made in the setup: shown again only once the setup is open.
    if (setupResume && firstSetup.isOpen) {
      setupResume = false;
      revealAfterResume();
    }
    if (s.dialog === null) win.inert = false;
    dialog.render(s, prev);
    exportDialog.render(s, prev);
    setupFlow.dialog.render(s, prev);
    if (s.dialog !== null || firstSetup.isOpen) win.inert = true;
    if (!prev || prev.tab !== s.tab) document.title = `${t('appName')} — ${t(`tab.${s.tab}`)}`;
  };
  store.subscribe((s, p) => render(s, p));

  // A notice goes away by itself: good news sooner, a problem later (it is also in the status
  // bar). Not while the pointer rests on it or the focus is inside it: it is being read then.
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const hideNoticeLater = (ms: number): void => {
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (store.state.notice === null) return;
      if (document.querySelector('.alert.float:hover, .alert.float:focus-within')) {
        hideNoticeLater(NOTICE_RECHECK_MS);
        return;
      }
      dispatch({ type: 'notice', text: null });
    }, ms);
  };
  store.subscribe((s, p) => {
    if (s.notice === p.notice && s.noticeDone === p.noticeDone) return;
    clearTimeout(noticeTimer);
    if (s.notice !== null) hideNoticeLater(s.noticeDone ? NOTICE_DONE_MS : NOTICE_PROBLEM_MS);
  });

  // ---- shell events ----------------------------------------------------------------------------

  const onEvent = (e: ShellEvent): void => {
    switch (e.type) {
      case 'runtime':
        applySnapshot(e.snapshot);
        break;
      case 'settings':
        dispatch({
          type: 'settings',
          settings: sync.receive(normalizeSettings(e.settings), store.state.settings),
        });
        break;
      case 'window':
        dispatch({ type: 'maximized', value: e.maximized });
        break;
      case 'close-requested':
        // Tell the shell the page is alive; without this it falls back to the saved close choice.
        void closeAck(e.id).catch(() => undefined);
        // An export that finished while the request travelled needs no question.
        if (e.export === true && !converter.busy) {
          void (e.quit === true ? closeDecision('quit', false) : windowClose()).catch(fail);
        } else {
          dispatch({
            type: 'dialog',
            dialog:
              e.export === true
                ? { kind: 'export', quit: e.quit === true }
                : { kind: 'close', themes: e.themes },
          });
        }
        break;
      case 'wallpaper-failed':
        dispatch({ type: 'attach-failed', themeId: e.themeId });
        break;
      case 'monitors':
        dispatch({ type: 'monitors', monitors: e.monitors });
        break;
      case 'monitor-lost':
        if (e.monitor !== null) dispatch({ type: 'monitor-lost', monitor: e.monitor });
        break;
      case 'notice':
        dispatch({ type: 'notice', text: e.text });
        break;
      case 'open-tab':
        dispatch({ type: 'tab', tab: e.tab });
        break;
      case 'update-available':
        showUpdate(e.version);
        break;
      case 'setup-staged': {
        const summary = parseSummary(e.summary);
        if (summary) setupFlow.staged(summary);
        break;
      }
      case 'setup-failed':
        dispatch({ type: 'notice', text: `${t('imp.failed')}. ${setupErrorText(e.message)}` });
        break;
    }
  };
  onShellEvent(onEvent);
  installPower((saver) => dispatch({ type: 'power', saver }));
  installPause((paused) => {
    pagePaused = paused;
    library.setPaused(paused);
    converter.setActive(store.state.tab === 'converter' && !paused);
  });

  // ---- keyboard --------------------------------------------------------------------------------

  const openSearch = (): void => {
    if (store.state.view === 'expanded' || store.state.clean) {
      dispatch({ type: 'view', view: 'grid', instant: true });
      dispatch({ type: 'clean', on: false, instant: true });
    }
    library.focusSearch();
  };

  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const s = store.state;
    if (firstSetup.isOpen) {
      firstSetup.onKey(e);
      return;
    }
    if (s.dialog) {
      if (e.code === 'Escape') {
        e.preventDefault();
        if (s.dialog.kind === 'export') exportDialog.cancel();
        else if (s.dialog.kind === 'setup') setupFlow.dialog.cancel();
        else dialog.cancel();
      }
      return;
    }
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyW') {
      e.preventDefault();
      stopWallpapers();
      return;
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyO') {
      e.preventDefault();
      dispatch({ type: 'tab', tab: 'converter' });
      void converter.openFile();
      return;
    }
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyO' && s.tab === 'library') {
      e.preventDefault();
      addOwn();
      return;
    }
    if (s.tab === 'converter' && converter.handleKey(e)) {
      e.preventDefault();
      return;
    }
    if (
      !['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight'].includes(
        e.code,
      )
    ) {
      library.hideLive();
    }
    if (e.code === 'Escape') {
      const target = escTarget({
        dialogOpen: false,
        menuOpen: false, // a native list closes itself before the key reaches the page
        peekOpen: s.peekId !== null,
        searchFocused: document.activeElement === library.searchInput,
        searchValue: library.searchInput.value,
        exporting: s.tab === 'library' && converter.busy,
        clean: s.clean && s.tab === 'library',
        expanded: s.view === 'expanded' && s.tab === 'library',
      });
      switch (target) {
        case 'peek':
          library.hideLive();
          break;
        case 'search-clear':
          dispatch({ type: 'query', value: '' });
          break;
        case 'search-blur':
          library.focusSelected();
          break;
        case 'export':
          // The converter asks before it cancels: show the question where the export is.
          dispatch({ type: 'tab', tab: 'converter' });
          converter.handleKey(e);
          break;
        case 'clean':
          dispatch({ type: 'clean', on: false, instant: true });
          break;
        case 'collapse':
          dispatch({ type: 'view', view: 'grid', instant: true });
          break;
        default:
          return;
      }
      e.preventDefault();
      return;
    }
    if (s.tab !== 'library') return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyF') {
      e.preventDefault();
      openSearch();
    } else if (plain && e.code === 'Slash' && !isTyping(e.target)) {
      e.preventDefault();
      openSearch();
    } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'BracketRight') {
      e.preventDefault();
      const view = s.view === 'grid' ? 'expanded' : 'grid';
      dispatch({ type: 'view', view, instant: true });
    } else if (plain && !e.shiftKey && e.code === 'KeyF' && !isTyping(e.target)) {
      e.preventDefault();
      dispatch({ type: 'clean', on: !s.clean, instant: true });
    } else if (plain && e.code === 'F6') {
      e.preventDefault();
      library.switchPane();
    } else if (plain && (e.code === 'Delete' || e.code === 'F2') && !isTyping(e.target)) {
      // Once per press, and only while the panel that shows the result is on screen.
      if (e.repeat || s.clean) return;
      const id = library.targetId;
      if (!id || !s.themes.some((i) => i.id === id && i.own)) return;
      e.preventDefault();
      if (e.code === 'Delete') removeOwn(id);
      else {
        dispatch({ type: 'select', id });
        library.rename();
      }
    } else if (plain && e.shiftKey && e.code === 'Enter' && !e.repeat) {
      // On a card the grid handles it; with nothing focused it means the selected theme.
      if (e.target !== document.body || s.attaching) return;
      e.preventDefault();
      runWallpaper();
    }
  });

  // ---- boot ------------------------------------------------------------------------------------

  const boot = await bootstrap();
  boot.settings = normalizeSettings(boot.settings);
  sync = new SettingsSync(boot.settings);
  const own = await ownList().catch(() => [] as OwnView[]);
  const items = withOwn(themeItems(), own);
  void themeTitlesSet(Object.fromEntries(items.map((i) => [i.id, i.name]))).catch(() => undefined);
  const requested = resolveThemeId(info.theme, new Set(items.map((i) => i.id)));
  dispatch({
    type: 'boot',
    themes: items,
    selectedId: info.theme ? requested.id : (boot.settings.lastTheme ?? DEFAULT_THEME_ID),
    settings: boot.settings,
    monitors: boot.monitors,
    runs: boot.snapshot.runs,
    maximized: boot.maximized,
  });
  if (import.meta.env.DEV) {
    // `?tab=settings` opens Settings; `?tab=converter&cv=ready|exporting|done|failed|badfile` opens a converter state without clicks.
    const q = new URLSearchParams(location.search);
    if (q.get('tab') === 'converter') dispatch({ type: 'tab', tab: 'converter' });
    if (q.get('tab') === 'settings') dispatch({ type: 'tab', tab: 'settings' });
    const cv = q.get('cv');
    if (cv && cv !== 'empty') void converter.devRun(cv);
  }
  // First start: the system's language becomes the stored one (the shell's tray follows it).
  if (boot.settings.language === null) {
    changeSettings((cur) => ({ ...cur, language: currentLanguage() }));
  }
  if (RESUMING) sessionStorage.removeItem(RESUME_TAB_KEY);
  if (RESUME_AT === 'settings') {
    dispatch({ type: 'tab', tab: 'settings' });
    revealAfterResume();
  }
  const notices = [requested.notice, info.notice].filter((n): n is string => !!n);
  if (notices.length > 0) dispatch({ type: 'notice', text: notices.join(' · ') });
  library.restore();

  void startup.refresh();
  void lockModel.refresh();
  // What the shell already knows about updates (no network): the check at start may be over.
  void updaterStatus()
    .then((info) => showUpdate(info.state === 'available' ? info.available : null))
    .catch(() => undefined);
  // The last selected theme is remembered (an id, nothing about input).
  store.subscribe((s, p) => {
    // The user may have switched the entry off in Task Manager meanwhile.
    if (s.tab !== p.tab && s.tab === 'settings') void startup.refresh();
    if (s.selectedId !== p.selectedId && s.selectedId !== null) {
      changeSettings((cur) => ({ ...cur, lastTheme: s.selectedId }));
    }
  });

  // ---- stats for the shell (the self-test and the idle benchmark read them) --------------------

  const gpu = gpuName();
  setInterval(() => {
    const view = library.previewView;
    view?.window.prune(performance.now());
    const w = view?.window.summary() ?? { fps: 0, low1: 0, avgMs: 0, worstMs: 0 };
    const grid = view?.grid;
    const size = view?.canvasSize ?? { width: 0, height: 0 };
    void reportStats({
      frames: view?.frames ?? 0,
      fps: w.fps,
      low1: w.low1,
      avgMs: w.avgMs,
      worstMs: w.worstMs,
      windowMs: 2000,
      visibility: document.visibilityState,
      paused: view?.isPaused ?? false,
      canvasWidth: size.width,
      canvasHeight: size.height,
      cols: grid?.cols ?? 0,
      rows: grid?.rows ?? 0,
      devicePixelRatio,
      gpu,
      innerWidth: Math.round(window.innerWidth),
      innerHeight: Math.round(window.innerHeight),
      firstFrameEpochMs: view?.firstFrameEpochMs ?? null,
    }).catch((err: unknown) => console.error(err));
  }, REPORT_EVERY_MS);

  if (info.selftest) {
    setTimeout(() => {
      const listed = document.querySelectorAll('.lib .card').length;
      void probeCommands(listed)
        .then(reportProbe)
        .catch((err: unknown) => console.error(err));
    }, 1000);
  }
}
