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
import { isOwnId } from './model/own';

const REPORT_EVERY_MS = 250;

/**
 * A page that only runs one theme: a theme window or a wallpaper. Full window, real input, frame
 * rate of the display, reports its numbers to the shell by window label.
 */
export async function startThemeWindow(info: LaunchInfo): Promise<void> {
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

  const view = new ThemeView({
    host,
    live: true,
    fullWindow: true,
    debugMarker: info.debugMarker,
    onError: (err) => {
      console.error(err);
      showNotice(`Theme problem: ${err instanceof Error ? err.message : String(err)}`);
    },
  });
  let current = normalizeSettings(await settingsGet());
  let saver: PowerSaver = NO_SAVER;
  const apply = (): void => {
    view.setGate(gateFromSettings(current));
    view.setMaxFps(saverFps(current.frameRate || undefined, saver));
  };
  apply();
  onShellEvent((e) => {
    if (e.type !== 'settings') return;
    current = normalizeSettings(e.settings);
    apply();
  });
  installPower((next) => {
    saver = next;
    apply();
  });
  try {
    await view.setTheme(choice.id);
  } catch (err) {
    if (!isOwnId(choice.id)) throw err;
    console.error(err);
    showNotice(t('own.loadFailed')); // the file is gone or unreadable: say so, keep the window
  }
  const def = THEMES[choice.id]?.theme;
  if (def?.background) document.body.style.background = `rgb(${def.background.join(' ')})`;

  installPause((paused) => view.setPaused(paused));
  view.setActive(true);

  const gpu = gpuName();
  setInterval(() => {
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
      firstFrameEpochMs: view.firstFrameEpochMs,
    }).catch((err: unknown) => console.error(err));
  }, REPORT_EVERY_MS);
}
