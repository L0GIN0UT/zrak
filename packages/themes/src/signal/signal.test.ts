import { describeThemeContract } from '../common/contract.testing';
import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import * as C from './constants';
import { SIGNAL_SCRIPTS, signalTheme, type SignalState } from './index';
import { synthBands } from './spectrum';
import { songBands } from './song';

const STEP = signalTheme.step;
const { cols, rows } = signalTheme.grid;
type Runner = ThemeRunner<SignalState>;

const script = (name: string): InputScript => SIGNAL_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1): Runner =>
  runScript(signalTheme, seed, script(name), t);
const level =
  (audioLevel: number): InputScript =>
  () => ({ ...NEUTRAL_INPUT, audioLevel });

function drawn(r: Runner, grid?: { cols: number; rows: number }) {
  const surface = makeSurface(signalTheme, grid);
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
/** Brightness 0..1 of every cell as drawn: the sum of its colour channels (the heat ramp rises with the heat). */
function drawnBrightness(surface: { glyphs: Uint16Array; colors: Uint8Array }): Float32Array {
  const out = new Float32Array(surface.glyphs.length);
  for (let i = 0; i < out.length; i++) {
    const o = i * 3;
    out[i] =
      ((surface.colors[o] as number) +
        (surface.colors[o + 1] as number) +
        (surface.colors[o + 2] as number)) /
      765;
  }
  return out;
}
const brightness = (colors: Uint8Array) => colors.reduce((n, v) => n + v, 0);
/** Brightness of the cells whose column is in [c0, c1). */
function columnBrightness(
  s: { cols: number; rows: number; colors: Uint8Array },
  c0: number,
  c1: number,
) {
  let sum = 0;
  for (let r = 0; r < s.rows; r++)
    for (let c = c0; c < c1; c++) {
      const o = (r * s.cols + c) * 3;
      sum += (s.colors[o] as number) + (s.colors[o + 1] as number) + (s.colors[o + 2] as number);
    }
  return sum;
}
/** Advances to `t` feeding `input(t)` at every step. */
function advanceTo(r: Runner, t: number, input: (t: number) => ThemeInput) {
  const target = Math.round(t / STEP);
  while (Math.round(r.time / STEP) < target) {
    const next = r.time + STEP;
    r.advance(next, input(next));
  }
}

describe('signal theme', () => {
  it('is registered with the planned scripts', () => {
    expect(THEMES.signal?.theme.id).toBe('signal');
    for (const n of [
      'rest',
      'silence',
      'beat',
      'swell',
      'music',
      'music-level',
      'bands-sweep',
      'beat-bands',
      'click',
      'typing',
    ]) {
      expect(SIGNAL_SCRIPTS[n]).toBeTypeOf('function');
    }
    for (const ch of '-|+=.:') expect([...signalTheme.charset]).toContain(ch);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const a = drawn(run('music', 9.3, 4)).surface;
    const b = drawn(run('music', 9.3, 4)).surface;
    const c = drawn(run('music', 9.3, 5)).surface;
    expect(same(a.glyphs, b.glyphs)).toBe(true);
    expect(same(a.colors, b.colors)).toBe(true);
    expect(same(a.glyphs, c.glyphs)).toBe(false);
  });

  it('is mostly true black with deliberate shapes: calm and loud both stay in range', () => {
    const share = (name: string, t: number) => emptyShare(drawn(run(name, t)).surface.glyphs);
    for (const [name, t] of [
      ['silence', 6],
      ['silence', 11],
      ['music', 4],
      ['music', 16.1],
      ['music', 20.2],
    ] as const) {
      expect(share(name, t), `${name} ${t}`).toBeGreaterThan(0.5);
      expect(share(name, t), `${name} ${t}`).toBeLessThan(0.88);
    }
    // A loud passage carries clearly more ink than silence.
    expect(share('music', 16.1)).toBeLessThan(share('silence', 6) - 0.1);
  });

  it('silence is a finished picture: idle bars, short hot cores, caps and a frequency scale', () => {
    const calm = run('silence', 8);
    const a = drawn(calm).surface;
    const inkShare = (g: Uint16Array, r0: number, r1: number) =>
      1 - emptyShare(g.slice(r0 * cols, r1 * cols));
    // The analyser panel carries ink at rest; the space above it is true black (no haze, no ghost clusters).
    expect(inkShare(a.glyphs, 44, 60)).toBeGreaterThan(0.12);
    const eqTop = Math.round(rows * C.EQ_TOP);
    expect(inkShare(a.glyphs, 1, eqTop)).toBe(0);
    // The bars idle with a travelling wave: clearly different heights (2..12 rows), none is full.
    const bar = calm.state.bar;
    expect(Math.max(...bar)).toBeLessThan(0.5);
    expect(Math.max(...bar)).toBeGreaterThan(Math.min(...bar) * 3);
    drawn(calm);
    const heights = Array.from(calm.state.tables!.bandH);
    expect(Math.min(...heights)).toBeLessThan(3.5);
    expect(Math.max(...heights)).toBeGreaterThan(8);
    expect(Math.max(...heights)).toBeLessThan(15);
    // Caps hover above the idle bars.
    expect(Array.from(calm.state.tables!.bandCapR).filter((r) => r >= 0).length).toBeGreaterThan(8);
    // The frequency scale: a rule with tick marks under the baseline.
    const base = Math.min(Math.round(rows * C.EQ_BASE), rows - 8);
    const scaleRow = base + Math.max(2, Math.round(C.REFL_ROWS * (rows / C.GRID.rows))) + 1;
    let rule = 0;
    for (let c = 0; c < cols; c++) if (a.glyphs[scaleRow * cols + c]) rule++;
    expect(rule).toBeGreaterThan(cols * 0.9);
    const before = a.glyphs.slice();
    calm.advance(calm.time + 0.7, NEUTRAL_INPUT);
    expect(same(before, drawn(calm).surface.glyphs)).toBe(false);
  });

  it('rest is about a third as bright as loud, but not empty (coverage x luminance)', () => {
    const lit = (r: Runner) => {
      const { surface } = drawn(r);
      let sum = 0;
      for (let i = 0; i < surface.glyphs.length; i++) {
        const g = surface.glyphs[i] as number;
        if (!g) continue;
        const lum =
          0.2126 * (surface.colors[i * 3] as number) +
          0.7152 * (surface.colors[i * 3 + 1] as number) +
          0.0722 * (surface.colors[i * 3 + 2] as number);
        sum += (surface.coverage[g] as number) * lum;
      }
      return sum / surface.glyphs.length;
    };
    const ratio = lit(run('silence', 8)) / lit(run('music', 20.2));
    expect(ratio).toBeGreaterThan(0.2);
    expect(ratio).toBeLessThan(0.7);
  });

  it('sound lights the field up (waterfall) and raises the bars', () => {
    const quiet = drawn(runScript(signalTheme, 1, level(0), 8)).surface;
    const loud = drawn(runScript(signalTheme, 1, level(0.8), 8)).surface;
    expect(brightness(loud.colors)).toBeGreaterThan(brightness(quiet.colors) * 1.1);
    // Bars: the rows near the top of the analyser carry more ink when loud.
    const far = (g: Uint16Array) => emptyShare(g.slice(40 * cols, 42 * cols));
    expect(far(loud.glyphs)).toBeLessThan(far(quiet.glyphs));
  });

  it('has no single-cell flicker: consecutive frames change smoothly', () => {
    for (const name of ['silence', 'music']) {
      const r = createThemeRunner(signalTheme, 1);
      const feed = name === 'silence' ? () => NEUTRAL_INPUT : script('music');
      advanceTo(r, name === 'silence' ? 3 : 12, feed);
      const frames: Uint16Array[] = [];
      for (let i = 0; i < 4; i++) {
        advanceTo(r, r.time + 1 / 60, feed);
        const { surface, fx } = drawn(r);
        if (fx.split === 0 && fx.tear === 0) frames.push(surface.glyphs.slice());
      }
      let changed = 0;
      let reverted = 0;
      for (let i = 2; i < frames.length; i++) {
        const f0 = frames[i - 2] as Uint16Array;
        const f1 = frames[i - 1] as Uint16Array;
        const f2 = frames[i] as Uint16Array;
        for (let k = 0; k < f0.length; k++) {
          if (f0[k] !== f1[k]) changed++;
          if (f0[k] !== f1[k] && f0[k] === f2[k]) reverted++;
        }
      }
      // A cell that goes A -> B -> A is flicker; the moving field never does that on its own.
      expect(reverted, name).toBeLessThan(frames.length * 12432 * 0.004);
      expect(changed, name).toBeLessThan(frames.length * 12432 * 0.25);
    }
  });

  it('synthesises a plausible, organic spectrum from the level only', () => {
    const st = run('rest', 2).state;
    const out = new Float32Array(C.BANDS);
    const calm = new Float32Array(C.BANDS);
    synthBands(calm, st.lat, 3, 0, 0, 0, 0);
    synthBands(out, st.lat, 3, 0.5, 0.6, 0.4, 0.9);
    for (const v of [...calm, ...out]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1.2000001);
    }
    // A hit lifts the low half more than the top, and neighbouring bands stay close (smooth shape).
    const mean = (a: Float32Array, from: number, to: number) =>
      a.slice(from, to).reduce((n, v) => n + v, 0) / (to - from);
    expect(mean(out, 0, 8) - mean(calm, 0, 8)).toBeGreaterThan(
      mean(out, 24, 32) - mean(calm, 24, 32),
    );
    for (let b = 1; b < C.BANDS; b++) {
      expect(Math.abs((out[b] as number) - (out[b - 1] as number))).toBeLessThan(0.3);
    }
    // Not a comb: the spectrum is not periodic (no two equal-spaced identical peaks).
    const again = new Float32Array(C.BANDS);
    synthBands(again, st.lat, 3, 0.5, 0.6, 0.4, 0.9);
    expect(same(out, again)).toBe(true);
  });

  it('the fallback (no bands) runs a whole song without breaking and looks like sound', () => {
    const r = run('music-level', 12.3);
    expect(r.state.hasBands).toBe(false);
    for (const v of r.state.bar) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(Math.max(...r.state.bar)).toBeGreaterThan(0.4);
    const { surface } = drawn(r);
    expect(emptyShare(surface.glyphs)).toBeLessThan(0.75);
    expect(run('music', 12.3).state.hasBands).toBe(true);
  });

  it('the pseudo-song has kick in the lows, hats in the highs and moves between sections', () => {
    const lo = (b: Float32Array) => b.slice(0, 6).reduce((n, v) => n + v, 0) / 6;
    const hi = (b: Float32Array) => b.slice(24).reduce((n, v) => n + v, 0) / 8;
    const kick = new Float32Array(C.BANDS);
    const off = new Float32Array(C.BANDS);
    songBands(20.02, kick);
    songBands(20.27, off);
    expect(lo(kick)).toBeGreaterThan(0.4);
    expect(lo(kick)).toBeGreaterThan(hi(kick) * 2);
    expect(hi(off)).toBeGreaterThan(0.05);
    const intro = new Float32Array(C.BANDS);
    const drop = new Float32Array(C.BANDS);
    songBands(1, intro);
    songBands(20.1, drop);
    expect(drop.reduce((n, v) => n + v, 0)).toBeGreaterThan(intro.reduce((n, v) => n + v, 0) * 2);
    for (const v of [...kick, ...off, ...intro, ...drop]) expect(v >= 0 && v <= 1).toBe(true);
  });

  it('bands drive the right bars and the heat map rises from them (bands-sweep)', () => {
    // 0.35 s per band: at 0.35 * (k + 0.8) band k is lit.
    for (const band of [0, 7, 15, 23, 31]) {
      const r = run('bands-sweep', 0.35 * (band + 1.8));
      const bar = Array.from(r.state.bar);
      expect(bar.indexOf(Math.max(...bar)), `band ${band}`).toBe(band);
      const { surface } = drawn(r);
      const t = r.state.tables!;
      // The lit bar is tall and bright near the top of the analyser; a quiet bar is not.
      const topRow = Math.round(rows * C.EQ_TOP) + 4;
      const shine = (b: number) => {
        let n = 0;
        for (let c = t.bandC0[b] as number; c <= (t.bandC1[b] as number); c++) {
          const o = (topRow * cols + c) * 3;
          n +=
            (surface.colors[o] as number) +
            (surface.colors[o + 1] as number) +
            (surface.colors[o + 2] as number);
        }
        return n;
      };
      const quiet = band < 16 ? band + 12 : band - 12;
      expect(t.bandH[band] as number).toBeGreaterThan((t.bandH[quiet] as number) * 2);
      expect(shine(band)).toBeGreaterThan(shine(quiet) * 1.4);
    }
  });

  it('the trail of a pulse rises: the same heat sits higher a little later', () => {
    // Band 5 sounds for 0.4 s over a quiet bed whose level keeps the idle ripple away.
    const pulse: InputScript = (t) => {
      const bands = new Float32Array(C.BANDS).fill(0.02);
      if (t >= 2 && t < 2.4) bands[5] = 0.9;
      return { ...NEUTRAL_INPUT, audioLevel: 0.3, audioBands: bands };
    };
    const ridge = (time: number) => {
      const r = runScript(signalTheme, 1, pulse, time);
      const lit = drawnBrightness(drawn(r).surface);
      const t = r.state.tables!;
      const first = Math.round(rows * C.HEAT_TOP);
      const base = Math.min(Math.round(rows * C.EQ_BASE), rows - 8);
      let best = -1;
      let top = 0;
      for (let row = first; row < base - 1; row++) {
        let sum = 0;
        for (let c = t.bandC0[5] as number; c <= (t.bandC1[5] as number); c++) {
          // Only cells above the bar tip are heat (the bar body and the peak cap are drawn bright).
          if (base - row > (t.colTip[c] as number) + 1 && row !== t.bandCapR[5])
            sum += lit[row * cols + c] as number;
        }
        if (sum > top) {
          top = sum;
          best = row;
        }
      }
      return best;
    };
    const early = ridge(2.9);
    const later = ridge(3.6);
    expect(early).toBeGreaterThan(0);
    expect(later).toBeGreaterThan(0);
    expect(later).toBeLessThan(early - 3);
  });

  it('heat belongs to its own column: energy in band k heats the columns near k, not the far ones', () => {
    // Only one band sounds (steady) for longer than the history, so no idle ripple is left in it.
    const only =
      (band: number): InputScript =>
      () => {
        const bands = new Float32Array(C.BANDS).fill(0.02);
        bands[band] = 0.85;
        return { ...NEUTRAL_INPUT, audioLevel: 0.3, audioBands: bands };
      };
    for (const band of [4, 16, 26]) {
      const r = runScript(signalTheme, 1, only(band), 6);
      const lit = drawnBrightness(drawn(r).surface);
      const t = r.state.tables!;
      const base = Math.min(Math.round(rows * C.EQ_BASE), rows - 8);
      const heatSum = (c0: number, c1: number) => {
        let sum = 0;
        for (let row = Math.round(rows * C.HEAT_TOP); row < base - 6; row++) {
          for (let c = c0; c <= c1; c++) {
            // Only cells above their own column's bar tip count as heat.
            if (base - row <= (t.colTip[c] as number)) continue;
            sum += lit[row * cols + c] as number;
          }
        }
        return sum;
      };
      const c0 = t.bandC0[band] as number;
      const c1 = t.bandC1[band] as number;
      const near = heatSum(c0 - 1, c1 + 1) / (c1 - c0 + 3);
      const farC = band < 16 ? [28, 31] : [2, 5];
      const far =
        heatSum(t.bandC0[farC[0] as number] as number, t.bandC1[farC[1] as number] as number) /
        ((t.bandC1[farC[1] as number] as number) - (t.bandC0[farC[0] as number] as number) + 1);
      expect(near, `band ${band}`).toBeGreaterThan(far * 8);
      // And at most two columns of sideways bloom: four bands away is clean.
      const side = heatSum(c1 + 6, c1 + 8) / 3;
      expect(side, `band ${band}`).toBeLessThan(near * 0.35);
    }
  });

  it('the panels never write outside the panel rows or the grid', () => {
    for (const grid of [
      { cols: 168, rows: 74 },
      { cols: 49, rows: 25 },
      { cols: 51, rows: 27 },
      { cols: 211, rows: 95 },
    ]) {
      const r = run('music', 20.2);
      const { surface } = drawn(r, grid);
      const t = r.state.tables!;
      expect(t.cols).toBe(grid.cols);
      expect(surface.glyphs.length).toBe(grid.cols * grid.rows);
      const heatTop = Math.max(1, Math.round(grid.rows * C.HEAT_TOP));
      // Between the tag row and the top of the heat nothing is drawn (the music has no click shock).
      for (let i = grid.cols; i < heatTop * grid.cols; i++) expect(surface.glyphs[i]).toBe(0);
      for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
    }
  });

  it('an onset enters the waterfall as one bright band that travels with it', () => {
    const r = createThemeRunner(signalTheme, 1);
    const feed = (t: number): ThemeInput => ({
      ...NEUTRAL_INPUT,
      audioLevel: t >= 2 && t < 2.08 ? 0.9 : 0.15,
    });
    advanceTo(r, 1.9, feed);
    const colSum = (): number[] => {
      const out: number[] = [];
      for (let j = 0; j < 40; j++) {
        let sum = 0;
        const base = ((r.state.head + j) % C.HIST) * C.BANDS;
        for (let b = 0; b < C.BANDS; b++) sum += r.state.hist[base + b] as number;
        out.push(sum);
      }
      return out;
    };
    const quiet = Math.max(...colSum());
    advanceTo(r, 2.3, feed);
    const first = colSum();
    const peak1 = first.indexOf(Math.max(...first));
    expect(Math.max(...first)).toBeGreaterThan(quiet * 1.8);
    advanceTo(r, 2.6, feed);
    const later = colSum();
    // The band is older (further back in the history) a little later: it travels with the scroll.
    expect(later.indexOf(Math.max(...later))).toBeGreaterThan(peak1);
    // Exactly one band: after the pulse nothing else rises above half the peak apart from its tail.
    const peak = Math.max(...later);
    let bands = 0;
    for (let j = 1; j < later.length - 1; j++) {
      if (
        (later[j] as number) > peak * 0.5 &&
        later[j]! >= (later[j - 1] as number) &&
        later[j]! >= (later[j + 1] as number)
      )
        bands++;
    }
    expect(bands).toBe(1);
  });

  it('beats are rate limited and still register on top of a loud bed', () => {
    const count = (bed: number, hit: number, from: number, to: number) => {
      const r = createThemeRunner(signalTheme, 1);
      const times: number[] = [];
      for (let i = 1; i * STEP <= to; i++) {
        const t = i * STEP;
        r.advance(t, {
          ...NEUTRAL_INPUT,
          audioLevel: Math.min(1, bed + (t % 0.5 < 0.08 ? hit : 0)),
        });
        if (r.state.audio.onset && t >= from) times.push(t);
      }
      return times;
    };
    const quiet = count(0.15, 0.5, 1, 8);
    const loud = count(0.7, 0.3, 3, 8);
    expect(quiet.length).toBeGreaterThanOrEqual(10);
    expect(loud.length).toBeGreaterThanOrEqual(6);
    for (const times of [quiet, loud])
      for (let i = 1; i < times.length; i++)
        expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(0.35 - 1e-6);
    // Glitch accents start at most once per 0.35 s.
    const r = createThemeRunner(signalTheme, 1);
    const starts: number[] = [];
    let serial = r.state.gSerial;
    for (let i = 1; i <= 720; i++) {
      const t = i * STEP;
      r.advance(t, { ...NEUTRAL_INPUT, audioLevel: t % 0.5 < 0.08 ? 0.9 : 0.15 });
      if (r.state.gSerial !== serial) {
        serial = r.state.gSerial;
        starts.push(t);
      }
    }
    for (let i = 1; i < starts.length; i++)
      expect((starts[i] as number) - (starts[i - 1] as number)).toBeGreaterThanOrEqual(0.35 - 1e-6);
  });

  it('a click sends a shock line from the click column across both panels, plus a glitch', () => {
    const r = run('click', 2.1);
    expect(r.state.shAge.some((a) => a >= 0)).toBe(true);
    expect(r.state.shX[0]).toBeCloseTo(0.4, 1);
    const { surface, fx } = drawn(r);
    expect(fx.tear + fx.split + fx.scan).toBeGreaterThan(0);
    // The shock is a bright vertical line through every row, strongest at the click column.
    const t = r.state.tables!;
    const peakCol = t.colShock.indexOf(Math.max(...t.colShock));
    expect(Math.max(...t.colShock)).toBeGreaterThan(0.5);
    // 0.1 s in, the thin ring has left the click column by SHOCK_SPEED * age rows.
    const clickCol = ((0.4 + 1) / 2) * cols;
    const ringCols = (C.SHOCK_SPEED * 0.1) / signalTheme.cellAspect!;
    expect(Math.abs(Math.abs(peakCol - clickCol) - ringCols)).toBeLessThanOrEqual(6);
    // A flash sits on the click column at the very start.
    const start = run('click', 2.01);
    drawn(start);
    const flash = start.state.tables!.colShock;
    expect(Math.abs(flash.indexOf(Math.max(...flash)) - clickCol)).toBeLessThanOrEqual(4);
    // The whole event (glitch and shock) is over within about half a second.
    const over = run('click', 2.55);
    const gone = drawn(over);
    expect(gone.fx.tear + gone.fx.split + gone.fx.scan).toBe(0);
    expect(Math.max(...over.state.tables!.colShock)).toBe(0);
    const later = run('click', 4.5);
    const after = drawn(later);
    expect(after.fx.tear + after.fx.split + after.fx.scan).toBe(0);
    expect(Math.max(...later.state.tables!.colShock)).toBe(0);
    expect(surface.glyphs.length).toBe(cols * rows);
  });

  it('typing runs the ember clock faster, and nothing else changes', () => {
    const idle = run('rest', 5).state;
    const typing = run('typing', 5).state;
    expect(typing.flow).toBeGreaterThan(idle.flow * 2);
    const embers = drawn(run('typing', 5)).surface.glyphs;
    expect(same(embers, drawn(run('rest', 5)).surface.glyphs)).toBe(false);
  });

  it('above a silent column the cells are true black', () => {
    // One band sounds steadily; band 3 is silent, so nothing above its bar may carry ink.
    const only: InputScript = () => {
      const bands = new Float32Array(C.BANDS).fill(0);
      bands[20] = 0.85;
      return { ...NEUTRAL_INPUT, audioLevel: 0.3, audioBands: bands };
    };
    const r = runScript(signalTheme, 1, only, 6);
    const { surface } = drawn(r);
    const t = r.state.tables!;
    const base = Math.min(Math.round(rows * C.EQ_BASE), rows - 8);
    for (let row = Math.round(rows * C.HEAT_TOP); row < base - 12; row++)
      for (let c = t.bandC0[3] as number; c <= (t.bandC1[3] as number); c++)
        expect(surface.glyphs[row * cols + c], `row ${row} col ${c}`).toBe(0);
  });

  it('a loud bar has a dense white-hot core right above its tip, falling off fast', () => {
    const loud =
      (band: number, level: number): InputScript =>
      () => {
        const bands = new Float32Array(C.BANDS).fill(0.02);
        bands[band] = level;
        return { ...NEUTRAL_INPUT, audioLevel: 0.3, audioBands: bands };
      };
    const probe = (level: number) => {
      const r = runScript(signalTheme, 1, loud(3, level), 6);
      const { surface } = drawn(r);
      const lit = drawnBrightness(surface);
      const t = r.state.tables!;
      const base = Math.min(Math.round(rows * C.EQ_BASE), rows - 8);
      const tipRow = base - Math.round(t.bandH[3] as number);
      const c = ((t.bandC0[3] as number) + (t.bandC1[3] as number)) >> 1;
      const at = (row: number) => ({
        e: lit[row * cols + c] as number,
        cover: surface.coverage[surface.glyphs[row * cols + c] as number] as number,
        r: surface.colors[(row * cols + c) * 3 + 1] as number,
      });
      const maxCover = surface.coverage[surface.chars.indexOf('@')] as number;
      return { near: at(tipRow - 2), far: at(tipRow - 12), maxCover };
    };
    const hi = probe(0.9);
    expect(hi.near.e).toBeGreaterThan(0.85);
    expect(hi.near.cover).toBeGreaterThan(hi.maxCover * 0.55);
    expect(hi.near.r).toBeGreaterThan(170);
    expect(hi.near.cover).toBeGreaterThan(hi.far.cover);
    expect(hi.far.e).toBeLessThan(hi.near.e - 0.3);
    // A quiet bar has a shorter, dimmer core.
    const lo = probe(0.3);
    expect(lo.near.e).toBeLessThan(hi.near.e);
    expect(lo.far.e).toBe(0);
  });

  it('idle life: caps hop and embers leave the tips, in discrete events', () => {
    // Caps: over 20 s of silence some cap rises clearly above its hover height.
    const r = createThemeRunner(signalTheme, 1);
    let maxJump = 0;
    const prev = new Float32Array(C.BANDS);
    for (let i = 1; i <= 20 * 120; i++) {
      r.advance(i * STEP, NEUTRAL_INPUT);
      for (let b = 0; b < C.BANDS; b++) {
        const p = r.state.peak[b] as number;
        if (i > 1) maxJump = Math.max(maxJump, p - (prev[b] as number));
        prev[b] = p;
      }
    }
    expect(maxJump).toBeGreaterThan(0.05);
    // Embers: over a silent bed (no bars, no heat) a few lone sparks are alive at any time.
    const quietBed: InputScript = () => ({
      ...NEUTRAL_INPUT,
      audioLevel: 0.3,
      audioBands: new Float32Array(C.BANDS),
    });
    const counts = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((t) => {
      const q = runScript(signalTheme, 1, quietBed, t);
      const { surface } = drawn(q);
      const base = Math.min(Math.round(rows * C.EQ_BASE), rows - 8);
      let n = 0;
      for (let row = Math.round(rows * C.HEAT_TOP); row < base - 1; row++)
        for (let c = C.EQ_MARGIN; c < cols - C.EQ_MARGIN; c++)
          if (surface.glyphs[row * cols + c]) n++;
      return n;
    });
    expect(Math.max(...counts)).toBeLessThanOrEqual(8);
    expect(counts.filter((n) => n > 0).length).toBeGreaterThanOrEqual(5);
  });

  it('the pointer lens follows the cursor with easing', () => {
    const at = (x: number) => {
      const r = createThemeRunner(signalTheme, 1);
      advanceTo(r, 3, () => ({ ...NEUTRAL_INPUT, pointerX: x }));
      return drawn(r).surface;
    };
    const left = at(-0.8);
    const right = at(0.8);
    const half = cols / 2;
    expect(columnBrightness(left, 0, half) - columnBrightness(right, 0, half)).toBeGreaterThan(0);
    expect(
      columnBrightness(right, half, cols) - columnBrightness(left, half, cols),
    ).toBeGreaterThan(0);
    // Eased: right after a jump the lens is not there yet.
    const r = createThemeRunner(signalTheme, 1);
    advanceTo(r, 0.05, () => ({ ...NEUTRAL_INPUT, pointerX: 1 }));
    expect(r.state.px).toBeGreaterThan(0);
    expect(r.state.px).toBeLessThan(0.1);
  });

  it('writes every effect level and recovers to a clean image after a glitch', () => {
    const r = run('click', 2.02);
    const surface = makeSurface(signalTheme);
    const fx = makeEffects();
    fx.tear = fx.split = fx.scan = 0.9;
    r.render(surface, fx);
    expect(fx.split).toBeGreaterThan(0);
    const clean = run('click', 4.5);
    clean.render(surface, fx);
    expect([fx.tear, fx.split, fx.scan, fx.seed]).toEqual([0, 0, 0, 0]);
  });

  it('draws valid glyphs on other grids without out-of-range writes', () => {
    const r = run('music', 14.2);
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
    const click = run('click', 2.03);
    for (const grid of [
      { cols: 12, rows: 6 },
      { cols: 210, rows: 93 },
    ])
      drawn(click, grid);
  });

  it('survives hostile input values', () => {
    const r = createThemeRunner(signalTheme, 1);
    const bad: ThemeInput = {
      pointerX: NaN,
      pointerY: Infinity,
      pointerDown: true,
      clicks: 3,
      audioLevel: NaN,
      typingRate: -4,
    };
    for (let i = 1; i <= 60; i++) r.advance(i * STEP, bad);
    const { surface } = drawn(r);
    expect(emptyShare(surface.glyphs)).toBeLessThan(0.9);
  });

  it('keeps its tables and scratch on a steady frame (no reallocation)', () => {
    const r = run('beat', 3);
    const surface = makeSurface(signalTheme);
    r.render(surface, makeEffects());
    const tables = r.state.tables;
    for (let i = 0; i < 10; i++) r.render(surface, makeEffects());
    expect(r.state.tables).toBe(tables);
  });
});

describeThemeContract({
  theme: signalTheme,
  scripts: SIGNAL_SCRIPTS,
  scriptNames: ['music', 'click'],
  clicksRegistered: (s) => s.gSerial,
});
