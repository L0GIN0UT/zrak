import type { RunView } from '../ipc';

/**
 * Where themes run. The list mirrors the shell's (Rust is the authority); these pure functions are
 * the same rules, applied at once so that the UI reacts before the shell has answered.
 *
 * Rules (SPEC section 7): a theme is stopped, in its own window or on wallpapers; one theme never
 * runs in a window and on wallpapers at once; one monitor shows one theme.
 */

export type ThemeRunState =
  { kind: 'stopped' } | { kind: 'window' } | { kind: 'wallpaper'; monitors: number[] };

const byTheme = (id: string) => (r: RunView) => r.themeId === id;

/** The theme goes to its own window; it leaves the wallpapers. */
export function applyStartWindow(runs: readonly RunView[], themeId: string): RunView[] {
  return [...runs.filter((r) => r.themeId !== themeId), { themeId, kind: 'window', monitor: null }];
}

/**
 * The theme is on exactly `monitors`; whatever ran on those monitors is replaced, and the theme
 * leaves its window and its other monitors.
 */
export function applyStartWallpaper(
  runs: readonly RunView[],
  themeId: string,
  monitors: readonly number[],
): RunView[] {
  const taken = new Set(monitors);
  const kept = runs.filter(
    (r) =>
      r.themeId !== themeId &&
      !(r.kind === 'wallpaper' && r.monitor !== null && taken.has(r.monitor)),
  );
  return [
    ...kept,
    ...[...monitors]
      .sort((a, b) => a - b)
      .map((monitor): RunView => ({ themeId, kind: 'wallpaper', monitor })),
  ];
}

export function applyStop(runs: readonly RunView[], themeId: string): RunView[] {
  return runs.filter((r) => r.themeId !== themeId);
}

export function applyStopWallpapers(runs: readonly RunView[]): RunView[] {
  return runs.filter((r) => r.kind !== 'wallpaper');
}

/** A wallpaper on a monitor that is gone stops. */
export function applyMonitorLost(runs: readonly RunView[], monitor: number): RunView[] {
  return runs.filter((r) => !(r.kind === 'wallpaper' && r.monitor === monitor));
}

export function themeRunState(runs: readonly RunView[], themeId: string): ThemeRunState {
  const own = runs.filter(byTheme(themeId));
  const walls = own
    .filter((r) => r.kind === 'wallpaper' && r.monitor !== null)
    .map((r) => r.monitor as number)
    .sort((a, b) => a - b);
  if (walls.length > 0) return { kind: 'wallpaper', monitors: walls };
  if (own.some((r) => r.kind === 'window')) return { kind: 'window' };
  return { kind: 'stopped' };
}

export function wallpaperRuns(runs: readonly RunView[]): RunView[] {
  return runs.filter((r) => r.kind === 'wallpaper');
}

export function windowRuns(runs: readonly RunView[]): RunView[] {
  return runs.filter((r) => r.kind === 'window');
}

/** The theme on a monitor, if any. */
export function themeOnMonitor(runs: readonly RunView[], monitor: number): string | null {
  return runs.find((r) => r.kind === 'wallpaper' && r.monitor === monitor)?.themeId ?? null;
}
