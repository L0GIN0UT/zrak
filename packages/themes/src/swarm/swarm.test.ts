import { describeThemeContract } from '../common/contract.testing';
import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { AUDIO_BANDS, NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import * as C from './constants';
import { SWARM_SCRIPTS, flockStats, swarmTheme, type SwarmState } from './index';

const STEP = swarmTheme.step;
type Runner = ThemeRunner<SwarmState>;

const script = (name: string): InputScript => SWARM_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1): Runner =>
  runScript(swarmTheme, seed, script(name), t);
const stats = (r: Runner) => flockStats(r.state, { cx: 0, cy: 0, radius: 0 });
const pointerWorldX = (px: number) => C.WORLD_W / 2 + px * (C.WORLD_W / 2);

function drawn(r: Runner, grid?: { cols: number; rows: number }) {
  const surface = makeSurface(swarmTheme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}
const emptyShare = (g: Uint16Array) => g.reduce((n, v) => n + (v ? 0 : 1), 0) / g.length;
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const brightness = (colors: Uint8Array) => colors.reduce((n, v) => n + v, 0);
/** Advances to `t` feeding `input(t)` at every step. */
function advanceTo(r: Runner, t: number, input: (t: number) => ThemeInput) {
  const target = Math.round(t / STEP);
  while (Math.round(r.time / STEP) < target) {
    const next = r.time + STEP;
    r.advance(next, input(next));
  }
}
const at = (px: number, py: number, extra: Partial<ThemeInput> = {}): ThemeInput => ({
  ...NEUTRAL_INPUT,
  pointerX: px,
  pointerY: py,
  ...extra,
});
/** Mean speed of the particles (units/s). */
function meanSpeed(s: SwarmState): number {
  let sum = 0;
  for (let i = 0; i < C.PARTICLES; i++) {
    sum += Math.hypot(s.vx[i] as number, s.vy[i] as number);
  }
  return sum / C.PARTICLES;
}

/** Ratio of the principal standard deviations of the particle cloud (1 = round). */
function elongation(s: SwarmState): number {
  const n = C.PARTICLES;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += s.px[i] as number;
    my += s.py[i] as number;
  }
  mx /= n;
  my /= n;
  let a = 0;
  let b = 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const x = (s.px[i] as number) - mx;
    const y = (s.py[i] as number) - my;
    a += x * x;
    b += y * y;
    c += x * y;
  }
  const half = (a + b) / (2 * n);
  const d = Math.sqrt(Math.max(0, half * half - (a * b - c * c) / (n * n)));
  return Math.sqrt((half + d) / Math.max(1e-6, half - d));
}

describe('swarm theme', { timeout: 60000 }, () => {
  it('is registered with the planned scripts', () => {
    expect(THEMES.swarm?.theme.id).toBe('swarm');
    expect(swarmTheme.reacts).toEqual(['pointer', 'click', 'audio', 'typing', 'time', 'load']);
    for (const n of ['rest', 'idle', 'sweep', 'circle', 'click', 'hold', 'music', 'typing']) {
      expect(SWARM_SCRIPTS[n]).toBeTypeOf('function');
    }
    for (const ch of '.,-:=+*#$@') expect([...swarmTheme.charset]).toContain(ch);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = drawn(run('click', 2.6, 4)).surface;
    const b = drawn(run('click', 2.6, 4)).surface;
    const c = drawn(run('click', 2.6, 5)).surface;
    expect(same(a.glyphs, b.glyphs)).toBe(true);
    expect(same(a.colors, b.colors)).toBe(true);
    expect(same(a.glyphs, c.glyphs)).toBe(false);
  });

  it('draws a shaded mass on true black: far from the flock the cells are empty', () => {
    const { surface } = drawn(run('rest', 6));
    const { cols, rows, glyphs } = surface;
    expect(emptyShare(glyphs)).toBeGreaterThan(0.7);
    expect(emptyShare(glyphs)).toBeLessThan(0.97);
    // the outer ring of the grid (the flock sits in the middle at rest)
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const dx = (c + 0.5 - cols / 2) * C.CELL_ASPECT;
        const dy = r + 0.5 - rows / 2;
        if (Math.hypot(dx, dy) > 3 * C.R_REST) expect(glyphs[r * cols + c]).toBe(0);
      }
    // an empty cell carries no colour
    for (let o = 0; o < glyphs.length; o++) {
      if (glyphs[o] === 0) {
        expect(
          surface.colors[o * 3]! + surface.colors[o * 3 + 1]! + surface.colors[o * 3 + 2]!,
        ).toBe(0);
      }
    }
  });

  it('a body of many glyph weights: dense core and a sparse fringe, not one glyph per particle', () => {
    const { surface } = drawn(run('rest', 6));
    const used = new Set<number>();
    for (const g of surface.glyphs) if (g) used.add(g);
    expect(used.size).toBeGreaterThanOrEqual(6);
    const drawnCells = surface.glyphs.length * (1 - emptyShare(surface.glyphs));
    expect(drawnCells).toBeGreaterThan(C.PARTICLES / 8);
  });

  it('the flock centre follows the pointer with a lag, never snapping', () => {
    const r = createThemeRunner(swarmTheme, 3);
    const from = at(-0.5, 0);
    const to = at(0.5, 0);
    advanceTo(r, 4, () => from);
    const start = stats(r).cx;
    expect(start).toBeLessThan(pointerWorldX(-0.5) + 4);
    expect(start).toBeGreaterThan(pointerWorldX(-0.5) - 4);
    advanceTo(r, 4.1, () => to);
    const early = stats(r).cx;
    expect(early).toBeGreaterThan(start); // it has started
    expect(early).toBeLessThan(pointerWorldX(0.5) - 25); // but is far from there
    advanceTo(r, 8, () => to);
    expect(Math.abs(stats(r).cx - pointerWorldX(0.5))).toBeLessThan(6);
  });

  it('a fast pointer stretches the flock into a ribbon, then it gathers again', () => {
    const rest = elongation(run('rest', 5).state);
    const fast = run('sweep', 5.9);
    expect(fast.state.fast).toBeGreaterThan(0.3);
    expect(elongation(fast.state)).toBeGreaterThan(Math.max(1.6, rest * 1.3));
    expect(elongation(run('sweep', 9).state)).toBeLessThan(1.45);
  });

  it('a click raises the mean radius, then the flock re-forms', () => {
    const before = stats(run('click', 1.95)).radius;
    const burst = stats(run('click', 2.4)).radius;
    const later = stats(run('click', 6)).radius;
    expect(burst).toBeGreaterThan(before * 1.5);
    expect(later).toBeLessThan(before * 1.2);
    // it is on its way back already two seconds after the click
    expect(stats(run('click', 4.2)).radius).toBeLessThan(burst);
  });

  it('a held button pushes the flock into a ring around the cursor', () => {
    const restR = (() => {
      const r = run('rest', 5);
      const s = r.state;
      let sum = 0;
      for (let i = 0; i < C.PARTICLES; i++) sum += Math.hypot(s.px[i]! - s.tx, s.py[i]! - s.ty);
      return sum / C.PARTICLES;
    })();
    const s = run('hold', 5).state;
    let sum = 0;
    let inner = 0;
    for (let i = 0; i < C.PARTICLES; i++) {
      const d = Math.hypot(s.px[i]! - s.tx, s.py[i]! - s.ty);
      sum += d;
      if (d < 12) inner++;
    }
    expect(sum / C.PARTICLES).toBeGreaterThan(restR * 1.3);
    expect(inner / C.PARTICLES).toBeLessThan(0.06);
  });

  it('with no pointer the flock wanders on its own and splits into lobes now and then', () => {
    const r = createThemeRunner(swarmTheme, 2);
    const away = at(9, 9);
    let minX = Infinity;
    let maxX = -Infinity;
    let split = 0;
    for (let t = 1; t <= 24; t++) {
      advanceTo(r, t, () => away);
      const c = stats(r);
      minX = Math.min(minX, c.cx);
      maxX = Math.max(maxX, c.cx);
      split = Math.max(split, r.state.split);
    }
    expect(maxX - minX).toBeGreaterThan(15);
    expect(split).toBeGreaterThan(0.7);
    // never dead: always something drawn
    expect(emptyShare(drawn(r).surface.glyphs)).toBeLessThan(0.97);
  });

  it('sound lifts the brightness and the radius, bass breathes', () => {
    const level =
      (audioLevel: number): InputScript =>
      () => ({ ...NEUTRAL_INPUT, audioLevel });
    const quiet = runScript(swarmTheme, 1, level(0), 5);
    const loud = runScript(swarmTheme, 1, level(0.9), 5);
    expect(brightness(drawn(loud).surface.colors)).toBeGreaterThan(
      brightness(drawn(quiet).surface.colors) * 1.08,
    );
    expect(stats(loud).radius).toBeGreaterThan(stats(quiet).radius * 1.1);
  });

  it('real bands: lows breathe, an onset sends a ripple, highs sparkle the fringe', () => {
    const bands =
      (lo: number, hi: number): InputScript =>
      () => {
        const b = new Float32Array(AUDIO_BANDS);
        for (let i = 0; i < AUDIO_BANDS; i++) b[i] = i < 8 ? lo : i >= 18 ? hi : 0.05;
        return { ...NEUTRAL_INPUT, audioBands: b, audioLevel: 0.1 };
      };
    const lows = runScript(swarmTheme, 1, bands(0.9, 0), 5).state.audio.bass;
    const highs = runScript(swarmTheme, 1, bands(0, 0.9), 5).state.audio.high;
    expect(lows).toBeGreaterThan(0.7);
    expect(highs).toBeGreaterThan(0.7);
    // a kick on top of silence is an onset: a ripple lives for a while
    const r = createThemeRunner(swarmTheme, 1);
    advanceTo(r, 2, () => NEUTRAL_INPUT);
    let ripples = 0;
    advanceTo(r, 2.3, (t) => ({
      ...NEUTRAL_INPUT,
      audioBands: Float32Array.from({ length: AUDIO_BANDS }, (_, i) =>
        t > 2.05 && i < 8 ? 0.95 : 0,
      ),
    }));
    for (let k = 0; k < C.MAX_SHOCKS; k++) if (r.state.shKind[k] === 2) ripples++;
    expect(ripples).toBeGreaterThan(0);
  });

  it('typing agitates the flock and the release is slow', () => {
    const calm = meanSpeed(run('rest', 5).state);
    const typing = run('typing', 5).state;
    expect(typing.typing).toBeGreaterThan(0.9);
    expect(meanSpeed(typing)).toBeGreaterThan(calm * 1.2);
    const released = run('typing', 6.9).state; // 0.4 s after the rate dropped
    expect(released.typing).toBeGreaterThan(0.3);
    expect(released.typing).toBeLessThan(0.9);
  });

  it('writes every effect level and recovers to a clean image after the click burst', () => {
    const surface = makeSurface(swarmTheme);
    const fx = makeEffects();
    fx.tear = fx.split = fx.scan = 0.9;
    run('click', 2.05).render(surface, fx);
    expect(fx.split).toBeGreaterThan(0);
    expect(fx.tear).toBeGreaterThan(0);
    // over within half a second
    run('click', 2.6).render(surface, fx);
    expect([fx.tear, fx.split, fx.scan, fx.seed]).toEqual([0, 0, 0, 0]);
    fx.tear = fx.split = fx.scan = 0.9;
    run('rest', 3).render(surface, fx);
    expect([fx.tear, fx.split, fx.scan, fx.seed]).toEqual([0, 0, 0, 0]);
    expect(fx.splitCells).toBe(C.DEFAULT_SPLIT_CELLS);
  });

  it('draws valid glyphs on other grids without out-of-range writes', () => {
    const r = run('music', 6.2);
    for (const grid of [
      { cols: 1, rows: 1 },
      { cols: 12, rows: 6 },
      { cols: 39, rows: 20 },
      { cols: 84, rows: 37 },
      { cols: 210, rows: 93 },
    ]) {
      const { surface } = drawn(r, grid);
      expect(surface.glyphs.length).toBe(grid.cols * grid.rows);
      for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
    }
    const click = run('click', 2.2);
    for (const grid of [
      { cols: 12, rows: 6 },
      { cols: 210, rows: 93 },
    ])
      drawn(click, grid);
  });

  it('survives hostile input values', () => {
    const r = createThemeRunner(swarmTheme, 1);
    const bad: ThemeInput = {
      pointerX: NaN,
      pointerY: Infinity,
      pointerDown: true,
      clicks: 3,
      audioLevel: NaN,
      typingRate: -4,
    };
    for (let i = 1; i <= 120; i++) r.advance(i * STEP, bad);
    const worse: ThemeInput = { ...bad, pointerX: 1e12, audioBands: [NaN, 2, -3] };
    for (let i = 121; i <= 200; i++) r.advance(i * STEP, worse);
    const { surface } = drawn(r);
    expect(emptyShare(surface.glyphs)).toBeLessThan(0.99);
    const st = stats(r);
    expect(Number.isFinite(st.cx) && Number.isFinite(st.cy) && Number.isFinite(st.radius)).toBe(
      true,
    );
  });

  it('reads as a flock: wide, with a granular fringe of loose individuals and a real density range', () => {
    const { surface } = drawn(run('rest', 8));
    const { cols, rows, glyphs, coverage } = surface;
    let minC = cols;
    let maxC = -1;
    let isolated = 0;
    const lit: number[] = [];
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const g = glyphs[r * cols + c] as number;
        if (!g) continue;
        lit.push(coverage[g] as number);
        minC = Math.min(minC, c);
        maxC = Math.max(maxC, c);
        let nb = 0;
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            if (!dr && !dc) continue;
            const rr = r + dr;
            const cc = c + dc;
            if (rr >= 0 && rr < rows && cc >= 0 && cc < cols && glyphs[rr * cols + cc]) nb++;
          }
        if (nb === 0) isolated++;
      }
    expect((maxC - minC + 1) / cols).toBeGreaterThanOrEqual(0.4);
    expect(isolated).toBeGreaterThan(0);
    lit.sort((a, b) => a - b);
    const p50 = lit[Math.floor(lit.length * 0.5)] as number;
    const p95 = lit[Math.floor(lit.length * 0.95)] as number;
    expect(p95 / p50).toBeGreaterThan(1.35);
    // and not one flat tone: three distinct colour families (violet / crimson / bright) are present
    let violet = 0;
    let crimson = 0;
    let bright = 0;
    for (let o = 0; o < glyphs.length; o++) {
      if (!glyphs[o]) continue;
      const rr = surface.colors[o * 3] as number;
      const gg = surface.colors[o * 3 + 1] as number;
      const bb = surface.colors[o * 3 + 2] as number;
      if (bb > rr * 0.9) violet++;
      else if (gg > 120) bright++;
      else crimson++;
    }
    expect(violet).toBeGreaterThan(10);
    expect(crimson).toBeGreaterThan(100);
    expect(bright).toBeGreaterThan(3);
  });

  it('keeps arrays and tables on a steady frame (no reallocation)', () => {
    const r = run('music', 3);
    const surface = makeSurface(swarmTheme);
    r.render(surface, makeEffects());
    const s = r.state;
    const keep = [s.px, s.py, s.vx, s.vy, s.dens, s.trail, s.flow, s.tables];
    for (let i = 0; i < 10; i++) r.render(surface, makeEffects());
    advanceTo(r, 3.5, () => at(0.1, 0.1));
    expect([s.px, s.py, s.vx, s.vy, s.dens, s.trail, s.flow, s.tables]).toEqual(keep);
    expect(s.tables).toBe(keep[7]);
  });

  it('the density field is pure state: rendering twice gives identical cells', () => {
    const r = run('sweep', 5.3);
    const a = drawn(r).surface;
    const b = drawn(r).surface;
    expect(same(a.glyphs, b.glyphs)).toBe(true);
    expect(same(a.colors, b.colors)).toBe(true);
  });
});

describeThemeContract({
  theme: swarmTheme,
  scripts: SWARM_SCRIPTS,
  scriptNames: ['sweep', 'click'],
  clicksRegistered: (s) => s.gSerial,
});
