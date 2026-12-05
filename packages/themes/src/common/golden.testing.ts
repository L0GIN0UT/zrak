import type { MutableEffects } from '@asci/engine';
import { runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import type { InputScript, ThemeDefinition } from '../types';

/**
 * Golden frames: a digest of everything a theme draws (glyphs, colours and the five effect levels).
 * A performance change must keep every digest identical; a look change updates the table on purpose.
 */

/** One recorded frame: the script run for `t` seconds on a `cols` x `rows` surface with `seed`. */
export type GoldenFrame = readonly [
  script: string,
  t: number,
  cols: number,
  rows: number,
  seed: number,
  digest: string,
];

const hex = (n: number): string => n.toString(16).padStart(8, '0');

/** 64-bit digest (two independent 32-bit multiplicative hashes) of the cell buffers and the effects. */
export function cellDigest(
  glyphs: ArrayLike<number>,
  colors: ArrayLike<number>,
  fx: MutableEffects,
): string {
  let a = 2166136261;
  let b = 0x811c9dc5 ^ 0x5bd1e995;
  const feed = (v: number): void => {
    a = Math.imul(a ^ v, 16777619) >>> 0;
    b = Math.imul(b + v + 0x9e3779b9, 0x85ebca6b) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  };
  for (let i = 0; i < glyphs.length; i++) feed(glyphs[i] as number);
  for (let i = 0; i < colors.length; i++) feed(colors[i] as number);
  // Effect levels are doubles: feed their exact bits.
  const view = new DataView(new ArrayBuffer(8));
  for (const level of [fx.tear, fx.split, fx.scan, fx.seed, fx.splitCells]) {
    view.setFloat64(0, level);
    feed(view.getUint32(0));
    feed(view.getUint32(4));
  }
  return hex(a) + hex(b);
}

/** Digest of the frame a script produces after `t` seconds (the deterministic mode of the runner). */
export function frameDigest<S>(
  theme: ThemeDefinition<S>,
  script: InputScript,
  seed: number,
  t: number,
  grid: { cols: number; rows: number },
): string {
  const runner = runScript(theme, seed, script, t);
  const surface = makeSurface(theme, grid);
  const fx = makeEffects();
  runner.render(surface, fx);
  return cellDigest(surface.glyphs, surface.colors, fx);
}
