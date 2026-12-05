/**
 * What may cross between the launcher and a code theme running in its sandbox (see
 * `public/zrak-sandbox/bridge.js`). Pure. Everything that comes back from the frame is untrusted:
 * these functions check the shape, the sizes, the glyph range and the numbers, and produce plain
 * values the renderer can take. Anything else is a failure of the scene, never a crash.
 */
import type { ThemeInput, ThemeReaction } from '@asci/themes';

export const MAX_SOURCE_BYTES = 512 * 1024;
export const GRID_MAX = Object.freeze({ cols: 320, rows: 160 });
const MAX_CHARSET = 128;
const MAX_TEXT = 300;
const WEIGHTS = [400, 500, 600, 700] as const;
export type SceneWeight = (typeof WEIGHTS)[number];

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };
const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const no = (reason: string): Checked<never> => ({ ok: false, reason });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Text from the sandbox, fit to show: no control characters, no markup meaning, short. */
export function sanitizeMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : 'the code failed';
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT)}\u2026` : clean || 'the code failed';
}

/** What a theme declares about its drawing, as the launcher accepts it. */
export interface SceneMeta {
  name: string;
  cols: number;
  rows: number;
  /** Printable ASCII only: the font the app bundles covers that. */
  charset: string;
  fontWeight: SceneWeight;
  cellAspect: number;
  background: readonly [number, number, number] | null;
  step: number;
}

export function parseMeta(raw: unknown): Checked<SceneMeta> {
  if (!isObj(raw)) return no('the theme did not describe itself');
  const { cols, rows, charset, fontWeight, cellAspect, background, step, name } = raw;
  if (!Number.isInteger(cols) || !Number.isInteger(rows))
    return no('the grid is not whole numbers');
  const c = cols as number;
  const r = rows as number;
  if (c < 1 || r < 1 || c > GRID_MAX.cols || r > GRID_MAX.rows) {
    return no(`the grid must be at most ${GRID_MAX.cols} × ${GRID_MAX.rows}`);
  }
  if (typeof charset !== 'string' || charset.length < 2 || charset.length > MAX_CHARSET) {
    return no('the charset must be 2 to 128 characters');
  }
  if (!/^[ -~]+$/.test(charset)) return no('the charset must be printable ASCII');
  const weight = WEIGHTS.find((w) => w === fontWeight);
  if (weight === undefined) return no('the font weight must be 400, 500, 600 or 700');
  const aspect = cellAspect === undefined ? 2 / 3 : cellAspect;
  if (!finite(aspect) || aspect < 0.2 || aspect > 2) return no('the cell aspect is out of range');
  let bg: SceneMeta['background'] = null;
  if (background !== undefined && background !== null) {
    const ch = Array.isArray(background) ? (background as unknown[]) : [];
    const [br, bgc, bb] = ch;
    const valid = (v: unknown): v is number =>
      Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255;
    if (ch.length !== 3 || !valid(br) || !valid(bgc) || !valid(bb))
      return no('the background is not a colour');
    bg = [br, bgc, bb];
  }
  if (!finite(step) || step < 1 / 240 || step > 0.5) return no('the step must be 1/240 to 0.5 s');
  return ok({
    name: typeof name === 'string' ? sanitizeMessage(name).slice(0, 60) : 'Scene',
    cols: c,
    rows: r,
    charset,
    fontWeight: weight,
    cellAspect: aspect,
    background: bg,
    step,
  });
}

/** The effect levels of a frame, clamped; the same fields as the engine's `Effects`. */
export interface SceneEffects {
  tear: number;
  split: number;
  scan: number;
  seed: number;
  splitCells: number;
}

/** A checked frame: buffers of exactly the grid's size, every glyph a real glyph. */
export interface SceneFrame {
  glyphs: Uint16Array;
  colors: Uint8Array;
  effects: SceneEffects;
}

export interface FrameExpectation {
  seq: number;
  cols: number;
  rows: number;
  /** Number of glyphs the ramp has (valid indices are `0 .. glyphCount - 1`). */
  glyphCount: number;
}

export function parseFrame(raw: unknown, want: FrameExpectation): Checked<SceneFrame> {
  if (!isObj(raw)) return no('the frame is not an object');
  if (raw['seq'] !== want.seq) return no('the frame answers a different request');
  const { glyphs, colors, effects } = raw;
  const cells = want.cols * want.rows;
  if (!(glyphs instanceof ArrayBuffer) || glyphs.byteLength !== cells * 2) {
    return no('the glyph buffer has the wrong size');
  }
  if (!(colors instanceof ArrayBuffer) || colors.byteLength !== cells * 3) {
    return no('the colour buffer has the wrong size');
  }
  const g = new Uint16Array(glyphs);
  for (let i = 0; i < g.length; i++) {
    if ((g[i] as number) >= want.glyphCount) return no('a cell holds a glyph that does not exist');
  }
  if (!isObj(effects)) return no('the effects are missing');
  const level = (v: unknown): number => (finite(v) ? clamp(v, 0, 1) : 0);
  const seed = finite(effects['seed']) ? Math.floor(effects['seed']) >>> 0 : 0;
  const cellsApart = finite(effects['splitCells']) ? clamp(effects['splitCells'], 0, 8) : 0.75;
  return ok({
    glyphs: g,
    colors: new Uint8Array(colors),
    effects: {
      tear: level(effects['tear']),
      split: level(effects['split']),
      scan: level(effects['scan']),
      seed,
      splitCells: cellsApart,
    },
  });
}

/** The three messages a frame may send. */
export type FromFrame =
  | { t: 'ready'; meta: unknown }
  | { t: 'frame'; raw: Record<string, unknown> }
  | { t: 'error'; message: string };

export function parseFromFrame(raw: unknown): FromFrame | null {
  if (!isObj(raw)) return null;
  if (raw['t'] === 'ready') return { t: 'ready', meta: raw['meta'] };
  if (raw['t'] === 'frame') return { t: 'frame', raw };
  if (raw['t'] === 'error') return { t: 'error', message: sanitizeMessage(raw['message']) };
  return null;
}

/**
 * The input a scene gets: only what its manifest declares, as plain clamped numbers; everything
 * else is the neutral value, so a scene cannot see what it did not announce.
 */
export function buildSceneInput(input: ThemeInput, reacts: readonly ThemeReaction[]): ThemeInput {
  const has = (r: ThemeReaction): boolean => reacts.includes(r);
  const unit = (v: unknown): number => (finite(v) ? clamp(v, 0, 1) : 0);
  const axis = (v: unknown): number => (finite(v) ? clamp(v, -4, 4) : 0);
  const bands: number[] = [];
  if (has('audio') && input.audioBands) {
    for (let i = 0; i < Math.min(32, input.audioBands.length); i++)
      bands.push(unit(input.audioBands[i]));
  }
  const out: {
    -readonly [K in keyof ThemeInput]: ThemeInput[K];
  } = {
    pointerX: has('pointer') ? axis(input.pointerX) : 0,
    pointerY: has('pointer') ? axis(input.pointerY) : 0,
    pointerDown: has('click') && input.pointerDown === true,
    clicks: has('click') && finite(input.clicks) ? clamp(Math.floor(input.clicks), 0, 2 ** 31) : 0,
    audioLevel: has('audio') ? unit(input.audioLevel) : 0,
    typingRate: has('typing') ? unit(input.typingRate) : 0,
  };
  if (has('audio') && bands.length > 0) out.audioBands = bands;
  if (has('time') && finite(input.dayPhase)) out.dayPhase = unit(input.dayPhase);
  if (has('load') && finite(input.load)) out.load = unit(input.load);
  return out;
}
