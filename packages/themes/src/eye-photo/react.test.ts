import { describe, expect, it, vi } from 'vitest';
import { createThemeRunner, runScript, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import type { InputScript, ThemeInput } from '../types';
import { AMBIENT_DROPOUT, AMBIENT_SLIP } from './ambient';
import { EYE_PHOTO_SCRIPTS, eyePhotoTheme, type PhotoState } from './index';
import { FLASH_TIME, ONSET_GAP, PUPIL_BREATH, TYPING_PULL, TYPING_SQUINT } from './react';

const STEP = eyePhotoTheme.step;
const { rows } = eyePhotoTheme.grid;
type Runner = ThemeRunner<PhotoState>;
type Fn = (t: number) => ThemeInput;

const script = (name: string): InputScript => EYE_PHOTO_SCRIPTS[name] as InputScript;
const REST = script('rest');
const withInput =
  (patch: Partial<ThemeInput>): Fn =>
  (t) => ({ ...REST(t), ...patch });

/** Steps the theme with the input function sampled at the start of every step; `each` after each. */
function sim(fn: Fn, until: number, seed = 1, each?: (r: Runner, t: number) => void): Runner {
  const r = createThemeRunner(eyePhotoTheme, seed);
  const n = Math.round(until / STEP);
  for (let i = 0; i < n; i++) {
    r.advance((i + 1) * STEP, fn(i * STEP));
    each?.(r, (i + 1) * STEP);
  }
  return r;
}

/** FNV-1a of a rendered frame (glyphs and colours) on the synthetic test ramp. */
function frameHash(r: Runner): number {
  const surface = makeSurface(eyePhotoTheme);
  r.render(surface, makeEffects());
  const mix = (h: number, v: number) => Math.imul(h ^ (v & 0xff), 16777619) >>> 0;
  let h = 2166136261;
  for (const g of surface.glyphs) h = mix(mix(h, g), g >> 8);
  for (const c of surface.colors) h = mix(h, c);
  return h;
}

/** Rising edges of the ambient event flag, as step times. */
function eventStarts(fn: Fn, until: number, seed = 1) {
  const starts: { t: number; kind: number; frames: number }[] = [];
  let was = false;
  sim(fn, until, seed, (r, t) => {
    const a = r.state.ambient;
    if (a.active && !was) starts.push({ t, kind: a.kind, frames: a.frames });
    was = a.active;
  });
  return starts;
}

const beat: Fn = script('sound-beat');

describe('eye-photo reactions', () => {
  it('with no sound and no typing the picture is exactly the unreactive one', () => {
    // Frame hashes taken before the reactions existed (same grid, seed 1, synthetic ramp).
    const golden: readonly [string, number, number][] = [
      ['sweep', 0.9, 567789978],
      ['approach', 2.6, 1731365121],
      ['click-eye', 2.05, 43347505],
      ['idle', 4.1, 1438559393],
    ];
    for (const [name, t, hash] of golden) {
      expect(frameHash(runScript(eyePhotoTheme, 1, script(name), t)), `${name}@${t}`).toBe(hash);
    }
    sim(script('approach'), 3, 1, (r) => {
      const s = r.state;
      expect([s.gazePull, s.pupilGain, s.react.squint, s.react.flash, s.ambient.loud]).toEqual([
        0, 1, 0, 0, 0,
      ]);
      expect(s.ambient.lowerBias).toBe(false);
    });
  });

  it('the pupil grows monotonically with a sustained sound level, by at most about 12 %', () => {
    const pupil = [0, 0.1, 0.3, 0.5, 0.7, 1].map(
      (level) => sim(withInput({ audioLevel: level }), 5).state.pupil,
    );
    for (let i = 1; i < pupil.length - 1; i++) {
      expect(pupil[i], `level index ${i}`).toBeGreaterThan(pupil[i - 1] as number);
    }
    expect(pupil[5] as number).toBeGreaterThanOrEqual(pupil[4] as number);
    const ratio = (pupil[5] as number) / (pupil[0] as number);
    expect(ratio).toBeGreaterThan(1 + PUPIL_BREATH * 0.9);
    expect(ratio).toBeLessThanOrEqual(1 + PUPIL_BREATH + 1e-6);
    // Eased: no step bigger than a hundredth of the pupil from one fixed step to the next.
    let prev = -1;
    sim(script('sound-beat'), 4, 1, (r) => {
      if (prev >= 0) expect(Math.abs(r.state.pupil - prev)).toBeLessThan(0.01);
      prev = r.state.pupil;
    });
  });

  it('an onset starts a short slip at once and never twice within 0.35 s', () => {
    const starts = eventStarts(beat, 10);
    expect(starts.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < starts.length; i++) {
      expect((starts[i] as { t: number }).t - (starts[i - 1] as { t: number }).t).toBeGreaterThan(
        ONSET_GAP - 1e-6,
      );
    }
    // A single ping from silence: the slip is running within two steps of it, 2-3 video frames.
    const ping: Fn = (t) => ({ ...REST(t), audioLevel: t >= 1 && t < 1.08 ? 0.9 : 0 });
    const one = eventStarts(ping, 1.5).filter((e) => e.t > 0.9);
    expect(one).toHaveLength(1);
    expect(one[0]?.t).toBeLessThan(1 + 3 * STEP);
    expect(one[0]?.kind).toBe(AMBIENT_SLIP);
    expect([2, 3]).toContain(one[0]?.frames);
    // Pings 0.2 s apart count as one beat.
    const two: Fn = (t) => ({
      ...REST(t),
      audioLevel: (t >= 1 && t < 1.08) || (t >= 1.2 && t < 1.28) ? 0.9 : 0,
    });
    expect(eventStarts(two, 1.6).filter((e) => e.t > 0.9)).toHaveLength(1);
  });

  it('the spokes flash for a moment after an onset and not on a slow swell', () => {
    let flashes = 0;
    let longest = 0;
    let run = 0;
    sim(beat, 3, 1, (r) => {
      if (r.state.react.flash > 0) {
        run++;
        longest = Math.max(longest, run);
        if (r.state.react.flash === 1) flashes++;
      } else run = 0;
    });
    expect(flashes).toBeGreaterThan(3);
    expect(longest * STEP).toBeLessThanOrEqual(FLASH_TIME + 2 * STEP);
    let flashed = false;
    sim(script('sound-swell'), 8, 1, (r) => {
      if (r.state.react.flash > 0) flashed = true;
    });
    expect(flashed).toBe(false);
  });

  it('beats on top of a loud bed still start accents, and the spokes flash only with a slip', () => {
    const loud: Fn = (t) => ({
      ...REST(t),
      audioLevel: Math.min(1, 0.7 + (t >= 1 && t % 0.5 < 0.08 ? 0.3 : 0)),
    });
    const starts = eventStarts(loud, 12).filter((e) => e.t > 1);
    expect(starts.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < starts.length; i++) {
      expect((starts[i] as { t: number }).t - (starts[i - 1] as { t: number }).t).toBeGreaterThan(
        ONSET_GAP - 1e-6,
      );
    }
    let flashes = 0;
    sim(loud, 12, 1, (r) => {
      if (r.state.react.flash === 1) {
        flashes++;
        expect(r.state.ambient.active).toBe(true);
      }
    });
    expect(flashes).toBeGreaterThanOrEqual(4);
    // A steady 0.7 bed is not a beat: the spokes never flash for it.
    let bedFlash = false;
    sim(withInput({ audioLevel: 0.7 }), 6, 1, (r) => {
      if (r.state.react.flash > 0) bedFlash = true;
    });
    expect(bedFlash).toBe(false);
  });

  it('sustained loud sound shortens the gap between ambient events', () => {
    const count = (level: number) => eventStarts(withInput({ audioLevel: level }), 120).length;
    const quiet = count(0);
    const loud = count(0.9);
    expect(loud).toBeGreaterThan(quiet * 1.3);
  });

  it('typing pulls the gaze down, squints, and lets go after the keys stop', () => {
    const rest = sim(REST, 4).state;
    const typing = sim(withInput({ typingRate: 1 }), 4).state;
    expect(typing.pitch).toBeGreaterThan(rest.pitch + 0.15);
    expect(Math.abs(typing.yaw)).toBeLessThan(Math.abs(rest.yaw) - 0.1);
    expect(typing.react.squint).toBeCloseTo(TYPING_SQUINT, 3);
    expect(typing.gazePull).toBeCloseTo(TYPING_PULL, 3);
    // Eased in about 0.3 s ...
    const half = sim(withInput({ typingRate: 1 }), 0.3).state;
    expect(half.pitch - rest.pitch).toBeGreaterThan(0.03);
    expect(half.pitch).toBeLessThan(typing.pitch);
    // ... and released over about 0.8 s once the typing stops.
    const stop: Fn = (t) => ({ ...REST(t), typingRate: t < 3 ? 1 : 0 });
    const during = sim(stop, 3).state.pitch;
    const after = sim(stop, 4.2).state.pitch;
    expect(after).toBeLessThan(during - 0.1);
    expect(Math.abs(after - rest.pitch)).toBeLessThan(0.05);
    // The saccades come more often.
    expect(sim(withInput({ typingRate: 1 }), 20).state.sacCount).toBeGreaterThan(
      sim(REST, 20).state.sacCount * 1.4,
    );
  });

  it('the upper lid drops by the squint share of the opening and nothing else moves', () => {
    const r = sim(withInput({ typingRate: 1 }), 3.2);
    const mid = Math.floor(eyePhotoTheme.grid.cols / 2);
    const lids = () => {
      r.render(makeSurface(eyePhotoTheme), makeEffects());
      const t = r.state.tables as NonNullable<PhotoState['tables']>;
      return {
        up: t.upNow[mid] as number,
        lo: t.loNow[mid] as number,
        open: (t.loRest[mid] as number) - (t.upRest[mid] as number),
      };
    };
    const squint = r.state.react.squint;
    expect(squint).toBeCloseTo(TYPING_SQUINT, 3);
    const withSquint = lids();
    r.state.react.squint = 0;
    const plain = lids();
    expect(withSquint.up - plain.up).toBeCloseTo(squint * plain.open, 4);
    expect(withSquint.lo).toBe(plain.lo);
  });

  it('the cursor on the pupil beats the typing pull', () => {
    const hover = sim(script('typing-hover'), 3).state;
    const plain = sim(script('approach'), 3).state;
    expect(hover.threat).toBeGreaterThan(0.95);
    expect(hover.gazePull).toBeLessThan(0.01);
    expect(Math.abs(hover.yaw - plain.yaw)).toBeLessThan(0.04);
    expect(Math.abs(hover.pitch - plain.pitch)).toBeLessThan(0.04);
  });

  it('fast typing steers dropouts to the lower skin', () => {
    const lowerShare = (lower: boolean) => {
      let low = 0;
      let n = 0;
      for (let seed = 1; seed <= 24; seed++) {
        const r = sim(REST, 0.3, seed);
        const a = r.state.ambient;
        a.active = true;
        a.kind = AMBIENT_DROPOUT;
        a.seed = seed * 7919;
        a.frames = 6;
        a.elapsed = 1 / 30 + 1e-3;
        a.eventLower = lower;
        const surf = makeSurface(eyePhotoTheme);
        r.render(surf, makeEffects());
        a.on = false;
        const base = makeSurface(eyePhotoTheme);
        r.render(base, makeEffects());
        const ys: number[] = [];
        for (let i = 0; i < surf.glyphs.length; i++) {
          if (surf.glyphs[i] !== base.glyphs[i]) ys.push(Math.floor(i / surf.cols));
        }
        if (ys.length === 0) continue;
        ys.sort((x, y) => x - y);
        n++;
        if ((ys[ys.length >> 1] as number) >= rows * 0.62) low++;
      }
      return low / n;
    };
    expect(lowerShare(true)).toBeGreaterThan(lowerShare(false) + 0.15);
  });

  it('nothing ambient or accented happens during a blink or a click event', () => {
    const clickFar: Fn = (t) => ({ ...beat(t), clicks: t >= 1.02 ? 1 : 0 });
    for (const fn of [beat, clickFar, withInput({ typingRate: 1, audioLevel: 0.9 })]) {
      let sawNonCalm = false;
      sim(fn, 10, 1, (r) => {
        const s = r.state;
        if (s.phase !== 'calm') {
          sawNonCalm = true;
          expect(s.ambient.active).toBe(false);
          expect(s.react.flash).toBe(0);
        }
      });
      expect(sawNonCalm).toBe(true);
    }
  });

  it('a click cancels a running accent in the same step', () => {
    // A ping at 1.0 s starts a slip; the click lands while it runs.
    const fn: Fn = (t) => ({
      ...REST(t),
      audioLevel: t >= 1 && t < 1.08 ? 0.9 : 0,
      clicks: t >= 1.02 ? 1 : 0,
    });
    const r = sim(fn, 1.03);
    expect(r.state.phase).not.toBe('calm');
    expect(r.state.ambient.active).toBe(false);
    expect(r.state.react.flash).toBe(0);
  });

  it('is deterministic for a seed and reads only the two numbers', () => {
    for (const name of ['sound-beat', 'typing', 'typing-hover']) {
      const a = frameHash(runScript(eyePhotoTheme, 3, script(name), 3.7));
      const b = frameHash(runScript(eyePhotoTheme, 3, script(name), 3.7));
      expect(b, name).toBe(a);
    }
    expect(frameHash(runScript(eyePhotoTheme, 4, script('sound-beat'), 3.7))).not.toBe(
      frameHash(runScript(eyePhotoTheme, 3, script('sound-beat'), 3.7)),
    );
    // Garbage input degrades to "nothing": NaN, negative and huge values are tamed.
    const junk = sim(withInput({ audioLevel: Number.NaN, typingRate: -5 }), 2).state;
    expect([junk.pupilGain, junk.gazePull]).toEqual([1, 0]);
    const big = sim(withInput({ audioLevel: 50, typingRate: 50 }), 3).state;
    expect(big.pupilGain).toBeLessThanOrEqual(1 + PUPIL_BREATH + 1e-9);
    expect(big.gazePull).toBeLessThanOrEqual(TYPING_PULL + 1e-9);
  });

  it('never reads a clock or randomness while reacting', () => {
    const boom = () => {
      throw new Error('impure call');
    };
    const spies = [
      vi.spyOn(Math, 'random').mockImplementation(boom),
      vi.spyOn(Date, 'now').mockImplementation(boom),
      vi.spyOn(performance, 'now').mockImplementation(boom),
    ];
    try {
      sim(withInput({ audioLevel: 0.5, typingRate: 0.9 }), 2);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
