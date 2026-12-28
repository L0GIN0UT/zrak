import { describe, expect, it } from 'vitest';
import { describeThemeContract } from '../common/contract.testing';
import { THEMES } from '../registry';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import { COIL_MESH } from './coils';
import { EYE, EYE_BOTTOM, FANG_A, FANG_B, MAW, TONGUE } from './compose';
import { HEAD_MESH } from './head';
import { CAPACITY, MAT_HEAD } from './pool';
import * as C from './constants';
import { SERPENT_SCRIPTS, serpentTheme, type SerpentState } from './index';

type Runner = ThemeRunner<SerpentState>;
const STEP = serpentTheme.step;
const script = (name: string): InputScript => SERPENT_SCRIPTS[name] as InputScript;
const at = (px: number, py: number, extra: Partial<ThemeInput> = {}): ThemeInput => ({
  ...NEUTRAL_INPUT,
  pointerX: px,
  pointerY: py,
  ...extra,
});

function advance(r: Runner, seconds: number, input: ThemeInput, each?: () => void): void {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    r.advance((Math.round(r.time / STEP) + 1) * STEP, input);
    each?.();
  }
}

function frame(r: Runner) {
  const surface = makeSurface(serpentTheme);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

/** Cells drawn in the glow colour: a glyph whose red channel dominates. */
function glowShare(surface: ReturnType<typeof makeSurface>): number {
  let n = 0;
  for (let i = 0; i < surface.glyphs.length; i++) {
    const o = i * 3;
    if (surface.glyphs[i] !== 0 && surface.colors[o]! > 3 * surface.colors[o + 1]!) n++;
  }
  return n / surface.glyphs.length;
}

/** Positions of the coil points after a render. */
const coilPoints = (r: Runner): Float32Array[] =>
  [r.state.pool.x, r.state.pool.y, r.state.pool.z].map((a) => a.slice(0, COIL_MESH.count));

describeThemeContract<SerpentState>({
  theme: serpentTheme,
  scripts: SERPENT_SCRIPTS,
  scriptNames: ['click', 'typing'],
  clicksRegistered: (s) => s.clickCount,
});

describe('serpent theme', { timeout: 60000 }, () => {
  it('is registered with the planned scripts', () => {
    expect(THEMES.serpent?.theme.id).toBe('serpent');
    expect(serpentTheme.reacts).toEqual(['pointer', 'click', 'audio', 'typing', 'time', 'load']);
    const names = ['rest', 'sweep', 'click', 'typing', 'music', 'night', 'dusk', 'load-high'];
    for (const n of names) expect(SERPENT_SCRIPTS[n]).toBeTypeOf('function');
  });

  it('is deterministic per seed and differs between seeds', () => {
    const run = (seed: number) =>
      frame(runScript(serpentTheme, seed, script('click'), 3.2)).surface;
    expect(run(4)).toEqual(run(4));
    expect(run(4).glyphs).not.toEqual(run(5).glyphs);
  });

  it('draws the same frame with the mood inputs absent and neutral', () => {
    const run = (extra: Partial<ThemeInput>) => {
      const r = createThemeRunner(serpentTheme, 1);
      advance(r, 2, at(0.3, -0.2, extra));
      return frame(r).surface;
    };
    expect(run({ dayPhase: 0.5, load: 0 })).toEqual(run({}));
  });

  it('is a lit cocoon on black, with a glow that stays a small part of the frame', () => {
    const { surface } = frame(runScript(serpentTheme, 1, script('rest'), 9));
    const { glyphs } = surface;
    let empty = 0;
    for (const g of glyphs) if (g === 0) empty++;
    expect(empty / glyphs.length).toBeGreaterThan(0.15);
    expect(empty / glyphs.length).toBeLessThan(0.7);
    expect(glowShare(surface)).toBeGreaterThan(0.02);
    expect(glowShare(surface)).toBeLessThan(0.15);
  });

  it('turns the head a little after the pointer while the coils stay where they are', () => {
    const look = (px: number, py: number) => {
      const r = createThemeRunner(serpentTheme, 1);
      advance(r, 3, at(px, py));
      frame(r);
      return { m: Float64Array.from(r.state.head.m), coils: coilPoints(r) };
    };
    const left = look(-0.9, 0);
    const right = look(0.9, 0);
    // the forward axis: turned to each side, but never far from the viewer
    expect(right.m[0]! - left.m[0]!).toBeGreaterThan(0.4);
    for (const m of [left.m, right.m])
      expect(Math.abs(m[0]!)).toBeLessThan(C.YAW_REACH - C.HEAD_YAW);
    expect(right.m[9]! - left.m[9]!).toBeGreaterThan(3);
    expect(right.m[9]! - left.m[9]!).toBeLessThan(8);
    expect(look(0, -0.9).m[1]!).toBeGreaterThan(look(0, 0.9).m[1]! + 0.2);
    expect(right.coils).toEqual(left.coils);
  });

  it('gets angry at a click: lunges with open jaws, then recovers and calms down', () => {
    const r = createThemeRunner(serpentTheme, 1);
    advance(r, 3, at(-0.6, 0.25));
    frame(r);
    const before = Float64Array.from(r.state.head.m);
    const click = at(-0.6, 0.25, { clicks: 1 });
    advance(r, 0.2, click);
    const { fx } = frame(r);
    expect(r.state.head.jawDown).toBeGreaterThan(C.JAW_DOWN * 0.85);
    expect(r.state.head.jawUp).toBeGreaterThan(C.JAW_UP * 0.85);
    expect(r.state.head.m[11]!).toBeGreaterThan(before[11]! + C.STRIKE_FORWARD * 0.8);
    expect(r.state.head.m[12]!).toBeGreaterThan(before[12]! * 1.2);
    expect(r.state.anger).toBeGreaterThan(0.4);
    expect(fx.split).toBeGreaterThan(0.5);
    expect(fx.tear).toBeGreaterThan(0);
    advance(r, 1.6, click);
    const after = frame(r).fx;
    expect(r.state.head.jawDown).toBeLessThan(0.03);
    expect(r.state.head.m[12]!).toBeLessThan(before[12]! + 0.02);
    expect(after.tear + after.split + after.scan).toBe(0);
    expect(r.state.anger).toBeGreaterThan(0.1);
    advance(r, 20, click);
    expect(r.state.anger).toBe(0);
  });

  describe.each([
    ['left', -0.9, 0.1],
    ['centre', 0, 0.1],
    ['right', 0.9, 0.1],
    ['up', 0, -0.9],
  ] as const)('the mouth through a click, pointer %s', (_name, px, py) => {
    const walk = () => {
      const r = createThemeRunner(serpentTheme, 1);
      advance(r, 3, at(px, py));
      frame(r);
      const steps = [];
      for (let i = 1; i <= 45; i++) {
        advance(r, 1 / 30, at(px, py, { clicks: 1 }));
        frame(r);
        const cache = r.state.cache!;
        const count = [0, 0, 0, 0, 0, 0, 0];
        let top = cache.rows;
        cache.marks.forEach((mark, cell) => {
          if (mark === 0 || cache.vf[cell]! < 0.2) return;
          count[mark]!++;
          if (mark !== MAW && mark !== EYE) top = Math.min(top, Math.floor(cell / cache.cols));
        });
        // bare background between the lip lines of the two jaws
        let holes = 0;
        for (let col = 0; r.state.head.jawDown > 0 && col < cache.cols; col++) {
          for (let row = cache.mawTop[col]!; row <= cache.mawBottom[col]!; row++) {
            const cell = row * cache.cols + col;
            const won = cache.win[cell]! - 1;
            if (won >= 0 && r.state.pool.mat[won] === MAT_HEAD) continue;
            if (cache.vf[cell]! < 0.1) holes++;
          }
        }
        steps.push({
          jaw: r.state.head.jawDown,
          a: count[FANG_A]!,
          b: count[FANG_B]!,
          tongue: count[TONGUE]!,
          maw: count[MAW]!,
          eyes: count[EYE]!,
          holes,
          top,
          eyeLine: cache.frame[EYE_BOTTOM]!,
        });
      }
      return steps;
    };

    it('fills the open mouth with flesh, a tongue and two fangs, and shows nothing when shut, without flicker, below the eyes', () => {
      const steps = walk();
      const peak = steps.reduce((p, s) => (s.jaw > p.jaw ? s : p));
      expect(peak.a).toBeGreaterThan(2);
      expect(peak.b).toBeGreaterThan(2);
      expect(peak.maw).toBeGreaterThan(80);
      expect(peak.tongue).toBeGreaterThan(20);
      expect(peak.holes).toBe(0);
      expect(peak.eyes).toBeGreaterThan(20);
      for (const s of steps) {
        if (s.jaw === 0) expect(s.a + s.b + s.tongue + s.maw).toBe(0);
        if (s.a + s.b + s.tongue > 0) expect(s.top).toBeGreaterThan(s.eyeLine);
      }
      expect(steps[steps.length - 1]!.jaw).toBe(0);
      for (let i = 2; i < steps.length; i++) {
        const [p, q, n] = [steps[i - 2]!, steps[i - 1]!, steps[i]!];
        if ((q.jaw - p.jaw) * (n.jaw - q.jaw) <= 0) continue;
        for (const side of ['a', 'b'] as const) {
          expect(q[side] === 0 && p[side] >= 4 && n[side] >= 4).toBe(false);
        }
      }
    });
  });

  it('stays agitated longer after repeated clicks', () => {
    const anger = (clicks: number) => {
      const r = createThemeRunner(serpentTheme, 1);
      advance(r, 0.5, at(0, 0));
      for (let i = 1; i <= clicks; i++) advance(r, 0.3, at(0, 0, { clicks: i }));
      return r.state.anger;
    };
    expect(anger(3)).toBeGreaterThan(anger(1) + 0.2);
    expect(anger(8)).toBeLessThanOrEqual(1);
  });

  it('never snaps: the head moves little between steps, the strike included', () => {
    const r = createThemeRunner(serpentTheme, 1);
    let prev: [number, number, number] | null = null;
    let worst = 0;
    const watch = () => {
      frame(r);
      const m = r.state.head.m;
      const now: [number, number, number] = [m[9]!, m[10]!, m[11]!];
      if (prev) worst = Math.max(worst, Math.hypot(...now.map((v, i) => v - prev![i]!)));
      prev = now;
    };
    advance(r, 0.6, at(-0.9, 0.4), watch);
    advance(r, 0.8, at(0.9, -0.5, { clicks: 1 }), watch);
    expect(worst).toBeLessThan(2.5);
  });

  it('shivers while typing and pulses with the bass', () => {
    const r = createThemeRunner(serpentTheme, 1);
    advance(r, 2, at(9, 9, { typingRate: 1 }));
    expect(r.state.typing).toBeGreaterThan(0.9);
    advance(r, 1, at(9, 9, { audioLevel: 1 }));
    expect(r.state.bass).toBeGreaterThan(0.9);
    advance(r, 7, at(9, 9));
    expect(r.state.typing).toBe(0);
  });

  it('flicks the tongue on its own', () => {
    const r = createThemeRunner(serpentTheme, 1);
    let longest = 0;
    advance(r, 8, at(9, 9), () => {
      if (r.state.tongueIdx > 0 && Math.round(r.time / STEP) % 6 === 0) {
        frame(r);
        longest = Math.max(longest, r.state.head.tongue);
      }
    });
    expect(longest).toBeGreaterThan(0.9);
  });

  it('keeps finite geometry inside the pool under huge and broken input', () => {
    const r = createThemeRunner(serpentTheme, 1);
    advance(r, 1, at(1e12, -1e12, { clicks: 1e15, typingRate: -1e9, audioLevel: 1e9 }));
    advance(r, 1, at(NaN, Infinity, { clicks: 2e15, load: 1e9, dayPhase: -1e9 }));
    advance(r, 0.2, at(-1, 1, { clicks: 3e15, typingRate: 1e9 }));
    frame(r);
    const { x, y, z } = r.state.pool;
    expect(COIL_MESH.count + HEAD_MESH.count).toBeLessThanOrEqual(CAPACITY);
    for (let i = 0; i < CAPACITY; i++) {
      expect(Math.hypot(x[i]!, y[i]!, z[i]!)).toBeLessThan(C.CLOUD_RADIUS * 1.5);
    }
  });
});
