import { describe, expect, it } from 'vitest';
import { describeThemeContract } from '../common/contract.testing';
import { frameDigest } from '../common/golden.testing';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import { TAU } from '../math';
import * as C from './constants';
import { BLACKHOLE_SCRIPTS, blackholeTheme, type BlackholeState } from './index';
import { shockRadius } from './state';

type Runner = ThemeRunner<BlackholeState>;

const script = (name: string): InputScript => BLACKHOLE_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1): Runner =>
  runScript(blackholeTheme, seed, script(name), t);

function drawn(r: Runner) {
  const surface = makeSurface(blackholeTheme);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

/** Runs `seconds` with a constant input, from where the runner stands. */
function hold(r: Runner, seconds: number, extra: Partial<ThemeInput>): void {
  const end = r.time + seconds;
  while (r.time + 1e-9 < end)
    r.advance(r.time + blackholeTheme.step, { ...NEUTRAL_INPUT, ...extra });
}

const liveClumps = (s: BlackholeState): number => s.cr.reduce((n, r) => n + (r >= 0 ? 1 : 0), 0);

/** Cells inside the horizon that the near side of the disc cannot cross, and how many carry ink. */
function horizonCells(r: Runner): { total: number; inked: number } {
  const { surface } = drawn(r);
  const s = r.state;
  const { cols, rows } = surface;
  let total = 0;
  let inked = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const dx = (col - (cols - 1) / 2) * C.CELL_ASPECT - s.hx;
      const dy = row - (rows - 1) / 2 - s.hy;
      const above = dy * Math.cos(s.roll) - dx * Math.sin(s.roll) <= 0;
      if (!above || Math.hypot(dx, dy) > C.HORIZON_R * 0.9) continue;
      total++;
      if (surface.glyphs[row * cols + col]) inked++;
    }
  }
  return { total, inked };
}

/** Sum of all colour channels: how much light the frame holds. */
const light = (r: Runner): number => drawn(r).surface.colors.reduce((n, v) => n + v, 0);

describeThemeContract({
  theme: blackholeTheme,
  scripts: BLACKHOLE_SCRIPTS,
  scriptNames: ['click', 'typing'],
  clicksRegistered: (s: BlackholeState) => s.clicksDone,
});

describe('blackhole theme', { timeout: 60000 }, () => {
  it('is registered with the planned scripts', () => {
    expect(THEMES.blackhole?.theme.id).toBe('blackhole');
    expect(blackholeTheme.reacts).toEqual(['pointer', 'click', 'audio', 'typing', 'time', 'load']);
    for (const n of ['rest', 'sweep', 'click', 'typing', 'music', 'beat', 'night', 'dusk']) {
      expect(BLACKHOLE_SCRIPTS[n]).toBeTypeOf('function');
    }
    expect(BLACKHOLE_SCRIPTS['load-high']).toBeTypeOf('function');
  });

  it('the hole stays in the middle whatever the pointer does', () => {
    const r = createThemeRunner(blackholeTheme, 1);
    let far = 0;
    for (const [px, py] of [
      [0.9, 0.8],
      [-0.9, -0.8],
      [9, 9],
    ] as const) {
      for (let i = 0; i < 20; i++) {
        hold(r, 0.5, { pointerX: px, pointerY: py });
        far = Math.max(far, Math.abs(r.state.hx), Math.abs(r.state.hy));
      }
    }
    expect(far).toBeLessThan(C.DRIFT * 1.2);
  });

  it('the disc leans toward the pointer and levels when it is away', () => {
    const roll = (px: number): number => {
      const r = createThemeRunner(blackholeTheme, 1);
      hold(r, 3, { pointerX: px });
      return r.state.roll;
    };
    expect(roll(0.8) - roll(-0.8)).toBeGreaterThan(C.LEAN_ROLL);
    expect(Math.abs(roll(9) - C.DISC_ROLL)).toBeLessThan(0.08);
  });

  it('keeps the horizon black', () => {
    for (const [name, t] of [
      ['rest', 4],
      ['sweep', 2],
      ['click', 2.05],
      ['click', 2.3],
      ['typing', 5.5],
      ['load-high', 4],
    ] as const) {
      const { total, inked } = horizonCells(run(name, t));
      expect(total, `${name} ${t}`).toBeGreaterThan(80);
      expect(inked, `${name} ${t}`).toBe(0);
    }
  });

  it('a click launches a shock ring that only grows, with a glitch that recovers', () => {
    const r = run('click', 2);
    let last = 0;
    for (let t = 2.05; t < 2.7; t += 0.05) {
      r.advance(t, script('click')(t));
      const radius = shockRadius(r.state);
      expect(radius).toBeGreaterThan(last);
      last = radius;
    }
    expect(last).toBeGreaterThan(60);
    expect(drawn(run('click', 2.1)).fx.split).toBeGreaterThan(0.4);
    const after = drawn(run('click', 3)).fx;
    expect([after.tear, after.split, after.scan]).toEqual([0, 0, 0]);
    expect(light(run('click', 2.3))).toBeGreaterThan(light(run('rest', 2.3)) * 1.3);
  });

  it('a second click does not cut the first one short: both rings run to their end', () => {
    const r = createThemeRunner(blackholeTheme, 1);
    hold(r, 2, {});
    hold(r, 0.3, { clicks: 1 });
    const first = shockRadius(r.state);
    hold(r, 0.1, { clicks: 2 });
    // the new ring has started, the old one is kept and has gone on growing
    expect(shockRadius(r.state)).toBeLessThan(first);
    const kept = Math.max(...r.state.echoAge);
    expect(kept).toBeGreaterThan(0.39);
    expect(drawn(r).fx.split).toBeGreaterThan(0.4);
    expect(r.state.tables?.f.rings).toBe(2);
    hold(r, 2, { clicks: 2 });
    expect(Math.max(...r.state.echoAge)).toBe(-1);
    expect(drawn(r).fx.split).toBe(0);
    expect(r.state.tables?.f.rings).toBe(0);
  });

  it('matter swings in round the hole instead of dropping straight at it', () => {
    const r = createThemeRunner(blackholeTheme, 1);
    hold(r, 0.2, { typingRate: 1 });
    const i = r.state.cr.findIndex((v) => v >= 0);
    expect(i).toBeGreaterThanOrEqual(0);
    const from = r.state.cr[i]!;
    let turned = 0;
    let last = r.state.ca[i]!;
    let fastest = 0;
    let slowest = Infinity;
    while (r.state.cr[i]! >= 0 && r.state.cr[i]! <= from) {
      const before = r.state.cr[i]!;
      hold(r, 1 / 60, {});
      const now = r.state.cr[i]!;
      if (now < 0 || now > before) break;
      const a = r.state.ca[i]!;
      turned += (a - last + TAU) % TAU;
      last = a;
      fastest = Math.max(fastest, before - now);
      slowest = Math.min(slowest, before - now);
    }
    // more than half a turn on the way in
    expect(turned).toBeGreaterThan(Math.PI);
    expect(fastest).toBeGreaterThan(0);
    expect(slowest).toBeGreaterThan(0);
  });

  it('sends more matter in the faster the typing', () => {
    const count = (typingRate: number): number => {
      const r = createThemeRunner(blackholeTheme, 1);
      hold(r, 5, { typingRate });
      return r.state.clumpSpawns;
    };
    const idle = count(0);
    const slow = count(0.4);
    const fast = count(1);
    expect(slow).toBeGreaterThan(idle + 5);
    expect(fast).toBeGreaterThan(slow + 10);
    expect(liveClumps(run('typing', 4).state)).toBeGreaterThan(5);
  });

  it('sound lights the disc', () => {
    const quiet = createThemeRunner(blackholeTheme, 1);
    const loud = createThemeRunner(blackholeTheme, 1);
    hold(quiet, 1, {});
    hold(loud, 1, { audioLevel: 0.9 });
    expect(light(loud)).toBeGreaterThan(light(quiet) * 1.08);
  });

  it('is deterministic per seed', () => {
    const digest = (seed: number) =>
      frameDigest(blackholeTheme, script('click'), seed, 2.3, blackholeTheme.grid);
    expect(digest(1)).toBe(digest(1));
    expect(digest(2)).not.toBe(digest(1));
  });

  it('draws the recorded frames', () => {
    // a deliberate look change re-takes these
    const golden = [
      ['rest', 3, '096360188ac3b38f'],
      ['sweep', 3, '0df9abb19b2f175a'],
      ['click', 2.3, 'd9b888d1537960eb'],
      ['typing', 5, 'd1a6d5657106bd66'],
      ['music', 6, 'e1b5a9f0d7b9eb35'],
    ] as const;
    for (const [name, t, digest] of golden) {
      expect(frameDigest(blackholeTheme, script(name), 1, t, blackholeTheme.grid), name).toBe(
        digest,
      );
    }
  });

  it('absent mood inputs draw the same frame as neutral ones', () => {
    const neutral: InputScript = (t) => ({ ...script('rest')(t), dayPhase: 0.5, load: 0 });
    const grid = blackholeTheme.grid;
    expect(frameDigest(blackholeTheme, neutral, 1, 3, grid)).toBe(
      frameDigest(blackholeTheme, script('rest'), 1, 3, grid),
    );
  });
});
