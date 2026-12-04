import { DEFAULT_EFFECTS } from '@asci/engine';
import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import * as K from './constants';
import { EYE_SCRIPTS, eyeTheme, formatEyeReadout, pupilOffsetX, pupilOffsetY } from './index';
import { irisFrameInto, type EyeState, type IrisFrame } from './state';

const STEP = eyeTheme.step;
const { cols, rows } = eyeTheme.grid;
const ASPECT = eyeTheme.cellAspect ?? 0.7;

type Runner = ThemeRunner<EyeState>;

/** Runs a script step by step and calls `each` after every step. */
function trace(
  script: InputScript,
  until: number,
  each: (r: Runner, t: number) => void,
  seed = 1,
): Runner {
  const r = createThemeRunner(eyeTheme, seed);
  const n = Math.round(until / STEP);
  for (let i = 0; i < n; i++) {
    r.advance((i + 1) * STEP, script(i * STEP));
    each(r, r.time);
  }
  return r;
}

function drawn(r: Runner) {
  const surface = makeSurface(eyeTheme);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

const script = (name: string): InputScript => EYE_SCRIPTS[name] as InputScript;
const isRed = (c: Uint8Array, i: number) => (c[i * 3] ?? 0) - (c[i * 3 + 1] ?? 0) > 40;
const isWhite = (c: Uint8Array, i: number) =>
  (c[i * 3] ?? 0) > 200 && (c[i * 3 + 1] ?? 0) > 200 && (c[i * 3 + 2] ?? 0) > 200;

describe('eye theme', () => {
  it('threat rises monotonically as the pointer approaches the pupil', () => {
    const samples: number[] = [];
    trace(script('approach'), 3, (r) => samples.push(r.state.threat));
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i] as number).toBeGreaterThanOrEqual((samples[i - 1] as number) - 1e-9);
    }
    expect(samples[0]).toBeLessThan(0.02);
    expect(samples[samples.length - 1]).toBeGreaterThan(0.95);
  });

  it('reddens only the iris annulus: spokes and pink grow, white thins, the sclera is unchanged', () => {
    const r = runScript(eyeTheme, 1, script('approach'), 2.2); // on the eye, calm
    expect(r.state.phase).toBe('calm');
    const counts = (threat: number) => {
      r.state.threat = threat;
      r.state.pupil = 1;
      const { surface } = drawn(r);
      const { glyphs, colors } = surface;
      const pc = cols / 2 + pupilOffsetX(r.state.yaw, r.state.pitch) / ASPECT;
      const pr = rows * 0.5 + pupilOffsetY(r.state.pitch);
      let ink = 0;
      let red = 0;
      let white = 0;
      let sclera = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          if (!glyphs[i]) continue;
          const d = Math.hypot((x + 0.5 - pc) * ASPECT, y + 0.5 - pr);
          if (d > K.PUPIL_R + 1.5 && d < K.IRIS_R - K.RING_W - 1) {
            ink++;
            if (isRed(colors, i)) red++;
            else if (isWhite(colors, i)) white++;
          }
          const dx = Math.abs(x + 0.5 - cols / 2) * ASPECT;
          if (dx > 36 && dx < 46 && Math.abs(y + 0.5 - rows * 0.5) < 8 && isRed(colors, i))
            sclera++;
        }
      }
      return { ink, red, white, sclera };
    };
    const rest = counts(0);
    const full = counts(1);
    expect(rest.ink).toBeGreaterThan(900);
    expect(full.red).toBeGreaterThanOrEqual(1.6 * rest.red);
    expect(rest.red / rest.ink).toBeLessThan(0.5);
    // At full threat the iris is mostly red/pink, with the white lattice still showing.
    expect(full.red / full.ink).toBeGreaterThan(0.6);
    expect(full.red / full.ink).toBeLessThan(0.85);
    expect(full.white).toBeGreaterThan(0.04 * full.ink);
    expect(full.white).toBeLessThanOrEqual(rest.white * 0.5);
    expect(full.sclera).toBe(rest.sclera);
  });

  it('contracts the pupil with threat', () => {
    const far = runScript(eyeTheme, 1, script('rest'), 1.5).state.pupil;
    const near = runScript(eyeTheme, 1, script('approach'), 2.2).state.pupil;
    expect(far).toBeGreaterThan(1.05);
    expect(near).toBeLessThan(0.8);
    expect(near).toBeGreaterThan(0.7);
  });

  it('follows a step in the pointer without overshoot and settles within 0.35 s', () => {
    const stepAt = 0.5;
    const goal = 0.8 * K.YAW_MAX;
    const yaws: number[] = [];
    const input = (t: number) => ({ ...NEUTRAL_INPUT, pointerX: t < stepAt ? 0 : 0.8 });
    trace(input, 1.2, (r) => yaws.push(r.state.yaw));
    const at = (t: number) => yaws[Math.round(t / STEP) - 1] as number;
    for (let i = 1; i < yaws.length; i++) {
      expect(yaws[i] as number).toBeLessThanOrEqual(goal + 1e-9);
      expect(yaws[i] as number).toBeGreaterThanOrEqual((yaws[i - 1] as number) - 1e-9);
    }
    expect(at(stepAt + 0.1)).toBeLessThan(goal * 0.9); // eased, not snapping
    expect(Math.abs(at(stepAt + 0.35) - goal)).toBeLessThan(goal * 0.02);
  });

  it('rest: two frames one second apart outside a blink are identical, with no effects', () => {
    const a = drawn(runScript(eyeTheme, 1, script('rest'), 0.6));
    const b = drawn(runScript(eyeTheme, 1, script('rest'), 1.6));
    expect(a.surface.glyphs).toEqual(b.surface.glyphs);
    expect(a.surface.colors).toEqual(b.surface.colors);
    expect(a.fx).toEqual(DEFAULT_EFFECTS);
  });

  it('is a dense picture: 38-50 % of the cells carry a glyph at rest and on the eye', () => {
    for (const [name, t] of [
      ['rest', 1.5],
      ['approach', 2.2],
    ] as const) {
      const { glyphs } = drawn(runScript(eyeTheme, 1, script(name), t)).surface;
      let inked = 0;
      for (const g of glyphs) if (g !== 0) inked++;
      expect(inked / glyphs.length).toBeGreaterThanOrEqual(0.38);
      expect(inked / glyphs.length).toBeLessThanOrEqual(0.5);
    }
  });

  it('keeps the top rows mostly empty and the pupil black', () => {
    const { surface } = drawn(runScript(eyeTheme, 1, script('pose-threat'), 1.5));
    let top = 0;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < cols; x++) if (surface.glyphs[y * cols + x]) top++;
    expect(top / (8 * cols)).toBeLessThan(0.1);
    // The centre of the pupil holds no glyph other than the small glint above its centre.
    const r = runScript(eyeTheme, 1, script('pose-threat'), 1.5);
    const pc = Math.round(cols / 2 + pupilOffsetX(r.state.yaw, r.state.pitch) / ASPECT);
    const pr = Math.round(rows * 0.5 + pupilOffsetY(r.state.pitch));
    expect(surface.glyphs[(pr + 3) * cols + pc]).toBe(0);
    expect(surface.glyphs[pr * cols + pc + 5]).toBe(0);
  });

  it('limbal ring: a dark arc between iris and sclera wherever the ring is inside the opening', () => {
    // The ring is empty by construction; what must not happen is the iris or sclera next to it
    // being thinned away (then the ring would only look empty because everything is).
    for (const name of ['pose-calm', 'pose-up', 'pose-threat'] as const) {
      const r = runScript(eyeTheme, 1, script(name), 1.5);
      const { glyphs } = drawn(r).surface;
      const tb = r.state.tables as NonNullable<typeof r.state.tables>;
      const f = irisFrameInto({ ix: 0, iy: 0, sx: 1, sy: 1 }, r.state.yaw, r.state.pitch);
      const mid = K.IRIS_R - K.RING_W / 2;
      /** Cell at radius `rad` (iris frame) and angle `a`; null when outside the opening. */
      const probe = (rad: number, a: number): number | null => {
        const ud = f.ix + rad * f.sx * Math.cos(a);
        const yd = K.GRID.rows * K.CENTRE_ROW + f.iy + rad * f.sy * Math.sin(a);
        const c = Math.floor(cols / 2 + ud / ASPECT);
        const y = Math.floor(yd);
        if (c < 0 || c >= cols || y < 0 || y >= rows) return null;
        const up = tb.upNow[c] as number;
        const lo = tb.loNow[c] as number;
        if (!((tb.upRest[c] as number) < (tb.loRest[c] as number))) return null;
        if (yd < up + K.LID_SOFT || yd > lo - K.LID_SOFT) return null;
        return y * cols + c;
      };
      let inside = 0;
      let covered = 0;
      for (let k = 0; k < 360; k++) {
        const a = (k / 360) * Math.PI * 2;
        const ring = probe(mid, a);
        const inner = probe(mid - 2.6, a);
        const outer = probe(mid + 3.2, a);
        if (ring === null || inner === null || outer === null) continue;
        inside++;
        expect(glyphs[ring], `${name} ring at ${k} deg`).toBe(0);
        if (glyphs[inner] !== 0 && glyphs[outer] !== 0) covered++;
      }
      expect(inside, name).toBeGreaterThan(60);
      expect(
        covered / inside,
        `${name}: iris and sclera inked beside the ring`,
      ).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('the ring is a continuous arc 2-4 cells wide on both sides of the iris at rest', () => {
    const r = runScript(eyeTheme, 1, script('pose-threat'), 1.5);
    const { glyphs } = drawn(r).surface;
    const f = irisFrameInto({ ix: 0, iy: 0, sx: 1, sy: 1 }, r.state.yaw, r.state.pitch);
    const row = Math.floor(K.GRID.rows * K.CENTRE_ROW + f.iy);
    const mid = K.IRIS_R - K.RING_W / 2;
    for (const dir of [-1, 1]) {
      const x0 = Math.floor(cols / 2 + (f.ix + dir * mid * f.sx) / ASPECT);
      expect(glyphs[row * cols + x0], `ring cell at side ${dir}`).toBe(0);
      let width = 1;
      for (let x = x0 - 1; x > 0 && glyphs[row * cols + x] === 0; x--) width++;
      for (let x = x0 + 1; x < cols && glyphs[row * cols + x] === 0; x++) width++;
      expect(width).toBeGreaterThanOrEqual(2);
      expect(width).toBeLessThanOrEqual(4);
    }
  });

  it('spokes lengthen with threat and the rim of the iris stays white', () => {
    const r = runScript(eyeTheme, 1, script('pose-threat'), 1.5);
    const reaches: number[][] = [];
    const share: number[] = [];
    for (const th of [0, 0.25, 0.5, 0.75, 1]) {
      r.state.threat = th;
      r.state.pupil = 1.1 + (K.PUPIL_NEAR - 1.1) * th;
      const { surface } = drawn(r);
      const tb = r.state.tables as NonNullable<typeof r.state.tables>;
      reaches.push(Array.from(tb.spokeReach));
      // Outermost 10 % of the annulus: share of inked cells that are not red or pink.
      const f: IrisFrame = irisFrameInto(
        { ix: 0, iy: 0, sx: 1, sy: 1 },
        r.state.yaw,
        r.state.pitch,
      );
      const pcx = pupilOffsetX(r.state.yaw, r.state.pitch);
      const pcy = pupilOffsetY(r.state.pitch);
      const dx = (pcx - f.ix) / f.sx;
      const dy = (pcy - f.iy) / f.sy;
      const pupilR = K.PUPIL_R * r.state.pupil;
      let outer = 0;
      let notRed = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          if (!surface.glyphs[i]) continue;
          const px = ((x + 0.5 - cols / 2) * ASPECT - f.ix) / f.sx;
          const py = (y + 0.5 - rows * 0.5 - f.iy) / f.sy;
          const ri = Math.hypot(px, py);
          if (ri >= K.IRIS_R - K.RING_W) continue;
          const proj = (px * dx + py * dy) / (ri || 1);
          const rim =
            proj + Math.sqrt(Math.max(0, proj * proj - dx * dx - dy * dy + pupilR * pupilR));
          if (ri < rim) continue;
          if ((ri - rim) / (K.IRIS_R - K.RING_W - rim) <= 0.9) continue;
          outer++;
          if (!isRed(surface.colors, i)) notRed++;
        }
      }
      share.push(notRed / Math.max(1, outer));
    }
    for (let j = 1; j < reaches.length; j++) {
      for (let k = 0; k < K.SPOKES; k++) {
        expect((reaches[j] as number[])[k] as number).toBeGreaterThanOrEqual(
          (reaches[j - 1] as number[])[k] as number,
        );
      }
    }
    const rest = reaches[0] as number[];
    const full = reaches[reaches.length - 1] as number[];
    expect(Math.max(...rest)).toBeLessThanOrEqual(0.7);
    expect(Math.min(...full)).toBeGreaterThanOrEqual(0.9);
    for (const v of share) expect(v).toBeGreaterThanOrEqual(0.5);
  });

  it('blinks every 2.5 s for 0.23 s: 2 closing, 3 closed, 2 opening frames, bottom stroke noise', () => {
    const onsets: number[] = [];
    let blinkSteps = 0;
    let closedSteps = 0;
    let prev = 'calm';
    let sawMiddle = false;
    let noise = 0;
    const barOf = () => makeSurface(eyeTheme).chars.indexOf('|');
    trace(script('rest'), 13, (r, t) => {
      const s = r.state;
      if (s.phase === 'blink' && prev !== 'blink') onsets.push(t);
      if (s.phase === 'blink') {
        blinkSteps++;
        if (s.lidOpen === 0) closedSteps++;
        if (s.lidOpen > 0.1 && s.lidOpen < 0.9) sawMiddle = true;
        if (s.lidOpen === 0 && noise === 0) {
          const { glyphs } = drawn(r).surface;
          const bar = barOf();
          for (let y = rows - 11; y < rows; y++) {
            for (let x = 0; x < cols; x++) if (glyphs[y * cols + x] === bar) noise++;
          }
        }
      }
      prev = s.phase;
    });
    expect(onsets.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < onsets.length; i++) {
      const period = (onsets[i] as number) - (onsets[i - 1] as number);
      expect(period).toBeGreaterThan(2.3);
      expect(period).toBeLessThan(2.7);
    }
    expect((blinkSteps * STEP) / onsets.length).toBeCloseTo(7 / 30, 1);
    expect((closedSteps * STEP) / onsets.length).toBeCloseTo(0.1, 1);
    expect(sawMiddle).toBe(true);
    expect(noise).toBeGreaterThan(20);
  });

  it('the upper lid does most of the travel in a blink', () => {
    // Half-closed (lidOpen 0.5): the opening shrinks by 0.8 of its half from above, 0.2 from below.
    const r = runScript(eyeTheme, 1, script('pose-threat'), 1.0);
    const snap = (open: number) => {
      r.state.lidOpen = open;
      const { surface } = drawn(r);
      return { g: surface.glyphs.slice(), c: surface.colors.slice() };
    };
    const full = snap(1);
    const half = snap(0.5);
    let above = 0;
    let below = 0;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        if (full.g[i] === half.g[i] && full.c[i * 3] === half.c[i * 3]) continue;
        if (y < rows * 0.5) above++;
        else below++;
      }
    }
    expect(above).toBeGreaterThan(below * 1.8);
  });

  it('click far from the eye: a 0.23 s burst with split and tears, no lid movement', () => {
    let burstSteps = 0;
    let fxSteps = 0;
    let lidMin = 1;
    let pupilMin = 9;
    let fxAfter = 0;
    let pupilStart = 0;
    trace(script('click-far'), 2.0, (r, t) => {
      const s = r.state;
      if (t > 0.9 && t < 1.0) pupilStart = s.pupil;
      if (s.phase === 'burst') {
        burstSteps++;
        lidMin = Math.min(lidMin, s.lidOpen);
        pupilMin = Math.min(pupilMin, s.pupil);
      }
      if (t > 0.95 && t < 1.5) {
        const { fx } = drawn(r);
        if (fx.tear > 0 || fx.split > 0) fxSteps++;
        else if (
          t > 1.3 &&
          (fx.tear !== 0 ||
            fx.split !== 0 ||
            fx.scan !== 0 ||
            fx.splitCells !== DEFAULT_EFFECTS.splitCells)
        )
          fxAfter++;
      }
    });
    expect(burstSteps * STEP).toBeGreaterThan(0.2);
    expect(burstSteps * STEP).toBeLessThan(0.27);
    expect(fxSteps * STEP).toBeGreaterThan(0.2);
    expect(fxSteps * STEP).toBeLessThan(0.27);
    expect(fxAfter).toBe(0);
    expect(lidMin).toBe(1);
    expect(pupilMin).toBeLessThan(pupilStart - 0.02);
  });

  it('click on the eye: overdrive with a lid slam, a squint and a return to calm with no effects', () => {
    const log: string[] = [];
    let prev = '';
    let slamMin = 1;
    let squintLid = 0;
    let pupilOd = 9;
    let thrMin = 1;
    let odFx = 0;
    let odStart = 0;
    const r = trace(script('click-eye'), 3.4, (rr, t) => {
      const s = rr.state;
      if (s.phase !== prev) {
        log.push(s.phase);
        if (s.phase === 'overdrive') odStart = t;
        prev = s.phase;
      }
      if (s.phase === 'overdrive') {
        slamMin = Math.min(slamMin, s.lidOpen);
        pupilOd = Math.min(pupilOd, s.pupil);
        thrMin = Math.min(thrMin, s.threat);
        if (s.phaseTime > 0.14 && s.phaseTime < 0.2) {
          const { fx } = drawn(rr);
          if (fx.tear > 0.1 && fx.split > 0.9) odFx++;
        }
      }
      if (s.phase === 'squint' && s.phaseTime > 0.1 && s.phaseTime < 0.3) squintLid = s.lidOpen;
    });
    expect(log.slice(0, 3)).toEqual(['calm', 'overdrive', 'squint']);
    expect(log.filter((p) => p === 'blink' || p === 'burst')).toEqual([]);
    expect(odStart).toBeGreaterThan(2.0);
    expect(odStart).toBeLessThan(2.05);
    expect(slamMin).toBeLessThan(0.3);
    expect(squintLid).toBeGreaterThan(0.55);
    expect(squintLid).toBeLessThan(0.65);
    expect(pupilOd).toBeLessThan(0.62);
    expect(thrMin).toBeGreaterThan(0.95);
    expect(odFx).toBeGreaterThan(0);
    expect(log[log.length - 1]).toBe('calm');
    expect(r.state.phase).toBe('calm');
    expect(r.state.lidOpen).toBe(1);
    expect(drawn(r).fx).toEqual(DEFAULT_EFFECTS);
  });

  it('overdrive lasts 0.4 s and ends its effects abruptly', () => {
    let steps = 0;
    let last = 0;
    trace(script('click-eye'), 3.0, (r, t) => {
      if (r.state.phase === 'overdrive') {
        const { fx } = drawn(r);
        if (fx.tear > 0 && fx.split > 0) steps++;
        last = t;
      }
    });
    expect(steps * STEP).toBeGreaterThan(0.36);
    expect(steps * STEP).toBeLessThan(0.44);
    expect(last).toBeGreaterThan(2.3);
  });

  it('poke: the scheduled blink becomes an overdrive, once per blink period', () => {
    const starts: number[] = [];
    const phases = new Set<string>();
    let prev = 'calm';
    trace(script('poke'), 8, (r, t) => {
      const p = r.state.phase;
      phases.add(p);
      if (p === 'overdrive' && prev !== 'overdrive') starts.push(t);
      prev = p;
    });
    expect(phases.has('blink')).toBe(false);
    expect(starts.length).toBeGreaterThanOrEqual(2);
    expect(starts[0]).toBeGreaterThan(2.2);
    expect(starts[0]).toBeLessThan(2.8);
    expect((starts[1] as number) - (starts[0] as number)).toBeGreaterThan(2.2);
  });

  it('renders without allocating: tables and scratch arrays are reused across frames', () => {
    // Deterministic stand-in for a timing test: no per-frame allocation is the budget guard.
    const r = runScript(eyeTheme, 1, script('approach'), 2.2);
    const surface = makeSurface(eyeTheme);
    const fx = makeEffects();
    r.render(surface, fx);
    const tables = r.state.tables as NonNullable<typeof r.state.tables>;
    const arrays = [tables.upNow, tables.loNow, tables.colS, tables.spokeReach, tables.rowGlyphs];
    for (let i = 0; i < 20; i++) {
      r.state.yaw = Math.sin(i * 0.1) * 0.3;
      r.render(surface, fx);
    }
    expect(r.state.tables).toBe(tables);
    expect([tables.upNow, tables.loNow, tables.colS, tables.spokeReach, tables.rowGlyphs]).toEqual(
      arrays,
    );
    arrays.forEach((arr, n) =>
      expect(
        [tables.upNow, tables.loNow, tables.colS, tables.spokeReach, tables.rowGlyphs][n],
      ).toBe(arr),
    );
    // And the same state draws the same picture twice.
    const a = makeSurface(eyeTheme);
    const b = makeSurface(eyeTheme);
    r.render(a, makeEffects());
    r.render(b, makeEffects());
    expect(a.glyphs).toEqual(b.glyphs);
    expect(a.colors).toEqual(b.colors);
  });

  it('builds its tables once: rendering does not replace them on the steady path', () => {
    const r = runScript(eyeTheme, 1, script('approach'), 1.5);
    const surface = makeSurface(eyeTheme);
    const fx = makeEffects();
    r.render(surface, fx);
    const tables = r.state.tables;
    expect(tables).not.toBeNull();
    for (let i = 0; i < 5; i++) r.render(surface, fx);
    expect(r.state.tables).toBe(tables);
  });

  it('exposes a debug read-out in the documented style', () => {
    const r = runScript(eyeTheme, 1, script('approach'), 1.4);
    expect(r.describe()).toMatch(
      /^yaw=[+-]\d\.\d\d pitch=[+-]\d\.\d\d \| pupil=\d\.\d\d \| threat=\d\.\d\d \| (calm|blink|burst|overdrive|squint)$/,
    );
    expect(formatEyeReadout(r.state)).toBe(r.describe());
  });

  it('only uses colours of the crimson palette: white, pink, crimson and their dimmed tones', () => {
    const { surface } = drawn(runScript(eyeTheme, 1, script('click-eye'), 2.1));
    const { glyphs, colors } = surface;
    const seen = new Set<number>();
    for (let i = 0; i < glyphs.length; i++) {
      if (glyphs[i])
        seen.add(
          ((colors[i * 3] as number) << 16) |
            ((colors[i * 3 + 1] as number) << 8) |
            (colors[i * 3 + 2] as number),
        );
    }
    expect(seen.size).toBeGreaterThan(3);
    const W = K.WHITE_RGB;
    const P = K.PINK_RGB;
    const C = K.CRIMSON_RGB;
    const at = (q: number, ch: number) =>
      q < 0.5
        ? (W[ch] as number) + ((P[ch] as number) - (W[ch] as number)) * q * 2
        : (P[ch] as number) + ((C[ch] as number) - (P[ch] as number)) * (q - 0.5) * 2;
    for (const rgb of seen) {
      const [r, g, b] = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
      // Every colour is palette(q) * brightness.
      let ok = false;
      for (let q = 0; q <= 1 && !ok; q += 0.01) {
        for (let k = 0.15; k <= 1.001 && !ok; k += 0.01) {
          ok =
            Math.abs(r - at(q, 0) * k) < 3 &&
            Math.abs(g - at(q, 1) * k) < 3 &&
            Math.abs(b - at(q, 2) * k) < 3;
        }
      }
      expect(ok, `colour ${r},${g},${b}`).toBe(true);
    }
  });

  it('keeps the engine constants it mirrors in sync', () => {
    expect(K.DEFAULT_SPLIT_CELLS).toBe(DEFAULT_EFFECTS.splitCells);
    expect(eyeTheme.background).toEqual(K.BACKGROUND_RGB);
  });

  it('writes every effect level, whatever the host left in the shared object', () => {
    const r = runScript(eyeTheme, 1, script('rest'), 0.6);
    const surface = makeSurface(eyeTheme);
    const dirty = { tear: 0.9, split: 0.8, scan: 0.7, seed: 1234, splitCells: 7 };
    r.render(surface, dirty);
    expect(dirty).toEqual(DEFAULT_EFFECTS);
  });

  it('widens the red-cyan split only inside bursts: 2 cells (burst), 3.5 then 2 cells (overdrive)', () => {
    const seen = new Set<string>();
    trace(script('click-eye'), 3.4, (r) => {
      if (r.state.phase === 'burst' || r.state.phase === 'overdrive') {
        seen.add(`${r.state.phase}:${drawn(r).fx.splitCells}`);
      }
    });
    expect(seen).toEqual(
      new Set([
        `overdrive:${K.OVERDRIVE_SPLIT_CELLS}`,
        `overdrive:${K.OVERDRIVE_LIGHT_SPLIT_CELLS}`,
      ]),
    );
    const burst = new Set<string>();
    trace(script('click-far'), 2, (r) => {
      if (r.state.phase === 'burst') {
        const { fx } = drawn(r);
        burst.add(`${fx.splitCells}:${fx.split}`);
      }
    });
    expect([...burst]).toEqual([`${K.BURST_SPLIT_CELLS}:${K.BURST_SPLIT}`]);
  });

  it('the calm picture before a burst and after the recovery is identical', () => {
    const before = drawn(runScript(eyeTheme, 1, script('click-far'), 0.9));
    const after = drawn(runScript(eyeTheme, 1, script('click-far'), 1.9));
    expect(after.surface.glyphs).toEqual(before.surface.glyphs);
    expect(after.surface.colors).toEqual(before.surface.colors);
    expect(after.fx).toEqual(DEFAULT_EFFECTS);
  });

  it('draws cell-level tears: 3+ rows on every burst frame, most rows in the overdrive slam, few after', () => {
    const rowsChanged = (name: string, tCalm: number, tBurst: number) => {
      const a = drawn(runScript(eyeTheme, 1, script(name), tCalm)).surface;
      const b = drawn(runScript(eyeTheme, 1, script(name), tBurst)).surface;
      let n = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (a.glyphs[y * cols + x] !== b.glyphs[y * cols + x]) {
            n++;
            break;
          }
        }
      }
      return n;
    };
    // Short burst: every 1/30 s step carries 3-6 tears, never half of the picture.
    for (let f = 0; f < 7; f++) {
      const n = rowsChanged('click-far', 0.9, 1.0 + (f + 0.5) / 30);
      expect(n, `burst frame ${f}`).toBeGreaterThanOrEqual(3);
      expect(n, `burst frame ${f}`).toBeLessThan(rows * 0.5);
    }
    // Overdrive: the slam (first frames) shreds most rows, the squint after it only a few.
    for (let f = 0; f < K.OVERDRIVE_HEAVY_FRAMES; f++) {
      expect(
        rowsChanged('click-eye', 1.9, 2.0 + (f + 0.5) / 30),
        `slam frame ${f}`,
      ).toBeGreaterThan(rows * 0.5);
    }
    // After the slam the lid is steady: consecutive frames differ only by light residual tears.
    for (let f = K.OVERDRIVE_HEAVY_FRAMES; f < 11; f++) {
      const n = rowsChanged('click-eye', 2.0 + (f + 0.5) / 30, 2.0 + (f + 1.5) / 30);
      expect(n, `squint frame ${f}`).toBeGreaterThanOrEqual(1);
      expect(n, `squint frame ${f}`).toBeLessThan(rows * 0.35);
    }
  });

  it('serves a click that arrives during a blink, an overdrive or a squint once the phase is over', () => {
    const feed = (r: Runner, t: number, input: ThemeInput) => r.advance(t, input);
    const at = (clicks: number): ThemeInput => ({
      ...NEUTRAL_INPUT,
      pointerX: -1,
      pointerY: -0.7,
      clicks,
    });
    // blink
    {
      const r = createThemeRunner(eyeTheme, 1);
      let t = 0;
      while (r.state.phase !== 'blink') feed(r, (t += STEP), at(0));
      feed(r, (t += STEP * 4), at(1)); // in the middle of the blink
      expect(r.state.phase).toBe('blink');
      const phases: string[] = ['blink'];
      for (let i = 0; i < 120; i++) {
        feed(r, (t += STEP), at(1));
        if (phases[phases.length - 1] !== r.state.phase) phases.push(r.state.phase);
      }
      expect(phases.slice(0, 3)).toEqual(['blink', 'burst', 'calm']);
      expect(r.state.burstCount).toBe(1);
    }
    // overdrive and squint: a second overdrive follows (the pointer stays on the eye)
    for (const during of ['overdrive', 'squint'] as const) {
      const r = createThemeRunner(eyeTheme, 1);
      const on = (clicks: number): ThemeInput => ({
        ...NEUTRAL_INPUT,
        pointerX: 0.04,
        pointerY: 0.02,
        clicks,
      });
      let t = 0;
      for (let i = 0; i < 240; i++) feed(r, (t += STEP), on(0));
      feed(r, (t += STEP), on(1));
      expect(r.state.phase).toBe('overdrive');
      while (r.state.phase !== during) feed(r, (t += STEP), on(1));
      feed(r, (t += STEP), on(2)); // lost before the fix
      expect(r.state.burstCount).toBe(1);
      let guard = 0;
      while (r.state.burstCount < 2 && guard++ < 400) feed(r, (t += STEP), on(2));
      expect(r.state.burstCount).toBe(2);
      expect(r.state.phase).toBe('overdrive');
    }
  });

  it('draws valid glyph indices on any surface size, from smaller to larger than the theme grid', () => {
    const r = runScript(eyeTheme, 1, script('approach'), 2.2);
    for (const grid of [
      { cols: 84, rows: 37 },
      { cols: 168, rows: 74 },
      { cols: 100, rows: 74 },
      { cols: 210, rows: 93 },
      { cols: 12, rows: 6 },
    ]) {
      const surface = makeSurface(eyeTheme, grid);
      r.render(surface, makeEffects());
      let inked = 0;
      for (const g of surface.glyphs) {
        expect(g).toBeLessThan(surface.chars.length);
        if (g) inked++;
      }
      expect(inked).toBeGreaterThan(0);
    }
    // the same picture at half the density: the eye is where it was (relative to the frame)
    const half = makeSurface(eyeTheme, { cols: 84, rows: 37 });
    r.render(half, makeEffects());
    expect(half.glyphs[18 * 84 + 42]).toBe(0); // pupil centre
  });

  it('every glyph index is valid in bursts, blinks and overdrive too', () => {
    for (const [name, t] of [
      ['click-eye', 2.05],
      ['click-eye', 2.15],
      ['click-far', 1.1],
      ['rest', 2.4],
      ['rest', 2.46],
    ] as const) {
      const { surface } = drawn(runScript(eyeTheme, 1, script(name), t));
      for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
    }
  });

  it('fails loudly when the surface charset lacks a glyph the eye needs', () => {
    const surface = makeSurface(eyeTheme);
    surface.chars = Object.freeze(surface.chars.filter((ch) => ch !== '*'));
    const r = createThemeRunner(eyeTheme, 1);
    expect(() => r.render(surface, makeEffects())).toThrow(/no "\*" glyph/);
  });

  it('rendering twice leaves the simulation state untouched', () => {
    const r = runScript(eyeTheme, 1, script('click-eye'), 2.1);
    const snap = () => JSON.stringify({ ...r.state, tables: null });
    const before = snap();
    drawn(r);
    drawn(r);
    expect(snap()).toBe(before);
  });
});
