import type { MutableEffects } from '@asci/engine';
import { gradeCells } from '../common/mood';
import { INV255, mix32 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { drawSpider, MARK_EYE, MARK_GHOST, MARK_IRIS, MARK_NODE, MARK_PUPIL } from './raster';
import type { SpiderState } from './state';
import {
  AGE_N,
  BODY_COLORS,
  CHANGES,
  DECAY,
  ensureTables,
  INFECTION_COLORS,
  LUT_N,
  PRIM_GLOW,
  PRIM_HALO,
  PRIM_PULSE,
  type SpiderTables,
} from './tables';

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);

function put(colors: Uint8Array, o: number, r: number, g: number, b: number): void {
  const i = o * 3;
  colors[i] = byte(r);
  colors[i + 1] = byte(g);
  colors[i + 2] = byte(b);
}

const tint = (colors: Uint8Array, o: number, c: C.Rgb, k: number): void =>
  put(colors, o, c[0] * k, c[1] * k, c[2] * k);

/** The creature: an even dense texture, white with pink edges, far limbs dimmer; and its eye. */
function bodyCell(t: SpiderTables, surface: ThemeSurface, o: number): void {
  const lum = t.lum[o] as number;
  const mark = t.mark[o] as number;
  const h = t.hash[o] as number;
  const heavy = mark === MARK_NODE || mark === MARK_EYE || mark === MARK_IRIS;
  // one dense glyph weight almost everywhere, so a bar reads as one solid piece
  const w = heavy ? 1 : 0.8;
  surface.glyphs[o] = mark === MARK_PUPIL ? 0 : (t.lut[(w * (LUT_N - 1) + 0.5) | 0] as number);
  const grain = 0.95 + ((h >>> 5) & 15) * 0.005;
  if (mark === MARK_PUPIL) {
    put(surface.colors, o, 0, 0, 0);
  } else if (mark === MARK_IRIS) {
    tint(surface.colors, o, C.BRIGHT_RED, (0.45 + 0.6 * lum) * grain);
  } else if (mark === MARK_GHOST) {
    tint(surface.colors, o, C.BRIGHT_RED, (0.45 + 0.5 * lum) * grain);
  } else {
    const u = ((lum > 1 ? 1 : lum) * 255 + 0.5) | 0;
    put(
      surface.colors,
      o,
      (BODY_COLORS[u * 3] as number) * grain,
      (BODY_COLORS[u * 3 + 1] as number) * grain,
      (BODY_COLORS[u * 3 + 2] as number) * grain,
    );
  }
}

/** The dead-channel field: faint, in word-like clumps, each cell changing only every half minute or so. */
function fieldCell(s: SpiderState, t: SpiderTables, surface: ThemeSurface, o: number): void {
  // the field warms towards crimson near the body
  const tint = (t.glow[o] as number) * 0.25;
  const h = t.hash[o] as number;
  const period = 18 + (h % 29);
  const epoch = Math.floor((s.time + ((h >>> 8) % 997) * 0.05) / period);
  const roll = mix32((h + Math.imul(epoch, 0x9e3779b1)) >>> 0);
  if (roll % 100 < 22) {
    surface.glyphs[o] = 0;
    put(surface.colors, o, 0, 0, 0);
    return;
  }
  surface.glyphs[o] = t.field[(roll >>> 8) % t.field.length] as number;
  const k = 0.55 + ((roll >>> 20) & 255) * INV255 * 0.6;
  const f = C.FIELD_COLOR;
  const d = C.CRIMSON;
  put(
    surface.colors,
    o,
    f[0] * k + (d[0] - f[0]) * tint,
    f[1] * k + (d[1] - f[1]) * tint,
    f[2] * k + (d[2] - f[2]) * tint,
  );
}

/** A contaminated cell; returns false when too little is left to replace the field glyph. */
function infectedCell(
  s: SpiderState,
  t: SpiderTables,
  surface: ThemeSurface,
  o: number,
  i: number,
): boolean {
  const field = s.field;
  let age = ((s.time - (field.since[i] as number)) * C.AGE_HZ) | 0;
  if (age >= AGE_N) return false;
  if (age < 0) age = 0;
  const level = (field.level[i] as number) * (DECAY[age] as number);
  if (level < C.LEVEL_CUT) return false;
  const h = t.hash[o] as number;
  const line = field.kind[i] === 1;
  // a healing blot thins out cell by cell instead of fading as one patch
  if (!line && (h >>> 16) % 1000 > level * 1000 + 50) return false;
  const changes = ((CHANGES[age] as number) + ((h >>> 4) & 15) / 16) | 0;
  if (line) {
    surface.glyphs[o] = t.strokes[(h >>> 9) % t.strokes.length] as number;
  } else {
    surface.glyphs[o] = t.scramble[((h >>> 6) + changes * 7) % t.scramble.length] as number;
  }
  const u = ((level > 1 ? 1 : level) * 255 + 0.5) | 0;
  const k = 0.72 + ((h >>> 24) & 63) / 140;
  put(
    surface.colors,
    o,
    (INFECTION_COLORS[u * 3] as number) * k,
    (INFECTION_COLORS[u * 3 + 1] as number) * k,
    (INFECTION_COLORS[u * 3 + 2] as number) * k,
  );
  return true;
}

/**
 * The crimson light around the spider: a solid halo hugging it (no random holes, so it cannot
 * shimmer), scattered glyphs further out. Returns false where the field shows through.
 */
function glowCell(t: SpiderTables, surface: ThemeSurface, o: number): boolean {
  const glow = t.glow[o] as number;
  const prim = t.prim;
  const pulse = prim[PRIM_PULSE] as number;
  const out = (1 - glow) * (prim[PRIM_GLOW] as number);
  const halo = out / (prim[PRIM_HALO] as number);
  // a loud glow runs hotter
  const hot = pulse > 1.2 ? Math.min(1, pulse - 1.2) : 0;
  if (halo < 1) {
    const w = 0.5 - 0.26 * halo;
    surface.glyphs[o] = t.lut[(w * (LUT_N - 1) + 0.5) | 0] as number;
    // pink against the white, smoky dark red further out
    const near = C.HALO_NEAR;
    const far = C.HALO_FAR;
    const m = halo < 0.2 ? 0 : halo > 0.65 ? 1 : (halo - 0.2) / 0.45;
    const k = (0.92 - 0.45 * halo) * (0.82 + 0.18 * pulse) + 0.2 * hot;
    put(
      surface.colors,
      o,
      (near[0] + (far[0] - near[0]) * m) * k,
      (near[1] + (far[1] - near[1]) * m) * k,
      (near[2] + (far[2] - near[2]) * m) * k,
    );
    return true;
  }
  const h = t.hash[o] as number;
  if ((h % 1000) * 0.001 > glow * glow * 0.42 * pulse) return false;
  surface.glyphs[o] = t.scramble[(h >>> 11) % t.scramble.length] as number;
  const k = (0.2 + 0.7 * glow * glow) * pulse;
  const a = C.CRIMSON;
  const b = C.BRIGHT_RED;
  put(
    surface.colors,
    o,
    (a[0] + (b[0] - a[0]) * hot) * k,
    (a[1] + (b[1] - a[1]) * hot) * k,
    (a[2] + (b[2] - a[2]) * hot) * k,
  );
  return true;
}

function drawRow(s: SpiderState, t: SpiderTables, surface: ThemeSurface, r: number): void {
  const { cols } = surface;
  for (let c = 0; c < cols; c++) {
    const o = r * cols + c;
    const lum = t.lum[o] as number;
    if (lum > 0.05) {
      bodyCell(t, surface, o);
      continue;
    }
    const out = (1 - (t.glow[o] as number)) * (t.prim[PRIM_GLOW] as number);
    // the halo lies over the trail, the scattered glow under it
    if (out < (t.prim[PRIM_HALO] as number) && glowCell(t, surface, o)) continue;
    const i = t.map[o] as number;
    if (i >= 0 && infectedCell(s, t, surface, o, i)) continue;
    if ((t.glow[o] as number) > 0 && glowCell(t, surface, o)) continue;
    fieldCell(s, t, surface, o);
  }
}

function setEffects(s: SpiderState, fx: MutableEffects): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = C.DEFAULT_SPLIT_CELLS;
  if (s.clickAge < 0) return;
  const frame = Math.floor(s.clickAge / C.FRAME + 1e-6);
  if (frame >= C.CLICK_FRAMES) return;
  const level = 1 - frame / C.CLICK_FRAMES;
  fx.seed = s.clickSerial * 16 + frame;
  fx.tear = C.CLICK_TEAR * level;
  fx.split = C.CLICK_SPLIT * level;
  fx.scan = C.CLICK_SCAN * level;
  fx.splitCells = C.CLICK_CELLS;
}

export function renderSpider(s: SpiderState, surface: ThemeSurface, fx: MutableEffects): void {
  const t = ensureTables(s.tables, s.seed, surface);
  s.tables = t;
  drawSpider(s, t);
  t.prim[PRIM_PULSE] = 1 + 1.1 * s.audio.bass + 0.35 * s.audio.loud + 0.2 * s.mood.load;
  for (let r = 0; r < surface.rows; r++) drawRow(s, t, surface, r);
  setEffects(s, fx);
  gradeCells(surface.glyphs, surface.colors, surface.cols * surface.rows, s.mood.day, s.mood.warm);
}
