import { describe, expect, it } from 'vitest';
import { describeThemeContract } from '../common/contract.testing';
import { frameDigest } from '../common/golden.testing';
import { runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type ThemeInput } from '../types';
import * as C from './constants';
import { eyewallTheme, EYEWALL_SCRIPTS } from './index';
import { buildSites } from './layout';
import type { EyewallState } from './state';

describeThemeContract<EyewallState>({
  theme: eyewallTheme,
  scripts: EYEWALL_SCRIPTS,
  scriptNames: ['click', 'typing'],
  clicksRegistered: (s) => s.waves,
});

const STEP = eyewallTheme.step;
const input = (extra: Partial<ThemeInput>): ThemeInput => ({ ...NEUTRAL_INPUT, ...extra });

function run(seed: number, seconds: number, extra: Partial<ThemeInput>): EyewallState {
  const s = eyewallTheme.create(seed);
  for (let i = 0; i < seconds / STEP; i++) eyewallTheme.update(s, input(extra), STEP);
  return s;
}

const awake = (s: EyewallState): number[] => s.sites.map((_, i) => s.eyes.want[i] as number);

describe('eyewall: layout', () => {
  it('packs eyes of three sizes without overlapping openings, for many seeds', () => {
    for (let seed = 0; seed < 40; seed++) {
      const sites = buildSites(seed);
      expect(sites).toHaveLength(C.SITES);
      expect(new Set(sites.map((s) => s.size)).size).toBe(3);
      for (const [i, a] of sites.entries()) {
        // centres stay on the wall; the large eyes stay whole
        expect(Math.abs(a.x)).toBeLessThan(C.HALF_W);
        expect(Math.abs(a.y)).toBeLessThan(C.HALF_H);
        if (a.size === 0) expect(Math.abs(a.x) + a.a).toBeLessThan(C.HALF_W);
        // no giants, and the smallest still reads as an eye
        expect((2 * a.a) / C.CELL_ASPECT).toBeGreaterThan(22);
        expect((2 * a.a) / C.CELL_ASPECT).toBeLessThan(49);
        for (const b of sites.slice(i + 1)) {
          const dx = (a.x - b.x) / (a.a + b.a);
          const dy = (a.y - b.y) / (a.up + b.up);
          expect(Math.hypot(dx, dy), `seed ${seed}`).toBeGreaterThan(0.95);
        }
      }
    }
  });

  it('varies the copies of the one photograph', () => {
    const sites = buildSites(7);
    expect(new Set(sites.map((s) => s.mirror)).size).toBe(2);
    expect(new Set(sites.map((s) => s.rest)).size).toBeGreaterThan(3);
    // one colour style: only the veins and a few percent of brightness differ
    expect(sites.filter((s) => s.kind === 1)).toHaveLength(3);
    const gains = sites.map((s) => s.gain);
    expect(Math.max(...gains) / Math.min(...gains)).toBeLessThan(1.09);
  });
});

describe('eyewall: behaviour', () => {
  it('runs the photo eye ambient glitch now and then, without any input', () => {
    const s = eyewallTheme.create(7);
    let frames = 0;
    const total = 30 / STEP;
    for (let i = 0; i < total; i++) {
      eyewallTheme.update(s, NEUTRAL_INPUT, STEP);
      if (s.ambient.active) frames++;
    }
    expect(s.ambient.count).toBeGreaterThan(6);
    expect(frames / total).toBeGreaterThan(0.02);
    expect(frames / total).toBeLessThan(0.15);
  });

  it('turns every eye toward the cursor', () => {
    const s = run(7, 2, { pointerX: 0.9, pointerY: 0.6 });
    for (const [i, site] of s.sites.entries()) {
      const dx = 0.9 * C.HALF_W - site.x;
      const dy = 0.6 * C.HALF_H - site.y;
      const gx = s.eyes.gx[i] as number;
      const gy = s.eyes.gy[i] as number;
      if (Math.hypot(dx, dy) < 25) continue;
      const cos = (dx * gx + dy * gy) / (Math.hypot(dx, dy) * Math.hypot(gx, gy));
      expect(cos, `eye ${i}`).toBeGreaterThan(0.85);
    }
  });

  it('sends the blink wave out from the click, nearest eyes first, across in about half a second', () => {
    const s = run(7, 1, { pointerX: -0.8, pointerY: 0.5 });
    const origin = { x: -0.8 * C.HALF_W, y: 0.5 * C.HALF_H };
    const reached = new Map<number, number>();
    const shut = new Set<number>();
    for (let k = 1; k <= 1 / STEP; k++) {
      eyewallTheme.update(s, input({ pointerX: -0.8, pointerY: 0.5, clicks: 1 }), STEP);
      for (let i = 0; i < s.sites.length; i++) {
        if (!reached.has(i) && (s.eyes.hit[i] as number) < 1) reached.set(i, k * STEP);
        if ((s.eyes.open[i] as number) < 0.15) shut.add(i);
      }
    }
    expect(reached.size).toBe(s.sites.length);
    const dist = (i: number): number =>
      Math.hypot(s.sites[i]!.x - origin.x, s.sites[i]!.y - origin.y);
    const order = [...reached.keys()].sort((a, b) => dist(a) - dist(b));
    const times = order.map((i) => reached.get(i) as number);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.at(-1)).toBeLessThan(0.6);
    expect(times.at(-1)! - times[0]!).toBeGreaterThan(0.25);
    for (let i = 0; i < s.sites.length; i++) expect(shut.has(i)).toBe(true);
  });

  it('snaps wide open with tiny pupils and veins, then recovers, with a short glitch', () => {
    const s = run(7, 1, {});
    const click = (seconds: number): void => {
      for (let i = 0; i < seconds / STEP; i++) {
        eyewallTheme.update(s, input({ clicks: 1 }), STEP);
      }
    };
    const fx = makeEffects();
    const render = (): void => eyewallTheme.render(s, makeSurface(eyewallTheme), fx);
    click(0.1);
    render();
    expect(fx.tear).toBeGreaterThan(0.3);
    expect(fx.split).toBeGreaterThan(0.5);
    click(0.6);
    render();
    expect([fx.tear, fx.split, fx.scan]).toEqual([0, 0, 0]);
    const wide = s.sites.filter((_, i) => (s.eyes.open[i] as number) > 1.1).length;
    expect(wide).toBeGreaterThan(8);
    expect(Math.max(...s.eyes.veins)).toBeGreaterThan(0.6);
    expect(Math.min(...s.eyes.pupil)).toBeLessThan(0.25);
    click(3);
    expect(Math.max(...s.eyes.veins)).toBe(0);
    expect(Math.min(...s.eyes.pupil)).toBeGreaterThan(0.25);
  });

  it('lets go of the cursor eye by eye and slowly changes which sites hold an eye', () => {
    const s = run(7, 6, { pointerX: 0.5 });
    const loose = s.sites.filter((_, i) => s.idle > (s.eyes.release[i] as number)).length;
    expect(loose).toBeGreaterThan(0);
    expect(loose).toBeLessThan(s.sites.length);
    const before = awake(s);
    for (let i = 0; i < 50 / STEP; i++) eyewallTheme.update(s, input({ pointerX: 0.5 }), STEP);
    expect(s.turns).toBeGreaterThanOrEqual(3);
    expect(awake(s)).not.toEqual(before);
    expect(awake(s).reduce((a, b) => a + b, 0)).toBe(C.SITES - C.DORMANT);
  });

  it('reads while typing and squints shut under the cursor', () => {
    const t = run(7, 2, { typingRate: 0.8 });
    for (let i = 0; i < t.sites.length; i++) expect(t.eyes.gy[i]).toBeGreaterThan(0.4);
    const probe = eyewallTheme.create(7);
    const site = probe.sites[0]!;
    const s = run(7, 1, { pointerX: site.x / C.HALF_W, pointerY: site.y / C.HALF_H });
    expect(s.eyes.open[0]).toBeLessThan(0.75);
  });

  it('dilates with bass, blinks on an onset and sleeps more at night', () => {
    const quiet = run(7, 1, {});
    const loud = run(7, 1, { audioLevel: 0.9 });
    expect(loud.eyes.pupil[1]).toBeGreaterThan((quiet.eyes.pupil[1] as number) + 0.15);
    eyewallTheme.update(quiet, input({ audioLevel: 0.9 }), STEP);
    expect(quiet.eyes.blink.filter((b) => b < 0.01).length).toBeGreaterThan(2);
    const night = run(7, 20, { dayPhase: 0 });
    const day = run(7, 20, {});
    const shut = (s: EyewallState): number => s.eyes.open.filter((o) => o < 0.05).length;
    expect(shut(night)).toBeGreaterThan(shut(day) + 1);
  });

  it('draws absent optional inputs exactly like their neutral values', () => {
    const base = EYEWALL_SCRIPTS['click']!;
    const neutral = (t: number): ThemeInput => ({
      ...base(t),
      dayPhase: 0.5,
      load: 0,
      audioBands: new Array<number>(32).fill(0),
    });
    for (const t of [1, 2.3, 5]) {
      expect(frameDigest(eyewallTheme, neutral, 7, t, C.GRID)).toBe(
        frameDigest(eyewallTheme, base, 7, t, C.GRID),
      );
    }
  });

  it('is deterministic per seed and differs between seeds', () => {
    const digest = (seed: number): string =>
      frameDigest(eyewallTheme, EYEWALL_SCRIPTS['idle']!, seed, 20, C.GRID);
    expect(digest(3)).toBe(digest(3));
    expect(digest(3)).not.toBe(digest(4));
    expect(runScript(eyewallTheme, 3, EYEWALL_SCRIPTS['idle']!, 20).describe()).toContain(
      `eyes ${C.SITES - C.DORMANT}`,
    );
  });
});
