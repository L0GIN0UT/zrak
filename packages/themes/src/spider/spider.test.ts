import { describe, expect, it } from 'vitest';
import { describeThemeContract } from '../common/contract.testing';
import { cellDigest, frameDigest, type GoldenFrame } from '../common/golden.testing';
import { withMood } from '../common/mood';
import { THEMES } from '../registry';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import * as C from './constants';
import { SPIDER_SCRIPTS, spiderTheme, type SpiderState } from './index';
import { FREEZE } from './brain';
import { levelAt } from './infection';
import { flareOf, groupOf } from './legs';

const script = (name: string): InputScript => SPIDER_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1): ThemeRunner<SpiderState> =>
  runScript(spiderTheme, seed, script(name), t);
const drawn = (r: ThemeRunner<SpiderState>, grid?: { cols: number; rows: number }) => {
  const surface = makeSurface(spiderTheme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
};
const digest = (r: ThemeRunner<SpiderState>): string => {
  const { surface, fx } = drawn(r);
  return cellDigest(surface.glyphs, surface.colors, fx);
};
const contaminated = (s: SpiderState): number => {
  let n = 0;
  for (let i = 0; i < s.field.level.length; i++) if (levelAt(s.field, i, s.time) > C.LEVEL_CUT) n++;
  return n / s.field.level.length;
};
function hold(r: ThemeRunner<SpiderState>, seconds: number, extra: Partial<ThemeInput>): void {
  const from = Math.round(r.time / C.STEP);
  const n = Math.round(seconds / C.STEP);
  for (let i = 1; i <= n; i++) r.advance((from + i) * C.STEP, { ...NEUTRAL_INPUT, ...extra });
}
/** Cells that changed glyph between two frames, as a share of the grid. */
const changed = (a: Uint16Array, b: Uint16Array): number =>
  a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0) / a.length;
/** Bright neutral cells: the body of the spider. */
const bodyCells = (colors: Uint8Array): number => {
  let n = 0;
  for (let o = 0; o < colors.length; o += 3) if ((colors[o + 1] as number) > 150) n++;
  return n;
};

describe('spider theme', { timeout: 60000 }, () => {
  it('is registered with its scripts and reactions', () => {
    expect(THEMES.spider?.theme.id).toBe('spider');
    expect(spiderTheme.reacts).toEqual(['pointer', 'click', 'audio', 'typing', 'time', 'load']);
    for (const n of [
      'rest',
      'walk',
      'chase',
      'edge',
      'click',
      'typing',
      'music',
      'beat',
      'night',
      'dusk',
      'load-high',
      'stalk',
      'freeze',
    ]) {
      expect(SPIDER_SCRIPTS[n]).toBeTypeOf('function');
    }
  });

  it('is deterministic per seed and differs between seeds', () => {
    expect(digest(run('walk', 3, 4))).toBe(digest(run('walk', 3, 4)));
    expect(digest(run('walk', 3, 4))).not.toBe(digest(run('walk', 3, 5)));
  });

  it('draws a large bright body over a dim field, and the field is calm at rest', () => {
    const r = run('rest', 4);
    const a = drawn(r).surface;
    expect(bodyCells(a.colors)).toBeGreaterThan(200);
    hold(r, 1 / 30, {});
    expect(changed(a.glyphs, drawn(r).surface.glyphs)).toBeLessThan(0.03);
    // a corner is field only: faint colours
    for (let i = 0; i < 20 * 3; i++) expect(a.colors[i] as number).toBeLessThan(100);
  });

  it('walks to the pointer with limited speed and waits at the edge when it leaves', () => {
    const r = createThemeRunner(spiderTheme, 1);
    hold(r, 0.1, { pointerX: 1 });
    expect(r.state.x).toBeLessThan(C.WORLD_W / 2 + C.SPEED_MAX * 0.1 + 0.1);
    hold(r, 4, { pointerX: 9, pointerY: 0 });
    const edge = C.WORLD_W / 2 + C.REACH_X * (C.WORLD_W / 2);
    expect(r.state.x).toBeGreaterThan(edge - 3);
    expect(r.state.x).toBeLessThanOrEqual(edge);
    expect(r.state.speed).toBeLessThan(1);
    expect(Math.abs(r.state.heading)).toBeLessThan(0.3);
  });

  it('keeps feet planted and never lifts both groups at once while walking', () => {
    const r = createThemeRunner(spiderTheme, 1);
    let planted = 0;
    let together = 0;
    for (let i = 1; i <= 360; i++) {
      const before = Float64Array.from(r.state.legs.footX);
      r.advance(i * C.STEP, { ...NEUTRAL_INPUT, pointerX: 0.8 });
      const groups = new Set<number>();
      for (let k = 0; k < C.LEGS; k++) {
        if ((r.state.legs.step[k] as number) >= 0) groups.add(groupOf(k));
        else if (r.state.legs.footX[k] === before[k]) planted++;
      }
      if (groups.size === 2) together++;
    }
    expect(planted / (360 * C.LEGS)).toBeGreaterThan(0.4);
    expect(together / 360).toBeLessThan(0.15);
  });

  it('infects what it walks on; the trail persists, heals and never floods the screen', () => {
    const r = run('walk', 14);
    const trail = contaminated(r.state);
    expect(trail).toBeGreaterThan(0.12);
    expect(trail).toBeLessThan(0.7);
    const target = { pointerX: r.state.x / (C.WORLD_W / 2) - 1, pointerY: r.state.y / 37 - 1 };
    hold(r, C.HALF_LIFE, target);
    const later = contaminated(r.state);
    expect(later).toBeGreaterThan(trail * 0.2);
    expect(later).toBeLessThan(trail * 0.95);
    hold(r, 40, target);
    expect(contaminated(r.state)).toBeLessThan(0.08);
  });

  it('typing lays more strokes and makes the legs step sooner', () => {
    const calm = run('walk', 8).state;
    const nervous = run('typing', 8).state;
    expect(nervous.field.strokes).toBeGreaterThan(calm.field.strokes * 2);
    expect(nervous.landings).toBeGreaterThan(calm.landings);
  });

  it('a click lunges, contaminates around the point and glitches once, then recovers', () => {
    const before = run('click', 1.99);
    const at = run('click', 2.3);
    expect(at.state.speed).toBeGreaterThan(C.SPEED_MAX);
    expect(contaminated(at.state)).toBeGreaterThan(contaminated(before.state) + 0.04);
    // the split is over well before the legs have settled: the body is clean again
    expect(drawn(run('click', 2.3)).fx.split).toBe(0);
    const burst = drawn(run('click', 2.05)).fx;
    expect(burst.split).toBeGreaterThan(0);
    expect(burst.tear).toBeGreaterThan(0);
    expect(burst.scan).toBeGreaterThan(0);
    const fx = makeEffects();
    fx.tear = fx.split = fx.scan = 0.9;
    run('click', 2.7).render(makeSurface(spiderTheme), fx);
    expect([fx.tear, fx.split, fx.scan, fx.seed]).toEqual([0, 0, 0, 0]);
    expect(fx.splitCells).toBe(C.DEFAULT_SPLIT_CELLS);
  });

  it('a click makes the legs crouch, flare out and settle', () => {
    expect(flareOf(-1)).toBe(1);
    expect(flareOf(C.CROUCH[0])).toBeCloseTo(C.CROUCH[1], 5);
    expect(flareOf(C.FLARE[0])).toBeCloseTo(C.FLARE[1], 5);
    expect(flareOf(C.SETTLE_SECONDS)).toBe(1);
  });

  it('keeps its distance from a resting pointer, then stretches a spike to it', () => {
    const early = run('stalk', 2).state;
    const late = run('stalk', 6).state;
    const gap = (s: SpiderState) => Math.hypot(s.px - s.x, s.py - s.y);
    expect(early.reach).toBeLessThan(0.1);
    expect(late.reach).toBeGreaterThan(0.9);
    expect(gap(late)).toBeLessThan(gap(early));
    expect(gap(late)).toBeGreaterThan(C.EYE_RX * 2);
  });

  it('freezes while the pointer whips about, the eye still looking, then dashes with a ghost', () => {
    const frozen = run('freeze', 2.9).state;
    expect(frozen.mode).toBe(FREEZE);
    expect(frozen.speed).toBeLessThan(2);
    expect(Math.hypot(frozen.lookX, frozen.lookY)).toBeGreaterThan(0.2);
    const dash = run('freeze', 3.45).state;
    expect(dash.speed).toBeGreaterThan(C.SPEED_MAX);
    expect(dash.ghost).toBeGreaterThan(0.5);
    expect(run('freeze', 6).state.ghost).toBeLessThan(0.05);
  });

  it('moves a limb within 150 ms of a resting pointer starting to move', () => {
    const r = createThemeRunner(spiderTheme, 1);
    hold(r, 2, {});
    hold(r, 0.15, { pointerX: 0.9 });
    expect([...r.state.legs.step].some((u) => u >= 0) || r.state.landings > 0).toBe(true);
  });

  it('moves in skitters with dead stops between them', () => {
    const r = createThemeRunner(spiderTheme, 1);
    let still = 0;
    let fast = 0;
    for (let i = 1; i <= 600; i++) {
      r.advance(i * C.STEP, { ...NEUTRAL_INPUT, pointerX: i < 60 ? 0 : 1, pointerY: -0.8 });
      if (i > 90 && i < 240) {
        if (r.state.speed > 20) fast++;
        if (r.state.speed < 4) still++;
      }
    }
    expect(fast).toBeGreaterThan(40);
    expect(still).toBeGreaterThan(10);
  });

  it('has an eye that stays put and blinks, and slips a limb only now and then', () => {
    const r = createThemeRunner(spiderTheme, 1);
    let blinking = 0;
    let slipping = 0;
    const steps = Math.round(20 / C.STEP);
    for (let i = 1; i <= steps; i++) {
      r.advance(i * C.STEP, NEUTRAL_INPUT);
      if (r.state.blinkLeft > 0) blinking++;
      if (r.state.desyncLeft > 0) slipping++;
    }
    expect(blinking / steps).toBeGreaterThan(0.005);
    expect(blinking / steps).toBeLessThan(0.08);
    expect(slipping / steps).toBeGreaterThan(0.005);
    expect(slipping / steps).toBeLessThan(0.05);
  });

  it('sound swells the glow and onsets twitch the legs; level alone works without bands', () => {
    const red = (r: ThemeRunner<SpiderState>) =>
      drawn(r).surface.colors.reduce((n, v, i) => n + (i % 3 === 0 ? v : 0), 0);
    expect(red(run('music', 3.02))).toBeGreaterThan(red(run('rest', 3.02)) * 1.04);
    expect(run('beat', 3.02).state.twitches).toBeGreaterThan(run('rest', 3.02).state.twitches + 6);
    expect(run('beat', 3.06).state.audio.bass).toBeGreaterThan(0.6);
  });

  it('neutral or absent day and load leave the frame identical; night, dusk and load change it', () => {
    const base = digest(run('rest', 6));
    // noon and an idle PC look exactly like no values at all
    const neutral = withMood(script('rest'), { dayPhase: 0.5, load: 0 });
    expect(digest(runScript(spiderTheme, 1, neutral, 6))).toBe(base);
    for (const name of ['night', 'dusk', 'load-high']) expect(digest(run(name, 6))).not.toBe(base);
  });

  it('draws the recorded frames', () => {
    const golden: readonly GoldenFrame[] = [
      ['rest', 3, 168, 74, 1, '3195f3d3c630d4a4'],
      ['walk', 6, 168, 74, 1, 'aff560fb0dfaabbb'],
      ['click', 2.1, 168, 74, 1, '798a8056168607d2'],
      ['music', 3, 84, 37, 2, 'b94a8f5f4f88232b'],
    ];
    for (const [name, t, cols, rows, seed, expected] of golden) {
      const got = frameDigest(spiderTheme, script(name), seed, t, { cols, rows });
      expect(got, `${name} @${t} ${cols}x${rows}`).toBe(expected);
    }
  });
});

describeThemeContract({
  theme: spiderTheme,
  scripts: SPIDER_SCRIPTS,
  scriptNames: ['walk', 'click'],
  clicksRegistered: (s) => s.clickSerial,
});
