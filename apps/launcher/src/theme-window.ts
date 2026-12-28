import { THEMES } from '@asci/themes';
import { gateFromSettings, normalizeSettings } from './model/settings-model';
import {
  accentReport,
  installPause,
  installPower,
  onShellEvent,
  reportStats,
  settingsGet,
  type LaunchInfo,
  type PowerSaver,
} from './ipc';
import { NEUTRAL_ACCENT, wantsAccent, type Rgb } from './model/accent';
import { NO_SAVER, saverFps } from './model/power';
import { gpuName, ThemeView } from './theme-view';
import { resolveThemeId } from './theme-select';
import { t } from './copy';
import type { ShellEvent } from './ipc';
import { isOwnId, normalizeOwnStyle } from './model/own';
import { themeBackground } from './model/scheme';
import { monitorKey, type ZoneConfig } from './model/zones';
import { ZoneWall } from './zone-wall';

const REPORT_EVERY_MS = 250;
/** When a wallpaper reads the colour of its picture: after it (or its theme) appeared, then rarely. */
const ACCENT_AFTER_CHANGE_MS = [250, 1500, 5000] as const;
const ACCENT_EVERY_MS = 60_000;
const ACCENT_AFTER_RESUME_MS = 700;

/** What a player adds to a theme window: it hears the shell's events and reports the scene's state. */
export interface ThemeWindowHooks {
  onShell?: (event: ShellEvent) => void;
  onSceneStatus?: (status: string) => void;
}

/**
 * A page that only runs one theme: a theme window or a wallpaper. Full window, real input, frame
 * rate of the display, reports its numbers to the shell by window label.
 */
export async function startThemeWindow(
  info: LaunchInfo,
  hooks: ThemeWindowHooks = {},
): Promise<void> {
  const host = document.querySelector<HTMLElement>('#theme-host');
  if (!host) throw new Error('Theme window markup is missing');
  const showNotice = (text: string): void => {
    const bar = document.querySelector<HTMLElement>('#notice');
    if (!bar) return;
    bar.textContent = text;
    bar.hidden = text === '';
  };
  const choice = resolveThemeId(info.themeId ?? info.theme, new Set(Object.keys(THEMES)));
  const notices = [choice.notice, info.notice].filter((n): n is string => !!n);
  if (notices.length > 0) showNotice(notices.join(' · '));

  const onError = (err: unknown): void => {
    console.error(err);
    showNotice(`Theme problem: ${err instanceof Error ? err.message : String(err)}`);
  };
  // A wallpaper is a set of zones (one zone = the whole picture); a theme window is one view.
  const wall = info.wallpaper
    ? new ZoneWall({
        host,
        launchTheme: choice.id,
        onError: (err) => onError(err),
        onLoadFailed: (id, err) => {
          console.error(err);
          if (isOwnId(id))
            showNotice(t('own.loadFailed')); // the file is gone or unreadable
          else onError(err);
        },
      })
    : null;
  let sceneFailure: string | null = null;
  const single = wall
    ? null
    : new ThemeView({
        host,
        live: true,
        fullWindow: true,
        sound: true,
        debugMarker: info.debugMarker,
        onError,
        onSceneFailure: (_id, failure) => {
          sceneFailure = failure.message;
          hooks.onSceneStatus?.(`failed: ${failure.message}`);
        },
      });
  const target = wall ?? (single as ThemeView);
  /** The view whose numbers are reported (the wallpaper's first running zone). */
  const reported = (): ThemeView | null => (wall ? wall.primary : single);
  let current = normalizeSettings(await settingsGet());
  let saver: PowerSaver = NO_SAVER;
  const zonesOf = (): ZoneConfig | undefined =>
    info.monitor ? current.zones[monitorKey(info.monitor)] : undefined;
  let zonesKey = JSON.stringify(zonesOf() ?? null);
  // Whatever the canvas does not reach (the last fractional pixel, the moment before the first
  // frame) shows the theme's own background colour, on the page itself and on its root, never the
  // system wallpaper.
  const paintPage = (): void => {
    if (!THEMES[choice.id]) return;
    const colour = `rgb(${themeBackground(current.themeSchemes, choice.id).join(' ')})`;
    document.body.style.background = colour;
    document.documentElement.style.background = colour;
  };
  const apply = (): void => {
    // Each theme has its own reaction choices: a zone gets what its theme has switched on.
    if (wall) wall.setGates((id) => gateFromSettings(current, id));
    else single?.setGate(gateFromSettings(current, choice.id));
    target.setSchemes(current.themeSchemes);
    paintPage();
    target.setMaxFps(saverFps(current.frameRate || undefined, saver));
  };
  apply();
  // A wallpaper tells the shell the colour of its picture (the Windows accent can follow it):
  // only while something the user switched on uses it, shortly after a change and then now and again.
  // The colour is chosen once per picture and then kept: it must not wander while the theme moves
  // (a glitch, a blink, a sound peak). A picture that is colourless at first (a silent equaliser,
  // a dark frame) is looked at again; grey is told only when it never showed a colour.
  let accentColour: Rgb | null = null;
  let accentLooks = 0;
  const tellAccent = (): void => {
    if (!wall || !wantsAccent(current)) return;
    const send = (rgb: Rgb): void => {
      accentReport(rgb[0], rgb[1], rgb[2]).catch(() => undefined);
    };
    if (accentColour) {
      send(accentColour); // asked again (another wallpaper stopped, the setting changed)
      return;
    }
    const view = reported();
    if (!view) return;
    const tell = (rgb: Rgb): void => {
      if (accentColour) return;
      accentLooks++;
      if (rgb === NEUTRAL_ACCENT) {
        if (accentLooks >= ACCENT_AFTER_CHANGE_MS.length) send(rgb);
        return;
      }
      accentColour = rgb;
      send(rgb);
    };
    // A wallpaper covered by windows does not draw: its colour is read from one frame drawn for
    // this, so the Windows colour changes when the wallpaper is chosen, not when it is uncovered.
    if (view.isRunning) view.requestAccent(tell);
    else {
      const rgb = view.accentNow();
      if (rgb) tell(rgb);
    }
  };
  const tellAccentSoon = (): void => {
    accentColour = null;
    accentLooks = 0;
    for (const ms of ACCENT_AFTER_CHANGE_MS) setTimeout(tellAccent, ms);
  };
  onShellEvent((e) => {
    hooks.onShell?.(e);
    if (e.type === 'accent-ask') tellAccent();
    if (e.type === 'own-look') {
      const changed = target.applyOwnLook(e.entry, normalizeOwnStyle(e.style));
      if (wall && changed) tellAccentSoon();
    }
    if (e.type !== 'settings') return;
    const was = `${current.systemAccent} ${current.systemSelection}`;
    const colours = JSON.stringify(current.themeSchemes);
    current = normalizeSettings(e.settings);
    apply();
    // A recoloured picture has another colour: it is read again.
    if (wall && JSON.stringify(current.themeSchemes) !== colours) tellAccentSoon();
    else if (`${current.systemAccent} ${current.systemSelection}` !== was) tellAccent();
    const key = JSON.stringify(zonesOf() ?? null);
    if (wall && key !== zonesKey) {
      zonesKey = key;
      wall.setConfig(zonesOf()).then(tellAccentSoon).catch(onError);
    }
  });
  installPower((next) => {
    saver = next;
    apply();
  });
  try {
    if (wall) await wall.setConfig(zonesOf());
    else await (single as ThemeView).setTheme(choice.id);
    if (sceneFailure === null) hooks.onSceneStatus?.('running');
  } catch (err) {
    hooks.onSceneStatus?.(`failed: ${err instanceof Error ? err.message : String(err)}`);
    if (!isOwnId(choice.id)) throw err;
    console.error(err);
    showNotice(t('own.loadFailed')); // the file is gone or unreadable: say so, keep the window
  }
  installPause((paused) => {
    target.setPaused(paused);
    // Seen again: a picture that had no colour yet is looked at once more.
    if (!paused) setTimeout(tellAccent, ACCENT_AFTER_RESUME_MS);
  });
  target.setActive(true);
  if (wall) {
    tellAccentSoon();
    setInterval(tellAccent, ACCENT_EVERY_MS);
  }

  const gpu = gpuName();
  setInterval(() => {
    const view = reported();
    if (!view) return; // every zone is empty: nothing renders, nothing to report
    view.window.prune(performance.now());
    const s = view.window.summary();
    const grid = view.grid;
    const size = view.canvasSize;
    void reportStats({
      frames: view.frames,
      fps: s.fps,
      low1: s.low1,
      avgMs: s.avgMs,
      worstMs: s.worstMs,
      windowMs: 2000,
      visibility: document.visibilityState,
      paused: view.isPaused,
      canvasWidth: size.width,
      canvasHeight: size.height,
      cols: grid?.cols ?? 0,
      rows: grid?.rows ?? 0,
      devicePixelRatio,
      gpu,
      innerWidth: Math.round(window.innerWidth),
      innerHeight: Math.round(window.innerHeight),
      firstFrameEpochMs: view.firstFrameEpochMs,
    }).catch((err: unknown) => console.error(err));
  }, REPORT_EVERY_MS);
}
