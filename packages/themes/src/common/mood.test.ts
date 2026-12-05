/* eslint-disable @typescript-eslint/no-explicit-any --
   The cases of five different themes share one table, so their states are erased here. */
import { describe, expect, it } from 'vitest';
import { daylight } from '../daylight';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { flockStats, swarmTheme, SWARM_SCRIPTS, type SwarmState } from '../swarm';
import { signalTheme, SIGNAL_SCRIPTS, type SignalState } from '../signal';
import { skullTheme, SKULL_SCRIPTS } from '../skull';
import { statueTheme, STATUE_SCRIPTS } from '../statue';
import { rainTheme, RAIN_SCRIPTS, type RainState } from '../rain';
import type { HeadState } from '../head3d/state';
import type { InputScript, ThemeDefinition, ThemeInput, ThemeSurface } from '../types';
import { getGc, measureHeapPerFrame } from './heap.testing';
import { createMood, gradeCells, moodScripts, stepMood, withMood } from './mood';

const hash = (parts: ArrayLike<number>[]): number => {
  let h = 2166136261;
  for (const a of parts)
    for (let i = 0; i < a.length; i++) h = Math.imul(h ^ (a[i] as number), 16777619) >>> 0;
  return h;
};

interface Case {
  readonly id: string;
  readonly theme: ThemeDefinition<any>;
  readonly scripts: Readonly<Record<string, InputScript>>;
  /** The base script of the mood comparisons and its `rest` golden points: [script, time, hash]. */
  readonly base: string;
  readonly golden: readonly (readonly [string, number, number])[];
  /** How lively the picture is (it must grow with the load). */
  activity(state: any, surface: ThemeSurface): number;
}

const inkCount = (_s: unknown, surface: ThemeSurface): number => {
  let n = 0;
  for (const g of surface.glyphs) if (g > 0) n++;
  return n;
};

const CASES: readonly Case[] = [
  {
    id: 'signal',
    theme: signalTheme,
    scripts: SIGNAL_SCRIPTS,
    base: 'rest',
    // taken from the implementation before the mood existed
    golden: [
      ['rest', 3, 2511224852],
      ['music', 6, 1866043602],
      ['click', 3.5, 1297362034],
    ],
    activity: (s: SignalState) => s.bar.reduce((a, b) => a + b, 0),
  },
  {
    id: 'swarm',
    theme: swarmTheme,
    scripts: SWARM_SCRIPTS,
    base: 'rest',
    golden: [
      ['rest', 3, 3987193128],
      ['sweep', 4, 2889291054],
      ['click', 3.5, 607415005],
    ],
    activity: (s: SwarmState) => flockStats(s, { cx: 0, cy: 0, radius: 0 }).radius,
  },
  {
    // skull and statue: re-taken when the real background (field, embers, motes) replaced the haze
    id: 'skull',
    theme: skullTheme,
    scripts: SKULL_SCRIPTS,
    base: 'rest',
    golden: [
      ['rest', 3, 2610772349],
      ['sweep', 3, 310737195],
      ['click', 2, 2097578726],
    ],
    activity: inkCount,
  },
  {
    id: 'statue',
    theme: statueTheme,
    scripts: STATUE_SCRIPTS,
    base: 'rest',
    golden: [
      ['rest', 3, 2444035647],
      ['sweep', 3, 2736700964],
      ['click', 2, 419534310],
    ],
    activity: inkCount,
  },
  {
    id: 'rain',
    theme: rainTheme,
    scripts: RAIN_SCRIPTS,
    base: 'calm',
    golden: [
      ['calm', 4, 379316763],
      ['storm', 5, 1402382210],
      ['lightning', 2.3, 3332650970],
    ],
    activity: (s: RainState) => s.drive + 40 * Math.abs(s.fogX),
  },
];

function frameOf(theme: ThemeDefinition<any>, r: ThemeRunner<any>) {
  const surface = makeSurface(theme);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

const frameHash = (theme: ThemeDefinition<any>, r: ThemeRunner<any>): number => {
  const { surface, fx } = frameOf(theme, r);
  return hash([
    surface.glyphs,
    surface.colors,
    [fx.tear, fx.split, fx.scan, fx.seed, fx.splitCells],
  ]);
};

/** Mean colour of the cells that carry a glyph: temperature (blue over red) and luminance. */
function colourOf(surface: ThemeSurface) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < surface.glyphs.length; i++) {
    if (surface.glyphs[i] === 0) continue;
    r += surface.colors[i * 3] as number;
    g += surface.colors[i * 3 + 1] as number;
    b += surface.colors[i * 3 + 2] as number;
    n++;
  }
  return { blueOverRed: b / r, lum: (0.3 * r + 0.59 * g + 0.11 * b) / n, n };
}

const REST_SECONDS = 14;

/** A settled run (the mood eases in about 3 s) of the case's base script with extra fixed inputs. */
const settledCache = new Map<string, ReturnType<typeof runSettled>>();
function runSettled(c: Case, extra: Partial<{ dayPhase: number; load: number }>) {
  const base = c.scripts[c.base] as InputScript;
  const script = Object.keys(extra).length > 0 ? withMood(base, extra) : base;
  const r = runScript(c.theme, 7, script, REST_SECONDS);
  return { r, ...frameOf(c.theme, r) };
}
function settled(c: Case, extra: Partial<{ dayPhase: number; load: number }>) {
  const key = `${c.id} ${JSON.stringify(extra)}`;
  let v = settledCache.get(key);
  if (!v) settledCache.set(key, (v = runSettled(c, extra)));
  return v;
}

describe('mood: the eased inputs', () => {
  it('is neutral without inputs and settles exactly', () => {
    const m = createMood();
    const none: ThemeInput = {
      pointerX: 0,
      pointerY: 0,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    };
    for (let i = 0; i < 1000; i++) stepMood(m, none, 1 / 120);
    expect(m).toEqual({ day: 1, warm: 0, load: 0 });
    for (let i = 0; i < 4800; i++) stepMood(m, { ...none, dayPhase: 0, load: 1 }, 1 / 120);
    expect(m.day).toBe(0);
    expect(m.load).toBe(1);
    for (let i = 0; i < 4800; i++) stepMood(m, none, 1 / 120);
    expect(m).toEqual({ day: 1, warm: 0, load: 0 });
  });

  it('moves smoothly: no step is larger than the time constant allows', () => {
    const m = createMood();
    const night: ThemeInput = {
      pointerX: 0,
      pointerY: 0,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
      dayPhase: 0.0,
      load: 1,
    };
    let prev = { ...m };
    for (let i = 0; i < 600; i++) {
      stepMood(m, night, 1 / 120);
      expect(Math.abs(m.day - prev.day)).toBeLessThan(0.004);
      expect(Math.abs(m.load - prev.load)).toBeLessThan(0.01);
      prev = { ...m };
    }
  });

  it('treats hostile values as absent or clamps them', () => {
    const base: ThemeInput = {
      pointerX: 0,
      pointerY: 0,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    };
    const run = (extra: Partial<ThemeInput>) => {
      const m = createMood();
      for (let i = 0; i < 3000; i++) stepMood(m, { ...base, ...extra }, 1 / 120);
      return m;
    };
    const neutral = { day: 1, warm: 0, load: 0 };
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(run({ dayPhase: v, load: v })).toEqual(neutral);
    }
    expect(run({ load: 9 }).load).toBe(1);
    expect(run({ load: -4 }).load).toBe(0);
    // a phase outside 0..1 wraps around the day like `daylight` does
    expect(run({ dayPhase: 1.5 }).day).toBeCloseTo(daylight(0.5), 6);
    expect(run({ dayPhase: -0.5 }).day).toBeCloseTo(daylight(0.5), 6);
    expect(() => stepMood(createMood(), base, NaN)).not.toThrow();
    const m = createMood();
    stepMood(m, { ...base, dayPhase: 0, load: 1 }, 0);
    stepMood(m, { ...base, dayPhase: 0, load: 1 }, -1);
    expect(m).toEqual(neutral);
  });

  it('grades nothing at the neutral values and keeps empty cells untouched', () => {
    const glyphs = new Uint16Array([0, 1, 2]);
    const colors = new Uint8Array([9, 9, 9, 100, 50, 25, 255, 255, 255]);
    const copy = colors.slice();
    gradeCells(glyphs, colors, 3, 1, 0);
    expect(colors).toEqual(copy);
    gradeCells(glyphs, colors, 3, 0, 0);
    expect([...colors.slice(0, 3)]).toEqual([9, 9, 9]);
    // night: colder (blue over red up) and darker, never out of range
    const [r, g, b] = [colors[3] as number, colors[4] as number, colors[5] as number];
    expect(b / r).toBeGreaterThan(25 / 100);
    expect(0.3 * r + 0.59 * g + 0.11 * b).toBeLessThan(0.3 * 100 + 0.59 * 50 + 0.11 * 25);
    // a count longer than the buffers is clamped to them
    expect(() => gradeCells(glyphs, colors, 99, 0.2, 0.5)).not.toThrow();
  });

  it('builds the three judged scripts on top of a base script', () => {
    const base: InputScript = () => ({
      pointerX: 0,
      pointerY: 0,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    });
    const s = moodScripts(base);
    expect(s.night?.(0).dayPhase).toBe(0);
    expect(s.night?.(0).load).toBeUndefined();
    expect(s.dusk?.(0).dayPhase).toBe(0.8);
    expect(s['load-high']?.(0).load).toBe(1);
    expect(s['load-high']?.(0).dayPhase).toBeUndefined();
  });
});

describe.each(CASES)('$id: time of day and PC load', (c) => {
  it('reacts to time and load', () => {
    expect(c.theme.reacts).toContain('time');
    expect(c.theme.reacts).toContain('load');
    for (const name of ['night', 'dusk', 'load-high'])
      expect(c.scripts[name], name).toBeTypeOf('function');
    expect(c.scripts.night?.(1).dayPhase).toBe(0);
    expect(c.scripts.dusk?.(1).dayPhase).toBe(0.8);
    expect(c.scripts['load-high']?.(1).load).toBe(1);
  });

  it('without the inputs the frames are byte-identical to the implementation before the mood', () => {
    for (const [name, t, expected] of c.golden) {
      const r = runScript(c.theme, 7, c.scripts[name] as InputScript, t);
      expect(frameHash(c.theme, r), `${c.id} ${name} t=${t}`).toBe(expected);
    }
  });

  it('hostile values behave as absent (NaN, Infinity) or clamp (out of range)', () => {
    const [name, t, expected] = c.golden[0] as readonly [string, number, number];
    const script = c.scripts[name] as InputScript;
    for (const bad of [NaN, Infinity, -Infinity]) {
      const r = runScript(c.theme, 7, withMood(script, { dayPhase: bad, load: bad }), t);
      expect(frameHash(c.theme, r), `${bad}`).toBe(expected);
    }
    const hi = runScript(c.theme, 7, withMood(script, { load: 7 }), t);
    const one = runScript(c.theme, 7, withMood(script, { load: 1 }), t);
    expect(frameHash(c.theme, hi)).toBe(frameHash(c.theme, one));
    const lo = runScript(c.theme, 7, withMood(script, { load: -3 }), t);
    expect(frameHash(c.theme, lo)).toBe(expected);
    const wrapped = runScript(c.theme, 7, withMood(script, { dayPhase: 1.25 }), t);
    const direct = runScript(c.theme, 7, withMood(script, { dayPhase: 0.25 }), t);
    expect(frameHash(c.theme, wrapped)).toBe(frameHash(c.theme, direct));
    const shown = frameOf(c.theme, hi).surface;
    for (const g of shown.glyphs) expect(g).toBeLessThan(shown.chars.length);
  });

  it('night is colder and darker than day, dusk is warmer', () => {
    const day = colourOf(settled(c, {}).surface);
    const night = colourOf(settled(c, { dayPhase: 0 }).surface);
    const dusk = colourOf(settled(c, { dayPhase: 0.8 }).surface);
    expect(night.blueOverRed).toBeGreaterThan(day.blueOverRed * 1.15);
    expect(night.lum).toBeLessThan(day.lum * 0.9);
    expect(night.lum).toBeGreaterThan(day.lum * 0.6);
    expect(dusk.blueOverRed).toBeLessThan(day.blueOverRed);
    // night keeps the picture: the same cells carry glyphs, give or take the richer background
    expect(night.n).toBeGreaterThanOrEqual(day.n);
    expect(night.n).toBeLessThan(day.n * 1.25);
  });

  it('a heavy load makes the picture livelier than no load', () => {
    const idle = settled(c, {});
    const busy = settled(c, { load: 1 });
    expect(c.activity(busy.r.state, busy.surface)).toBeGreaterThan(
      c.activity(idle.r.state, idle.surface),
    );
    // livelier but not noise: the ink does not run away
    expect(inkCount(null, busy.surface)).toBeLessThan(inkCount(null, idle.surface) * 1.6);
  });

  it('a jump of either input changes the next frame only a little', () => {
    const base = c.scripts[c.base] as InputScript;
    const settleFirst = () => {
      const r = createThemeRunner(c.theme, 7);
      const step = c.theme.step;
      for (let i = 0; i < Math.round(4 / step); i++) r.advance((i + 1) * step, base(i * step));
      return r;
    };
    for (const jump of [{ dayPhase: 0 }, { load: 1 }] as const) {
      const control = settleFirst();
      const test = settleFirst();
      const step = c.theme.step;
      const at = control.time;
      const next = base(at);
      control.advance(at + step, next);
      test.advance(at + step, { ...next, ...jump });
      const a = frameOf(c.theme, control).surface;
      const b = frameOf(c.theme, test).surface;
      let glyphDiff = 0;
      let worst = 0;
      for (let i = 0; i < a.glyphs.length; i++) if (a.glyphs[i] !== b.glyphs[i]) glyphDiff++;
      // colour change of the cells that keep their glyph (a cell that flips glyph changes by itself)
      for (let i = 0; i < a.glyphs.length; i++) {
        if (a.glyphs[i] !== b.glyphs[i] || a.glyphs[i] === 0) continue;
        for (let k = 0; k < 3; k++)
          worst = Math.max(
            worst,
            Math.abs((a.colors[i * 3 + k] as number) - (b.colors[i * 3 + k] as number)),
          );
      }
      expect(glyphDiff / a.glyphs.length, JSON.stringify(jump)).toBeLessThan(0.004);
      expect(worst, JSON.stringify(jump)).toBeLessThan(6);
    }
  });

  it('a render at night under load does not allocate', (ctx) => {
    if (!getGc()) ctx.skip();
    const base = c.scripts[c.base] as InputScript;
    const r = runScript(c.theme, 1, withMood(base, { dayPhase: 0.9, load: 0.8 }), 4);
    const surface = makeSurface(c.theme);
    const fx = makeEffects();
    const probe = measureHeapPerFrame(() => r.render(surface, fx), { frames: 8, tries: 400 });
    if (!probe) ctx.skip();
    expect(probe!.bytesPerFrame).toBeLessThan(8192);
  });

  it('keeps the state finite and the glyphs in range for a run with the inputs flipping', () => {
    const base = c.scripts[c.base] as InputScript;
    const r = createThemeRunner(c.theme, 3);
    const step = c.theme.step;
    for (let i = 0; i < Math.round(8 / step); i++) {
      const phase = (i * step) / 8;
      const t = i * step;
      const input: ThemeInput = {
        ...base(t),
        dayPhase: (phase * 3) % 1,
        load: Math.abs(Math.sin(t)),
      };
      r.advance((i + 1) * step, i % 400 < 5 ? { ...input, dayPhase: NaN, load: NaN } : input);
    }
    const { surface, fx } = frameOf(c.theme, r);
    for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
    expect(Number.isFinite(fx.tear + fx.split + fx.scan + fx.seed + fx.splitCells)).toBe(true);
    expect(r.describe()).not.toMatch(/NaN|Infinity/);
  });
});

describe('head themes: the mood does not leak between instances', () => {
  it('a skull at night does not change a statue next to it', () => {
    const alone = runScript(statueTheme, 7, STATUE_SCRIPTS.rest as InputScript, 3);
    const a = createThemeRunner<HeadState>(statueTheme, 7);
    const b = createThemeRunner<HeadState>(skullTheme, 7);
    const step = statueTheme.step;
    const rest = STATUE_SCRIPTS.rest as InputScript;
    for (let i = 0; i < Math.round(3 / step); i++) {
      a.advance((i + 1) * step, rest(i * step));
      b.advance((i + 1) * step, { ...rest(i * step), dayPhase: 0, load: 1 });
    }
    expect(frameHash(statueTheme, a)).toBe(frameHash(statueTheme, alone));
  });
});
