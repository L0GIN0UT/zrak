/**
 * DEVELOPMENT ONLY (marker: ASCI_DEV_IPC_MOCK). A browser tab has no Tauri bridge; this stands in for
 * the shell so the launcher page can be looked at with the Vite dev server (`?mock`). It is imported
 * behind `import.meta.env.DEV` and never reaches a production build.
 *
 * Query options: `monitors=1|2`, `fail=1` (wallpaper attach fails), `run=wallpaper|window`,
 * `page=wallpaper|window&theme=<id>` (the page is a theme window or a wallpaper, not the launcher),
 * `cursorImport=<code>` (every cursor set import fails with that code),
 * `dialog=1` (opens the close dialog), `dialog=export` (the "export is running" dialog), `typing=off`, `sound=on` (sound and typing switched on), `empty=1` is not supported (themes come from
 * the real registry).
 */
import {
  installIpcOverride,
  type Settings,
  type SettingsPatch,
  type Snapshot,
  type RunView,
} from './ipc';
import { mockCursorPicture, mockCursorSets } from './ipc-mock-cursors';
import { overrideDayPhase } from './input';
import { applyPatch } from './model/settings-sync';
import { emptyConfig, isPreset, zoneCount } from './model/zones';
import newEntryLinks from './model/new-entry-links.json';

export const MOCK_MARKER = 'ASCI_DEV_IPC_MOCK';

/** A small code theme for the browser preview: diagonal stripes that move. */
const STRIPES = `({
  name: 'Stripes', grid: { cols: 64, rows: 24 }, charset: ' .:-=+*#', fontWeight: 600, step: 1 / 30,
  create: function () { return { t: 0 }; },
  update: function (s, input, dt) { s.t += dt; },
  render: function (s, surf) {
    for (var i = 0; i < surf.glyphs.length; i++) {
      var x = i % surf.cols, y = Math.floor(i / surf.cols);
      surf.glyphs[i] = Math.floor(x / 4 + y / 2 + s.t * 4) % 8;
      surf.colors[i * 3] = 220; surf.colors[i * 3 + 1] = 70; surf.colors[i * 3 + 2] = 90;
    }
  },
})`;

export function installMock(): void {
  const q = new URLSearchParams(location.search);
  const day = q.get('day');
  if (day !== null && day !== '') overrideDayPhase(Number(day));
  const monitorCount = q.get('monitors') === '1' ? 1 : 2;
  const monitors = Array.from({ length: monitorCount }, (_, i) => ({
    index: i + 1,
    primary: i === 0,
    rect: [i * 2560, 0, 2560, 1600] as [number, number, number, number],
  }));
  let autostart = false;
  let autostartFast = false;
  // `?lock=<theme id>` starts with that theme's frame on the lock screen.
  let lock: { themeId: string | null; canRestore: boolean } = {
    themeId: q.get('lock'),
    canRestore: q.get('lock') !== null,
  };
  let settings: Settings = {
    version: 1,
    lastTheme: null,
    // `?lang=ru|en` (or the last choice made in this tab) stands in for the stored language.
    language: ((): 'ru' | 'en' | null => {
      const v = q.get('lang') ?? sessionStorage.getItem('mock-lang');
      return v === 'ru' || v === 'en' ? v : null;
    })(),
    reactions: {
      cursor: true,
      clicks: true,
      audio: q.get('sound') === 'on',
      typing: q.get('sound') === 'on',
      time: true,
      load: true,
      battery: true,
      focus: false,
      audioSensitivity: 50,
    },
    themeReactions: {},
    themeSchemes: {},
    typingAllowed: q.get('typing') !== 'off',
    audioAllowed: true,
    pauseFullscreen: true,
    askOnClose: true,
    closeAction: 'tray',
    firstRunDone: q.get('setup') !== '1',
    // `?setup=1` shows the first-start setup.
    setupDone: q.get('setup') !== '1',
    systemAccent: 'off',
    systemSelection: false,
    cursors: { enabled: false, set: 'glyph' },
    themeCursors: {},
    frameRate: 60,
    batteryFps30: true,
    batteryStopBelow: 20,
    checkUpdates: true,
    // `?zones=cols|rows|main-side|grid` starts with a stored layout on monitor 1.
    zones: mockZones(q.get('zones')),
  };
  // Own photos and videos (development only): a generated picture stands in for the file.
  const ownStyle = {
    palette: 'source',
    cols: 168,
    charset: 'symbols',
    weight: 500,
    fit: 'cover',
    sound: false,
    volume: 50,
    custom: { dark: '#1d4a63', mid: '#3ec6e0', light: '#eefbff', background: '#000000' },
    hue: 0,
    saturation: 100,
    strength: 100,
  };
  let own: {
    id: string;
    name: string;
    missing: boolean;
    style: typeof ownStyle;
    links?: unknown[];
    hasAudio?: boolean;
    code?: { reacts: string[]; cols: number; rows: number };
  }[] =
    q.get('own') === '1'
      ? [
          {
            id: 'own-000000000001',
            name: 'Seaside walk',
            missing: false,
            style: { ...ownStyle },
            hasAudio: true,
          },
          { id: 'own-000000000002', name: 'Old file', missing: true, style: { ...ownStyle } },
        ]
      : [];
  // `?mock&code=1`: one more entry, a theme with code, run by the real sandbox.
  if (q.get('code') === '1') {
    own.push({
      id: 'own-000000000009',
      name: 'Stripes.js',
      missing: false,
      style: { ...ownStyle },
      code: { reacts: ['pointer'], cols: 64, rows: 24 },
    });
  }
  let cursorSets = mockCursorSets();
  let imported = 0;
  const storeSettings = (next: Settings): void => {
    settings = next;
    window.__asciEmit?.({ type: 'settings', settings });
  };
  let removed: { at: number; entry: (typeof own)[number] } | null = null;
  let runs: RunView[] = [];
  const run = q.get('run');
  if (run === 'wallpaper') runs = [{ themeId: 'eye-photo', kind: 'wallpaper', monitor: 1 }];
  if (run === 'window') runs = [{ themeId: 'eye-photo', kind: 'window', monitor: null }];
  let maximized = false;
  const snapshot = (): Snapshot => ({ runs: [...runs] });
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  const mouse = { x: 0, y: 0, down: false };
  addEventListener('mousemove', (e) => {
    mouse.x = e.clientX * devicePixelRatio;
    mouse.y = e.clientY * devicePixelRatio;
  });
  addEventListener('mousedown', () => (mouse.down = true));
  addEventListener('mouseup', () => (mouse.down = false));

  installIpcOverride(async (cmd, args) => {
    switch (cmd) {
      case 'launch_info':
        return {
          role: q.get('page') === null ? 'launcher' : 'theme',
          themeId: q.get('page') === null ? null : q.get('theme'),
          wallpaper: q.get('page') === 'wallpaper',
          monitor: q.get('page') === 'wallpaper' ? 1 : null,
          selftest: false,
          debugMarker: false,
          theme: null,
          notice: null,
        };
      case 'bootstrap':
        return { settings, monitors, snapshot: snapshot(), maximized };
      case 'settings_get':
        return settings;
      case 'autostart_get':
        return autostart;
      case 'autostart_set':
        autostart = (args as { enabled: boolean }).enabled;
        if (!autostart) autostartFast = false;
        return autostart;
      case 'autostart_fast_get':
        return autostartFast;
      case 'autostart_fast_set':
        // `?uac=no` plays a refused consent prompt.
        if ((args as { enabled: boolean }).enabled && q.get('uac') === 'no')
          throw new Error('cancelled');
        autostartFast = (args as { enabled: boolean }).enabled;
        autostart = true;
        return autostartFast;
      case 'lockscreen_state':
        return lock;
      case 'lockscreen_set':
        // `?lockfail=1` plays a refusal by the system.
        if (q.get('lockfail') === '1') throw new Error('lock screen: refused');
        lock = { themeId: (args as { themeId: string }).themeId, canRestore: true };
        return lock;
      case 'lockscreen_restore':
        lock = { themeId: null, canRestore: false };
        return lock;
      case 'accent_report':
        return undefined;
      case 'cursor_sets':
        return cursorSets;
      case 'cursor_preview': {
        const { set, role, size, tint } = args as {
          set: string;
          role: string;
          size: number;
          tint: readonly [number, number, number];
        };
        await wait(120);
        return mockCursorPicture(set, role, size, tint);
      }
      case 'cursor_settings_set':
        storeSettings({ ...settings, cursors: args as unknown as Settings['cursors'] });
        return undefined;
      case 'theme_cursor_set': {
        const { theme, set } = args as { theme: string; set: string | null };
        const themeCursors: Record<string, string> = { ...settings.themeCursors };
        if (set === null) delete themeCursors[theme];
        else themeCursors[theme] = set;
        storeSettings({ ...settings, themeCursors });
        return undefined;
      }
      case 'cursor_import': {
        await wait(900);
        const code = q.get('cursorImport');
        if (code) throw new Error(`${code}: mock`);
        const id = `set-${String(++imported).padStart(12, '0')}`;
        const name = imported === 1 ? 'Pixel Crimson' : `Pixel Crimson ${imported}`;
        cursorSets = [...cursorSets, { id, name, builtin: false }];
        return { id, name, roles: ['arrow', 'hand', 'ibeam', 'wait', 'cross'], skipped: 2 };
      }
      case 'cursor_remove': {
        const { id } = args as { id: string };
        cursorSets = cursorSets.filter((s) => s.id !== id);
        const fallback = (set: string): string => (set === id ? 'glyph' : set);
        storeSettings({
          ...settings,
          cursors: { ...settings.cursors, set: fallback(settings.cursors.set) },
          themeCursors: Object.fromEntries(
            Object.entries(settings.themeCursors).map(([theme, set]) => [theme, fallback(set)]),
          ),
        });
        return undefined;
      }
      case 'settings_save':
        settings = applyPatch(settings, (args as { patch: SettingsPatch }).patch);
        if (settings.language) sessionStorage.setItem('mock-lang', settings.language);
        window.__asciEmit?.({ type: 'settings', settings });
        return undefined;
      case 'theme_start_window': {
        const { themeId } = args as { themeId: string };
        runs = [
          ...runs.filter((r) => r.themeId !== themeId),
          { themeId, kind: 'window', monitor: null },
        ];
        return snapshot();
      }
      case 'theme_start_wallpaper': {
        const { themeId, monitor } = args as { themeId: string; monitor: number | null };
        await wait(700);
        if (q.get('fail') === '1') throw new Error('attach failed (mock)');
        const targets = monitor === null ? monitors.map((m) => m.index) : [monitor];
        runs = [
          ...runs.filter(
            (r) =>
              r.themeId !== themeId &&
              !(r.kind === 'wallpaper' && targets.includes(r.monitor ?? 0)),
          ),
          ...targets.map((m): RunView => ({ themeId, kind: 'wallpaper', monitor: m })),
        ];
        return snapshot();
      }
      case 'theme_stop':
        runs = runs.filter((r) => r.themeId !== (args as { themeId: string }).themeId);
        return snapshot();
      case 'wallpapers_stop_all':
        runs = runs.filter((r) => r.kind !== 'wallpaper');
        return snapshot();
      case 'window_toggle_maximize':
        maximized = !maximized;
        window.__asciEmit?.({ type: 'window', maximized });
        return undefined;
      case 'pointer_sample':
        return {
          x: mouse.x,
          y: mouse.y,
          left: mouse.down,
          right: false,
          middle: false,
          primary: mouse.down,
          secondary: false,
          inVirtualScreen: true,
          client: {
            x: 0,
            y: 0,
            width: innerWidth * devicePixelRatio,
            height: innerHeight * devicePixelRatio,
          },
          audioPeak: 0,
          keyPresses: 0,
          // A slow synthetic load curve (about 40 s period) so a theme can be seen reacting.
          load: 0.5 + 0.4 * Math.sin(performance.now() / 6400),
          battery: 0.62,
          focus: 1,
        };
      case 'own_list':
        return own;
      case 'own_add': {
        const entry = {
          id: `own-${String(own.length + 3).padStart(12, '0')}`,
          name: 'New video',
          missing: false,
          style: { ...ownStyle },
          links: newEntryLinks,
        };
        // `?mock&zrak=1`: the picker finds a setup file, which waits for the user's answer.
        if (new URLSearchParams(location.search).has('zrak')) {
          return {
            kind: 'staged',
            summary: {
              token: 'mock-token',
              name: 'Sunrise',
              kind: 'image',
              themeId: null,
              links: null,
              bytes: 2_400_000,
            },
          };
        }
        own = [...own, entry];
        return { kind: 'added', view: entry };
      }
      case 'setup_share_info': {
        const { id } = args as { id: string };
        const big = new URLSearchParams(location.search).has('big');
        return {
          kind: id.startsWith('own-') ? 'video' : 'builtin',
          mediaBytes: id.startsWith('own-') ? (big ? 90_000_000 : 18_400_000) : 0,
          limitBytes: 200 * 1024 * 1024,
          htmlLimitBytes: 64 * 1024 * 1024,
        };
      }
      case 'setup_export':
        await new Promise((r) => setTimeout(r, 600));
        return { name: 'Setup.zrak', bytes: 18_400_000 };
      case 'setup_import_confirm': {
        const entry = {
          id: 'own-0000000000aa',
          name: 'Sunrise',
          missing: false,
          style: { ...ownStyle },
        };
        own = [...own, entry];
        return { kind: 'media', view: entry };
      }
      case 'setup_import_cancel':
        return undefined;
      case 'own_relink': {
        const { id } = args as { id: string };
        own = own.map((e) => (e.id === id ? { ...e, missing: false } : e));
        return own.find((e) => e.id === id) ?? null;
      }
      case 'own_rename': {
        const { id, name } = args as { id: string; name: string };
        own = own.map((e) => (e.id === id ? { ...e, name } : e));
        return own;
      }
      case 'own_remove': {
        const { id } = args as { id: string };
        const at = own.findIndex((e) => e.id === id);
        if (at >= 0) removed = { at, entry: own[at] as (typeof own)[number] };
        own = own.filter((e) => e.id !== id);
        return own;
      }
      case 'own_undo_remove':
        if (removed) own = [...own.slice(0, removed.at), removed.entry, ...own.slice(removed.at)];
        removed = null;
        return own;
      case 'own_style_set': {
        const { id, style } = args as { id: string; style: typeof ownStyle };
        own = own.map((e) => (e.id === id ? { ...e, style } : e));
        return undefined;
      }
      case 'own_links_set': {
        const { id, links } = args as { id: string; links: unknown[] };
        own = own.map((e) => (e.id === id ? { ...e, links } : e));
        return undefined;
      }
      case 'sound_claim': {
        const { view } = args as { view: number };
        return `main#${view}`;
      }
      case 'sound_release':
        return undefined;
      case 'own_open': {
        const { id } = args as { id: string };
        const e = own.find((x) => x.id === id);
        if (!e || e.missing) throw new Error('source-gone: the file does not exist any more');
        if (e.code) {
          return { codeSource: STRIPES, code: e.code, style: e.style, links: null };
        }
        return {
          info: {
            token: id,
            name: e.name,
            kind: 'video',
            width: 1920,
            height: 1080,
            fps: 30,
            frames: 450,
            durationSec: 15,
            hasAudio: e.hasAudio === true,
            previewUrl: 'dev:video?w=1920&h=1080&dur=15&fps=30',
          },
          style: e.style,
          links: e.links ?? null,
        };
      }
      case 'state_report':
        return 'Zrak state report\nversion: 0.1.0 (mock)\n';
      case 'about_info':
        return {
          version: '0.1.0',
          license: 'MIT',
          repository: 'https://github.com/L0GIN0UT/zrak',
          notices:
            q.get('notices') === 'none' ? '' : '# Third-party notices\n\n- Example 1.0 (MIT)\n',
        };
      case 'updater_status':
      case 'updater_check':
        // `?up=latest|available` shows the other states of the update row.
        if (q.get('up') === 'latest') return { state: 'latest', current: '0.1.0', available: null };
        if (q.get('up') === 'available') {
          return { state: 'available', current: '0.1.0', available: '0.2.0', notes: 'Fixes.' };
        }
        return { state: 'inert', current: '0.1.0', available: null };
      case 'ffmpeg_detect':
        return {
          available: q.get('ffmpeg') !== 'missing',
          source: 'path',
          version: '7.1',
          customSet: false,
        };
      case 'report_stats':
      case 'window_minimize':
      case 'window_drag':
      case 'window_close':
      case 'close_decision':
      case 'close_ack':
      case 'theme_titles_set':
        return undefined;
      default:
        throw new Error(`mock: command ${cmd} is not available in the browser preview`);
    }
  });

  if (q.get('dialog') === 'export') {
    // The "export is running" question (use with `cv=exporting`, which starts the dev export).
    setTimeout(() => {
      window.__asciEmit?.({ type: 'close-requested', themes: [], id: 2, export: true });
    }, 2500);
  }
  if (q.get('dialog') === '1') {
    setTimeout(() => {
      window.__asciEmit?.({ type: 'close-requested', themes: ['Zrak'], id: 1 });
    }, 800);
  }
}

function mockZones(preset: string | null): Settings['zones'] {
  if (!preset || !isPreset(preset) || preset === 'one') return {};
  const themes = ['eye-photo', 'signal', null, 'rain'].slice(0, zoneCount(preset));
  return { '1': { preset, splits: emptyConfig(preset).splits, themes } };
}
