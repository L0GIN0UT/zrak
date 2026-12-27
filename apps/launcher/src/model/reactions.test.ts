import { describe, expect, it } from 'vitest';
import {
  DENSITY_STEPS,
  GLITCH_REFRACTORY,
  MAX_LINKS,
  PRESET_IDS,
  SMOOTH_STEPS,
  SOURCE_IDS,
  TARGETS,
  TARGET_IDS,
  contribution,
  defaultLinks,
  densityCols,
  densityStep,
  evaluateLinks,
  newEvalState,
  newLink,
  newTargetValues,
  normalizeLink,
  normalizeLinks,
  presetLinks,
  presetOf,
  smoothStepOf,
  type ReactionLink,
  type SourceValues,
} from './reactions';

const quiet = (): SourceValues =>
  Object.fromEntries(SOURCE_IDS.map((s) => [s, 0])) as unknown as SourceValues;
const link = (over: Partial<ReactionLink> = {}): ReactionLink => ({
  id: 'a',
  source: 'sound',
  target: 'brightness',
  amount: 1,
  smooth: 0,
  enabled: true,
  ...over,
});
const run = (links: ReactionLink[], src: Partial<SourceValues>, dt = 1 / 60, frames = 1) => {
  const state = newEvalState();
  const out = newTargetValues();
  const s = { ...quiet(), ...src };
  for (let i = 0; i < frames; i++) evaluateLinks(links, s, dt, state, out);
  return out;
};

describe('link checks', () => {
  it('a link from the shell is checked field by field', () => {
    expect(normalizeLink(link())).toEqual(link());
    expect(normalizeLink({ ...link(), source: 'keys' })).toBeNull();
    expect(normalizeLink({ ...link(), target: 'nope' })).toBeNull();
    expect(normalizeLink({ ...link(), id: 'A b' })).toBeNull();
    expect(normalizeLink({ ...link(), amount: 'x' })).toBeNull();
    expect(normalizeLink({ ...link(), amount: 9, smooth: 99 })).toMatchObject({
      amount: 1,
      smooth: 3,
    });
    expect(normalizeLink(null)).toBeNull();
  });

  it('a list drops bad and repeated entries, caps its length and says "none" for a non-list', () => {
    expect(normalizeLinks(undefined)).toBeNull();
    expect(normalizeLinks(null)).toBeNull();
    expect(
      normalizeLinks([link(), link(), { id: 'b' }, link({ id: 'c' })])?.map((l) => l.id),
    ).toEqual(['a', 'c']);
    const many = Array.from({ length: 40 }, (_, i) => link({ id: `l${i}` }));
    expect(normalizeLinks(many)).toHaveLength(MAX_LINKS);
    expect(normalizeLinks([])).toEqual([]);
  });

  it('a new link is valid', () => {
    const a = newLink();
    const b = newLink();
    expect(a.id).not.toBe(b.id);
    expect(normalizeLink(a)).toEqual(a);
  });

  it('the smoothness steps map to seconds both ways', () => {
    expect(SMOOTH_STEPS.sharp).toBe(0);
    expect(smoothStepOf(0.3)).toBe('soft');
    expect(smoothStepOf(1.2)).toBe('slow');
    expect(smoothStepOf(0.77)).toBeNull();
  });
});

describe('ready sets', () => {
  it('every set is a valid list that survives the shell round trip', () => {
    for (const id of PRESET_IDS) {
      const links = presetLinks(id);
      expect(links.length).toBeGreaterThan(0);
      expect(normalizeLinks(JSON.parse(JSON.stringify(links)))).toEqual(links);
      expect(presetOf(links)).toBe(id);
    }
  });

  it('the sets say what they do', () => {
    const pairs = (id: (typeof PRESET_IDS)[number]): string[] =>
      presetLinks(id).map((l) => `${l.source}>${l.target}`);
    expect(pairs('calm')).toEqual(['pointerX>shiftX', 'pointerY>shiftY', 'daylight>night']);
    expect(pairs('music')).toEqual(['bass>brightness', 'treble>scan', 'sound>glitch']);
    expect(pairs('typing')).toEqual(['typing>tear', 'typing>scan', 'click>glitch']);
  });

  it('the default list of an entry that was never edited is the "Живой" set', () => {
    expect(defaultLinks()).toEqual(presetLinks('alive'));
    expect(presetOf(defaultLinks())).toBe('alive');
    expect(presetOf([])).toBeNull();
    expect(presetOf([link()])).toBeNull();
  });
});

describe('evaluation', () => {
  it('no links give exactly the plain picture', () => {
    const out = run([], { pointerX: 1, sound: 1, click: 1, typing: 1 }, 1 / 60, 30);
    for (const id of TARGET_IDS) expect(out[id]).toBe(0);
    expect(out.trigger).toBe(0);
  });

  it('contributions are summed per target and clamped to its range', () => {
    const two = [link({ id: 'a', source: 'sound' }), link({ id: 'b', source: 'bass' })];
    expect(run(two, { sound: 0.4, bass: 0.3 }).brightness).toBeCloseTo(0.7);
    expect(run(two, { sound: 1, bass: 1 }).brightness).toBe(TARGETS.brightness.max);
    const night = [link({ target: 'night', source: 'sound' })];
    expect(run(night, { sound: 1 }).night).toBe(1);
    expect(
      run([link({ target: 'zoom', amount: -1, source: 'pointerX' })], { pointerX: 1 }).zoom,
    ).toBe(0);
  });

  it('a negative amount inverts the source', () => {
    expect(contribution(link({ amount: -1, source: 'daylight' }), 0)).toBe(1);
    expect(contribution(link({ amount: -1, source: 'daylight' }), 1)).toBe(0);
    expect(contribution(link({ amount: -0.5, source: 'pointerX' }), 0.8)).toBeCloseTo(-0.4);
    expect(contribution(link({ amount: 0.5, source: 'pointerX' }), 0.8)).toBeCloseTo(0.4);
  });

  it('a source that is off, and a switched-off link, do nothing', () => {
    const inverted = link({ amount: -1, source: 'daylight', target: 'night' });
    expect(run([inverted], { daylight: null }).night).toBe(0);
    expect(run([link({ enabled: false })], { sound: 1 }).brightness).toBe(0);
  });

  it('smoothing is critically damped: monotonic, no overshoot, settles exactly', () => {
    const l = [link({ smooth: 0.3 })];
    const state = newEvalState();
    const out = newTargetValues();
    const src = { ...quiet(), sound: 1 };
    let prev = 0;
    let at = -1;
    for (let i = 0; i < 600; i++) {
      evaluateLinks(l, src, 1 / 60, state, out);
      expect(out.brightness).toBeGreaterThanOrEqual(prev);
      expect(out.brightness).toBeLessThanOrEqual(1);
      if (out.brightness === 1 && at < 0) at = i;
      prev = out.brightness;
    }
    expect(prev).toBe(1);
    expect(at).toBeGreaterThan(20); // it eased, it did not snap
    // Back to rest, then a link switched off eases out instead of vanishing.
    evaluateLinks([link({ smooth: 0.3, enabled: false })], src, 1 / 60, state, out);
    expect(out.brightness).toBeGreaterThan(0);
    expect(out.brightness).toBeLessThan(1);
  });

  it('the same inputs give the same output', () => {
    const l = presetLinks('alive');
    const once = (): number[] => {
      const state = newEvalState();
      const out = newTargetValues();
      const res: number[] = [];
      for (let i = 0; i < 90; i++) {
        const s = {
          ...quiet(),
          pointerX: Math.sin(i / 7),
          sound: (i % 17) / 17,
          click: i === 30 ? 1 : 0,
        };
        evaluateLinks(l, s, 1 / 60, state, out);
        res.push(out.shiftX, out.brightness, out.trigger);
      }
      return res;
    };
    expect(once()).toEqual(once());
  });

  it('glitch fires on a jump, not on a steady loud level or a falling impulse', () => {
    const l = [link({ target: 'glitch', source: 'sound' })];
    const state = newEvalState();
    const out = newTargetValues();
    const fired: number[] = [];
    const step = (sound: number): void => {
      evaluateLinks(l, { ...quiet(), sound }, 1 / 60, state, out);
      fired.push(out.trigger);
    };
    for (let i = 0; i < 30; i++) step(0);
    step(1); // a hit
    expect(fired.at(-1)).toBeGreaterThan(0);
    for (let i = 0; i < 120; i++) step(1); // steady loud: nothing more
    expect(fired.slice(31).every((f) => f === 0)).toBe(true);
    for (let i = 0; i < 12; i++) step(1 - i / 12); // falling: nothing
    expect(fired.slice(31).every((f) => f === 0)).toBe(true);
    expect(state.triggers).toBe(1);
    // A second hit after a pause is a second burst, not before the refractory time.
    for (let i = 0; i < 60; i++) step(0);
    step(1);
    expect(state.triggers).toBe(2);
    expect(GLITCH_REFRACTORY).toBeLessThan(0.5);
  });
});

describe('grid density', () => {
  it('steps only after the value is clearly past the boundary', () => {
    expect(densityStep(0, 0.2)).toBe(0);
    expect(densityStep(0, 0.3)).toBe(0); // x = 0.6: past 0.5 but inside the margin
    expect(densityStep(0, 0.4)).toBe(1); // x = 0.8
    expect(densityStep(1, 0.3)).toBe(1); // x = 0.6 back: stays
    expect(densityStep(1, 0.1)).toBe(0);
    expect(densityStep(0, -1)).toBe(-DENSITY_STEPS);
  });

  it('a value hovering at the boundary does not flicker', () => {
    let step = 0;
    let changes = 0;
    for (let i = 0; i < 200; i++) {
      const next = densityStep(step, 0.25 + 0.02 * Math.sin(i)); // x = 0.5 +- 0.04
      if (next !== step) changes++;
      step = next;
    }
    expect(changes).toBe(0);
  });

  it('columns follow the step within the allowed range', () => {
    expect(densityCols(168, 0, 40, 240)).toBe(168);
    expect(densityCols(168, 1, 40, 240)).toBe(210);
    expect(densityCols(168, 2, 40, 240)).toBe(240);
    expect(densityCols(168, -2, 40, 240)).toBe(108);
  });
});

describe('reaction strength', () => {
  const links = [
    link({ id: 'a', source: 'bass', target: 'brightness', amount: 0.8 }),
    link({ id: 'b', source: 'load', target: 'tear', amount: 1 }),
  ];
  const at = (strength?: number) =>
    evaluateLinks(
      links,
      { ...quiet(), bass: 1, load: 0.5 },
      1 / 60,
      newEvalState(),
      newTargetValues(),
      strength,
    );

  it('scales every link and is full when not given', () => {
    expect(at()).toMatchObject({ brightness: 0.8, tear: 0.5 });
    expect(at(1)).toMatchObject({ brightness: 0.8, tear: 0.5 });
    expect(at(0.5)).toMatchObject({ brightness: 0.4, tear: 0.25 });
    expect(at(0)).toMatchObject({ brightness: 0, tear: 0 });
  });

  it('keeps the strength in range', () => {
    expect(at(7).brightness).toBe(0.8);
    expect(at(-1).brightness).toBe(0);
    expect(at(Number.NaN).brightness).toBe(0.8);
  });

  it('weakens the burst of a click instead of losing it', () => {
    const click = [link({ source: 'click', target: 'glitch', amount: 1 })];
    const state = newEvalState();
    const out = newTargetValues();
    evaluateLinks(click, { ...quiet(), click: 0 }, 1 / 60, state, out, 0.2);
    evaluateLinks(click, { ...quiet(), click: 1 }, 1 / 60, state, out, 0.2);
    expect(out.trigger).toBeCloseTo(0.2);
  });
});
