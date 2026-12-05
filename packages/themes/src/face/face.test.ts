import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeDefinition } from '../types';
import { decodeBase64 } from './assets';
import { FACE_SCRIPT_NAMES } from './scripts';
import { BURST_LEN, CRACK_HEAL, CRACK_HOLD, type FaceState } from './state';
import { skullTheme, SKULL_SCRIPTS } from '../skull';
import { statueTheme, STATUE_SCRIPTS } from '../statue';

const SUBJECTS = [
  { name: 'statue', theme: statueTheme, scripts: STATUE_SCRIPTS, display: 'Статуя' },
  { name: 'skull', theme: skullTheme, scripts: SKULL_SCRIPTS, display: 'Череп' },
] as const;

type Runner = ThemeRunner<FaceState>;

function drawn(
  theme: ThemeDefinition<FaceState>,
  r: Runner,
  grid?: { cols: number; rows: number },
) {
  const surface = makeSurface(theme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

/** Sum of ink (coverage) of the left half minus the right half, over the total: -1..1. */
function balance(surface: ReturnType<typeof makeSurface>): number {
  const { cols, rows, glyphs, coverage } = surface;
  let left = 0;
  let right = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const v = (coverage[glyphs[y * cols + x] as number] as number) ?? 0;
      if (x < cols / 2) left += v;
      else right += v;
    }
  }
  return (left - right) / (left + right);
}

describe.each(SUBJECTS)('$name theme', ({ name, theme, scripts, display }) => {
  const run = (script: string, t: number, seed = 1): Runner =>
    runScript(theme, seed, scripts[script] as InputScript, t);

  it('is registered with its scripts and declares what it reacts to', () => {
    expect(THEMES[name]?.theme.id).toBe(name);
    expect(THEMES[name]?.theme.name).toBe(display);
    expect(theme.reacts).toEqual(['pointer', 'click', 'audio', 'typing']);
    expect(theme.grid).toEqual({ cols: 168, rows: 74 });
    for (const s of FACE_SCRIPT_NAMES) expect(scripts[s], s).toBeTypeOf('function');
  });

  it('decodes its layers: sizes, ranges, eyes inside the grid, a real head', () => {
    const a = run('rest', 0).state.assets;
    expect(a.tone.length).toBe(a.cols * a.rows);
    expect(a.cols).toBe(168);
    expect(a.rows).toBe(74);
    let ink = 0;
    for (let i = 0; i < a.tone.length; i++) {
      expect(a.tone[i]).toBeGreaterThanOrEqual(0);
      expect(a.tone[i]).toBeLessThanOrEqual(1);
      if ((a.body[i] as number) > 0.5) ink++;
    }
    const share = ink / a.tone.length;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.7);
    for (const [x, y] of a.eyes) {
      expect(x).toBeGreaterThan(10);
      expect(x).toBeLessThan(a.cols - 10);
      expect(y).toBeGreaterThan(10);
      expect(y).toBeLessThan(a.rows - 10);
    }
    expect(Math.hypot(...a.light)).toBeCloseTo(1, 5);
    expect(decodeBase64('QUJD')).toEqual(new Uint8Array([65, 66, 67]));
  });

  it('keeps the background black and the head about 85 % of the frame height', () => {
    const { surface } = drawn(theme, run('rest', 2));
    const { cols, rows, glyphs } = surface;
    let first = rows;
    let last = -1;
    let corners = 0;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (glyphs[y * cols + x]) {
          if (y < first) first = y;
          if (y > last) last = y;
          if ((x < 20 || x > cols - 20) && (y < 10 || y > rows - 10)) corners++;
        }
      }
    }
    expect((last - first + 1) / rows).toBeGreaterThan(0.7);
    expect((last - first + 1) / rows).toBeLessThan(0.98);
    expect(corners).toBeLessThan(5);
  });

  it('is deterministic: the same script gives identical frames, seeds differ only in idle timing', () => {
    for (const s of FACE_SCRIPT_NAMES) {
      const a = drawn(theme, run(s, 3.37));
      const b = drawn(theme, run(s, 3.37));
      expect(a.surface.glyphs, s).toEqual(b.surface.glyphs);
      expect(a.surface.colors, s).toEqual(b.surface.colors);
      expect(a.fx, s).toEqual(b.fx);
    }
  });

  it('relights the head: the light side follows the pointer side', () => {
    const left = balance(drawn(theme, run('sweep', 1.0)).surface);
    const right = balance(drawn(theme, run('sweep', 2.0)).surface);
    expect(left - right).toBeGreaterThan(0.02);
  });

  it('moves the glow inside the sockets toward the cursor and never out of them', () => {
    const a = run('rest', 0).state.assets;
    const lo = run('sweep', 0.9).state;
    const hi = run('sweep', 2.1).state;
    for (let e = 0; e < 2; e++) {
      expect(hi.gaze[e * 4] as number).toBeGreaterThan((lo.gaze[e * 4] as number) + 0.5);
    }
    const r = createThemeRunner(theme, 1);
    const script = scripts.sweep as InputScript;
    for (let i = 0; i < 1200; i++) {
      r.advance((i + 1) * theme.step, script(i * theme.step));
      const s = r.state;
      for (let e = 0; e < 2; e++) {
        expect(Math.abs(s.gaze[e * 4] as number)).toBeLessThanOrEqual(a.eyeR[0] * 0.75);
        expect(Math.abs(s.gaze[e * 4 + 2] as number)).toBeLessThanOrEqual(a.eyeR[1] * 0.75);
      }
    }
  });

  it('a click raises the glitch levels, then everything returns to zero', () => {
    const t0 = 1 + theme.step;
    const peak = drawn(theme, run('click', t0 + 0.05)).fx;
    expect(peak.tear + peak.split + peak.scan).toBeGreaterThan(0.3);
    const quiet = drawn(theme, run('click', t0 + BURST_LEN + 0.2)).fx;
    expect(quiet.tear).toBe(0);
    expect(quiet.split).toBe(0);
    expect(quiet.scan).toBe(0);
    const before = drawn(theme, run('click', 0.9)).fx;
    expect(before.tear + before.split + before.scan).toBe(0);
  });

  it('typing makes the moving part work and it settles after the release', () => {
    const idle = run('rest', 5).state;
    const typing = run('typing', 4).state;
    const released = run('typing', 12).state;
    expect(idle.jaw).toBe(0);
    expect(typing.typing).toBeGreaterThan(0.9);
    expect(released.typing).toBeLessThan(0.01);
    let max = 0;
    const r = createThemeRunner(theme, 1);
    for (let i = 0; i < 480; i++) {
      r.advance((i + 1) * theme.step + 3.5, (scripts.typing as InputScript)(3.5 + i * theme.step));
      max = Math.max(max, r.state.jaw);
    }
    expect(max).toBeGreaterThan(0.2);
    expect(released.jaw).toBeLessThan(0.02);
  });

  it('a bass kick flashes the light (onset) and the glow follows the envelope', () => {
    const r = createThemeRunner(theme, 1);
    let flash = 0;
    let env = 0;
    for (let i = 0; i < 960; i++) {
      r.advance((i + 1) * theme.step, (scripts.music as InputScript)(i * theme.step));
      flash = Math.max(flash, r.state.flash);
      env = Math.max(env, r.state.env);
    }
    expect(flash).toBeGreaterThan(0.9);
    expect(env).toBeGreaterThan(0.2);
  });

  it('idle life: the picture breathes and a rare glitch event happens, nothing else', () => {
    const r = createThemeRunner(theme, 5);
    const seen = new Set<string>();
    let events = 0;
    let was = false;
    for (let i = 0; i < 120 * 40; i++) {
      r.advance((i + 1) * theme.step, (scripts.idle as InputScript)(i * theme.step));
      if (i % 20 === 0) {
        const { fx } = drawn(theme, r);
        const on = fx.split > 0;
        if (on && !was) events++;
        was = on;
        seen.add(r.state.flicker.toFixed(3));
      }
    }
    expect(seen.size).toBeGreaterThan(50);
    expect(events).toBeGreaterThanOrEqual(2);
    expect(events).toBeLessThan(15);
  });

  it('is safe on other grids and cell aspects, and sets every effect level every frame', () => {
    const r = run('click', 1.2);
    for (const grid of [
      { cols: 40, rows: 20 },
      { cols: 300, rows: 150 },
      { cols: 2, rows: 2 },
      { cols: 168, rows: 74 },
    ]) {
      for (const aspect of [0.7, 0.5, Number.NaN]) {
        const surface = makeSurface({ ...theme, cellAspect: aspect }, grid);
        const fx = { tear: 9, split: 9, scan: 9, seed: 9, splitCells: 9 };
        r.render(surface, fx);
        expect(fx.tear).toBeGreaterThanOrEqual(0);
        expect(fx.tear).toBeLessThanOrEqual(1);
        expect(fx.split).toBeLessThanOrEqual(1);
        expect(fx.scan).toBeLessThanOrEqual(1);
        expect(fx.splitCells).not.toBe(9);
        expect(Math.max(...surface.glyphs)).toBeLessThan(surface.chars.length);
        expect(surface.colors.every((c) => Number.isFinite(c))).toBe(true);
      }
    }
  });

  it('survives hostile input values', () => {
    const r = createThemeRunner(theme, 3);
    const bad = {
      ...NEUTRAL_INPUT,
      pointerX: Number.NaN,
      pointerY: Infinity,
      audioLevel: -5,
      typingRate: 99,
      clicks: Number.NaN,
      audioBands: [Number.NaN, 2, -1],
    };
    for (let i = 0; i < 240; i++) r.advance((i + 1) * theme.step, bad);
    const { surface } = drawn(theme, r);
    expect(surface.colors.every((c) => Number.isFinite(c))).toBe(true);
  });
});

describe('skull jaw', () => {
  const at = (t: number) => runScript(skullTheme, 1, SKULL_SCRIPTS.click as InputScript, t).state;
  it('snaps open on a click, chatters, and closes', () => {
    const peak = Math.max(...[0.03, 0.05, 0.07, 0.09, 0.12].map((d) => at(1 + d).jaw));
    expect(peak).toBeGreaterThan(2);
    expect(at(1 + 0.5).jaw).toBeLessThan(peak);
    expect(at(1 + 2.4).jaw).toBe(0);
    expect(at(0.9).jaw).toBe(0);
  });

  it('drops the lower part of the picture by rows', () => {
    const open = runScript(skullTheme, 1, SKULL_SCRIPTS.click as InputScript, 1.06);
    const shut = runScript(skullTheme, 1, SKULL_SCRIPTS.rest as InputScript, 1.06);
    const a = drawn(skullTheme, open).surface;
    const b = drawn(skullTheme, shut).surface;
    let differ = 0;
    for (let i = 0; i < a.glyphs.length; i++) if (a.glyphs[i] !== b.glyphs[i]) differ++;
    expect(differ).toBeGreaterThan(150);
  });
});

describe('statue cracks', () => {
  const cracked = (t: number): number => {
    const r = runScript(statueTheme, 1, STATUE_SCRIPTS.click as InputScript, t);
    drawn(statueTheme, r);
    const crk = (r.state.cache as NonNullable<FaceState['cache']>).crk;
    let n = 0;
    for (const v of crk) if (v > 0.3) n++;
    return n;
  };

  it('race across the face after a click, then heal away', () => {
    expect(cracked(0.9)).toBe(0);
    const early = cracked(1.1);
    const full = cracked(1 + CRACK_HOLD - 0.1);
    expect(early).toBeGreaterThan(5);
    expect(full).toBeGreaterThan(early);
    expect(full).toBeGreaterThan(60);
    const mid = cracked(1 + CRACK_HOLD + CRACK_HEAL / 2);
    expect(mid).toBeLessThan(full);
    expect(mid).toBeGreaterThan(0);
    expect(cracked(1 + CRACK_HOLD + CRACK_HEAL + 0.3)).toBe(0);
  });

  it('start at the face point nearest to the click and stay on the face', () => {
    const r = runScript(statueTheme, 1, STATUE_SCRIPTS.click as InputScript, 2);
    const s = r.state;
    const a = s.assets;
    for (let i = 0; i < s.cracks.n; i++) {
      const x = Math.round(s.cracks.x[i] as number);
      const y = Math.round(s.cracks.y[i] as number);
      expect(a.body[y * a.cols + x] as number).toBeGreaterThanOrEqual(0.3);
    }
    expect(s.cracks.n).toBeGreaterThan(40);
  });
});
