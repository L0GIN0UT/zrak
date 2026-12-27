import { describe, expect, it } from 'vitest';
import newEntryLinks from './new-entry-links.json';
import {
  MAX_LINKS,
  PRESET_IDS,
  SMOOTH_STEPS,
  defaultLinks,
  newLink,
  normalizeLinks,
  presetLinks,
  type ReactionLink,
} from './reactions';
import {
  SWITCH_IDS,
  canSwitchOn,
  readSwitches,
  setSwitch,
  switchCount,
  switchRow,
  type SwitchId,
} from './switches';

const onOf = (links: readonly ReactionLink[]): SwitchId[] => {
  const { on } = readSwitches(links);
  return SWITCH_IDS.filter((id) => on[id]);
};
const pairs = (links: readonly ReactionLink[]): string[] =>
  links.map((l) => `${l.source}>${l.target}`);

describe('reaction switches', () => {
  it('turns each switch on with its ready links and off again', () => {
    const expected: Record<SwitchId, string[]> = {
      cursor: ['pointerX>shiftX', 'pointerY>shiftY'],
      click: ['click>glitch'],
      bass: ['bass>brightness'],
      treble: ['treble>scan'],
      typing: ['typing>tear'],
      night: ['daylight>night'],
    };
    for (const id of SWITCH_IDS) {
      const links = setSwitch([], id, true);
      expect(pairs(links), id).toEqual(expected[id]);
      expect(onOf(links), id).toEqual([id]);
      expect(readSwitches(links).custom).toEqual([]);
      expect(normalizeLinks(links)).toEqual(links);
      expect(setSwitch(links, id, false)).toEqual([]);
      expect(setSwitch(links, id, true)).toEqual(links);
    }
  });

  it('knows the input behind each switch', () => {
    expect(SWITCH_IDS.map(switchRow)).toEqual([
      'cursor',
      'clicks',
      'audio',
      'audio',
      'typing',
      'time',
    ]);
  });

  it('leaves custom links alone, whatever the switches do', () => {
    const mine: ReactionLink = { ...newLink(), source: 'load', target: 'tear', amount: 0.3 };
    let links = setSwitch([mine], 'bass', true);
    expect(readSwitches(links).custom).toEqual([mine]);
    links = setSwitch(links, 'bass', false);
    expect(links).toEqual([mine]);
    expect(setSwitch(links, 'click', false)).toEqual([mine]);
  });

  it('counts a changed, switched off or half link as custom, not as the switch', () => {
    const [bass] = setSwitch([], 'bass', true);
    for (const patch of [{ amount: 0.55 }, { smooth: 2 }, { enabled: false }]) {
      const links = [{ ...(bass as ReactionLink), ...patch }];
      expect(onOf(links)).toEqual([]);
      expect(readSwitches(links).custom).toEqual(links);
      expect(setSwitch(links, 'bass', false)).toEqual(links);
      const added = setSwitch(links, 'bass', true);
      expect(added).toHaveLength(2);
      expect(new Set(added.map((l) => l.id)).size).toBe(2);
    }
    const [x] = setSwitch([], 'cursor', true);
    const half = [x as ReactionLink];
    expect(onOf(half)).toEqual([]);
    expect(readSwitches(half).custom).toEqual(half);
    const whole = setSwitch(half, 'cursor', true);
    expect(pairs(whole)).toEqual(['pointerX>shiftX', 'pointerY>shiftY']);
    expect(whole[0]).toEqual(x);
  });

  it('removes only the link it owns and turns an identical one of the user off', () => {
    const [click] = setSwitch([], 'click', true);
    const twice = [click as ReactionLink, { ...(click as ReactionLink), id: 'copy' }];
    expect(readSwitches(twice).custom.map((l) => l.id)).toEqual(['copy']);
    const off = setSwitch(twice, 'click', false);
    expect(off).toEqual([{ ...(twice[1] as ReactionLink), enabled: false }]);
    expect(onOf(off)).toEqual([]);
  });

  it('adds nothing when the list is full', () => {
    const full = Array.from({ length: MAX_LINKS - 1 }, () => newLink());
    expect(canSwitchOn(full, 'cursor')).toBe(false);
    expect(setSwitch(full, 'cursor', true)).toEqual(full);
    expect(canSwitchOn(full, 'bass')).toBe(true);
  });

  it('shows a file never edited as it behaves: three switches and two links of its own', () => {
    const old = defaultLinks();
    expect(onOf(old)).toEqual(['cursor', 'click', 'night']);
    expect(pairs(readSwitches(old).custom)).toEqual(['sound>brightness', 'typing>scan']);
  });

  it('reads the ready sets of the editor', () => {
    expect(Object.fromEntries(PRESET_IDS.map((p) => [p, onOf(presetLinks(p))]))).toEqual({
      calm: ['cursor', 'night'],
      music: ['bass', 'treble'],
      typing: ['click', 'typing'],
      alive: ['cursor', 'click', 'night'],
    });
    expect(readSwitches(presetLinks('calm')).custom).toEqual([]);
  });

  it('starts a new file with switches only', () => {
    const links = normalizeLinks(newEntryLinks);
    expect(links).toHaveLength(newEntryLinks.length);
    expect(onOf(links ?? [])).toEqual(['cursor', 'click', 'bass', 'night']);
    expect(readSwitches(links ?? []).custom).toEqual([]);
    expect(links?.find((l) => l.source === 'click')?.smooth).toBe(SMOOTH_STEPS.sharp);
  });
});

describe('switchCount', () => {
  it('counts the switches that are on, not the links', () => {
    expect(switchCount([])).toBe(0);
    const two = setSwitch(setSwitch([], 'cursor', true), 'click', true);
    expect(two).toHaveLength(3);
    expect(switchCount(two)).toBe(2);
    const first = two[0];
    if (!first) throw new Error('no link');
    expect(switchCount([{ ...first, id: 'custom', amount: 0.3 }])).toBe(0);
  });
});
