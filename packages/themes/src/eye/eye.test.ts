import { DEFAULT_EFFECTS } from '@asci/engine';
import { describe, expect, it, vi } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript } from '../types';
import * as K from './constants';
import { EYE_SCRIPTS, eyeTheme, formatEyeReadout, pupilOffsetX, pupilOffsetY } from './index';
import { frameOf, irisFrameInto, type EyeState } from './state';
import { RAMP_CHARS, buildTables, ensureLut } from './tables';

const STEP = eyeTheme.step;
const { cols, rows } = eyeTheme.grid;
const ASPECT = eyeTheme.cellAspect ?? 0.7;
/** Time of frame `f` of an event started by the click of a script at `click` seconds. */
const at = (click: number, f: number) => click + STEP + 1e-9 + f / 30;

type Runner = ThemeRunner<EyeState>;

function trace(script: InputScript, until: number, each: (r: Runner, t: number) => void): Runner {
  const r = createThemeRunner(eyeTheme, 1);
  const n = Math.round(until / STEP);
  for (let i = 0; i < n; i++) {
    r.advance((i + 1) * STEP, script(i * STEP));
    each(r, r.time);
  }
  return r;
}

function drawn(r: Runner, grid?: { cols: number; rows: number }) {
  const surface = makeSurface(eyeTheme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

const script = (name: string): InputScript => EYE_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1) => runScript(eyeTheme, seed, script(name), t);
const crimson = (c: Uint8Array, i: number) => (c[i * 3] ?? 0) - (c[i * 3 + 1] ?? 0) > 100;
const pinkish = (c: Uint8Array, i: number) => (c[i * 3] ?? 0) - (c[i * 3 + 1] ?? 0) > 60;
const inkShare = (g: Uint16Array) => g.reduce((n, v) => n + (v ? 1 : 0), 0) / g.length;
/** Columns of the bottom band where the picture is held (the same inked cell repeated downward). */
const heldColumns = (s: { glyphs: Uint16Array }) => {
  let n = 0;
  for (let x = 0; x < cols; x++) {
    const a = s.glyphs[(rows - 1) * cols + x] as number;
    if (a && a === s.glyphs[(rows - 5) * cols + x] && a === s.glyphs[(rows - 9) * cols + x]) n++;
  }
  return n;
};
/**
 * Rows the glitch overlays touch: the same state drawn with the glitch switched off (phase calm)
 * is the baseline.
 */
function glitchRows(r: Runner): Set<number> {
  const a = drawn(r);
  const phase = r.state.phase;
  r.state.phase = 'calm';
  const b = drawn(r);
  r.state.phase = phase;
  const changed = new Set<number>();
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      if (
        a.surface.glyphs[i] !== b.surface.glyphs[i] ||
        a.surface.colors[i * 3] !== b.surface.colors[i * 3]
      ) {
        changed.add(y);
        break;
      }
    }
  }
  return changed;
}

const thirds = (set: Set<number>) =>
  [0, 1, 2].map((k) => [...set].filter((y) => Math.floor((y * 3) / rows) === k).length);

interface IrisCell {
  i: number;
  /** Radial coordinate: 0 at the spoke inner radius, 1 at the limbal ring. */
  x: number;
  sector: number;
}

/** Cells of the iris annulus (clear of the pupil rim, the ring and the lids), in the iris frame. */
function irisCells(r: Runner): IrisCell[] {
  const s = r.state;
  const tb = s.tables as NonNullable<typeof s.tables>;
  const f = irisFrameInto({ ix: 0, iy: 0, sx: 1, sy: 1 }, s.yaw, s.pitch);
  const pupilReach =
    K.PUPIL_R * s.pupil +
    Math.hypot(pupilOffsetX(s.yaw, s.pitch) - f.ix, pupilOffsetY(s.pitch) - f.iy) +
    1.5;
  const ringInner = K.IRIS_R - K.RING_W;
  const out: IrisCell[] = [];
  for (let y = 0; y < rows; y++) {
    const yd = y + 0.5;
    for (let c = 0; c < cols; c++) {
      if (!((tb.upRest[c] as number) < (tb.loRest[c] as number))) continue;
      if (yd < (tb.upNow[c] as number) + 3 || yd > (tb.loNow[c] as number) - 3) continue;
      const px = ((c + 0.5 - cols / 2) * ASPECT - f.ix) / f.sx;
      const py = (yd - K.GRID.rows * K.CENTRE_ROW - f.iy) / f.sy;
      const ri = Math.hypot(px, py);
      if (ri < pupilReach || ri > ringInner - 0.5) continue;
      const a = (Math.atan2(py, px) / (Math.PI * 2) + 0.5) * K.SPOKES;
      out.push({
        i: y * cols + c,
        x: (ri - K.SPOKE_R_IN) / (ringInner - K.SPOKE_R_IN),
        sector: Math.floor(a) % K.SPOKES,
      });
    }
  }
  return out;
}

/** Red and pink counts of the annulus at a forced threat (the pupil follows it). */
function annulus(threat: number) {
  const r = run('pose-threat', 1.5);
  r.state.threat = threat;
  r.state.pupil = K.PUPIL_FAR + (K.PUPIL_NEAR - K.PUPIL_FAR) * threat;
  const { surface } = drawn(r);
  const cells = irisCells(r).filter((c) => surface.glyphs[c.i]);
  let red = 0;
  let pink = 0;
  const outer = new Set<number>();
  const outerRed = new Set<number>();
  for (const { i, x, sector } of cells) {
    if (x > 0.8) outer.add(sector);
    if (crimson(surface.colors, i)) {
      red++;
      if (x > 0.8) outerRed.add(sector);
    }
    if (pinkish(surface.colors, i)) pink++;
  }
  return { red, pink, outer: outer.size, outerRed: outerRed.size, cells: cells.length };
}

describe('eye theme', () => {
  it('threat rises monotonically as the pointer approaches the pupil', () => {
    const samples: number[] = [];
    trace(script('approach'), 3, (r) => samples.push(r.state.threat));
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i] as number).toBeGreaterThanOrEqual((samples[i - 1] as number) - 1e-9);
    }
    expect(samples[0]).toBeLessThan(0.02);
    expect(samples[samples.length - 1]).toBeGreaterThan(0.95);
  });

  it('contracts the pupil to about 0.74 over about 0.4 s when the pointer is on it', () => {
    expect(run('rest', 1.5).state.pupil).toBeGreaterThan(1.05);
    const near = run('approach', 2.5).state.pupil;
    expect(near).toBeGreaterThan(0.7);
    expect(near).toBeLessThan(0.78);
    expect(run('approach', 1.15).state.pupil).toBeGreaterThan(0.95); // still far: not contracted yet
    expect(Math.abs(run('approach', 1.9).state.pupil - near)).toBeLessThan(0.03); // settled 0.4 s after arriving
  });

  it('follows a step in the pointer without overshoot and settles within 0.35 s', () => {
    const stepAt = 0.5;
    const goal = 0.8 * K.YAW_MAX;
    const slack = K.SACCADE_YAW + 1e-6;
    const yaws: number[] = [];
    const input = (t: number) => ({ ...NEUTRAL_INPUT, pointerX: t < stepAt ? 0 : 0.8 });
    trace(input, 1.2, (r) => yaws.push(r.state.yaw));
    const yawAt = (t: number) => yaws[Math.round(t / STEP) - 1] as number;
    for (let i = 1; i < yaws.length; i++) {
      expect(yaws[i] as number).toBeLessThanOrEqual(goal + slack);
      expect(yaws[i] as number).toBeGreaterThanOrEqual((yaws[i - 1] as number) - 0.004);
    }
    expect(yawAt(stepAt + 0.1)).toBeLessThan(goal * 0.9);
    expect(Math.abs(yawAt(stepAt + 0.35) - goal)).toBeLessThan(goal * 0.02 + slack);
  });

  it('is deterministic: same seed and time give the same picture, another seed another one', () => {
    const a = drawn(run('click-eye', 2.1)).surface;
    const b = drawn(run('click-eye', 2.1)).surface;
    expect(b.glyphs).toEqual(a.glyphs);
    expect(b.colors).toEqual(a.colors);
    expect(drawn(run('click-eye', 2.1, 2)).surface.glyphs).not.toEqual(a.glyphs);
  });

  it('rest: outside the eye two frames one second apart are identical, with no effects', () => {
    const a = drawn(run('rest', 0.6));
    const b = drawn(run('rest', 1.6));
    const bands = [
      ...Array.from({ length: 8 * cols }, (_, i) => i),
      // Below the lower-lid crease (it moves a little with the idle saccades).
      ...Array.from({ length: 6 * cols }, (_, i) => 68 * cols + i),
    ];
    for (const i of bands) {
      expect(a.surface.glyphs[i]).toBe(b.surface.glyphs[i]);
      expect(a.surface.colors[i * 3]).toBe(b.surface.colors[i * 3]);
    }
    expect(a.fx).toEqual(DEFAULT_EFFECTS);
  });

  // Band: measured at seed 1 with the synthetic test ramp the poses below carry 38.3-42.5 % ink (the
  // black pupil and the empty skin leave the rest blank); the upper edge is slack. A retune that
  // leaves the band must be a conscious decision, not a silent drift.
  it('draws a shaded picture: 38-50 % of the cells carry a glyph in every pose', () => {
    for (const [name, t] of [
      ['rest', 1.5],
      ['approach', 2.5],
      ['pose-calm', 1.5],
      ['pose-up', 1.5],
      ['pose-threat', 1.5],
    ] as const) {
      const share = inkShare(drawn(run(name, t)).surface.glyphs);
      expect(share, name).toBeGreaterThanOrEqual(0.38);
      expect(share, name).toBeLessThanOrEqual(0.5);
    }
  });

  it('keeps the top rows mostly empty and the pupil black, with a dim glint', () => {
    const r = run('pose-threat', 1.5);
    const { surface } = drawn(r);
    let top = 0;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < cols; x++) if (surface.glyphs[y * cols + x]) top++;
    expect(top / (8 * cols)).toBeLessThan(0.1);
    const pc = Math.round(cols / 2 + pupilOffsetX(r.state.yaw, r.state.pitch) / ASPECT);
    const pr = Math.round(rows * 0.5 + pupilOffsetY(r.state.pitch));
    expect(surface.glyphs[(pr + 4) * cols + pc]).toBe(0);
    expect(surface.glyphs[pr * cols + pc + 6]).toBe(0);
    let glint = 0;
    for (let y = pr - 8; y <= pr - 2; y++) {
      for (let x = pc - 10; x <= pc; x++) if (surface.glyphs[y * cols + x]) glint++;
    }
    expect(glint).toBeGreaterThan(2);
    expect(glint).toBeLessThan(40);
  });

  it('iris and central sclera use the dense third of the ramp, the corners fall to dots', () => {
    const r = run('pose-threat', 1.5);
    const { surface } = drawn(r);
    const bandTop = Math.max(
      ...RAMP_CHARS.map((ch) => surface.coverage[surface.chars.indexOf(ch)] as number),
    );
    const cov = (x0: number, x1: number, y0: number, y1: number) => {
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++)
          sum += surface.coverage[surface.glyphs[y * cols + x] as number] as number;
      }
      return sum / ((y1 - y0) * (x1 - x0));
    };
    const iris = irisCells(r).filter((c) => surface.glyphs[c.i]);
    const dense = iris.filter(
      (c) => (surface.coverage[surface.glyphs[c.i] as number] as number) >= 0.55 * bandTop,
    ).length;
    expect(dense / iris.length).toBeGreaterThan(0.45);
    // The ball darkens toward the corner: the far left is much thinner than next to the ring.
    expect(cov(25, 33, 30, 38)).toBeGreaterThan(0.3 * bandTop);
    expect(cov(10, 17, 30, 38)).toBeLessThan(cov(25, 33, 30, 38) * 0.6);
  });

  it('the density follows brightness: flat areas mix neighbouring glyphs, and the mix is static', () => {
    const { surface } = drawn(run('pose-threat', 1.5));
    const seen = new Set<number>();
    for (let y = 40; y < 46; y++) {
      for (let x = 108; x < 124; x++) seen.add(surface.glyphs[y * cols + x] as number);
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
    const later = drawn(run('pose-threat', 2.5)).surface;
    let same = 0;
    for (let y = 40; y < 46; y++) {
      for (let x = 108; x < 124; x++) {
        if (later.glyphs[y * cols + x] === surface.glyphs[y * cols + x]) same++;
      }
    }
    expect(same).toBeGreaterThan(6 * 16 * 0.5); // the gaze only drifts by a micro-saccade
  });

  it('limbal ring: a dark soft-edged arc between iris and sclera in three poses', () => {
    for (const name of ['pose-calm', 'pose-up', 'pose-threat'] as const) {
      const r = run(name, 1.5);
      const { glyphs } = drawn(r).surface;
      const tb = r.state.tables as NonNullable<typeof r.state.tables>;
      const f = irisFrameInto({ ix: 0, iy: 0, sx: 1, sy: 1 }, r.state.yaw, r.state.pitch);
      const mid = K.IRIS_R - K.RING_W / 2;
      const probe = (rad: number, a: number): number | null => {
        const ud = f.ix + rad * f.sx * Math.cos(a);
        const yd = K.GRID.rows * K.CENTRE_ROW + f.iy + rad * f.sy * Math.sin(a);
        const c = Math.floor(cols / 2 + ud / ASPECT);
        const y = Math.floor(yd);
        if (c < 0 || c >= cols || y < 0 || y >= rows) return null;
        if (!((tb.upRest[c] as number) < (tb.loRest[c] as number))) return null;
        if (yd < (tb.upNow[c] as number) + 5 || yd > (tb.loNow[c] as number) - 5) return null;
        return y * cols + c;
      };
      let inside = 0;
      let dark = 0;
      for (let k = 0; k < 360; k++) {
        const a = (k / 360) * Math.PI * 2;
        const ring = probe(mid, a);
        const inner = probe(mid - 3.2, a);
        const outer = probe(mid + 3.4, a);
        if (ring === null || inner === null || outer === null) continue;
        inside++;
        const lo = Math.min(glyphs[inner] as number, glyphs[outer] as number);
        if ((glyphs[ring] as number) <= lo / 3) dark++; // empty or a third as dense as both sides
      }
      expect(inside, name).toBeGreaterThan(40);
      expect(dark / inside, `${name}: ring darker than both sides`).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('the sclera is well filled on both sides of the iris in the three reference poses', () => {
    for (const name of ['pose-calm', 'pose-up', 'pose-threat'] as const) {
      const r = run(name, 1.5);
      const { glyphs } = drawn(r).surface;
      const tb = r.state.tables as NonNullable<typeof r.state.tables>;
      const f = irisFrameInto({ ix: 0, iy: 0, sx: 1, sy: 1 }, r.state.yaw, r.state.pitch);
      const fill = { left: { inked: 0, all: 0 }, right: { inked: 0, all: 0 } };
      for (let y = 0; y < rows; y++) {
        const yd = y + 0.5;
        for (let x = 0; x < cols; x++) {
          if (!((tb.upRest[x] as number) < (tb.loRest[x] as number))) continue;
          if (yd < (tb.upNow[x] as number) + 3 || yd > (tb.loNow[x] as number) - 3) continue;
          const px = ((x + 0.5 - cols / 2) * ASPECT - f.ix) / f.sx;
          const py = (yd - K.GRID.rows * K.CENTRE_ROW - f.iy) / f.sy;
          const ri = Math.hypot(px, py);
          if (ri < K.IRIS_R + 1 || ri > K.IRIS_R + 14) continue;
          const side = px < 0 ? fill.left : fill.right;
          side.all++;
          if (glyphs[y * cols + x]) side.inked++;
        }
      }
      for (const [side, { inked, all }] of Object.entries(fill)) {
        if (all < 20) continue;
        expect(inked / all, `${name} ${side}`).toBeGreaterThan(0.6);
      }
    }
  });

  it('red spokes: 30 wedges whose share grows with threat and that reach the ring at full threat', () => {
    expect(K.SPOKES).toBeGreaterThanOrEqual(26);
    expect(K.SPOKES).toBeLessThanOrEqual(34);
    const levels = [0, 0.25, 0.5, 0.75, 1].map(annulus);
    for (let i = 1; i < levels.length; i++) {
      expect((levels[i] as { red: number }).red).toBeGreaterThanOrEqual(
        (levels[i - 1] as { red: number }).red,
      );
    }
    const calm = levels[0] as ReturnType<typeof annulus>;
    const full = levels[4] as ReturnType<typeof annulus>;
    expect(full.red).toBeGreaterThan(calm.red * 2.5);
    // The lids hide the top and bottom of the iris: of the sectors that are visible near the ring,
    // most carry red at full threat and few do at rest.
    expect(full.outerRed / full.outer).toBeGreaterThan(0.7);
    expect(calm.outerRed / calm.outer).toBeLessThan(0.3);
    expect(full.red / full.cells).toBeLessThan(0.55); // wedges alternate with a pale lattice
    expect(full.red / full.cells).toBeGreaterThan(0.12);
  });

  it('the lattice between the spokes turns pink as the pointer closes in', () => {
    const pale = annulus(0);
    const near = annulus(1);
    expect(near.pink / near.cells).toBeGreaterThan(pale.pink / pale.cells + 0.15);
  });

  it('the spoke tables are seeded and ragged: reach differs per spoke, tips never fall short', () => {
    const s = run('rest', 0.1).state;
    expect(new Set(Array.from(s.spokeTip)).size).toBeGreaterThan(20);
    expect(new Set(Array.from(s.spokeLength)).size).toBeGreaterThan(20);
    for (let k = 0; k < K.SPOKES; k++) {
      expect(s.spokeTip[k] as number).toBeGreaterThanOrEqual(s.spokeLength[k] as number);
      expect(s.spokeTip[k] as number).toBeLessThanOrEqual(1);
    }
  });

  it('idle blink: seeded every 4-7 s, about 7 frames, lid only, eye area dark, strokes at the bottom', () => {
    const starts: number[] = [];
    let blinkSteps = 0;
    let closedSteps = 0;
    let prev = 'calm';
    let fxClean = true;
    const surface = makeSurface(eyeTheme);
    const fx = makeEffects();
    trace(script('rest'), 13, (r, t) => {
      if (r.state.phase === 'blink' && prev !== 'blink') starts.push(t);
      prev = r.state.phase;
      if (r.state.phase === 'blink') {
        blinkSteps++;
        if (r.state.lidOpen < 0.05) closedSteps++;
        if (blinkSteps % 7 === 0) {
          r.render(surface, fx);
          fxClean &&= fx.tear === 0 && fx.split === 0 && fx.scan === 0;
        }
      }
    });
    expect(starts.length).toBeGreaterThanOrEqual(2);
    expect(starts[0]).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < starts.length; i++) {
      const gap = (starts[i] as number) - (starts[i - 1] as number);
      expect(gap).toBeGreaterThanOrEqual(4);
      expect(gap).toBeLessThanOrEqual(7.3);
    }
    expect(fxClean).toBe(true);
    const frames = (steps: number) => (steps * STEP * 30) / starts.length;
    expect(frames(blinkSteps)).toBeGreaterThan(6.5);
    expect(frames(blinkSteps)).toBeLessThan(7.7);
    expect(frames(closedSteps)).toBeGreaterThan(2.6);
    expect(frames(closedSteps)).toBeLessThan(3.9);
    // While closed: the eye area is dark and the bottom rows carry vertical strokes.
    const r = run('rest', (starts[0] as number) + 0.1);
    expect(r.state.lidOpen).toBe(0);
    const { surface: s } = drawn(r);
    let eye = 0;
    for (let y = 28; y < 40; y++) for (let x = 30; x < 140; x++) if (s.glyphs[y * cols + x]) eye++;
    // Sparse lid skin, not an empty hole and not bright.
    expect(eye / (12 * 110)).toBeLessThan(0.3);
    expect(eye / (12 * 110)).toBeGreaterThan(0.03);
    expect(heldColumns(s)).toBeGreaterThan(40);
  });

  it('the upper lid does most of the travel in a blink', () => {
    const r = run('rest', 6.0);
    expect(r.state.phase).toBe('blink');
    const base = run('rest', 1.0);
    drawn(r);
    drawn(base);
    const tb = (x: typeof r) => x.state.tables as NonNullable<typeof r.state.tables>;
    const up = (tb(r).upNow[84] as number) - (tb(base).upNow[84] as number);
    const lo = (tb(base).loNow[84] as number) - (tb(r).loNow[84] as number);
    expect(up).toBeGreaterThan(lo * 2.5);
  });

  it('hovering on the eye starts nothing: no blink, burst or glitch without a click', () => {
    const phases = new Set<string>();
    const fx = makeEffects();
    const surface = makeSurface(eyeTheme);
    trace(script('poke'), 14, (r) => {
      phases.add(r.state.phase);
      if (Math.round(r.time / STEP) % 97 === 0) {
        r.render(surface, fx);
        expect(fx).toEqual(DEFAULT_EFFECTS);
      }
    });
    expect([...phases]).toEqual(['calm']);
  });

  it('hard click: shut for frames 0-3, reopens at once, 12 frames of effects, tiny pupil that re-dilates linearly', () => {
    const lid: number[] = [];
    const pupil: number[] = [];
    const split: number[] = [];
    const phase: string[] = [];
    for (let f = 0; f < 14; f++) {
      const r = run('click-eye', at(2.0, f));
      lid.push(r.state.lidOpen);
      pupil.push(r.state.pupil);
      split.push(drawn(r).fx.split);
      phase.push(r.state.phase);
    }
    expect(lid.slice(0, 5)).toEqual([K.HARD_FIRST_LID, 0, 0, 0, 1]);
    expect(lid[11]).toBe(1);
    expect(phase.slice(0, 12).every((p) => p === 'overdrive')).toBe(true);
    expect(phase[12]).toBe('calm');
    // The glitch starts and stops within one frame; the split strength rises through it.
    expect(split.slice(0, 12).every((v) => v > 0)).toBe(true);
    expect(split[12]).toBe(0);
    expect(split[13]).toBe(0);
    for (let f = 5; f < 12; f++) {
      expect(split[f] as number).toBeGreaterThanOrEqual(split[f - 1] as number);
    }
    expect((pupil[4] as number) / K.PUPIL_FAR).toBeGreaterThan(0.25);
    expect((pupil[4] as number) / K.PUPIL_FAR).toBeLessThan(0.45);
    const steps = [5, 6, 7, 8].map((f) => (pupil[f] as number) - (pupil[f - 1] as number));
    for (const d of steps) {
      expect(d).toBeGreaterThan(0.04);
      expect(Math.abs(d - (steps[0] as number))).toBeLessThan(0.012);
    }
    expect(pupil[10]).toBeGreaterThan(0.6); // the pointer is still on the eye: it settles at 0.65
  });

  it('hard click: the upper lid sits about 2 rows low after reopening and recovers in 5-8 frames', () => {
    const upper = (f: number) => {
      const r = run('click-eye', at(2.0, f));
      drawn(r);
      return (r.state.tables as NonNullable<typeof r.state.tables>).upNow[84] as number;
    };
    const before = upper(-3);
    expect(upper(4) - before).toBeGreaterThan(1.8);
    expect(upper(4) - before).toBeLessThan(3);
    expect(upper(11) - before).toBeLessThan(0.3);
    expect(upper(8)).toBeLessThan(upper(5));
  });

  it('hard click: the WHOLE frame is scrambled while shut, with red lines and stroke noise', () => {
    for (let f = 0; f < 4; f++) {
      const changed = glitchRows(run('click-eye', at(2.0, f)));
      for (const n of thirds(changed)) expect(n, `frame ${f}`).toBeGreaterThanOrEqual(5);
      expect(changed.size).toBeGreaterThan(rows * 0.3);
    }
    // 3-5 full-width red one-row lines, on the same rows for the first three frames.
    const lineRows = (f: number) => {
      const { surface } = drawn(run('click-eye', at(2.0, f)));
      const out: number[] = [];
      for (let y = 0; y < rows - 12; y++) {
        let red = 0;
        for (let x = 0; x < cols; x++) {
          if (crimson(surface.colors, y * cols + x) && surface.glyphs[y * cols + x]) red++;
        }
        if (red > cols * 0.8) out.push(y);
      }
      return out;
    };
    const l0 = lineRows(0);
    expect(l0.length).toBeGreaterThanOrEqual(3);
    expect(l0.length).toBeLessThanOrEqual(5);
    expect(lineRows(1)).toEqual(l0);
    expect(lineRows(2)).toEqual(l0);
    const { surface } = drawn(run('click-eye', at(2.0, 2)));
    // The bottom band is a dense smear of bars (displaced by the scramble).
    let bottom = 0;
    for (let y = rows - 12; y < rows; y++)
      for (let x = 0; x < cols; x++) if (surface.glyphs[y * cols + x]) bottom++;
    expect(bottom / (12 * cols)).toBeGreaterThan(0.3);
  });

  it('hard click: after reopening the iris is pink and thin tears cover the full height', () => {
    const r = run('click-eye', at(2.0, 5));
    const { surface } = drawn(r);
    const cells = irisCells(r).filter((c) => surface.glyphs[c.i]);
    const pink = cells.filter((c) => pinkish(surface.colors, c.i)).length;
    expect(pink / cells.length).toBeGreaterThan(0.8);
    const union = new Set<number>();
    for (let f = 4; f < 12; f++) {
      const changed = glitchRows(run('click-eye', at(2.0, f)));
      expect(changed.size, `frame ${f}`).toBeGreaterThanOrEqual(3);
      expect(changed.size, `frame ${f}`).toBeLessThanOrEqual(25);
      changed.forEach((y) => union.add(y));
    }
    for (const n of thirds(union)) expect(n).toBeGreaterThanOrEqual(8);
  });

  it('hard click: the gaze keeps following the pointer through the event', () => {
    const input = (t: number) => ({
      ...NEUTRAL_INPUT,
      pointerX: t < 2.0 ? 0.04 : 0.04 + (t - 2.0) * 1.5,
      pointerY: 0.02,
      clicks: t >= 2.0 ? 1 : 0,
    });
    const yaws: number[] = [];
    trace(input, 2.5, (r, t) => {
      if (t > 2.0 && Math.round(t / STEP) % 4 === 0) yaws.push(r.state.yaw);
    });
    for (let i = 1; i < yaws.length; i++) {
      expect(yaws[i] as number).toBeGreaterThanOrEqual((yaws[i - 1] as number) - 1e-9);
    }
    expect((yaws[yaws.length - 1] as number) - (yaws[0] as number)).toBeGreaterThan(0.05);
  });

  it('click far from the eye: a 7-frame burst, no blink, split plus one-row tears over the whole frame', () => {
    const splits: number[] = [];
    for (let f = 0; f < 9; f++) {
      const r = run('click-far', at(1.0, f));
      const { fx } = drawn(r);
      splits.push(fx.split);
      if (f < 7) {
        expect(r.state.phase).toBe('burst');
        expect(r.state.lidOpen).toBe(1);
        const changed = glitchRows(r);
        expect(changed.size, `frame ${f}`).toBeGreaterThanOrEqual(6);
        for (const n of thirds(changed)) expect(n, `frame ${f}`).toBeGreaterThanOrEqual(2);
      } else {
        expect(r.state.phase).toBe('calm');
        expect(fx).toEqual(DEFAULT_EFFECTS);
      }
    }
    for (let f = 1; f < 7; f++) {
      expect(splits[f] as number).toBeGreaterThanOrEqual(splits[f - 1] as number);
    }
    expect(splits[0]).toBeGreaterThan(0);
    expect([...glitchRows(run('click-far', at(1.0, 2)))].join()).not.toBe(
      [...glitchRows(run('click-far', at(1.0, 3)))].join(),
    ); // new rows every frame
    // The pupil dips a little at the peak of the burst.
    const dip = run('click-far', at(1.0, 0)).state.pupil - run('click-far', at(1.0, 3)).state.pupil;
    expect(dip).toBeGreaterThan(0.02);
  });

  it('serves a click that arrives during a hard event once it is over', () => {
    const input = (t: number) => ({
      ...NEUTRAL_INPUT,
      pointerX: 0.04,
      pointerY: 0.02,
      clicks: (t >= 2.0 ? 1 : 0) + (t >= 2.1 ? 1 : 0),
    });
    const r = trace(input, 3.2, () => undefined);
    expect(r.state.burstCount).toBe(2); // the second click started a second event, after the first
    expect(run('click-eye', 2.0 + 0.45).state.burstCount).toBe(1);
  });

  it('after a burst or a hard event the calm picture comes back exactly', () => {
    for (const [name, t] of [
      ['click-far', 2.2],
      ['click-eye', 3.2],
    ] as const) {
      const r = run(name, t);
      const base = run(name === 'click-far' ? 'rest' : 'poke', t);
      for (const key of ['yaw', 'pitch', 'pupil', 'lidOpen', 'threat'] as const) {
        r.state[key] = base.state[key];
      }
      expect(r.state.phase).toBe('calm');
      const a = drawn(r);
      const b = drawn(base);
      expect(a.surface.glyphs, name).toEqual(b.surface.glyphs);
      expect(a.surface.colors, name).toEqual(b.surface.colors);
      expect(a.fx).toEqual(DEFAULT_EFFECTS);
    }
  });

  it('idle micro-saccades: seeded and within one cell', () => {
    const offsets = new Set<number>();
    trace(script('rest'), 6, (r) => {
      offsets.add(r.state.sacYaw);
      expect(Math.abs(r.state.sacYaw)).toBeLessThanOrEqual(K.SACCADE_YAW);
      expect(Math.abs(r.state.sacPitch)).toBeLessThanOrEqual(K.SACCADE_PITCH);
    });
    expect(offsets.size).toBeGreaterThan(3);
  });

  it('keeps its tables and scratch arrays across frames and leaves the state untouched', () => {
    const r = run('approach', 2.2);
    const surface = makeSurface(eyeTheme);
    const fx = makeEffects();
    r.render(surface, fx);
    const tables = r.state.tables as NonNullable<typeof r.state.tables>;
    const scratch = () => [tables.upNow, tables.loNow, tables.colS, tables.rowGlyphs, tables.lut];
    const kept = scratch();
    const before = JSON.stringify({ ...r.state, tables: null });
    const first = surface.glyphs.slice();
    for (let i = 0; i < 20; i++) r.render(surface, fx);
    expect(r.state.tables).toBe(tables);
    scratch().forEach((arr, n) => expect(arr).toBe(kept[n]));
    expect(JSON.stringify({ ...r.state, tables: null })).toBe(before);
    expect(surface.glyphs).toEqual(first);
  });

  it('a host that hands over fresh chars and coverage arrays every frame does not rebuild the tables', () => {
    const r = run('approach', 2.2);
    const a = makeSurface(eyeTheme);
    r.render(a, makeEffects());
    const tables = r.state.tables;
    const b = makeSurface(eyeTheme);
    b.chars = Object.freeze([...b.chars]);
    b.coverage = Object.freeze([...b.coverage]);
    r.render(b, makeEffects());
    expect(r.state.tables).toBe(tables);
    expect(b.glyphs).toEqual(a.glyphs);
  });

  it('maps brightness linearly in coverage: scaling every coverage leaves the picture unchanged', () => {
    const r = run('approach', 2.2);
    const a = makeSurface(eyeTheme);
    r.render(a, makeEffects());
    const b = makeSurface(eyeTheme);
    b.coverage = Object.freeze(b.coverage.map((v) => v * 2));
    r.render(b, makeEffects());
    expect(b.glyphs).toEqual(a.glyphs);
    const c = makeSurface({ ...eyeTheme, charset: ' .:-=+*#%@|' }); // a shorter ramp rebuilds
    r.render(c, makeEffects());
    expect(c.chars.length).toBe(11);
    for (const g of c.glyphs) expect(g).toBeLessThan(c.chars.length);
  });

  it('draws valid glyph indices on any surface size, from smaller to larger than the theme grid', () => {
    const r = run('approach', 2.2);
    for (const grid of [
      { cols: 84, rows: 37 },
      { cols: 168, rows: 74 },
      { cols: 100, rows: 74 },
      { cols: 210, rows: 93 },
      { cols: 12, rows: 6 },
    ]) {
      const { surface } = drawn(r, grid);
      let inked = 0;
      for (const g of surface.glyphs) {
        expect(g).toBeLessThan(surface.chars.length);
        if (g) inked++;
      }
      expect(inked).toBeGreaterThan(0);
    }
    expect(drawn(r, { cols: 84, rows: 37 }).surface.glyphs[18 * 84 + 42]).toBe(0);
  });

  it('every glyph index is valid in bursts, blinks and hard events too', () => {
    for (const [name, t] of [
      ['click-eye', at(2.0, 0)],
      ['click-eye', at(2.0, 2)],
      ['click-eye', at(2.0, 6)],
      ['click-far', at(1.0, 3)],
      ['rest', 6.1],
    ] as const) {
      const { surface } = drawn(run(name, t));
      for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
    }
  });

  it('fails loudly when the surface lacks a glyph the glitch needs', () => {
    const surface = makeSurface(eyeTheme);
    const i = surface.chars.indexOf('-');
    surface.chars = Object.freeze(surface.chars.map((ch, k) => (k === i ? '¤' : ch)));
    const r = createThemeRunner(eyeTheme, 1);
    expect(() => r.render(surface, makeEffects())).toThrow(/no "-" glyph/);
  });

  it('rejects a ramp that does not match the characters or holds a non-finite coverage, and recovers', () => {
    const r = createThemeRunner(eyeTheme, 1);
    const good = makeSurface(eyeTheme);
    r.render(good, makeEffects());
    const shortRamp = makeSurface(eyeTheme);
    shortRamp.coverage = Object.freeze(shortRamp.coverage.slice(0, -1));
    expect(() => r.render(shortRamp, makeEffects())).toThrow(/characters but/);
    const nan = makeSurface(eyeTheme);
    nan.coverage = Object.freeze(nan.coverage.map((v, k) => (k === 7 ? Number.NaN : v)));
    for (let k = 0; k < 3; k++) {
      expect(() => r.render(nan, makeEffects())).toThrow(/not a finite number/);
    }
    // Nothing broken was stored: the same state draws the good ramp again.
    const again = makeSurface(eyeTheme);
    r.render(again, makeEffects());
    expect(again.glyphs).toEqual(good.glyphs);
  });

  it('builds the brightness lookup once: equal coverage values in fresh arrays change nothing', () => {
    const surface = makeSurface(eyeTheme);
    const t = buildTables(1, 12, 6, surface.coverage.length);
    expect(t.lutBuilt).toBe(false);
    ensureLut(t, surface.coverage, surface.chars);
    expect(t.lutBuilt).toBe(true);
    t.lut[10] = 4242;
    ensureLut(t, [...surface.coverage], [...surface.chars]);
    expect(t.lut[10]).toBe(4242); // not rebuilt
    ensureLut(
      t,
      surface.coverage.map((v, k) => (k === 3 ? v + 0.01 : v)),
      surface.chars,
    );
    expect(t.lut[10]).not.toBe(4242); // a changed value rebuilds it
  });

  it('only uses colours of the crimson palette, scaled to near full brightness', () => {
    const { surface } = drawn(run('click-eye', at(2.0, 5)));
    const { glyphs, colors } = surface;
    const seen = new Set<number>();
    for (let i = 0; i < glyphs.length; i++) {
      if (glyphs[i]) {
        seen.add(
          ((colors[i * 3] as number) << 16) |
            ((colors[i * 3 + 1] as number) << 8) |
            (colors[i * 3 + 2] as number),
        );
      }
    }
    expect(seen.size).toBeGreaterThan(10);
    const P = K.PALETTE;
    const palette = (q: number, ch: number) => {
      const x = q * (P.length - 1);
      const i = Math.min(P.length - 2, Math.floor(x));
      const a = (P[i] as readonly number[])[ch] as number;
      const b = (P[i + 1] as readonly number[])[ch] as number;
      return a + (b - a) * (x - i);
    };
    for (const rgb of seen) {
      const [r, g, b] = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
      let ok = false;
      // Palette tone times a brightness: near full for shaded cells, dimmer for tear streaks.
      for (let qi = 0; qi <= 100 && !ok; qi++) {
        for (let k = 0.5; k <= 1.0 && !ok; k += 0.01) {
          ok =
            Math.abs(r - palette(qi / 100, 0) * k) < 3 &&
            Math.abs(g - palette(qi / 100, 1) * k) < 3 &&
            Math.abs(b - palette(qi / 100, 2) * k) < 3;
        }
      }
      expect(ok, `colour ${r},${g},${b}`).toBe(true);
    }
  });

  it('keeps the engine constants it mirrors in sync, and the full ASCII charset', () => {
    expect(K.DEFAULT_SPLIT_CELLS).toBe(DEFAULT_EFFECTS.splitCells);
    expect(eyeTheme.background).toEqual(K.BACKGROUND_RGB);
    expect([...eyeTheme.charset].filter((ch) => ch !== ' ').length).toBe(94);
    expect(eyeTheme.fontWeight).toBeGreaterThanOrEqual(500);
    expect(eyeTheme.fontWeight).toBeLessThanOrEqual(700);
    for (const v of [
      ...K.BURST_SPLIT_CELLS,
      ...K.HARD_LIGHT_SPLIT_CELLS,
      K.HARD_HEAVY_SPLIT_CELLS,
    ]) {
      expect(Math.abs(v - Math.round(v))).toBeGreaterThan(0.1); // off whole-cell distances
    }
  });

  it('writes every effect level, whatever the host left in the shared object', () => {
    const r = run('rest', 0.6);
    const dirty = { tear: 0.9, split: 0.8, scan: 0.7, seed: 1234, splitCells: 7 };
    r.render(makeSurface(eyeTheme), dirty);
    expect(dirty).toEqual(DEFAULT_EFFECTS);
  });

  it('rendering twice leaves the simulation state untouched, and the readout keeps its style', () => {
    const r = run('click-eye', 2.1);
    const snap = () => JSON.stringify({ ...r.state, tables: null });
    const before = snap();
    drawn(r);
    drawn(r);
    expect(snap()).toBe(before);
    expect(r.describe()).toMatch(
      /^yaw=[+-]\d\.\d\d pitch=[+-]\d\.\d\d \| pupil=\d\.\d\d \| threat=\d\.\d\d \| (calm|blink|burst|overdrive)$/,
    );
    expect(formatEyeReadout(r.state)).toBe(r.describe());
    expect(frameOf(0.1)).toBe(3);
  });

  it('keeps its state finite for non-finite and huge pointer values and clicks', () => {
    const r = createThemeRunner(eyeTheme, 1);
    const bad = [Number.NaN, Infinity, -Infinity, 1e300, -1e300, 12345];
    let t = 0;
    let clicks = 0;
    for (const x of bad) {
      for (const y of bad) {
        clicks += 1;
        r.advance((t += 0.05), { ...NEUTRAL_INPUT, pointerX: x, pointerY: y, clicks });
        r.advance((t += 0.5), { ...NEUTRAL_INPUT, pointerX: y, pointerY: x, clicks: Number.NaN });
        const s = r.state;
        for (const v of [s.yaw, s.pitch, s.threat, s.pupil, s.lidOpen, s.lidDrop, s.flush]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(Math.abs(s.yaw)).toBeLessThan(1);
      }
    }
    const { surface } = drawn(r);
    for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
  });

  it('is pure: a whole click scenario never reads a clock or randomness', () => {
    const boom = () => {
      throw new Error('impure call');
    };
    const spies = [
      vi.spyOn(Math, 'random').mockImplementation(boom),
      vi.spyOn(Date, 'now').mockImplementation(boom),
      vi.spyOn(performance, 'now').mockImplementation(boom),
    ];
    try {
      const r = trace(script('click-eye'), 2.6, (x) => {
        if (Math.round(x.time / STEP) % 9 === 0) drawn(x);
      });
      expect(drawn(r).surface.glyphs.length).toBe(cols * rows);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
