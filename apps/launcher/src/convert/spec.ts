/** Pure rules shared by the backend, the mock, the estimate and the converter screen. */
import type { ExportErrorCode, ExportFormat } from './backend';

/**
 * Every code the backend (Rust or this folder) can fail with; the screen has a Russian sentence for
 * each (`ex.err.<code>` in `copy.ts`, a test asserts none is missing). `no-space` is raised by the
 * screen itself before an export that cannot fit on the target drive.
 */
export const ERROR_CODES = [
  'busy',
  'invalid-spec',
  'source-gone',
  'source-failed',
  'output-failed',
  'output-locked',
  'output-gone',
  'encoder-failed',
  'no-ffmpeg',
  'shared-memory',
  'renderer-failed',
  'unreadable',
  'not-a-file',
  'unsupported',
  'too-large',
  'no-space',
  'internal',
] as const;

/** The export frame rate as an exact fraction: whole numbers and the NTSC rates (as in Rust). */
export function exactFps(fps: number): { num: number; den: number } {
  for (const [num, den, v] of [
    [24000, 1001, 23.976],
    [30000, 1001, 29.97],
    [60000, 1001, 59.94],
    [120000, 1001, 119.88],
  ] as const) {
    if (Math.abs(fps - v) < 0.0051) return { num, den };
  }
  return { num: Math.round(fps), den: 1 };
}

/** `max(1, round((end - start) * fps))`: the one rule for how many frames an export has. */
export function frameCount(startSec: number, endSec: number, fps: number): number {
  const { num, den } = exactFps(fps);
  const n = Math.round(((endSec - startSec) * num) / den);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/**
 * MP4 (yuv420p) needs even sides: an odd side is cut by one pixel (never grown), so the file is
 * never larger than asked for. Other formats keep the size.
 */
export function normalizeSize(
  format: ExportFormat,
  width: number,
  height: number,
): { width: number; height: number } {
  const w = Math.round(width);
  const h = Math.round(height);
  return format === 'mp4' ? { width: w - (w % 2), height: h - (h % 2) } : { width: w, height: h };
}

/** File extension of a single-file output; null for a folder of frames. */
export function extensionOf(format: ExportFormat): string | null {
  switch (format) {
    case 'mp4':
      return 'mp4';
    case 'prores4444':
      return 'mov';
    case 'gif':
      return 'gif';
    case 'png':
      return 'png';
    case 'jpg':
      return 'jpg';
    case 'png-sequence':
      return null;
  }
}

/** The output is one picture (no frame rate, no sound, no trim). */
export function isStillFormat(format: ExportFormat): boolean {
  return format === 'png' || format === 'jpg';
}

/**
 * The export keeps transparency, so the renderer should produce straight-alpha frames. `alpha`
 * is the choice of a `png` (default: yes); the other formats decide it themselves.
 */
export function formatHasAlpha(format: ExportFormat, alpha?: boolean): boolean {
  if (format === 'png') return alpha ?? true;
  return format === 'prores4444' || format === 'png-sequence';
}

/** An error from the backend: a stable `code` for the screen's own wording, English `message`. */
export class BackendError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
  }
}

/** Splits the `code: text` string the Rust side rejects with. */
export function parseBackendError(raw: unknown): BackendError {
  if (raw instanceof BackendError) return raw;
  const text = raw instanceof Error ? raw.message : String(raw);
  const m = /^([a-z][a-z-]*): ([\s\S]*)$/.exec(text);
  return m ? new BackendError(m[1] ?? 'internal', m[2] ?? '') : new BackendError('internal', text);
}

export function exportErrorCode(code: string): ExportErrorCode {
  return ((ERROR_CODES as readonly string[]).includes(code) ? code : 'internal') as ExportErrorCode;
}
