/**
 * Size and time of an export before it starts.
 *
 * Model
 *   frames  = round((end - start) * fps)
 *   bytes   = fixed + frames * pixels * bitsPerPixel / 8 + audio       (low / high from the range)
 *   seconds = startup + frames / (fps1080 * (2.07 Mpx / pixels) ^ sizeExponent)
 * The constants were fitted on the engine's own output (crimson preset, symbols charset) of two
 * sources (a busy test pattern and a smooth fractal) at 1280x720, 1920x1080, 1080x1920 and 3840x2160
 * (28 exports of 5 s, `scripts/convert-check.ps1 -Scenario calibrate`, Core i9-14900HX + RTX 4060).
 *
 * Error on those clips (estimate / measured - 1):
 *   time   median about 0 %, worst -15 % .. +23 % (all formats)
 *   bytes  median about 0 %, but the picture decides: the same format varied 2.5x (mp4) to 5x (gif)
 *          between the emptiest and the busiest test clip, so the worst cases were -52 % .. +164 %.
 *          Hence `bytesLow` / `bytesHigh`: the sizes at the lowest and highest bits per pixel measured.
 * Held out (10 s clips, 1080p, busy source): mp4 +5 % / +150 % (portrait, nearly empty grid), ProRes
 * -22 %, PNG 0 %, GIF -42 %; time within 8 %.
 * Time is the whole pipeline (decode, render, read-back, encode) and is dominated by how fast the
 * renderer draws; a slower GPU or a heavier style moves it, so the screen should switch to the live
 * ETA as soon as progress arrives.
 */
import type { ExportFormat, ExportSpec } from './backend';
import { frameCount } from './spec';

export interface FormatModel {
  /** Output bits per pixel per frame (geometric mean over the test clips, and the extremes). */
  bitsPerPixel: number;
  bitsPerPixelLow: number;
  bitsPerPixelHigh: number;
  /** Frames per second the whole pipeline sustains at 1920x1080 (startup excluded). */
  fps1080: number;
  /** Exponent of the slow-down with pixel count: fps = fps1080 * (2.07M / pixels) ^ exponent. */
  sizeExponent: number;
  /** Fixed bytes of the container (headers, index). */
  fixedBytes: number;
}

/** Audio bytes per second kept in the output (AAC 192 kb/s; ProRes carries 16-bit PCM stereo 48 kHz). */
const AUDIO_BYTES_PER_SEC: Partial<Record<ExportFormat, number>> = {
  mp4: 192_000 / 8,
  prores4444: 48_000 * 2 * 2,
};

/** Seconds that do not depend on the length: two process starts, the first frames, the final rename. */
export const STARTUP_SEC = 0.6;

export const MODEL: Record<ExportFormat, FormatModel> = {
  mp4: {
    bitsPerPixel: 0.109,
    bitsPerPixelLow: 0.041,
    bitsPerPixelHigh: 0.206,
    fps1080: 48,
    sizeExponent: 0.69,
    fixedBytes: 40_000,
  },
  prores4444: {
    bitsPerPixel: 15.85,
    bitsPerPixelLow: 11.0,
    bitsPerPixelHigh: 20.4,
    fps1080: 40.7,
    sizeExponent: 0.74,
    fixedBytes: 40_000,
  },
  'png-sequence': {
    bitsPerPixel: 1.297,
    bitsPerPixelLow: 0.66,
    bitsPerPixelHigh: 2.71,
    fps1080: 50.9,
    sizeExponent: 0.64,
    fixedBytes: 0,
  },
  // One picture: the PNG model is the frame-folder one (a frame is the same PNG); JPEG constants come
  // from the "photo" rows of the calibration run (see `bytes` notes above). Time: one frame plus
  // the start-up, the GPU spin-up of the first frame is inside `fps1080`.
  png: {
    bitsPerPixel: 1.297,
    bitsPerPixelLow: 0.66,
    bitsPerPixelHigh: 2.71,
    fps1080: 12,
    sizeExponent: 0.64,
    fixedBytes: 0,
  },
  jpg: {
    bitsPerPixel: 0.35,
    bitsPerPixelLow: 0.15,
    bitsPerPixelHigh: 0.8,
    fps1080: 12,
    sizeExponent: 0.64,
    fixedBytes: 600,
  },
  gif: {
    bitsPerPixel: 1.505,
    bitsPerPixelLow: 0.62,
    bitsPerPixelHigh: 2.81,
    fps1080: 11.8,
    sizeExponent: 0.66,
    fixedBytes: 800,
  },
};

const PIXELS_1080 = 1920 * 1080;

export function estimateExport(spec: Omit<ExportSpec, 'output'>): {
  bytes: number;
  seconds: number;
  bytesLow: number;
  bytesHigh: number;
} {
  const m = MODEL[spec.format];
  const frames = frameCount(spec.startSec, spec.endSec, spec.fps);
  const pixels = Math.max(1, spec.width * spec.height);
  const audioPerSec = AUDIO_BYTES_PER_SEC[spec.format] ?? 0;
  const audio = spec.keepAudio ? Math.max(0, spec.endSec - spec.startSec) * audioPerSec : 0;
  const at = (bpp: number): number =>
    Math.round(m.fixedBytes + (frames * pixels * bpp) / 8 + audio);
  const throughput = m.fps1080 * Math.pow(PIXELS_1080 / pixels, m.sizeExponent);
  return {
    bytes: at(m.bitsPerPixel),
    bytesLow: at(m.bitsPerPixelLow),
    bytesHigh: at(m.bitsPerPixelHigh),
    seconds: STARTUP_SEC + frames / throughput,
  };
}
