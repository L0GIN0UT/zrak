/**
 * The converter's backend as the converter screen sees it. The screen never touches a path, a
 * process or a buffer: sources and outputs are opaque tokens minted by the Rust side (which owns the
 * native dialogs), frames move through shared memory (see `shm-ring.ts`), and errors are codes plus
 * English text that the screen maps to its own words.
 *
 * Implementations: `tauri-backend.ts` (real, in the app) and `mock-backend.ts` (`?mock` in a browser).
 */

import { estimateExport } from './estimate';
import type { ERROR_CODES } from './spec';

export type MediaKind = 'image' | 'video';

export interface SourceInfo {
  /** Unguessable handle of the picked file; revoked by `release`. */
  token: string;
  /** File name only (never a path). */
  name: string;
  kind: MediaKind;
  /** Size as displayed: rotation metadata is already applied (a phone clip is 1080 x 1920). */
  width: number;
  height: number;
  /** Constant frame rate the export will assume (average rate for a variable-rate file); 0 for an image. */
  fps: number;
  /** Frames of the source at `fps`; 1 for an image. */
  frames: number;
  /** 0 for an image. */
  durationSec: number;
  hasAudio: boolean;
  /**
   * Playable by an `HTMLVideoElement` / loadable by `Image` for this file only (Range supported).
   * Set `crossOrigin = 'anonymous'` on the element before the engine uploads it to WebGL.
   */
  previewUrl: string;
  /** Codec name as ffprobe reports it, e.g. `h264`. */
  codec?: string;
  /** False when the WebView probably cannot play the codec / container (preview needs a fallback). */
  previewPlayable?: boolean;
}

/** `png` / `jpg`: one picture (a photo, or a single frame); the others are clips or frame folders. */
export type ExportFormat = 'mp4' | 'prores4444' | 'png-sequence' | 'gif' | 'png' | 'jpg';

export interface ExportSpec {
  /** Source token. */
  source: string;
  /** Output token from `pickOutput`. */
  output: string;
  format: ExportFormat;
  /** MP4 needs even sides: an odd side is cut by one pixel (`normalizeSize` in `spec.ts`); size the renderer with it. */
  width: number;
  height: number;
  /** Constant output frame rate. */
  fps: number;
  startSec: number;
  endSec: number;
  keepAudio: boolean;
  /** Longest side of the frames decoded for the renderer; default 1280, never above the source. */
  decodeMaxSide?: number;
  /** `png` only: keep transparency (default true). Other formats decide it themselves (`formatHasAlpha`). */
  alpha?: boolean;
}

export interface ExportProgress {
  /** Frames the encoder has taken so far. */
  frame: number;
  /** Total frames of this export. */
  frames: number;
  /** Frames per second over the last moments of the export (not the media fps). */
  fps: number;
  /** Seconds left at the current speed; 0 while unknown. */
  etaSec: number;
  /** Bytes the output has on disk so far. */
  bytes: number;
}

export type ExportOutcome =
  | { kind: 'done'; name: string; bytes: number; frames: number; tookSec: number }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string; code?: ExportErrorCode };

/** Stable codes behind `failed`; the screen maps them to its own text (list: `ERROR_CODES` in `spec.ts`). */
export type ExportErrorCode = (typeof ERROR_CODES)[number];

export interface FrameRenderer {
  /**
   * Draw source frame `rgba` (w x h; opaque for a video, a still image may carry straight alpha) at media time `t` and write the output frame into
   * `out`. `out` is shared memory: write every byte of the frame, keep no reference to it. For
   * `png-sequence` and `prores4444` the frame is straight-alpha RGBA, for the other formats opaque.
   */
  render(rgba: Uint8Array, w: number, h: number, t: number, out: Uint8Array): void;
  /** `rgba`: width * height * 4 bytes, rows top to bottom. `nv12`: MP4 only, width * height * 3 / 2. */
  outputLayout: 'rgba' | 'nv12';
}

/** Whether ffmpeg and ffprobe can be used (they are the user's own install, not shipped). */
export interface FfmpegStatus {
  available: boolean;
  /** Version token of the banner, when found. */
  version: string | null;
}

export interface FfmpegDownloadInfo {
  host: string;
  version: string;
  bytes: number;
  unpackedBytes: number;
}

export interface FfmpegDownloadStatus {
  phase: 'idle' | 'downloading' | 'verifying' | 'unpacking' | 'checking' | 'done' | 'failed';
  downloaded: number;
  total: number;
  error: string | null;
}

export interface ConverterBackend {
  /**
   * Looks for ffmpeg + ffprobe (PATH, or the file the user chose). Optional: a backend without it
   * (a check harness) counts as having them.
   */
  ffmpegStatus?(): Promise<FfmpegStatus>;
  /**
   * Native dialog owned by Rust for ffmpeg.exe; null when cancelled. Rejects with `code: text`
   * (`not-ffmpeg`, `no-ffprobe`, `unreadable`) for a file that does not work.
   */
  ffmpegPick?(): Promise<FfmpegStatus | null>;
  /**
   * Downloading ffmpeg after the user agreed (Rust does the transfer: pinned URL and hash).
   * Optional: a backend without it shows only the pick-a-path way.
   */
  ffmpegDownloadInfo?(): Promise<FfmpegDownloadInfo>;
  ffmpegDownloadStart?(): Promise<void>;
  ffmpegDownloadStatus?(): Promise<FfmpegDownloadStatus>;
  ffmpegDownloadCancel?(): Promise<void>;
  /** Native open dialog owned by Rust; null when the user cancels. Rejects with a message for a bad file. */
  pickSource(): Promise<SourceInfo | null>;
  /** A file was dropped on the window. Returns the unsubscribe function. */
  onDrop(handler: (info: SourceInfo | { error: string }) => void): () => void;
  /** Native save dialog owned by Rust (it confirms overwriting). */
  pickOutput(
    suggestedName: string,
    format: ExportFormat,
  ): Promise<{ token: string; name: string; folder: string } | null>;
  /** Size and time before the export starts (model and error: `estimate.ts`). */
  estimate(spec: Omit<ExportSpec, 'output'>): {
    bytes: number;
    seconds: number;
    /** The range file sizes of the measured test pictures fell in (a flat picture is small, a busy one large). */
    bytesLow?: number;
    bytesHigh?: number;
  };
  /**
   * Bytes free on the drive of an output the user picked (`outputToken`) or, without one, on the
   * drive of the folder the save dialog opens in for `format`. `null` when it cannot be told.
   */
  freeSpace(format: ExportFormat, outputToken?: string): Promise<number | null>;
  /** Runs one export; resolves when it is finished, cancelled or failed. Rejected while one runs. */
  start(
    spec: ExportSpec,
    renderer: FrameRenderer,
    onProgress: (p: ExportProgress) => void,
  ): Promise<ExportOutcome>;
  cancel(): Promise<void>;
  /** Show the finished file (or folder) in Explorer. */
  reveal(outputToken: string): Promise<void>;
  /** Forget a source: the preview URL stops working. */
  release(sourceToken: string): Promise<void>;
}

/** The real backend inside the app; the mock only in a dev browser tab opened with `?mock`. */
export function createBackend(): ConverterBackend {
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    return lazyBackend(() => import('./mock-backend').then((m) => m.createMockBackend()));
  }
  return lazyBackend(() => import('./tauri-backend').then((m) => m.createTauriBackend()));
}

/** Loads the implementation on first use so the mock never reaches a production bundle's hot path. */
function lazyBackend(load: () => Promise<ConverterBackend>): ConverterBackend {
  let inner: Promise<ConverterBackend> | null = null;
  const get = (): Promise<ConverterBackend> => (inner ??= load());
  // `estimate` is synchronous in the interface, so the model is imported statically.
  return {
    pickSource: async () => (await get()).pickSource(),
    onDrop(handler) {
      let off: (() => void) | null = null;
      let cancelled = false;
      void get().then((b) => {
        if (!cancelled) off = b.onDrop(handler);
      });
      return () => {
        cancelled = true;
        off?.();
      };
    },
    pickOutput: async (name, format) => (await get()).pickOutput(name, format),
    estimate: (spec) => estimateExport(spec),
    freeSpace: async (format, token) => (await get()).freeSpace(format, token),
    start: async (spec, renderer, onProgress) => (await get()).start(spec, renderer, onProgress),
    cancel: async () => (await get()).cancel(),
    reveal: async (token) => (await get()).reveal(token),
    release: async (token) => (await get()).release(token),
    ffmpegStatus: async () => (await get()).ffmpegStatus?.() ?? { available: true, version: null },
    ffmpegPick: async () => (await get()).ffmpegPick?.() ?? null,
    // A backend without the download rejects: the card then offers only the pick-a-path way.
    ffmpegDownloadInfo: async () => {
      const b = await get();
      if (!b.ffmpegDownloadInfo) throw new Error('download is not supported here');
      return b.ffmpegDownloadInfo();
    },
    ffmpegDownloadStart: async () => {
      const b = await get();
      if (!b.ffmpegDownloadStart) throw new Error('download is not supported here');
      return b.ffmpegDownloadStart();
    },
    ffmpegDownloadStatus: async () => {
      const b = await get();
      if (!b.ffmpegDownloadStatus) throw new Error('download is not supported here');
      return b.ffmpegDownloadStatus();
    },
    ffmpegDownloadCancel: async () => (await get()).ffmpegDownloadCancel?.(),
  };
}
