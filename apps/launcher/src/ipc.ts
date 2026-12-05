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
  const pointer = await attempt('pointer_sample', () => invoke('pointer_sample'));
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

/** One global pointer reading, physical pixels on the virtual screen. */
export interface PointerSample {
  x: number;
  y: number;
  left: boolean;
  right: boolean;
  middle: boolean;
  inVirtualScreen: boolean;
  /** The window's client area in the same coordinates; null when it cannot be read. */
  client: { x: number; y: number; width: number; height: number } | null;
}

export const pointerSample = (): Promise<PointerSample> => invoke<PointerSample>('pointer_sample');
