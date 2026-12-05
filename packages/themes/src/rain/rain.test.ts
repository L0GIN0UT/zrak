import { describeThemeContract } from '../common/contract.testing';
import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import { BASE_H, BASE_W, GLOW_H, GLOW_W } from './assets.generated';
import { sceneAssets } from './assets';
import * as C from './constants';
import { RAIN_SCRIPTS, rainTheme, type RainState } from './index';
import { lampDip, renderRain } from './render';
import { createRain, wetAt } from './state';

const STEP = rainTheme.step;
const { cols, rows } = rainTheme.grid;
type Runner = ThemeRunner<RainState>;

const script = (name: string): InputScript => RAIN_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1): Runner =>
  runScript(rainTheme, seed, script(name), t);
const typing =
  (typingRate: number): InputScript =>
  () => ({ ...NEUTRAL_INPUT, pointerX: 3, pointerY: 3, typingRate });

function drawn(r: Runner, grid?: { cols: number; rows: number }) {
  const surface = makeSurface(rainTheme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
/** Advances to `t` feeding `input(t)` at every step. */
function advanceTo(r: Runner, t: number, input: (t: number) => ThemeInput) {
  const target = Math.round(t / STEP);
  while (Math.round(r.time / STEP) < target) {
    const next = r.time + STEP;
    r.advance(next, input(next));
  }
}
function regionBrightness(
  s: { cols: number; colors: Uint8Array },
  c0: number,
  c1: number,
  r0: number,
  r1: number,
) {
  let sum = 0;
  for (let r = r0; r < r1; r++)
    for (let c = c0; c < c1; c++) {
      const o = (r * s.cols + c) * 3;
      sum += (s.colors[o] as number) + (s.colors[o + 1] as number) + (s.colors[o + 2] as number);
    }
  return sum;
}
/** Strike count of a run with a constant input. */
const strikesOf = (name: string, t: number, seed = 1) => run(name, t, seed).state.strikes;

describe('rain theme', () => {
  it('is registered with the planned scripts and reactions', () => {
    expect(THEMES.rain?.theme.id).toBe('rain');
    expect([...rainTheme.reacts].sort()).toEqual([
      'audio',
      'click',
      'load',
      'pointer',
      'time',
      'typing',
    ]);
    for (const n of [
      'rest',
      'calm',
      'typing',
      'storm',
      'lightning',
      'umbrella',
      'umbrella-fast',
      'audio-rumble',
    ]) {
      expect(RAIN_SCRIPTS[n]).toBeTypeOf('function');
    }
    expect(rainTheme.fontWeight === 600 || rainTheme.fontWeight === 700).toBe(true);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = drawn(run('storm', 3.3, 4)).surface;
    const b = drawn(run('storm', 3.3, 4)).surface;
    const c = drawn(run('storm', 3.3, 5)).surface;
    expect(same(a.glyphs, b.glyphs)).toBe(true);
    expect(same(a.colors, b.colors)).toBe(true);
    expect(same(a.glyphs, c.glyphs)).toBe(false);
  });

  it('rest is a calm drizzle: bounded density, no strike, mostly empty cells in the dark sky', () => {
    const r = run('calm', 12);
    expect(r.state.typing).toBe(0);
    expect(r.state.strikes).toBe(0);
    const { surface, fx } = drawn(r);
    const empty = surface.glyphs.reduce((n, v) => n + (v ? 0 : 1), 0) / surface.glyphs.length;
    expect(empty).toBeGreaterThan(0.1);
    expect(empty).toBeLessThan(0.7);
    expect([fx.tear, fx.split, fx.scan]).toEqual([0, 0, 0]);
  });

  it('typing raises the rain density, speed and slant, and the release is slow', () => {
    const lo = run('calm', 4).state;
    const hi = createThemeRunner(rainTheme, 1);
    advanceTo(hi, 4, typing(1));
    expect(hi.state.typing).toBeGreaterThan(0.95);
    expect(Math.abs(hi.state.wind)).toBeGreaterThan(Math.abs(lo.wind) + 0.1);
    const energy = (rn: Runner) => {
      const { surface } = drawn(rn);
      return regionBrightness(surface, 0, cols, Math.round(rows * 0.3), Math.round(rows * 0.74));
    };
    expect(energy(hi)).toBeGreaterThan(energy(run('calm', 4)) * 1.1);
    // Attack: most of the rise within about half a second.
    const fast = createThemeRunner(rainTheme, 1);
    advanceTo(fast, 0.5, typing(1));
    expect(fast.state.typing).toBeGreaterThan(0.6);
    // Release: one second after typing stops the storm is still above a third.
    advanceTo(hi, 5, typing(0));
    expect(hi.state.typing).toBeGreaterThan(0.3);
    advanceTo(hi, 12, typing(0));
    expect(hi.state.typing).toBeLessThan(0.05);
  });

  it('a downpour gusts: the wind angle swings and splashes appear', () => {
    const r = createThemeRunner(rainTheme, 3);
    let lo = Infinity;
    let hiW = -Infinity;
    let splash = 0;
    for (let k = 1; k <= 12; k++) {
      advanceTo(r, k, typing(0.95));
      if (k > 3) {
        lo = Math.min(lo, r.state.wind);
        hiW = Math.max(hiW, r.state.wind);
      }
      splash = Math.max(
        splash,
        r.state.sage.reduce((n, v) => n + (v >= 0 ? 1 : 0), 0),
      );
    }
    expect(hiW - lo).toBeGreaterThan(0.08);
    expect(splash).toBeGreaterThan(0);
  });

  describe('lightning', () => {
    it('is rare at rest and frequent while typing hard, never closer than 0.8 s', () => {
      expect(strikesOf('calm', 12)).toBe(0);
      const heavy = createThemeRunner(rainTheme, 2);
      let last = -10;
      let n = 0;
      let seen = 0;
      for (let i = 1; i <= 60 / STEP; i++) {
        heavy.advance(i * STEP, { ...NEUTRAL_INPUT, pointerX: 3, pointerY: 3, typingRate: 1 });
        if (heavy.state.strikes !== seen) {
          seen = heavy.state.strikes;
          expect(heavy.time - last).toBeGreaterThanOrEqual(C.MIN_GAP - 1e-6);
          last = heavy.time;
          n++;
        }
      }
      expect(n).toBeGreaterThan(6);
      expect(n).toBeLessThan(40);
    });

    it('a click always strikes, near the click column, with a 4 to 8 frame bolt that then fades', () => {
      const r = createThemeRunner(rainTheme, 1);
      const sc = script('lightning');
      advanceTo(r, 2.5, sc);
      expect(r.state.strikes).toBe(1);
      const want = ((0.3 + 1) / 2) * C.WORLD_W;
      expect(Math.abs(r.state.lX - want)).toBeLessThan(0.05);
      expect(r.state.lFrames).toBeGreaterThanOrEqual(4);
      expect(r.state.lFrames).toBeLessThanOrEqual(8);
      // A second click right away is held back until the limit has passed, then still strikes.
      const r2 = createThemeRunner(rainTheme, 1);
      let clicks = 0;
      advanceTo(r2, 3, (t) => {
        clicks = t >= 2 ? 1 : 0;
        if (t >= 2.1) clicks = 2;
        return { ...NEUTRAL_INPUT, pointerX: 0.3, pointerY: 1.5, clicks };
      });
      expect(r2.state.strikes).toBe(2);
    });

    it('the afterglow decays to a clean image and the glitch accent is short', () => {
      const bright = (t: number) => {
        const { surface } = drawn(run('lightning', t));
        return regionBrightness(surface, 0, cols, 0, rows);
      };
      const during = bright(2.05);
      const after = bright(2.4);
      const settled = bright(3.5);
      expect(during).toBeGreaterThan(settled * 1.05);
      expect(after).toBeLessThan(during);
      const calm = drawn(run('lightning', 1)).surface;
      expect(Math.abs(settled - regionBrightness(calm, 0, cols, 0, rows))).toBeLessThan(
        regionBrightness(calm, 0, cols, 0, rows) * 0.15,
      );
      const early = drawn(run('lightning', 2.02)).fx;
      expect(early.split + early.tear).toBeGreaterThan(0);
      expect(drawn(run('lightning', 3.5)).fx.split).toBe(0);
    });

    it('loud audio onsets can strike, rate limited to a few seconds', () => {
      const r = run('audio-rumble', 8);
      expect(r.state.strikes).toBeGreaterThan(0);
      expect(r.state.strikes).toBeLessThanOrEqual(3);
    });
  });

  it('audio rumble makes the halo breathe', () => {
    const quiet = drawn(run('calm', 1.55)).surface;
    const kick = drawn(run('audio-rumble', 1.55)).surface;
    expect(regionBrightness(kick, 50, 120, 12, 56)).toBeGreaterThan(
      regionBrightness(quiet, 50, 120, 12, 56),
    );
  });

  it('the umbrella keeps a small zone under the pointer drier than the same cells without it', () => {
    const base =
      (pointer: boolean): InputScript =>
      (t) => ({
        ...NEUTRAL_INPUT,
        pointerX: pointer ? 0 : 3,
        pointerY: pointer ? 0 : 3,
        typingRate: t > 0 ? 0.8 : 0,
      });
    const withU = runScript(rainTheme, 1, base(true), 6);
    const without = runScript(rainTheme, 1, base(false), 6);
    expect(withU.state.uGain).toBeGreaterThan(0.9);
    const x = Math.round(cols / 2);
    // Just below the dome (pointer at the surface centre).
    const a = regionBrightness(drawn(withU).surface, x - 3, x + 3, 39, 44);
    const b = regionBrightness(drawn(without).surface, x - 3, x + 3, 39, 44);
    expect(a).toBeLessThan(b * 0.9);
    // The dry zone is small: radius at most 6 rows, and rain falls freely just outside it.
    expect(C.DOME_R * rows).toBeLessThanOrEqual(6);
    const s = withU.state;
    const y = s.uy + 0.03;
    const cx = s.ux + s.tanA * 0.03;
    expect(wetAt(s, cx, y)).toBeLessThan(0.1);
    expect(wetAt(s, cx + C.DOME_R + 0.005, y)).toBeGreaterThan(0.99);
    expect(wetAt(s, cx - C.DOME_R - 0.005, y)).toBeGreaterThan(0.99);
  });

  it('the dry zone follows a pointer jump within 2 steps', () => {
    const at = (x: number): ThemeInput => ({
      ...NEUTRAL_INPUT,
      pointerX: x,
      pointerY: 0.1,
      typingRate: 0.6,
    });
    const r = createThemeRunner(rainTheme, 3);
    advanceTo(r, 3, () => at(-0.5));
    const s = r.state;
    const target = ((0.5 + 1) / 2) * C.WORLD_W;
    let steps = 0;
    while (wetAt(s, target, s.uy + 0.03) > 0.5 && steps < 12) {
      r.advance(r.time + STEP, at(0.5));
      steps++;
    }
    expect(steps).toBeLessThanOrEqual(2);
    expect(Math.abs(s.ux - target)).toBeLessThan(1e-6);
  });

  it('a storm sends run-off streams down both sides of the umbrella', () => {
    const r = runScript(rainTheme, 2, () => ({ ...NEUTRAL_INPUT, typingRate: 1 }), 5);
    const s = r.state;
    let left = 0;
    let right = 0;
    for (let k = 0; k < C.MAX_RUNOFF; k++) {
      if (s.dk[k] !== 1) continue;
      if ((s.dx[k] as number) < s.ux) left++;
      else right++;
    }
    expect(left).toBeGreaterThanOrEqual(2);
    expect(right).toBeGreaterThanOrEqual(2);
  });

  it('the wake swings against the motion and settles after a stop', () => {
    const moving = (dir: number): InputScript => {
      return (t) => ({
        ...NEUTRAL_INPUT,
        pointerX: t < 1 ? 0 : Math.max(-0.9, Math.min(0.9, dir * (t - 1) * 1.2)),
        pointerY: 0.1,
        typingRate: 0.6,
      });
    };
    const right = runScript(rainTheme, 1, moving(1), 1.4).state;
    const left = runScript(rainTheme, 1, moving(-1), 1.4).state;
    expect(right.wk).toBeLessThan(-0.01);
    expect(left.wk).toBeGreaterThan(0.01);
    // stop: the pointer holds at 0.4 after 1.4 s; the offset has died away 0.4 s later
    const stop: InputScript = (t) => ({
      ...NEUTRAL_INPUT,
      pointerX: t < 1 ? 0 : Math.min(0.4, (t - 1) * 1.2),
      pointerY: 0.1,
      typingRate: 0.6,
    });
    expect(Math.abs(runScript(rainTheme, 1, stop, 1.8).state.wk)).toBeLessThan(0.005);
  });

  it('umbrella-fast stays finite and deterministic', () => {
    const a = drawn(run('umbrella-fast', 1.7)).surface;
    const b = drawn(run('umbrella-fast', 1.7)).surface;
    expect(same(a.glyphs, b.glyphs)).toBe(true);
    expect(Number.isFinite(run('umbrella-fast', 3).state.wk)).toBe(true);
  });

  it('has no single-cell flicker between consecutive frames outside events', () => {
    for (const [name, rate] of [
      ['calm', 0],
      ['busy', 0.6],
    ] as const) {
      const r = createThemeRunner(rainTheme, 1);
      advanceTo(r, 4, typing(rate));
      const frames: Uint16Array[] = [];
      for (let i = 0; i < 4; i++) {
        advanceTo(r, r.time + 1 / 60, typing(rate));
        const { surface, fx } = drawn(r);
        if (fx.split === 0 && fx.tear === 0) frames.push(surface.glyphs.slice());
      }
      let reverted = 0;
      let changed = 0;
      for (let i = 2; i < frames.length; i++) {
        const f0 = frames[i - 2] as Uint16Array;
        const f1 = frames[i - 1] as Uint16Array;
        const f2 = frames[i] as Uint16Array;
        for (let k = 0; k < f0.length; k++) {
          if (f0[k] !== f1[k]) changed++;
          if (f0[k] !== f1[k] && f0[k] === f2[k]) reverted++;
        }
      }
      expect(frames.length, name).toBeGreaterThanOrEqual(3);
      // Fast rain moves a streak by more than a cell per frame, so a busy sky reverts a few cells.
      expect(reverted, name).toBeLessThan(frames.length * cols * rows * (rate > 0 ? 0.05 : 0.01));
      expect(changed, name).toBeLessThan(frames.length * cols * rows * 0.5);
    }
  });

  it('draws other grid sizes without out-of-range writes or non-finite values', () => {
    for (const g of [
      { cols: 12, rows: 6 },
      { cols: 84, rows: 37 },
      { cols: 210, rows: 93 },
    ]) {
      for (const name of ['storm', 'umbrella', 'lightning']) {
        const r = run(name, name === 'lightning' ? 2.06 : 5);
        const surface = makeSurface(rainTheme, g);
        const fx = makeEffects();
        // A guard band around the buffers would catch writes past the end; typed arrays drop them,
        // so check the content instead: every glyph index is valid and colours are set.
        r.render(surface, fx);
        expect(surface.glyphs.length).toBe(g.cols * g.rows);
        for (const v of surface.glyphs) expect(v).toBeLessThan(surface.chars.length);
        expect(surface.glyphs.some((v) => v > 0)).toBe(true);
        expect(Number.isFinite(fx.split + fx.tear + fx.scan)).toBe(true);
      }
    }
  });

  it('survives hostile input values', () => {
    const r = createThemeRunner(rainTheme, 1);
    advanceTo(r, 1, () => ({
      ...NEUTRAL_INPUT,
      pointerX: NaN,
      pointerY: Infinity,
      typingRate: NaN,
      audioLevel: NaN,
      audioBands: [NaN, 2, -1],
    }));
    const { surface } = drawn(r);
    for (const v of surface.glyphs) expect(v).toBeLessThan(surface.chars.length);
    expect(Number.isFinite(r.state.typing + r.state.uGain + r.state.rumble)).toBe(true);
  });

  it('the bolt glow keeps no ghost of an older bolt beside it', () => {
    // Bolt A runs down column 100; bolt B runs 7 columns to its right, so the glow blur of B reads the
    // column next to its own range, where A left cells behind.
    const bolt = (s: RainState, x: number) => {
      s.lAge = 0.001;
      s.lFrames = 4;
      s.lSerial = 1;
      s.lX = x;
      s.lPat.fill(1);
      for (let i = 0; i < C.BOLT_POINTS; i++) {
        s.bx[i] = x;
        s.by[i] = 0.02 + (0.5 * i) / (C.BOLT_POINTS - 1);
        s.bw[i] = i < C.BOLT_POINTS - 1 ? 1 : 0;
      }
    };
    const xA = (100 / cols) * C.WORLD_W;
    const xB = (107 / cols) * C.WORLD_W;
    const withA = createRain(1);
    const solo = createRain(1);
    bolt(withA, xA);
    renderRain(withA, makeSurface(rainTheme), makeEffects());
    bolt(withA, xB);
    bolt(solo, xB);
    // B is dimmer than A, so a ghost of A (full strength) would stand out against B's own light.
    withA.lPat.fill(0.1);
    solo.lPat.fill(0.1);
    const a = makeSurface(rainTheme);
    const b = makeSurface(rainTheme);
    renderRain(withA, a, makeEffects());
    renderRain(solo, b, makeEffects());
    expect(same(a.glyphs, b.glyphs)).toBe(true);
    expect(same(a.colors, b.colors)).toBe(true);
    expect(b.glyphs.some((g) => g > 0)).toBe(true);
  });

  it('does not allocate in render: the surface arrays and tables are reused', () => {
    const r = run('storm', 3);
    const surface = makeSurface(rainTheme);
    r.render(surface, makeEffects());
    const tables = r.state.tables;
    r.render(surface, makeEffects());
    expect(r.state.tables).toBe(tables);
  });

  describe('the photographed scene', () => {
    const lum = (s: { colors: Uint8Array }, i: number) =>
      ((s.colors[i * 3] as number) +
        (s.colors[i * 3 + 1] as number) +
        (s.colors[i * 3 + 2] as number)) /
      765;

    it('decodes its layers to the expected sizes', () => {
      const a = sceneAssets();
      expect(a.base[0]!.data.length).toBe(BASE_W * BASE_H);
      expect(a.base[1]!.w).toBe(BASE_W / 2);
      expect(a.trunk.data.length).toBe(BASE_W * BASE_H);
      expect(a.glow.data.length).toBe(GLOW_W * GLOW_H);
      expect(a.lampU).toBeGreaterThan(0.3);
      expect(a.lampU).toBeLessThan(0.7);
      expect(a.lampV).toBeGreaterThan(0.2);
      expect(a.lampV).toBeLessThan(0.7);
    });

    it('the calm frame shows the picture: cell brightness follows the base layer', () => {
      const r = run('calm', 6);
      const { surface } = drawn(r);
      const t = r.state.tables!;
      const n = cols * rows;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let i = 0; i < n; i++) {
        const x = t.sBase[i] as number;
        const y = lum(surface, i);
        sx += x;
        sy += y;
        sxx += x * x;
        syy += y * y;
        sxy += x * y;
      }
      const cov = sxy / n - (sx / n) * (sy / n);
      const corr = cov / Math.sqrt((sxx / n - (sx / n) ** 2) * (syy / n - (sy / n) ** 2));
      expect(corr).toBeGreaterThan(0.6);
    });

    it('the halo falls off with distance from the lamp (outside the trunks)', () => {
      const r = run('calm', 6);
      const { surface } = drawn(r);
      const t = r.state.tables!;
      const lc = (t.lampX / C.WORLD_W) * cols;
      const lr = t.lampY * rows;
      const bins = 6;
      const sum = new Float64Array(bins);
      const cnt = new Float64Array(bins);
      for (let rr = 0; rr < rows; rr++) {
        for (let c = 0; c < cols; c++) {
          const i = rr * cols + c;
          if ((t.sTrunk[i] as number) > 0.1) continue;
          const d = Math.hypot(c - lc, (rr - lr) / 0.7 / (cols / rows / 2.27));
          const b = Math.min(bins - 1, Math.floor(d / 14));
          sum[b] = (sum[b] as number) + lum(surface, i);
          cnt[b] = (cnt[b] as number) + 1;
        }
      }
      const mean = Array.from(sum, (v, k) => v / Math.max(1, cnt[k] as number));
      for (let k = 1; k < bins; k++)
        expect(mean[k] as number).toBeLessThanOrEqual((mean[k - 1] as number) * 1.05);
      expect(mean[0] as number).toBeGreaterThan((mean[bins - 1] as number) * 3);
    });

    it('the trunks stay dark in calm: far darker than the fog beside them', () => {
      const r = run('calm', 6);
      const { surface } = drawn(r);
      const t = r.state.tables!;
      let tr = 0;
      let nt = 0;
      let fog = 0;
      let nf = 0;
      for (let i = 0; i < cols * rows; i++) {
        if ((t.sGlow[i] as number) < 0.1) continue;
        if ((t.sTrunk[i] as number) > 0.8) {
          tr += lum(surface, i);
          nt++;
        } else if ((t.sTrunk[i] as number) < 0.05) {
          fog += lum(surface, i);
          nf++;
        }
      }
      expect(nt).toBeGreaterThan(40);
      expect(tr / nt).toBeLessThan((fog / nf) * 0.55);
    });

    it('rain lives in the light: its energy is concentrated in lit cells', () => {
      const r = run('storm', 4);
      drawn(r);
      const t = r.state.tables!;
      let lit = 0;
      let nl = 0;
      let dark = 0;
      let nd = 0;
      for (let i = 0; i < cols * rows; i++) {
        if ((t.sGlow[i] as number) > 0.15) {
          lit += t.bA[i] as number;
          nl++;
        } else if ((t.sGlow[i] as number) < 0.05) {
          dark += t.bA[i] as number;
          nd++;
        }
      }
      expect(nl).toBeGreaterThan(200);
      expect(nd).toBeGreaterThan(200);
      expect(lit / nl).toBeGreaterThan((dark / nd) * 3);
    });

    it('a flash turns the backdrop cold, leaves the trunks black and dims the lamp by contrast, then recovers', () => {
      const measure = (time: number) => {
        const r = run('lightning', time);
        const { surface } = drawn(r);
        const t = r.state.tables!;
        let back = 0;
        let nb = 0;
        let trunk = 0;
        let nt = 0;
        for (let i = 0; i < cols * rows; i++) {
          if ((t.sBack[i] as number) < 0.99) continue;
          if ((t.sTrunk[i] as number) < 0.05 && (t.sLamp[i] as number) < 0.1) {
            back += lum(surface, i);
            nb++;
          } else if ((t.sTrunk[i] as number) > 0.8) {
            trunk += lum(surface, i);
            nt++;
          }
        }
        const lampI =
          Math.round(t.lampY * rows) * cols + Math.round((t.lampX / C.WORLD_W) * cols) + 2;
        return { back: back / nb, trunk: trunk / nt, lamp: lum(surface, lampI) };
      };
      const before = measure(1.5);
      const during = measure(2.03);
      const later = measure(3.6);
      expect(during.back).toBeGreaterThan(before.back * 2);
      expect(during.trunk).toBeLessThan(during.back * 0.4);
      expect(during.lamp / during.back).toBeLessThan(before.lamp / before.back);
      expect(later.back).toBeLessThan(during.back * 0.5);
    });

    it('far rain is present in calm, and the ground carries the lamp reflection', () => {
      const r = run('calm', 6);
      drawn(r);
      const tb = r.state.tables!;
      let rain = 0;
      for (let i = 0; i < cols * rows; i++) if ((tb.bA[i] as number) > 0.02) rain++;
      expect(rain).toBeGreaterThan(150);
      let refl = 0;
      for (let i = 0; i < cols * rows; i++) {
        if ((tb.groundM[i] as number) > 0.9 && (tb.sPool[i] as number) > 0.3)
          refl += tb.bB[i] as number;
      }
      expect(refl).toBeGreaterThan(1);
    });

    it('the calm frame shows a grove: dark trunk columns against lit fog at five or more places', () => {
      const { surface } = drawn(run('calm', 6));
      const m = new Float64Array(cols);
      for (let c = 0; c < cols; c++) {
        for (let rr = 12; rr < 50; rr++) m[c] = (m[c] as number) + lum(surface, rr * cols + c) / 38;
      }
      let runs = 0;
      let inRun = false;
      for (let c = 6; c < cols - 6; c++) {
        let near = 0;
        for (let k = -5; k <= 5; k++) if (k !== 0) near += (m[c + k] as number) / 10;
        const dark = near > 0.04 && (m[c] as number) < near * 0.72;
        if (dark && !inRun) runs++;
        inRun = dark;
      }
      expect(runs).toBeGreaterThanOrEqual(5);
    });

    it('the lamp core is as bright as anything in the calm frame above the ground', () => {
      const r = run('calm', 6);
      const { surface } = drawn(r);
      const t = r.state.tables!;
      let best = 0;
      for (let i = 0; i < t.groundFrom * cols; i++) best = Math.max(best, lum(surface, i));
      const lc = Math.round((t.lampX / C.WORLD_W) * cols);
      const lr = Math.round(t.lampY * rows);
      let core = 0;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -3; dc <= 3; dc++)
          core = Math.max(core, lum(surface, (lr + dr) * cols + lc + dc));
      }
      expect(core).toBeGreaterThan(0.9);
      expect(core).toBeGreaterThanOrEqual(best * 0.9);
    });

    it('a still scene does not shimmer: only rain and the ground may change between frames', () => {
      const r = createThemeRunner(rainTheme, 1);
      advanceTo(r, 6.2, typing(0));
      const a = drawn(r);
      const ba = r.state.tables!.bA.slice();
      const fa = r.state.tables!.bF.slice();
      const ga = a.surface.glyphs.slice();
      advanceTo(r, 6.2 + 1 / 30, typing(0));
      const b = drawn(r);
      const bb = r.state.tables!.bA;
      const fb = r.state.tables!.bF;
      expect(lampDip(r.state)).toBe(0);
      let changed = 0;
      let total = 0;
      const lim = r.state.tables!.groundFrom * cols;
      for (let i = 0; i < lim; i++) {
        if ((ba[i] as number) > 0 || (bb[i] as number) > 0) continue;
        if ((fa[i] as number) > 0 || (fb[i] as number) > 0) continue;
        total++;
        if (ga[i] !== b.surface.glyphs[i]) changed++;
      }
      expect(total).toBeGreaterThan(lim * 0.5);
      expect(changed).toBeLessThanOrEqual(total * 0.002);
    });

    it('light shafts fan out from the source: brightness varies with the angle around it', () => {
      const r = run('calm', 6);
      const { surface } = drawn(r);
      const t = r.state.tables!;
      const bins = 24;
      const sum = new Float64Array(bins);
      const cnt = new Float64Array(bins);
      const lc = (t.lampX / C.WORLD_W) * cols;
      const lr = t.lampY * rows;
      for (let rr = 0; rr < t.groundFrom; rr++) {
        for (let c = 0; c < cols; c++) {
          const dx = c - lc;
          const dy = (rr - lr) * 0.7 * (cols / rows / 2.27) * 1.0;
          const d = Math.hypot(dx, dy);
          if (d < 25 || d > 60 || (t.sTrunk[rr * cols + c] as number) > 0.1) continue;
          const b = Math.min(
            bins - 1,
            Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * bins),
          );
          sum[b] = (sum[b] as number) + lum(surface, rr * cols + c);
          cnt[b] = (cnt[b] as number) + 1;
        }
      }
      const mean = Array.from(sum, (v, k) => v / Math.max(1, cnt[k] as number)).filter(
        (_, k) => (cnt[k] as number) > 20,
      );
      expect(mean.length).toBeGreaterThanOrEqual(8);
      const hi = Math.max(...mean);
      const lo = Math.min(...mean);
      expect(hi).toBeGreaterThan(lo * 1.25);
    });

    it('it is clearly raining even in calm: rain energy above a floor and brightest in the light', () => {
      const r = run('calm', 6);
      drawn(r);
      const t = r.state.tables!;
      let lit = 0;
      let nl = 0;
      let dark = 0;
      let nd = 0;
      let streaks = 0;
      for (let i = 0; i < cols * rows; i++) {
        const a = t.bA[i] as number;
        if (a > 0.05) streaks++;
        if ((t.sGlow[i] as number) > 0.4) {
          lit += a;
          nl++;
        } else if ((t.sGlow[i] as number) < 0.1) {
          dark += a;
          nd++;
        }
      }
      expect(streaks).toBeGreaterThan(300);
      expect(lit / Math.max(1, nl)).toBeGreaterThan((dark / Math.max(1, nd)) * 3);
    });

    it('the ground exists only below the ground line', () => {
      const r = run('storm', 3);
      drawn(r);
      const tb = r.state.tables!;
      for (let rr = 0; rr < tb.groundFrom; rr++) {
        for (let c = 0; c < cols; c++) expect(tb.sPool[rr * cols + c]).toBeLessThan(0.05);
      }
      expect(tb.groundFrom).toBeGreaterThan(rows * 0.7);
      expect(tb.groundFrom).toBeLessThan(rows * 0.95);
    });

    it('the bulb flickers now and then, and only briefly', () => {
      let on = 0;
      let longest = 0;
      let run0 = 0;
      const steps = 120 / 0.02;
      for (let k = 0; k < steps; k++) {
        const dip = lampDip({ time: k * 0.02, seed: 1 } as RainState);
        expect(dip).toBeGreaterThanOrEqual(0);
        expect(dip).toBeLessThanOrEqual(1);
        if (dip > 0.05) {
          on++;
          run0++;
          longest = Math.max(longest, run0);
        } else run0 = 0;
      }
      expect(on / steps).toBeGreaterThan(0.01);
      expect(on / steps).toBeLessThan(0.15);
      expect(longest * 0.02).toBeLessThanOrEqual(C.FLICKER_LEN + 0.05);
    });
  });
});

describeThemeContract({
  theme: rainTheme,
  scripts: RAIN_SCRIPTS,
  scriptNames: ['storm', 'lightning'],
  clicksRegistered: (s) => s.strikes,
});
