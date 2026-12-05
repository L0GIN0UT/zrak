/**
 * Export targets in the user's terms ("Reels / TikTok", "для наложения в редакторе") and the pure
 * maths that turns a choice into an `ExportSpec`: sizes, frame rates, trim, frame counts.
 */
import type { ExportFormat, ExportSpec, MediaKind } from '../../convert/backend';
import { safeFileName } from './format';

export type Fit = 'cover' | 'contain';

export type TargetId =
  'reels' | 'youtube' | 'overlay' | 'gif' | 'still' | 'stillAlpha' | 'stillJpg';

export interface Target {
  id: TargetId;
  format: ExportFormat;
  /** Transparent background (alpha output, checkerboard in the preview). */
  alpha: boolean;
  /** How the picture meets the frame by default. */
  fit: Fit;
  /** The container can carry the file's sound. */
  audio: boolean;
  /** File extension of the output, with the dot. */
  ext: string;
}

const VIDEO_TARGETS: readonly Target[] = [
  { id: 'reels', format: 'mp4', alpha: false, fit: 'cover', audio: true, ext: '.mp4' },
  { id: 'youtube', format: 'mp4', alpha: false, fit: 'cover', audio: true, ext: '.mp4' },
  { id: 'overlay', format: 'prores4444', alpha: true, fit: 'contain', audio: true, ext: '.mov' },
  { id: 'gif', format: 'gif', alpha: false, fit: 'cover', audio: false, ext: '.gif' },
];

/** A photo is one picture: no frame rate, no sound, no trim (`isStill`). */
const IMAGE_TARGETS: readonly Target[] = [
  { id: 'still', format: 'png', alpha: false, fit: 'cover', audio: false, ext: '.png' },
  { id: 'stillAlpha', format: 'png', alpha: true, fit: 'contain', audio: false, ext: '.png' },
  { id: 'stillJpg', format: 'jpg', alpha: false, fit: 'cover', audio: false, ext: '.jpg' },
];

/** The longest side of the picture decoded for a photo export (as large as the preview's). */
export const STILL_DECODE_SIDE = 4096;

export function targetsFor(kind: MediaKind): readonly Target[] {
  return kind === 'image' ? IMAGE_TARGETS : VIDEO_TARGETS;
}

export function targetById(kind: MediaKind, id: TargetId): Target {
  const list = targetsFor(kind);
  return list.find((x) => x.id === id) ?? (list[0] as Target);
}

/**
 * The target a freshly opened file starts with: the one that keeps its shape. A vertical or square
 * video starts as Reels / TikTok, a wide one as YouTube, a photo as a plain still.
 */
export function defaultTarget(kind: MediaKind, src?: Dims): Target {
  const list = targetsFor(kind);
  if (kind === 'video' && src && src.width > src.height) {
    return list.find((x) => x.id === 'youtube') ?? (list[0] as Target);
  }
  return list[0] as Target;
}

/** Longest side of "as the file" outputs: an 8K clip is exported as 4K, not as 8K. */
export const MAX_SIDE = 3840;

export interface Dims {
  width: number;
  height: number;
}

/** Even sizes (4:2:0 video needs them), at least 2. */
export function evenDims(width: number, height: number): Dims {
  const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Scales `src` down so its longest side is at most `maxSide` (never up); even numbers. */
export function capDims(src: Dims, maxSide = MAX_SIDE): Dims {
  const long = Math.max(src.width, src.height);
  if (!(long > 0)) return { width: 2, height: 2 };
  const k = long > maxSide ? maxSide / long : 1;
  return evenDims(src.width * k, src.height * k);
}

export interface SizeChoice extends Dims {
  /** Stable key for the select. */
  id: string;
  /** "As the file": its label is not just the numbers. */
  fromSource: boolean;
  /** The file is larger than the choice (the label says "до 4K"). */
  capped: boolean;
  /** A width-only choice (GIF). */
  byWidth: boolean;
}

const fixed = (w: number, h: number): SizeChoice => ({
  id: `${w}x${h}`,
  width: w,
  height: h,
  fromSource: false,
  capped: false,
  byWidth: false,
});

function sourceChoice(src: Dims): SizeChoice {
  const d = capDims(src);
  const capped = Math.max(src.width, src.height) > MAX_SIDE;
  return { id: 'src', ...d, fromSource: true, capped, byWidth: false };
}

function widthChoice(w: number, src: Dims): SizeChoice {
  const aspect = src.width > 0 && src.height > 0 ? src.width / src.height : 16 / 9;
  const h = Math.max(2, Math.round(w / aspect / 2) * 2);
  return { id: `w${w}`, width: w, height: h, fromSource: false, capped: false, byWidth: true };
}

/** Sizes offered for a target, the first one is the default. */
export function sizeChoices(target: Target, src: Dims): SizeChoice[] {
  switch (target.id) {
    case 'reels':
      return [fixed(1080, 1920), fixed(720, 1280), fixed(1080, 1080)];
    case 'youtube':
      return [fixed(1920, 1080), fixed(1280, 720), fixed(3840, 2160)];
    case 'overlay':
      return [sourceChoice(src), fixed(1920, 1080), fixed(1080, 1920)];
    case 'gif':
      return [widthChoice(480, src), widthChoice(320, src), widthChoice(640, src)];
    case 'still':
      return [sourceChoice(src), fixed(1080, 1350), fixed(1920, 1080), fixed(1080, 1920)];
    case 'stillAlpha':
      return [sourceChoice(src), fixed(1920, 1080), fixed(1080, 1920)];
    case 'stillJpg':
      return [sourceChoice(src), fixed(1080, 1350), fixed(1920, 1080), fixed(1080, 1920)];
  }
}

export function findSize(choices: readonly SizeChoice[], id: string): SizeChoice {
  return choices.find((c) => c.id === id) ?? (choices[0] as SizeChoice);
}

/** Frame rates offered for a video target; the file's own rate is among them when it is sane. */
export function fpsChoices(target: Target, sourceFps: number): number[] {
  const base = target.id === 'gif' ? [10, 15, 20] : [24, 30, 60];
  const own = Math.round(sourceFps * 100) / 100;
  const add = own >= 1 && own <= (target.id === 'gif' ? 20 : 60) ? [own] : [];
  return [...new Set([...base, ...add])].sort((a, b) => a - b);
}

export function defaultFps(target: Target, sourceFps: number): number {
  const choices = fpsChoices(target, sourceFps);
  const own = Math.round(sourceFps * 100) / 100;
  if (target.id === 'gif') return choices.includes(own) && own < 15 ? own : 15;
  if (own >= 1 && own <= 60) return own;
  return 30;
}

export type AudioReason = 'none' | 'format' | null;

/** Whether the sound switch can be on, and why not. */
export function audioReason(target: Target, hasAudio: boolean): AudioReason {
  if (!hasAudio) return 'none';
  if (!target.audio) return 'format';
  return null;
}

/** The whole choice of the export panel. */
export interface ExportChoice {
  targetId: TargetId;
  sizeId: string;
  fit: Fit;
  fps: number;
  keepAudio: boolean;
  startSec: number;
  endSec: number;
}

export interface SourceFacts extends Dims {
  token: string;
  kind: MediaKind;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
}

/** The choice a freshly opened file starts with: first target, full length, sound kept if possible. */
export function initialChoice(src: SourceFacts, targetId?: TargetId): ExportChoice {
  const target = targetId ? targetById(src.kind, targetId) : defaultTarget(src.kind, src);
  return {
    targetId: target.id,
    sizeId: (sizeChoices(target, src)[0] as SizeChoice).id,
    fit: target.fit,
    fps: src.kind === 'image' ? 1 : defaultFps(target, src.fps),
    keepAudio: audioReason(target, src.hasAudio) === null,
    startSec: 0,
    endSec: src.kind === 'image' ? 0 : src.durationSec,
  };
}

/** Switching the target resets what belongs to it (size, fit, rate) and keeps the trim. */
export function withTarget(src: SourceFacts, prev: ExportChoice, id: TargetId): ExportChoice {
  const next = initialChoice(src, id);
  return {
    ...next,
    startSec: prev.startSec,
    endSec: prev.endSec,
    keepAudio: next.keepAudio && prev.keepAudio,
  };
}

/** Frames an export of `[start, end]` at `fps` produces (one for a still). */
export function frameCount(startSec: number, endSec: number, fps: number): number {
  const len = endSec - startSec;
  if (!(len > 0) || !(fps > 0)) return 1;
  return Math.max(1, Math.round(len * fps));
}

/** Clamps a trim to the file and keeps at least `minLen` seconds between the edges. */
export function clampTrim(
  startSec: number,
  endSec: number,
  duration: number,
  minLen: number,
): { startSec: number; endSec: number } {
  const dur = Math.max(0, duration);
  const min = Math.min(Math.max(0, minLen), dur);
  const start = Math.min(Math.max(0, startSec), Math.max(0, dur - min));
  const end = Math.min(Math.max(endSec, start + min), dur);
  return { startSec: start, endSec: end };
}

/** Moves one trim edge, keeping the other where it is. */
export function moveTrimEdge(
  edge: 'start' | 'end',
  t: number,
  trim: { startSec: number; endSec: number },
  duration: number,
  minLen: number,
): { startSec: number; endSec: number } {
  const dur = Math.max(0, duration);
  const min = Math.min(Math.max(0, minLen), dur);
  if (edge === 'start') {
    return {
      startSec: Math.min(Math.max(0, t), Math.max(0, trim.endSec - min)),
      endSec: trim.endSec,
    };
  }
  return {
    startSec: trim.startSec,
    endSec: Math.max(Math.min(dur, t), Math.min(dur, trim.startSec + min)),
  };
}

/** Snaps a time to the frame grid of `fps` (a playhead and trim edges land on real frames). */
export function snapToFrame(t: number, fps: number): number {
  if (!(fps > 0)) return Math.max(0, t);
  return Math.max(0, Math.round(t * fps) / fps);
}

export function isTrimmed(c: ExportChoice, duration: number): boolean {
  return c.startSec > 0.0005 || c.endSec < duration - 0.0005;
}

/** The request for the backend (the output token is added when the user has chosen where to save). */
export function buildSpec(src: SourceFacts, c: ExportChoice): Omit<ExportSpec, 'output'> {
  const target = targetById(src.kind, c.targetId);
  const size = findSize(sizeChoices(target, src), c.sizeId);
  const still = src.kind === 'image';
  return {
    source: src.token,
    format: target.format,
    width: size.width,
    height: size.height,
    fps: still ? 1 : c.fps,
    startSec: still ? 0 : c.startSec,
    endSec: still ? 0 : c.endSec,
    keepAudio: !still && c.keepAudio && audioReason(target, src.hasAudio) === null,
    ...(still ? { decodeMaxSide: STILL_DECODE_SIDE } : {}),
    ...(target.format === 'png' ? { alpha: target.alpha } : {}),
  };
}

/** Where the picture ends up relative to the output frame: aspect of the preview box. */
export function outputAspect(size: Dims): number {
  return size.width > 0 && size.height > 0 ? size.width / size.height : 16 / 9;
}

/** Suggested file name for the save dialog: `<stem>_ascii<ext>`, trimmed to a sane length. */
export function suggestedFileName(stem: string, target: Target): string {
  return `${safeFileName(stem, 100)}_ascii${target.ext}`;
}
