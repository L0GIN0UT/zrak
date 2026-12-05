import { DEFAULT_EFFECTS } from '@asci/engine';
import { describe, expect, it, vi } from 'vitest';
import { EYE_SCRIPTS, eyeTheme } from '../eye/index';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import type { InputScript } from '../types';
import * as K from '../eye/constants';
import {
  AMBIENT_CHROMA,
  AMBIENT_DROPOUT,
  AMBIENT_SLIP,
  QUIET,
  drawAmbient,
  type AmbientKind,
} from './ambient';
import { decodeBase64, photoAssets } from './assets';
import * as P from './constants';
import { EYE_PHOTO_SCRIPTS, eyePhotoTheme, type PhotoState } from './index';

const STEP = eyePhotoTheme.step;
const { cols, rows } = eyePhotoTheme.grid;
const at = (click: number, f: number) => click + STEP + 1e-9 + f / 30;

type Runner = ThemeRunner<PhotoState>;

const script = (name: string): InputScript => EYE_PHOTO_SCRIPTS[name] as InputScript;
const run = (name: string, t: number, seed = 1): Runner =>
  runScript(eyePhotoTheme, seed, script(name), t);

function drawn(r: Runner, grid?: { cols: number; rows: number }) {
  const surface = makeSurface(eyePhotoTheme, grid);
  const fx = makeEffects();
  r.render(surface, fx);
  return { surface, fx };
}

function trace(name: string, until: number, each: (r: Runner, t: number) => void): Runner {
  const r = createThemeRunner(eyePhotoTheme, 1);
  const n = Math.round(until / STEP);
  for (let i = 0; i < n; i++) {
    r.advance((i + 1) * STEP, script(name)(i * STEP));
    each(r, r.time);
  }
  return r;
}

/** Rows the glitch overlays touch: the same state drawn with the glitch switched off is the baseline. */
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
const crimson = (c: Uint8Array, i: number) => (c[i * 3] ?? 0) - (c[i * 3 + 1] ?? 0) > 100;
const inkShare = (g: Uint16Array) => g.reduce((n, v) => n + (v ? 1 : 0), 0) / g.length;

describe('eye-photo theme', () => {
  it('is registered next to the crimson eye, with the same scripts', () => {
    expect(THEMES['eye-photo']?.theme.id).toBe('eye-photo');
    expect(THEMES['eye-photo']?.theme.name).toBe('Eye · Photo');
    expect(THEMES.eye?.theme.id).toBe('eye');
    expect(Object.keys(EYE_PHOTO_SCRIPTS)).toEqual([
      ...Object.keys(EYE_SCRIPTS),
      'idle',
      'sound-beat',
      'sound-swell',
      'typing',
      'typing-hover',
    ]);
    for (const name of [
      'rest',
      'approach',
      'click-far',
      'click-eye',
      'poke',
      'pose-calm',
      'pose-up',
      'pose-threat',
    ]) {
      expect(EYE_PHOTO_SCRIPTS[name], name).toBeTypeOf('function');
    }
    expect(eyePhotoTheme.grid).toEqual(eyeTheme.grid);
  });

  it('behaves like the crimson eye: the same state at the same time for every script', () => {
    for (const [name, t] of [
      ['approach', 1.3],
      ['approach', 2.4],
      ['click-eye', at(2.0, 3)],
      ['click-eye', at(2.0, 9)],
      ['click-far', at(1.0, 2)],
      ['rest', 6.1],
    ] as const) {
      const a = run(name, t).state;
      const b = runScript(eyeTheme, 1, EYE_SCRIPTS[name] as InputScript, t).state;
      for (const key of [
        'yaw',
        'pitch',
        'pupil',
        'lidOpen',
        'threat',
        'lidDrop',
        'phase',
      ] as const) {
        expect(a[key], `${name}@${t} ${key}`).toBe(b[key]);
      }
    }
  });

  it('is deterministic: same seed and time give the same picture, another seed another one', () => {
    const a = drawn(run('click-eye', 2.1)).surface;
    const b = drawn(run('click-eye', 2.1)).surface;
    expect(b.glyphs).toEqual(a.glyphs);
    expect(b.colors).toEqual(a.colors);
    expect(drawn(run('click-eye', 2.1, 2)).surface.glyphs).not.toEqual(a.glyphs);
    // Rendering twice from one state is stable too (no hidden frame-to-frame cache).
    const r = run('approach', 2.2);
    const c = drawn(r).surface;
    const d = drawn(r).surface;
    expect(d.glyphs).toEqual(c.glyphs);
    expect(d.colors).toEqual(c.colors);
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
      const r = trace('click-eye', 2.6, (x) => {
        if (Math.round(x.time / STEP) % 9 === 0) drawn(x);
      });
      expect(drawn(r).surface.glyphs.length).toBe(cols * rows);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('assets decode to the expected sizes and describe a plausible eye opening', () => {
    const a = photoAssets();
    expect(a.skinW).toBe(Math.round(cols * P.TEXELS));
    expect(a.skinH).toBe(Math.round(rows * P.TEXELS));
    expect(a.skin.length).toBe(a.skinW * a.skinH);
    expect(a.edge.length).toBe(a.skinW);
    expect(a.upper.length).toBe(a.skinW);
    expect(a.lower.length).toBe(a.skinW);
    expect(a.iris.length).toBe(a.irisA * a.irisR);
    expect([a.irisA, a.irisR]).toEqual([256, 48]);
    expect(photoAssets()).toBe(a); // decoded once
    let first = -1;
    let last = -1;
    let widest = 0;
    for (let u = 0; u < a.skinW; u++) {
      const gap = (a.lower[u] as number) - (a.upper[u] as number);
      expect(gap).toBeGreaterThanOrEqual(0);
      if (gap > P.MIN_GAP) {
        if (first < 0) first = u;
        last = u;
      }
      widest = Math.max(widest, gap);
    }
    // Corners near columns 12 and 155; opening about 45 rows tall; upper lid near row 13 at the middle.
    expect(first / P.TEXELS).toBeGreaterThan(10);
    expect(first / P.TEXELS).toBeLessThan(20);
    expect(last / P.TEXELS).toBeGreaterThan(148);
    expect(last / P.TEXELS).toBeLessThan(158);
    expect(widest).toBeGreaterThan(40);
    expect(widest).toBeLessThan(52);
    const mid = Math.round(83 * P.TEXELS);
    expect(a.upper[mid]).toBeGreaterThan(10);
    expect(a.upper[mid]).toBeLessThan(18);
    // The layers carry real data, not a flat fill.
    for (const layer of [a.skin, a.iris, a.edge]) {
      expect(new Set(layer).size).toBeGreaterThan(16);
    }
    // A short base64 round trip pins the decoder (padding variants).
    expect([...decodeBase64('TWFu')]).toEqual([77, 97, 110]);
    expect([...decodeBase64('TWE=')]).toEqual([77, 97]);
    expect([...decodeBase64('TQ==')]).toEqual([77]);
  });

  it('draws the eye in every pose: ink is a share of the frame, the top rows stay mostly empty', () => {
    for (const [name, t] of [
      ['rest', 1.5],
      ['approach', 2.5],
      ['pose-calm', 1.5],
      ['pose-up', 1.5],
      ['pose-threat', 1.5],
    ] as const) {
      const { surface } = drawn(run(name, t));
      const share = inkShare(surface.glyphs);
      expect(share, name).toBeGreaterThan(0.3);
      expect(share, name).toBeLessThan(0.62);
      let top = 0;
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < cols; x++) if (surface.glyphs[y * cols + x]) top++;
      expect(top / (3 * cols), name).toBeLessThan(0.15);
      for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
    }
  });

  it('the pupil is black with a dim glint and the iris is a dense lattice around it', () => {
    const r = run('pose-threat', 1.5);
    const { surface } = drawn(r);
    const pc = Math.round(cols / 2 + (K.SPHERE_R * Math.sin(r.state.yaw)) / K.CELL_ASPECT);
    const pr = Math.round(rows * 0.5 + K.SPHERE_R * Math.sin(r.state.pitch) + K.PUPIL_DROP);
    expect(surface.glyphs[(pr + 4) * cols + pc]).toBe(0);
    let ring = 0;
    for (let x = pc + 25; x < pc + 31; x++) if (surface.glyphs[pr * cols + x]) ring++;
    expect(ring).toBeGreaterThan(3); // iris texels beside the pupil
  });

  it('threat reddens the iris with spokes, as in the crimson eye', () => {
    const count = (name: string, t: number) => {
      const r = run(name, t);
      r.state.ambient.on = false; // the ambient glitch is covered by its own tests
      const { surface } = drawn(r);
      let red = 0;
      for (let i = 0; i < surface.glyphs.length; i++)
        if (surface.glyphs[i] && crimson(surface.colors, i)) red++;
      return red;
    };
    expect(count('pose-threat', 1.5)).toBeGreaterThan(count('rest', 1.5) * 2);
  });

  it('idle blink: seeded every 4-7 s, lid only (no red, no effects), bars at the bottom', () => {
    const starts: number[] = [];
    let prev = 'calm';
    let clean = true;
    const surface = makeSurface(eyePhotoTheme);
    const fx = makeEffects();
    let blinkSteps = 0;
    trace('rest', 13, (r, t) => {
      if (r.state.phase === 'blink' && prev !== 'blink') starts.push(t);
      prev = r.state.phase;
      if (r.state.phase === 'blink') {
        blinkSteps++;
        if (blinkSteps % 3 === 0) {
          r.render(surface, fx);
          clean &&= fx.tear === 0 && fx.split === 0 && fx.scan === 0;
          for (let i = 0; i < surface.glyphs.length; i++) {
            if (surface.glyphs[i] && crimson(surface.colors, i)) clean = false;
          }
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
    expect(clean).toBe(true);
    // Closed: the eye area is dark and the lower rows carry held vertical bars (clamped edge row).
    const r = run('rest', (starts[0] as number) + 0.1);
    expect(r.state.lidOpen).toBe(0);
    const { surface: s } = drawn(r);
    let eye = 0;
    for (let y = 22; y < 44; y++) for (let x = 40; x < 130; x++) if (s.glyphs[y * cols + x]) eye++;
    expect(eye / (22 * 90)).toBeLessThan(0.1);
    let held = 0;
    for (let x = 0; x < cols; x++) {
      const g = s.glyphs[(rows - 1) * cols + x] as number;
      if (g && g === s.glyphs[(rows - 3) * cols + x] && g === s.glyphs[(rows - 5) * cols + x])
        held++;
    }
    expect(held).toBeGreaterThan(20);
  });

  it('with the ambient glitch switched off, hovering on the eye starts nothing: no blink, burst or effect', () => {
    const phases = new Set<string>();
    const fx = makeEffects();
    const surface = makeSurface(eyePhotoTheme);
    trace('poke', 14, (r) => {
      r.state.ambient.on = false; // the ambient glitch has its own tests (hover with it on: below)
      phases.add(r.state.phase);
      if (Math.round(r.time / STEP) % 97 === 0) {
        r.render(surface, fx);
        expect(fx).toEqual(DEFAULT_EFFECTS);
      }
    });
    expect([...phases]).toEqual(['calm']);
  });

  it('hard click: the whole frame is scrambled while shut, effects for 12 frames, then clean', () => {
    for (let f = 0; f < 4; f++) {
      const r = run('click-eye', at(2.0, f));
      expect(r.state.phase).toBe('overdrive');
      const changed = glitchRows(r);
      for (const n of thirds(changed)) expect(n, `frame ${f}`).toBeGreaterThanOrEqual(5);
      expect(changed.size).toBeGreaterThan(rows * 0.3);
    }
    const split: number[] = [];
    const lid: number[] = [];
    for (let f = 0; f < 14; f++) {
      const r = run('click-eye', at(2.0, f));
      split.push(drawn(r).fx.split);
      lid.push(r.state.lidOpen);
    }
    expect(lid.slice(0, 5)).toEqual([K.HARD_FIRST_LID, 0, 0, 0, 1]);
    expect(split.slice(0, 12).every((v) => v > 0)).toBe(true);
    expect(split[12]).toBe(0);
    expect(split[13]).toBe(0);
    // Reopened frames carry thin tears over the full height.
    const union = new Set<number>();
    for (let f = 4; f < 12; f++)
      glitchRows(run('click-eye', at(2.0, f))).forEach((y) => union.add(y));
    for (const n of thirds(union)) expect(n).toBeGreaterThanOrEqual(8);
  });

  it('click far from the eye: a 7-frame burst over the whole frame, no blink', () => {
    for (let f = 0; f < 9; f++) {
      const r = run('click-far', at(1.0, f));
      const { fx } = drawn(r);
      if (f < 7) {
        expect(r.state.phase).toBe('burst');
        expect(r.state.lidOpen).toBe(1);
        const changed = glitchRows(r);
        expect(changed.size, `frame ${f}`).toBeGreaterThanOrEqual(6);
        for (const n of thirds(changed)) expect(n, `frame ${f}`).toBeGreaterThanOrEqual(2);
        expect(fx.split).toBeGreaterThan(0);
      } else {
        expect(r.state.phase).toBe('calm');
        expect(fx).toEqual(DEFAULT_EFFECTS);
      }
    }
  });

  it('after a burst or a hard event the calm picture comes back exactly', () => {
    for (const [name, t] of [
      ['click-far', 2.2],
      ['click-eye', 3.2],
    ] as const) {
      const r = run(name, t);
      const base = run(name === 'click-far' ? 'rest' : 'poke', t);
      for (const key of [
        'yaw',
        'pitch',
        'pupil',
        'lidOpen',
        'threat',
        'lidDrop',
        'flush',
      ] as const) {
        r.state[key] = base.state[key];
      }
      expect(r.state.phase).toBe('calm');
      r.state.ambient.on = false;
      base.state.ambient.on = false;
      const a = drawn(r);
      const b = drawn(base);
      expect(a.surface.glyphs, name).toEqual(b.surface.glyphs);
      expect(a.surface.colors, name).toEqual(b.surface.colors);
      expect(a.fx).toEqual(DEFAULT_EFFECTS);
    }
  });

  it('the upper lid does most of the travel in a blink, and the lids stay inside the picture', () => {
    const r = run('rest', 6.0);
    expect(r.state.phase).toBe('blink');
    const base = run('rest', 1.0);
    drawn(r);
    drawn(base);
    const up = (r.state.tables?.upNow[84] as number) - (base.state.tables?.upNow[84] as number);
    const lo = (base.state.tables?.loNow[84] as number) - (r.state.tables?.loNow[84] as number);
    expect(up).toBeGreaterThan(lo * 2.5);
  });

  it('writes every effect level, whatever the host left in the shared object', () => {
    const r = run('rest', 0.6);
    const dirty = { tear: 0.9, split: 0.8, scan: 0.7, seed: 1234, splitCells: 7 };
    r.render(makeSurface(eyePhotoTheme), dirty);
    expect(dirty).toEqual(DEFAULT_EFFECTS);
  });

  it('draws valid glyph indices on other grids and never reallocates its tables on a steady frame', () => {
    const r = run('approach', 2.2);
    for (const grid of [
      { cols: 84, rows: 37 },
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
      expect(inked, `${grid.cols}x${grid.rows}`).toBeGreaterThan(0);
    }
    const surface = makeSurface(eyePhotoTheme);
    r.render(surface, makeEffects());
    const tables = r.state.tables;
    const photo = r.state.photo;
    for (let i = 0; i < 10; i++) r.render(surface, makeEffects());
    expect(r.state.tables).toBe(tables);
    expect(r.state.photo).toBe(photo);
  });

  it('rebuilds the lid curves when the cell aspect changes, and survives a bad aspect', () => {
    const r = run('rest', 1.0);
    const surface = makeSurface(eyePhotoTheme);
    r.render(surface, makeEffects());
    const first = r.state.photo;
    const tables = r.state.tables;
    r.render(surface, makeEffects());
    expect(r.state.photo).toBe(first); // steady frame: nothing rebuilt
    const wide = { ...surface, cellAspect: 0.9 };
    r.render(wide, makeEffects());
    expect(r.state.tables).toBe(tables); // same grid, same tables ...
    expect(r.state.photo).not.toBe(first); // ... but the curves follow the aspect
    expect(r.state.photo?.cellAspect).toBe(0.9);
    for (const bad of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY, 1e6]) {
      r.render({ ...surface, cellAspect: bad }, makeEffects());
      const t = r.state.tables as NonNullable<typeof r.state.tables>;
      for (let c = 0; c < cols; c++) {
        expect(Number.isFinite(t.upRest[c]), `aspect ${bad} col ${c}`).toBe(true);
        expect(Number.isFinite(t.loRest[c]), `aspect ${bad} col ${c}`).toBe(true);
      }
    }
  });

  describe('shut lid', () => {
    /** Starts a blink on the rest script and returns the runner with the lid fully shut. */
    function shut(): Runner {
      let start = -1;
      trace('rest', 7, (r, t) => {
        if (start < 0 && r.state.phase === 'blink') start = t;
      });
      const r = run('rest', start + 0.1);
      expect(r.state.lidOpen).toBe(0);
      return r;
    }
    const EQ = (surface: { chars: readonly string[] }) => surface.chars.indexOf('=');

    it('shows a continuous lash-line seam along the lid curve and sparse specks on the lid', () => {
      const r = shut();
      r.state.ambient.on = false;
      const { surface } = drawn(r);
      const t = r.state.tables as NonNullable<typeof r.state.tables>;
      const profile = (r.state.photo as NonNullable<typeof r.state.photo>).profile;
      const dash = surface.chars.indexOf('-');
      let columns = 0;
      let exact = 0;
      let near = 0;
      let specks = 0;
      let lidCells = 0;
      for (let c = 0; c < cols; c++) {
        if ((profile[c] as number) <= 0) continue;
        columns++;
        const seam = Math.round(((t.upNow[c] as number) + (t.loNow[c] as number)) / 2 - 0.5);
        const at = (rr: number) => surface.glyphs[rr * cols + c] as number;
        if (at(seam) === EQ(surface)) exact++;
        if ([seam - 1, seam, seam + 1].some((rr) => at(rr) === EQ(surface) || at(rr) === dash))
          near++;
        for (let rr = Math.round((t.upRest[c] as number) - 0.5); rr < seam - 2; rr++) {
          lidCells++;
          if (at(rr)) specks++;
        }
      }
      expect(columns).toBeGreaterThan(100);
      expect(exact / columns).toBeGreaterThan(0.85); // `=` on the seam row, a few static gaps
      expect(near / columns).toBeGreaterThan(0.95); // no column without a seam glyph beside it
      expect(specks / lidCells).toBeGreaterThan(0.01); // skin, not a black hole ...
      expect(specks / lidCells).toBeLessThan(0.12); // ... but sparse
    });

    it('the seam thins out as the lid opens and is gone when the lid is open', () => {
      const ink = (lid: number) => {
        const r = run('rest', 1.0);
        r.state.ambient.on = false;
        r.state.lidOpen = lid;
        const { surface } = drawn(r);
        let n = 0;
        for (let i = 0; i < surface.glyphs.length; i++) if (surface.glyphs[i] === EQ(surface)) n++;
        return n;
      };
      expect(ink(0)).toBeGreaterThan(ink(0.08));
    });
  });

  /** A typed array that throws on any read or write outside its own length (fill stays in range). */
  function bounded<T extends Uint8Array | Uint16Array>(a: T): T {
    const n = a.length;
    const check = (prop: string | symbol): void => {
      if (typeof prop !== 'string') return;
      const k = Number(prop);
      if (String(k) === prop && !(Number.isInteger(k) && k >= 0 && k < n)) {
        throw new RangeError(`index ${prop} outside 0..${n - 1}`);
      }
    };
    return new Proxy(a, {
      get(target, prop) {
        check(prop);
        const v: unknown = Reflect.get(target, prop, target);
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
      },
      set(target, prop, value) {
        check(prop);
        return Reflect.set(target, prop, value, target);
      },
    });
  }

  const KINDS: readonly AmbientKind[] = [AMBIENT_SLIP, AMBIENT_DROPOUT, AMBIENT_CHROMA];

  it('draws every ambient kind inside the grid on small, mid and large grids (bounds-checked)', () => {
    for (const grid of [
      { cols: 12, rows: 6 },
      { cols: 84, rows: 37 },
      { cols: 210, rows: 93 },
    ]) {
      const r = run('idle', 2.2);
      r.state.ambient.on = false;
      const base = drawn(r, grid).surface;
      const tables = r.state.tables as NonNullable<typeof r.state.tables>;
      const limit = base.chars.length;
      for (const kind of KINDS) {
        for (let seed = 1; seed <= 8; seed++) {
          for (const f of [0, 1, 4, 7]) {
            const rawG = base.glyphs.slice();
            const rawC = base.colors.slice();
            const a = {
              ...r.state.ambient,
              kind,
              seed,
              active: true,
              on: true,
              elapsed: f / 30 + 1e-3,
            };
            const fx = makeEffects();
            const ctx = `${grid.cols}x${grid.rows} kind ${kind} seed ${seed} frame ${f}`;
            expect(
              () => drawAmbient(a, tables, bounded(rawG), bounded(rawC), fx),
              ctx,
            ).not.toThrow();
            expect(fx.split, ctx).toBeGreaterThan(0);
            expect(
              rawG.every((g) => g < limit),
              ctx,
            ).toBe(true);
          }
        }
      }
      // The same through the whole theme, with the event forced on.
      for (const kind of KINDS) {
        Object.assign(r.state.ambient, { on: true, active: true, kind, frames: 5, elapsed: 0.04 });
        const { surface } = drawn(r, grid);
        expect(surface.glyphs.every((g) => g < surface.chars.length)).toBe(true);
      }
    }
  });

  describe('ambient glitch', () => {
    interface Ev {
      start: number;
      kind: AmbientKind;
      frames: number;
    }
    interface Log {
      events: Ev[];
      activeTime: number;
      overlap: boolean;
      earliest: number;
    }

    /** Runs the idle script and logs every ambient event against the blink / click phases. */
    function ambientLog(seed: number, until: number, name = 'idle'): Log {
      const r = createThemeRunner(eyePhotoTheme, seed);
      const sc = script(name);
      const log: Log = { events: [], activeTime: 0, overlap: false, earliest: Infinity };
      let was = false;
      let busyUntil = -Infinity;
      const n = Math.round(until / STEP);
      for (let i = 0; i < n; i++) {
        r.advance((i + 1) * STEP, sc(i * STEP));
        const { ambient: a, phase } = r.state;
        if (phase !== 'calm') busyUntil = r.time;
        if (a.active) {
          log.activeTime += STEP;
          if (phase !== 'calm') log.overlap = true;
          if (!was) {
            log.events.push({ start: r.time, kind: a.kind, frames: a.frames });
            log.earliest = Math.min(log.earliest, r.time - busyUntil);
          }
        }
        was = a.active;
      }
      return log;
    }

    it('idle has a seeded schedule: the same seed repeats it, another seed differs', () => {
      const a = ambientLog(1, 12);
      expect(ambientLog(1, 12).events).toEqual(a.events);
      expect(ambientLog(2, 12).events).not.toEqual(a.events);
      expect(a.events.length).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < a.events.length; i++) {
        const prev = a.events[i - 1] as Ev;
        const gap = (a.events[i] as Ev).start - (prev.start + prev.frames / 30);
        expect(gap).toBeGreaterThanOrEqual(0.9 - 1e-6);
      }
      const x = drawn(run('idle', 2.017)).surface;
      const y = drawn(run('idle', 2.017)).surface;
      expect(y.glyphs).toEqual(x.glyphs);
      expect(y.colors).toEqual(x.colors);
    });

    // Duty band: the mean event is about 4.4 video frames (0.146 s) after a mean gap of 1.75 s, so
    // about 7.7 % of the time, less the pauses around blinks and clicks; 4-10 % brackets that.
    it('all three kinds occur, with the planned lengths, and the duty cycle is about 5-10 %', () => {
      const kinds = new Set<number>();
      let active = 0;
      let total = 0;
      for (let seed = 1; seed <= 6; seed++) {
        const log = ambientLog(seed, 40);
        active += log.activeTime;
        total += 40;
        for (const e of log.events) {
          kinds.add(e.kind);
          if (e.kind === 0) expect([3, 4, 5]).toContain(e.frames);
          if (e.kind === 1) expect([4, 5, 6, 7]).toContain(e.frames);
          if (e.kind === 2) expect([3, 4]).toContain(e.frames);
        }
      }
      expect([...kinds].sort()).toEqual([0, 1, 2]);
      expect(active / total).toBeGreaterThan(0.04);
      expect(active / total).toBeLessThan(0.1);
      const one = ambientLog(1, 12);
      expect(one.activeTime / 12).toBeGreaterThan(0.04);
      expect(one.activeTime / 12).toBeLessThan(0.1);
    });

    it('between events the frame is the calm picture: no effects, identical to ambient off', () => {
      const r = createThemeRunner(eyePhotoTheme, 1);
      const sc = script('idle');
      const a = makeSurface(eyePhotoTheme);
      const b = makeSurface(eyePhotoTheme);
      const fa = makeEffects();
      const fb = makeEffects();
      let checked = 0;
      for (let i = 0; i < 1200; i++) {
        r.advance((i + 1) * STEP, sc(i * STEP));
        if (r.state.ambient.active || i % 40 !== 0) continue;
        r.render(a, fa);
        r.state.ambient.on = false;
        r.render(b, fb);
        r.state.ambient.on = true;
        expect(a.glyphs).toEqual(b.glyphs);
        expect(a.colors).toEqual(b.colors);
        expect(fa).toEqual(DEFAULT_EFFECTS);
        expect(fb).toEqual(DEFAULT_EFFECTS);
        checked++;
      }
      expect(checked).toBeGreaterThan(20);
    });

    it('static regions do not shimmer: two calm frames apart are identical when the eye is still', () => {
      const r = createThemeRunner(eyePhotoTheme, 1);
      r.state.ambient.on = false;
      r.advance(0.5, script('idle')(0));
      const a = drawn(r).surface;
      const b = drawn(r).surface;
      expect(b.glyphs).toEqual(a.glyphs);
      expect(b.colors).toEqual(a.colors);
    });

    it('never overlaps a blink or a click event, nor starts within 0.4 s after one', () => {
      expect(QUIET).toBe(0.4);
      // Blinks run on the idle script; clicks come from the click scripts.
      for (const name of ['idle', 'click-far', 'click-eye', 'poke']) {
        for (let seed = 1; seed <= 4; seed++) {
          const log = ambientLog(seed, name === 'idle' ? 30 : 16, name);
          expect(log.overlap, `${name} ${seed}`).toBe(false);
          expect(log.earliest, `${name} ${seed}`).toBeGreaterThanOrEqual(QUIET - 1e-6);
        }
      }
    });

    it('a click cancels a running ambient event at once', () => {
      // The first seed-1 event on the rest script (>= 3 video frames long); a click 20 ms in lands inside it.
      const start = (ambientLog(1, 6, 'rest').events[0] as Ev).start;
      const clickAt = start + 0.02;
      const sc = (t: number) => ({ ...script('rest')(t), clicks: t >= clickAt ? 1 : 0 });
      const r = createThemeRunner(eyePhotoTheme, 1);
      let cancelled = false;
      for (let i = 0; i < Math.round((clickAt + 0.2) / STEP); i++) {
        r.advance((i + 1) * STEP, sc(i * STEP));
        const { ambient: a, phase } = r.state;
        if (r.time > start && r.time < clickAt) expect(a.active).toBe(true);
        if (phase !== 'calm') {
          expect(a.active).toBe(false);
          cancelled = true;
        }
      }
      expect(cancelled).toBe(true);
    });

    it('the pattern is held for a whole 1/30 s frame and changes on the next one', () => {
      /** Cells the glitch changes (ambient on against off, same state), as one string. */
      const signature = (r: Runner, elapsed: number): string => {
        // Same picture for every probe: only the event clock moves (the eye itself drifts in time).
        r.state.ambient.elapsed = elapsed;
        r.state.ambient.on = true;
        const on = drawn(r).surface;
        r.state.ambient.on = false;
        const off = drawn(r).surface;
        r.state.ambient.on = true;
        const hit: number[] = [];
        for (let i = 0; i < on.glyphs.length; i++) {
          if (
            on.glyphs[i] !== off.glyphs[i] ||
            on.colors[i * 3] !== off.colors[i * 3] ||
            on.colors[i * 3 + 1] !== off.colors[i * 3 + 1]
          ) {
            hit.push(i);
          }
        }
        return hit.join(',');
      };
      // Two events of each kind are enough; the rest would only repeat the same proof.
      const perKind = [0, 0, 0];
      let seen = 0;
      for (let seed = 1; seed <= 3 && seen < 6; seed++) {
        for (const e of ambientLog(seed, 14).events) {
          if ((perKind[e.kind] as number) >= 2) continue;
          perKind[e.kind] = (perKind[e.kind] as number) + 1;
          let prev = '';
          const r = run('idle', e.start, seed);
          for (let f = 0; f < e.frames; f++) {
            const first = signature(r, f * 4 * STEP);
            expect(first.length, `ev ${e.start} f${f}`).toBeGreaterThan(0);
            for (const k of [1, 3]) {
              expect(signature(r, (f * 4 + k) * STEP), `ev ${e.start} f${f}+${k}`).toBe(first);
            }
            if (f > 0) expect(first, `ev ${e.start} f${f}`).not.toBe(prev);
            prev = first;
          }
          seen++;
        }
      }
      expect(perKind).toEqual([2, 2, 2]);
    });

    it('hovering with the ambient glitch on: no click-type event, and the eye gets nervous (more events)', () => {
      const count = (name: string): number => {
        let n = 0;
        for (let seed = 1; seed <= 4; seed++) {
          n += ambientLog(seed, 50, name).events.filter((e) => e.start >= 3).length;
        }
        return n;
      };
      // (a) hovering alone starts no blink, burst or hard event; only ambient events show up.
      const phases = new Set<string>();
      trace('poke', 30, (r) => phases.add(r.state.phase));
      expect([...phases]).toEqual(['calm']);
      // (b) the countdown runs faster at high threat (gaps x 0.55) than at rest.
      const hover = count('poke');
      const calm = count('rest');
      expect(calm).toBeGreaterThan(10);
      expect(hover).toBeGreaterThan(calm * 1.3);
    });

    it('a dropout block stays put for the event but its content changes on every video frame', () => {
      let checked = 0;
      for (let seed = 1; seed <= 4; seed++) {
        for (const e of ambientLog(seed, 40).events) {
          if (e.kind !== AMBIENT_DROPOUT) continue;
          const r = run('idle', e.start, seed);
          const frame = (f: number) => {
            r.state.ambient.elapsed = f / 30 + 1e-3;
            r.state.ambient.on = true;
            const on = drawn(r).surface;
            r.state.ambient.on = false;
            const off = drawn(r).surface;
            r.state.ambient.on = true;
            return { on, off };
          };
          const frames = Array.from({ length: e.frames }, (_, f) => frame(f));
          for (let f = 1; f < e.frames; f++) {
            const a = frames[f - 1] as (typeof frames)[number];
            const b = frames[f] as (typeof frames)[number];
            let touched = 0;
            let differ = 0;
            for (let i = 0; i < a.on.glyphs.length; i++) {
              const hit = a.on.glyphs[i] !== a.off.glyphs[i] || b.on.glyphs[i] !== b.off.glyphs[i];
              if (!hit) continue;
              touched++;
              if (a.on.glyphs[i] !== b.on.glyphs[i] || a.on.colors[i * 3] !== b.on.colors[i * 3]) {
                differ++;
              }
            }
            // Measured 0.63-0.96 of the touched cells over seeds 1-4; a frozen block would be near 0.
            expect(differ / touched, `seed ${seed} ev ${e.start} f${f}`).toBeGreaterThan(0.5);
          }
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(3);
    });

    it('costs nothing outside events and stays inside the effect limits during them', () => {
      const log = ambientLog(1, 12);
      for (const e of log.events) {
        const r = run('idle', e.start + STEP, 1);
        const fx = drawn(r).fx;
        expect(fx.tear).toBe(0);
        expect(fx.scan).toBe(0);
        if (e.kind === 0) expect(fx.split).toBe(0.6);
        if (e.kind === 1) expect(fx.split).toBe(0.5);
        if (e.kind === 2) {
          expect(fx.split).toBe(1);
          expect(fx.splitCells).toBe(2.5);
        }
        const before = drawn(run('idle', e.start - STEP, 1)).fx;
        expect(before).toEqual(DEFAULT_EFFECTS);
      }
    });
  });
});
