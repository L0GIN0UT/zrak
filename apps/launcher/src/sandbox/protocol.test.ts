import { describe, expect, it } from 'vitest';
import {
  buildSceneInput,
  parseFrame,
  parseFromFrame,
  parseMeta,
  sanitizeMessage,
} from './protocol';

const meta = {
  name: 'x',
  cols: 4,
  rows: 3,
  charset: ' .:#',
  fontWeight: 600,
  step: 1 / 60,
};

describe('what a scene says about itself', () => {
  it('takes a sane description', () => {
    const r = parseMeta(meta);
    expect(r.ok && r.value.cellAspect).toBeCloseTo(2 / 3);
  });
  it('refuses grids that are huge, fractional or not numbers', () => {
    for (const bad of [
      { cols: 321 },
      { rows: 161 },
      { cols: 0 },
      { cols: 4.5 },
      { cols: '4' },
      { cols: 1e9, rows: 1e9 },
      { cols: NaN },
    ]) {
      expect(parseMeta({ ...meta, ...bad }).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(parseMeta({ ...meta, cols: 320, rows: 160 }).ok).toBe(true);
  });
  it('refuses a charset that is long, empty or not plain ASCII', () => {
    for (const charset of ['', 'a', 'x'.repeat(129), ' .\u0000#', ' .é#', 7, null]) {
      expect(parseMeta({ ...meta, charset }).ok, String(charset)).toBe(false);
    }
  });
  it('refuses odd weights, steps, aspects and backgrounds', () => {
    expect(parseMeta({ ...meta, fontWeight: 900 }).ok).toBe(false);
    expect(parseMeta({ ...meta, step: 0 }).ok).toBe(false);
    expect(parseMeta({ ...meta, step: 60 }).ok).toBe(false);
    expect(parseMeta({ ...meta, step: Infinity }).ok).toBe(false);
    expect(parseMeta({ ...meta, cellAspect: 40 }).ok).toBe(false);
    expect(parseMeta({ ...meta, background: [0, 0, 300] }).ok).toBe(false);
    expect(parseMeta({ ...meta, background: [1, 2] }).ok).toBe(false);
    expect(parseMeta({ ...meta, background: [1, 2, 3] }).ok).toBe(true);
    expect(parseMeta(null).ok).toBe(false);
    expect(parseMeta('grid').ok).toBe(false);
  });
});

describe('a frame coming back', () => {
  const want = { seq: 7, cols: 4, rows: 3, glyphCount: 5 };
  const good = () => ({
    t: 'frame',
    seq: 7,
    glyphs: new Uint16Array(12).fill(4).buffer,
    colors: new Uint8Array(36).buffer,
    effects: { tear: 0.5, split: 2, scan: -3, seed: 9.7, splitCells: 99 },
  });

  it('is accepted and its effects are clamped', () => {
    const r = parseFrame(good(), want);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.effects).toEqual({ tear: 0.5, split: 1, scan: 0, seed: 9, splitCells: 8 });
  });
  it('is refused when a buffer has the wrong size or type', () => {
    expect(parseFrame({ ...good(), glyphs: new ArrayBuffer(10_000_000) }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), glyphs: new ArrayBuffer(2) }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), colors: new ArrayBuffer(35) }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), glyphs: new Uint16Array(12) }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), glyphs: [1, 2, 3] }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), colors: 'x' }, want).ok).toBe(false);
  });
  it('is refused when a cell holds a glyph the ramp does not have', () => {
    const g = new Uint16Array(12);
    g[11] = 5;
    expect(parseFrame({ ...good(), glyphs: g.buffer }, want).ok).toBe(false);
    g[11] = 65535;
    expect(parseFrame({ ...good(), glyphs: g.buffer }, want).ok).toBe(false);
    g[11] = 4;
    expect(parseFrame({ ...good(), glyphs: g.buffer }, want).ok).toBe(true);
  });
  it('is refused when it answers another request or has no effects', () => {
    expect(parseFrame({ ...good(), seq: 8 }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), seq: undefined }, want).ok).toBe(false);
    expect(parseFrame({ ...good(), effects: null }, want).ok).toBe(false);
    expect(parseFrame(null, want).ok).toBe(false);
  });
  it('turns non-finite effect levels into zero, never into NaN', () => {
    const r = parseFrame(
      { ...good(), effects: { tear: NaN, split: 'x', scan: Infinity, seed: NaN, splitCells: NaN } },
      want,
    );
    expect(r.ok && r.value.effects).toEqual({
      tear: 0,
      split: 0,
      scan: 0,
      seed: 0,
      splitCells: 0.75,
    });
  });
});

describe('messages from the frame', () => {
  it('knows three kinds and nothing else', () => {
    expect(parseFromFrame({ t: 'ready', meta: {} })?.t).toBe('ready');
    expect(parseFromFrame({ t: 'frame', seq: 1 })?.t).toBe('frame');
    expect(parseFromFrame({ t: 'error', message: 'x' })?.t).toBe('error');
    for (const forged of [{ t: 'start' }, { t: 'eval', code: 'x' }, 'ready', 7, null, []]) {
      expect(parseFromFrame(forged)).toBeNull();
    }
  });
  it('makes error text safe to show', () => {
    expect(sanitizeMessage('a\u0000b\nc\u2028d')).toBe('a b c d');
    expect(sanitizeMessage('x'.repeat(1000)).length).toBe(301);
    expect(sanitizeMessage({})).toBe('the code failed');
    expect(sanitizeMessage('   ')).toBe('the code failed');
  });
});

describe('the input a scene is given', () => {
  const full = {
    pointerX: 0.5,
    pointerY: -9,
    pointerDown: true,
    clicks: 12,
    audioLevel: 0.7,
    audioBands: Array.from({ length: 40 }, () => 2),
    typingRate: 0.4,
    dayPhase: 0.25,
    load: 0.9,
  };
  it('is neutral for everything the manifest did not declare', () => {
    expect(buildSceneInput(full, [])).toEqual({
      pointerX: 0,
      pointerY: 0,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    });
  });
  it('passes the declared inputs, clamped', () => {
    const r = buildSceneInput(full, ['pointer', 'audio', 'time']);
    expect(r.pointerX).toBe(0.5);
    expect(r.pointerY).toBe(-4);
    expect(r.audioLevel).toBe(0.7);
    expect(r.audioBands).toHaveLength(32);
    expect(Array.from(r.audioBands ?? []).every((b) => b === 1)).toBe(true);
    expect(r.dayPhase).toBe(0.25);
    expect(r.typingRate).toBe(0);
    expect(r.load).toBeUndefined();
    expect(r.pointerDown).toBe(false);
  });
  it('never passes NaN on', () => {
    const r = buildSceneInput({ ...full, pointerX: NaN, audioLevel: Infinity }, [
      'pointer',
      'audio',
    ]);
    expect(r.pointerX).toBe(0);
    expect(r.audioLevel).toBe(0);
  });
});
