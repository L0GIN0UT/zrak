import { invoke } from '@tauri-apps/api/core';

/** How the Rust side was started; decides nothing in the page except what it reports. */
export interface LaunchInfo {
  wallpaper: boolean;
  selftest: boolean;
  /** Draw a solid marker instead of the test scene (placement checks by eye). */
  debugMarker: boolean;
  /** Theme id from `--theme`, shape-checked by Rust; null when absent. */
  theme: string | null;
  /** Something the user should be told, e.g. why wallpaper mode did not start. */
  notice: string | null;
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
  errors: string[];
}

export const reportProbe = (probe: ProbeReport): Promise<void> =>
  invoke<undefined>('report_probe', { probe });

/** Runs each command once through the real IPC bridge. Aggregate booleans only. */
export async function probeCommands(): Promise<ProbeReport> {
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
  return { pointer, audio, wallpaper, ffmpegUnknownJobRejected, errors };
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
  /** Peak level of the default output device, 0..1 (0 without a device). */
  audioPeak: number;
  /** Key presses counted since start (a number only, never which keys); 0 with `--no-keys`. */
  keyPresses: number;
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
    Number.isInteger(s.keyPresses) &&
    (s.keyPresses as number) >= 0 &&
    typeof s.primary === 'boolean' &&
    typeof s.secondary === 'boolean'
  );
}
