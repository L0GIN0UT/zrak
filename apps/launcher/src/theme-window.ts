import { THEMES } from '@asci/themes';
import { gateFromSettings, normalizeSettings } from './model/settings-model';
import {
  installPause,
  installPower,
  onShellEvent,
  reportStats,
  settingsGet,
  type LaunchInfo,
  type PowerSaver,
} from './ipc';
import { NO_SAVER, saverFps } from './model/power';
import { gpuName, ThemeView } from './theme-view';
import { resolveThemeId } from './theme-select';
import { t } from './copy';
import type { ShellEvent } from './ipc';
import { isOwnId } from './model/own';
import { monitorKey, type ZoneConfig } from './model/zones';
import { ZoneWall } from './zone-wall';

const REPORT_EVERY_MS = 250;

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
  const apply = (): void => {
    target.setGate(gateFromSettings(current));
    target.setMaxFps(saverFps(current.frameRate || undefined, saver));
  };
  apply();
  onShellEvent((e) => {
    hooks.onShell?.(e);
    if (e.type !== 'settings') return;
    current = normalizeSettings(e.settings);
    apply();
    const key = JSON.stringify(zonesOf() ?? null);
    if (wall && key !== zonesKey) {
      zonesKey = key;
      wall.setConfig(zonesOf()).catch(onError);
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
  // Whatever the canvas does not reach (letterbox, the last fractional pixel) shows the theme's own
  // background colour, on the page itself and on its root, never the system wallpaper.
  const def = THEMES[choice.id]?.theme;
  if (def?.background) {
    const colour = `rgb(${def.background.join(' ')})`;
    document.body.style.background = colour;
    document.documentElement.style.background = colour;
  }

  installPause((paused) => target.setPaused(paused));
  target.setActive(true);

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
