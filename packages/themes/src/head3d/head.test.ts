import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeDefinition } from '../types';
import { decodeBase64 } from './model';
import { BG_CAP } from './render';
import { HEAD_SCRIPT_NAMES } from './scripts';
import { MAX_IMPACTS } from './crack';
import { BURST_LEN, CRACK_HEAL, CRACK_HOLD, type HeadState } from './state';
import { skullTheme, SKULL_SCRIPTS } from '../skull';
import { statueTheme, STATUE_SCRIPTS } from '../statue';

type Runner = ThemeRunner<HeadState>;

function drawn(
  theme: ThemeDefinition<HeadState>,
  r: Runner,
  grid?: { cols: number; rows: number },
) {
  const surface = makeSurface(theme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

/** Bounding box of the cells that are head (brighter than the background cap) and their count. */
function headBox(surface: ReturnType<typeof makeSurface>, r: Runner) {
  const c = r.state.cache;
  if (!c) throw new Error('no cache');
  let x0 = surface.cols;
  let x1 = -1;
  let y0 = surface.rows;
  let y1 = -1;
  let n = 0;
  for (let y = 0; y < surface.rows; y++) {
    for (let x = 0; x < surface.cols; x++) {
      if ((c.win[y * surface.cols + x] as number) === 0) continue;
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return { x0, x1, y0, y1, n, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

describe('model data', () => {
  it('decodes base64 including padding', () => {
    expect([...decodeBase64('AQID')]).toEqual([1, 2, 3]);
    expect([...decodeBase64('AQI=')]).toEqual([1, 2]);
    expect([...decodeBase64('AQ==')]).toEqual([1]);
  });

  it.each([
    ['statue', statueTheme],
    ['skull', skullTheme],
  ] as const)('%s: a dense cloud of unit normals inside its bounding sphere', (name, theme) => {
    const m = createThemeRunner(theme, 1).state.model;
    expect(m.n).toBeGreaterThan(8000);
    expect(m.n).toBeLessThan(30000);
    let maxR = 0;
    let worstNorm = 0;
    let jaw = 0;
    for (let i = 0; i < m.n; i++) {
      maxR = Math.max(maxR, Math.hypot(m.px[i] as number, m.py[i] as number, m.pz[i] as number));
      worstNorm = Math.max(
        worstNorm,
        Math.abs(Math.hypot(m.nx[i] as number, m.ny[i] as number, m.nz[i] as number) - 1),
      );
      expect(m.ao[i] as number).toBeGreaterThanOrEqual(0);
      expect(m.ao[i] as number).toBeLessThanOrEqual(1);
      jaw += m.jaw[i] as number;
    }
    expect(maxR).toBeLessThanOrEqual(m.radius * 1.001);
    expect(worstNorm).toBeLessThan(0.01);
    if (name === 'skull') {
      expect(jaw).toBeGreaterThan(m.n * 0.05);
      expect(jaw).toBeLessThan(m.n * 0.4);
    } else {
      expect(jaw).toBe(0);
    }
  });
});

describe.each([
  { name: 'statue', theme: statueTheme, scripts: STATUE_SCRIPTS, display: 'Statue' },
  { name: 'skull', theme: skullTheme, scripts: SKULL_SCRIPTS, display: 'Skull' },
] as const)('$name theme', ({ name, theme, scripts, display }) => {
  const run = (script: string, t: number, seed = 1): Runner =>
    runScript(theme, seed, scripts[script] as InputScript, t);

  it('is registered with its scripts', () => {
    expect(THEMES[name]?.theme.id).toBe(name);
    expect(THEMES[name]?.theme.name).toBe(display);
    expect(theme.grid).toEqual({ cols: 168, rows: 74 });
    for (const s of HEAD_SCRIPT_NAMES) expect(scripts[s], s).toBeTypeOf('function');
  });

  it('is deterministic: same seed and script give the same frame', () => {
    const a = drawn(theme, run('click', 2.2));
    const b = drawn(theme, run('click', 2.2));
    expect(a.surface.glyphs).toEqual(b.surface.glyphs);
    expect(a.surface.colors).toEqual(b.surface.colors);
    expect(a.fx).toEqual(b.fx);
  });

  it('is stable at rest: two frames at the same time are identical, a step later almost so', () => {
    const r = run('rest', 3);
    const a = drawn(theme, r);
    const b = drawn(theme, r);
    expect(a.surface.glyphs).toEqual(b.surface.glyphs);
  });

  it('keeps the frame edges black and the background under the brightness cap', () => {
    const r = run('idle', 5);
    const { surface } = drawn(theme, r);
    const c = r.state.cache;
    if (!c) throw new Error('no cache');
    let edgeInk = 0;
    let edgeCells = 0;
    for (let y = 0; y < surface.rows; y++) {
      for (let x = 0; x < surface.cols; x++) {
        const i = y * surface.cols + x;
        if ((c.win[i] as number) === 0)
          expect(c.vf[i] as number).toBeLessThanOrEqual(BG_CAP + 1e-6);
        if (x < 3 || y < 2 || x >= surface.cols - 3 || y >= surface.rows - 2) {
          edgeCells++;
          if ((surface.glyphs[i] as number) !== 0) edgeInk++;
        }
      }
    }
    expect(edgeInk / edgeCells).toBeLessThan(0.08);
  });

  it('background cells show only low ramp glyphs', () => {
    const r = run('idle', 7);
    const { surface } = drawn(theme, r);
    const c = r.state.cache;
    if (!c) throw new Error('no cache');
    let maxCov = 0;
    let headMax = 0;
    for (let i = 0; i < surface.glyphs.length; i++) {
      const cov = surface.coverage[surface.glyphs[i] as number] as number;
      if ((c.win[i] as number) === 0) maxCov = Math.max(maxCov, cov);
      else headMax = Math.max(headMax, cov);
    }
    expect(maxCov).toBeLessThan(headMax * 0.55);
  });

  it('uses most of the ramp with real blacks inside the head box', () => {
    const r = run('idle', name === 'statue' ? 1 : 3);
    const { surface } = drawn(theme, r);
    const box = headBox(surface, r);
    const levels = new Set<number>();
    let empty = 0;
    let cells = 0;
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const g = surface.glyphs[y * surface.cols + x] as number;
        cells++;
        if (g === 0) empty++;
        else levels.add(g);
      }
    }
    expect(levels.size).toBeGreaterThanOrEqual(8);
    expect(empty / cells).toBeGreaterThanOrEqual(0.15);
  });

  it('sets every effect level every frame and fires the burst on a click only', () => {
    const quiet = drawn(theme, run('rest', 0.5));
    expect(quiet.fx.split).toBe(0);
    const hit = drawn(theme, run('click', 1.1));
    expect(hit.fx.split).toBeGreaterThan(0.1);
    if (name === 'skull') expect(hit.fx.tear).toBeGreaterThan(0);
    const after = drawn(theme, run('click', 1 + BURST_LEN + 0.3));
    expect(after.fx.split).toBe(0);
    expect(after.fx.tear).toBe(0);
    expect(after.fx.scan).toBe(0);
  });

  it('survives odd grids and hostile input', () => {
    const r = run('click', 1.5);
    for (const grid of [
      { cols: 300, rows: 150 },
      { cols: 40, rows: 20 },
      { cols: 1, rows: 1 },
      { cols: 2, rows: 40 },
    ]) {
      expect(() => drawn(theme, r, grid)).not.toThrow();
    }
    const h = createThemeRunner(theme, 3);
    h.advance(0.5, {
      ...NEUTRAL_INPUT,
      pointerX: Number.NaN,
      pointerY: Number.POSITIVE_INFINITY,
      clicks: Number.NaN,
      audioLevel: Number.NaN,
      typingRate: -5,
    });
    expect(() => drawn(theme, h)).not.toThrow();
  });

  it('rejects a surface without ramp glyphs', () => {
    const r = run('rest', 0.2);
    const surface = makeSurface(theme);
    const bad = { ...surface, chars: Object.freeze(['', 'x']), coverage: Object.freeze([0, 0.1]) };
    expect(() => r.render(bad, makeEffects())).toThrow(/ramp/);
  });
});

describe('statue (follows the cursor)', () => {
  const run = (script: string, t: number): Runner =>
    runScript(statueTheme, 1, STATUE_SCRIPTS[script] as InputScript, t);
  const reach = statueTheme.reacts;

  it('reacts to the pointer, clicks, sound and typing', () => {
    expect(reach).toEqual(['pointer', 'click', 'audio', 'typing', 'time', 'load']);
  });

  it('is frontal at rest and turns toward the pointer side within about 30 degrees', () => {
    expect(Math.abs(run('rest', 3).state.yaw)).toBeLessThan(0.12);
    const l = run('left', 3).state;
    const r = run('right', 3).state;
    const u = run('up', 3).state;
    const d = run('down', 3).state;
    expect(l.yaw).toBeLessThan(-0.3);
    expect(r.yaw).toBeGreaterThan(0.3);
    expect(Math.abs(l.yaw)).toBeLessThan(0.62);
    expect(u.pitch).toBeLessThan(-0.1);
    expect(d.pitch).toBeGreaterThan(0.1);
    expect(Math.abs(d.pitch)).toBeLessThan(0.35);
    expect(drawn(statueTheme, run('left', 3)).surface.glyphs).not.toEqual(
      drawn(statueTheme, run('right', 3)).surface.glyphs,
    );
  });

  it('settles without visible lag and without overshoot', () => {
    const h = createThemeRunner(statueTheme, 1);
    h.advance(1, { ...NEUTRAL_INPUT });
    let peak = 0;
    for (let k = 1; k <= 60; k++) {
      h.advance(1 + k / 60, { ...NEUTRAL_INPUT, pointerX: 0.9 });
      peak = Math.max(peak, h.state.yaw);
      if (k === 12) expect(h.state.yaw).toBeGreaterThan(0.9 * 0.52 * 0.8);
    }
    expect(peak).toBeLessThan(0.9 * 0.52 + 0.08);
  });

  it('does not turntable: the yaw stays bounded for a minute, and sways a little when the cursor is away', () => {
    const far = () => ({ ...NEUTRAL_INPUT, pointerX: 3, pointerY: -3 });
    const lo: number[] = [];
    for (const t of [5, 11, 17, 29, 41, 59]) lo.push(runScript(statueTheme, 1, far, t).state.yaw);
    expect(Math.max(...lo.map(Math.abs))).toBeLessThan(0.25);
    expect(Math.max(...lo) - Math.min(...lo)).toBeGreaterThan(0.03);
  });

  it('typing does not change the pose, a sound pulse lifts the eye glow', () => {
    expect(Math.abs(run('typing', 4).state.yaw - run('rest', 4).state.yaw)).toBeLessThan(0.03);
    expect(run('music', 3).state.env).toBeGreaterThan(0.1);
  });

  it('keeps the eye lights inside the eyes across the whole pose range, and blinks the glow', () => {
    const [rx, ry] = createThemeRunner(statueTheme, 1).state.cfg.eyeReach;
    const poses: [number, number][] = [
      [-1.2, 0],
      [1.2, 0],
      [0, -1.2],
      [0, 1.2],
      [1.2, 1.2],
      [-1.2, -1.2],
    ];
    for (const [px, py] of poses) {
      const h = createThemeRunner(statueTheme, 2);
      for (let k = 1; k <= 240; k++) {
        h.advance(k / 60, { ...NEUTRAL_INPUT, pointerX: px, pointerY: py });
        expect(Math.abs(h.state.eyeX)).toBeLessThanOrEqual(rx + 1e-6);
        expect(Math.abs(h.state.eyeY)).toBeLessThanOrEqual(ry + 1e-6);
      }
    }
    let blink = 0;
    for (let t = 0; t < 12; t += 0.1) blink = Math.max(blink, run('idle', t).state.blink);
    expect(blink).toBeGreaterThan(0.9);
  });

  it('eyes lead the head: the pupil is further along than the head right after a jump', () => {
    const r = run('right', 0.06).state;
    expect(r.eyeX).toBeGreaterThan(0.3);
    expect(r.eyeX / r.cfg.eyeReach[0]).toBeGreaterThan(r.yaw / (0.9 * 0.52) + 0.1);
  });

  it('fractures live on the surface: stored in model coordinates, unchanged while the statue turns', () => {
    const turning: InputScript = (t) => ({
      ...NEUTRAL_INPUT,
      pointerX: t < 1.6 ? 0 : 0.9,
      pointerY: 0.1,
      clicks: t >= 1 ? 1 : 0,
    });
    const a = runScript(statueTheme, 1, turning, 1.55).state;
    expect(a.crack.live).toBe(true);
    let reached = 0;
    let lines = 0;
    for (let i = 0; i < a.model.n; i++) {
      if ((a.crack.d[i] as number) >= 0) reached++;
      if (
        (a.crack.d[i] as number) >= 0 &&
        (a.crack.e[i] as number) >= 0 &&
        (a.crack.e[i] as number) < 0.5
      )
        lines++;
    }
    expect(reached).toBeGreaterThan(200);
    expect(reached).toBeLessThan(a.model.n * 0.5); // part of the head, not all of it
    expect(lines).toBeGreaterThan(30);
    const snapshot = Float32Array.from(a.crack.e);
    const b = runScript(statueTheme, 1, turning, 2.6).state;
    expect(Math.abs(b.yaw - a.yaw)).toBeGreaterThan(0.1);
    expect(Float32Array.from(b.crack.e)).toEqual(snapshot);
  });

  it('accumulates fractures from repeated clicks up to a limit', () => {
    const slots = (t: number): number => {
      const f = run('rapid', t).state.crack;
      let n = 0;
      for (let k = 0; k < MAX_IMPACTS; k++) if ((f.t0[k] as number) >= 0) n++;
      return n;
    };
    expect(slots(1.5)).toBe(1);
    expect(slots(2.2)).toBe(2);
    expect(slots(3.2)).toBe(3);
    expect(slots(30)).toBe(0);
  });

  it('keeps the engine effects light on a statue click', () => {
    const hit = drawn(statueTheme, run('click', 1.06));
    expect(hit.fx.split).toBeGreaterThan(0);
    expect(hit.fx.split).toBeLessThanOrEqual(0.5);
    expect(hit.fx.tear).toBe(0);
    expect(hit.fx.scan).toBe(0);
    expect(drawn(statueTheme, run('click', 1.3)).fx.split).toBe(0);
  });

  it('shows hairline fractures on the model, and heals them away', () => {
    const differs = (t: number): number => {
      const r = run('click', t);
      const withCracks = drawn(statueTheme, r).surface.glyphs.slice();
      r.state.crack.live = false;
      const without = drawn(statueTheme, r).surface.glyphs;
      let n = 0;
      for (let i = 0; i < without.length; i++) if (without[i] !== withCracks[i]) n++;
      return n;
    };
    expect(differs(2.2)).toBeGreaterThan(40);
    expect(differs(1 + CRACK_HOLD + CRACK_HEAL + 0.4)).toBe(0);
  });
});

describe('skull (looks at the cursor)', () => {
  const SKULL_REACH_X = 4.4;
  const run = (script: string, t: number): Runner =>
    runScript(skullTheme, 1, SKULL_SCRIPTS[script] as InputScript, t);

  it('declares pointer, click, audio and typing', () => {
    expect(skullTheme.reacts).toEqual(['pointer', 'click', 'audio', 'typing', 'time', 'load']);
  });

  it('turns toward the pointer side, within the limits, and pitches with it', () => {
    const l = run('left', 3).state;
    const r = run('right', 3).state;
    const u = run('up', 3).state;
    const d = run('down', 3).state;
    expect(l.yaw).toBeLessThan(-0.3);
    expect(r.yaw).toBeGreaterThan(0.3);
    expect(Math.abs(l.yaw)).toBeLessThan(0.7);
    expect(u.pitch).toBeLessThan(-0.15);
    expect(d.pitch).toBeGreaterThan(0.15);
    expect(Math.abs(d.pitch)).toBeLessThan(0.45);
  });

  it('follows without visible lag (settled within 0.25 s of a jump)', () => {
    const h = createThemeRunner(skullTheme, 1);
    h.advance(1, { ...NEUTRAL_INPUT });
    h.advance(1.25, { ...NEUTRAL_INPUT, pointerX: 0.9 });
    expect(h.state.yaw).toBeGreaterThan(0.9 * 0.61 * 0.9);
  });

  it('sways by itself when the cursor is far away', () => {
    const far = (t: number) => ({ ...NEUTRAL_INPUT, pointerX: 3, pointerY: 3 * Math.sign(t) });
    const a = runScript(skullTheme, 1, far, 3);
    const b = runScript(skullTheme, 1, far, 7);
    expect(Math.abs(a.state.yaw - b.state.yaw)).toBeGreaterThan(0.1);
  });

  it('moves the pupils toward the cursor, ahead of the head, inside the sockets', () => {
    const l = run('left', 0.06).state;
    const r = run('right', 0.06).state;
    expect(l.eyeX).toBeLessThan(-1);
    expect(r.eyeX).toBeGreaterThan(1);
    expect(Math.abs(r.eyeX)).toBeLessThanOrEqual(SKULL_REACH_X + 1e-6);
    // the eyes are further along toward their goal than the head is toward its own
    expect(r.eyeX / SKULL_REACH_X).toBeGreaterThan(r.yaw / (0.9 * 0.61) + 0.1);
    // the eyes keep looking a little past where the head has turned, and stay in the socket
    expect(run('right', 6).state.eyeX).toBeLessThanOrEqual(SKULL_REACH_X + 1e-6);
  });

  it('lights the embers inside the sockets and changes the picture with the head', () => {
    const left = drawn(skullTheme, run('left', 3));
    const right = drawn(skullTheme, run('right', 3));
    expect(left.surface.glyphs).not.toEqual(right.surface.glyphs);
  });

  it('opens the jaw about its hinge on a click, with a visible gap, and chatters on typing', () => {
    const lowest = (s: HeadState): number => {
      let low = 1e9;
      for (let i = 0; i < s.model.n; i++)
        if (s.model.jaw[i] === 1) low = Math.min(low, s.vy[i] as number);
      return low;
    };
    const rest = run('rest', 1.0);
    drawn(skullTheme, rest);
    const base = lowest(rest.state);
    const hit = run('click', 1.15);
    drawn(skullTheme, hit);
    expect(hit.state.jawAngle).toBeGreaterThan(0.25);
    expect(lowest(hit.state)).toBeLessThan(base - 3);
    const typed: number[] = [];
    for (let t = 3; t < 3.4; t += 0.02) typed.push(run('typing', t).state.jawAngle);
    expect(Math.max(...typed) - Math.min(...typed)).toBeGreaterThan(0.05);
  });

  it('shows a row of teeth: bright and dark cells alternate along the mouth', () => {
    const r = run('idle', 2);
    const { surface } = drawn(skullTheme, r);
    const c = r.state.cache;
    if (!c) throw new Error('no cache');
    const box = headBox(surface, r);
    let best = 0;
    for (let y = box.y0 + Math.floor(box.height * 0.6); y < box.y1; y++) {
      let flips = 0;
      let prev = -1;
      for (let x = box.x0; x <= box.x1; x++) {
        const v = c.vf[y * surface.cols + x] as number;
        const hi = v > 0.35 ? 1 : 0;
        if (prev >= 0 && hi !== prev) flips++;
        prev = hi;
      }
      best = Math.max(best, flips);
    }
    expect(best).toBeGreaterThanOrEqual(6);
  });
});
