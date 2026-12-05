import type { PowerSaver, Settings } from '../ipc';
import type { CopyKey } from '../copy';

/** What the battery saver does when the shell has not said anything (plugged in, or a desktop PC). */
export const NO_SAVER: PowerSaver = Object.freeze({ capped: false, stopped: false, charge: null });

/** The battery saver's frame cap. */
export const BATTERY_FPS = 30;

/** `base` (absent = the display's rate) lowered to 30 while the saver caps. Pure. */
export function saverFps(base: number | undefined, saver: PowerSaver): number | undefined {
  return saver.capped ? Math.min(base ?? BATTERY_FPS, BATTERY_FPS) : base;
}

/** What the status bar says about the saver; `null` when it changes nothing the user can see. Pure. */
export function saverNote(
  saver: PowerSaver,
  settings: Pick<Settings, 'frameRate'>,
  wallpapersRun: boolean,
): { key: CopyKey; charge: number | null } | null {
  if (saver.stopped && wallpapersRun) return { key: 'status.batteryStopped', charge: saver.charge };
  // With the cap already at 30 (or lower) the saver changes nothing, so it says nothing.
  if (saver.capped && settings.frameRate !== 30) return { key: 'status.batteryFps', charge: null };
  return null;
}
