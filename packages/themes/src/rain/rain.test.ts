import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import { BASE_H, BASE_W, GLOW_H, GLOW_W, LIGHTS_H, LIGHTS_W } from './assets.generated';
import { sceneAssets } from './assets';
import * as C from './constants';
import { RAIN_SCRIPTS, rainTheme, type RainState } from './index';
import { wetAt } from './state';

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
    expect([...rainTheme.reacts].sort()).toEqual(['audio', 'click', 'pointer', 'typing']);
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

  it('audio rumble pulses the clouds', () => {
    const quiet = drawn(run('calm', 1.55)).surface;
    const kick = drawn(run('audio-rumble', 1.55)).surface;
    expect(regionBrightness(kick, 0, cols, 0, 24)).toBeGreaterThan(
      regionBrightness(quiet, 0, cols, 0, 24),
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

  it('does not allocate in render: the surface arrays and tables are reused', () => {
    const r = run('storm', 3);
    const surface = makeSurface(rainTheme);
    r.render(surface, makeEffects());
    const tables = r.state.tables;
    r.render(surface, makeEffects());
    expect(r.state.tables).toBe(tables);
  });

  describe('the photographed scene', () => {
    it('decodes its layers to the expected sizes', () => {
      const a = sceneAssets();
      expect(a.base[0]!.data.length).toBe(BASE_W * BASE_H);
      expect(a.base[1]!.w).toBe(BASE_W / 2);
      expect(a.lights.data.length).toBe(LIGHTS_W * LIGHTS_H);
      expect(a.warm.data.length).toBe(LIGHTS_W * LIGHTS_H);
      expect(a.glow.data.length).toBe(GLOW_W * GLOW_H);
      expect(a.sky.length).toBe(BASE_W);
      for (let u = 0; u < BASE_W; u++) expect(a.sky[u]!).toBeLessThan(a.water[u]!);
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
        const o = i * 3;
        const y =
          ((surface.colors[o] as number) +
            (surface.colors[o + 1] as number) +
            (surface.colors[o + 2] as number)) /
          765;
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

    it('a flash lights the sky, then it decays back to the dark sky', () => {
      const skyBright = (t: number) => {
        const r = run('lightning', t);
        const { surface } = drawn(r);
        const sky = r.state.tables!.skyM;
        let sum = 0;
        for (let i = 0; i < cols * rows; i++) {
          if ((sky[i] as number) < 1) continue;
          const o = i * 3;
          sum +=
            (surface.colors[o] as number) +
            (surface.colors[o + 1] as number) +
            (surface.colors[o + 2] as number);
        }
        return sum;
      };
      const before = skyBright(1.5);
      const during = skyBright(2.03);
      const later = skyBright(3.5);
      expect(during).toBeGreaterThan(before * 2);
      expect(later).toBeLessThan(during * 0.5);
    });

    it('the roofline is a connected run above the lit blocks', () => {
      const r = run('calm', 6);
      drawn(r);
      const tb = r.state.tables!;
      const roof = (c: number) => Math.min(rows - 1, Math.floor(tb.skyRow[c] as number));
      let lit = 0;
      for (let c = 0; c < cols; c++) {
        const r0 = roof(c);
        expect(tb.sBase[r0 * cols + c]).toBeGreaterThanOrEqual(0.3);
        if ((tb.sBase[r0 * cols + c] as number) >= 0.8) lit++;
        if (c === 0) continue;
        const r1 = roof(c - 1);
        // between two roof heights the taller column's side is filled: no gap in the outline
        const col = r1 < r0 ? c - 1 : c;
        for (let rr = Math.min(r0, r1); rr < Math.max(r0, r1); rr++) {
          expect(tb.sBase[rr * cols + col]).toBeGreaterThanOrEqual(0.4);
        }
      }
      expect(lit).toBeGreaterThan(cols * 0.2);
    });

    it('lit blocks have windows: a regular grid of lit and blank cells', () => {
      const r = run('calm', 6);
      drawn(r);
      const tb = r.state.tables!;
      let lit = 0;
      let blank = 0;
      for (let rr = Math.floor(rows * 0.35); rr < Math.floor(tb.waterFrom) - 2; rr++) {
        for (let c = 0; c < cols; c++) {
          if ((tb.skyM[rr * cols + c] as number) > 0) continue;
          if ((tb.sBase[rr * cols + c] as number) > 0.4) lit++;
          else blank++;
        }
      }
      expect(lit).toBeGreaterThan(60);
      expect(blank).toBeGreaterThan(lit);
    });

    it('far rain is present in calm, and the reflections reach the bottom of the water', () => {
      const r = run('calm', 6);
      drawn(r);
      const tb = r.state.tables!;
      let rain = 0;
      for (let i = 0; i < cols * rows; i++) if ((tb.bA[i] as number) > 0.02) rain++;
      expect(rain).toBeGreaterThan(300);
      let refl = 0;
      for (let rr = Math.floor(rows * 0.9); rr < rows; rr++) {
        for (let c = 0; c < cols; c++) refl += tb.sBase[rr * cols + c] as number;
      }
      expect(refl).toBeGreaterThan(1);
    });

    it('water exists only below the water line and sky only above the skyline', () => {
      const r = run('storm', 3);
      drawn(r);
      const tb = r.state.tables!;
      for (let rr = 0; rr < tb.waterFrom; rr++) {
        for (let c = 0; c < cols; c++) expect(tb.waterM[rr * cols + c]).toBe(0);
      }
      for (let c = 0; c < cols; c++) {
        expect(tb.skyM[(rows - 1) * cols + c]).toBe(0);
        expect(tb.waterM[c]).toBe(0);
      }
      expect(tb.waterFrom).toBeGreaterThan(rows * 0.4);
      expect(tb.waterFrom).toBeLessThan(rows * 0.6);
    });
  });
});
