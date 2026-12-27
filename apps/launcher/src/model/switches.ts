/**
 * The six plain reaction switches of an own photo or video, as a view of its links: a switch is on
 * while its links exist with ready parameters. A link no switch owns is a "custom" one and is seen
 * only in the link editor. Pure.
 */
import {
  MAX_LINKS,
  SMOOTH_STEPS,
  SOURCES,
  newLinkId,
  type ReactionLink,
  type SourceId,
  type TargetId,
} from './reactions';
import type { ReactionRow } from './settings-model';

export const SWITCH_IDS = ['cursor', 'click', 'bass', 'treble', 'typing', 'night'] as const;
export type SwitchId = (typeof SWITCH_IDS)[number];

interface Part {
  source: SourceId;
  target: TargetId;
  amount: number;
  /**
   * The smoothness values that count as ready (those the ready sets use); the first is the one the
   * switch adds.
   */
  smooth: readonly [number, ...number[]];
}

const { sharp, soft, slow } = SMOOTH_STEPS;
const part = (
  source: SourceId,
  target: TargetId,
  amount: number,
  ...smooth: [number, ...number[]]
): Part => ({ source, target, amount, smooth });

const PARTS: Readonly<Record<SwitchId, readonly [Part, ...Part[]]>> = {
  cursor: [part('pointerX', 'shiftX', 1, soft, slow), part('pointerY', 'shiftY', 1, soft, slow)],
  click: [part('click', 'glitch', 1, sharp)],
  bass: [part('bass', 'brightness', 0.8, soft)],
  treble: [part('treble', 'scan', 0.6, soft)],
  typing: [part('typing', 'tear', 0.5, soft)],
  night: [part('daylight', 'night', -1, sharp, slow)],
};

/** The global switch that gates the input of a reaction switch. */
export const switchRow = (id: SwitchId): ReactionRow => SOURCES[PARTS[id][0].source].row;

const fits = (link: ReactionLink, p: Part): boolean =>
  link.enabled &&
  link.source === p.source &&
  link.target === p.target &&
  link.amount === p.amount &&
  p.smooth.includes(link.smooth);

/** The links of one switch, one per part (undefined = that part is not there). */
const found = (links: readonly ReactionLink[], id: SwitchId): (ReactionLink | undefined)[] =>
  PARTS[id].map((p) => links.find((l) => fits(l, p)));

export interface SwitchView {
  on: Record<SwitchId, boolean>;
  /** The links no switch owns: changed, partial, doubled or made by hand. */
  custom: ReactionLink[];
}

export function readSwitches(links: readonly ReactionLink[]): SwitchView {
  const owned = new Set<ReactionLink>();
  const on = Object.fromEntries(
    SWITCH_IDS.map((id) => {
      const mine = found(links, id);
      const whole = mine.every((l) => l !== undefined);
      if (whole) for (const l of mine) owned.add(l);
      return [id, whole];
    }),
  ) as Record<SwitchId, boolean>;
  return { on, custom: links.filter((l) => !owned.has(l)) };
}

/** How many of the switches are on. */
export function switchCount(links: readonly ReactionLink[]): number {
  return Object.values(readSwitches(links).on).filter(Boolean).length;
}

/** False when the list has no room for the links the switch would add. */
export function canSwitchOn(links: readonly ReactionLink[], id: SwitchId): boolean {
  const missing = found(links, id).filter((l) => l === undefined).length;
  return links.length + missing <= MAX_LINKS;
}

/**
 * The list with the switch on or off. On adds only the parts that are not there yet; off removes
 * the links the switch owns. An identical link of the user's own stays in the list but is turned
 * off, or it would hold the switch on. Other custom links stay as they are.
 */
export function setSwitch(
  links: readonly ReactionLink[],
  id: SwitchId,
  on: boolean,
): ReactionLink[] {
  if (!on) {
    if (!readSwitches(links).on[id]) return [...links];
    const owned = new Set(found(links, id));
    return links
      .filter((l) => !owned.has(l))
      .map((l) => (PARTS[id].some((p) => fits(l, p)) ? { ...l, enabled: false } : l));
  }
  if (!canSwitchOn(links, id)) return [...links];
  const next = [...links];
  PARTS[id].forEach((p, i) => {
    if (next.some((l) => fits(l, p))) return;
    const stable = `sw-${id}-${i + 1}`;
    next.push({
      id: next.some((l) => l.id === stable) ? newLinkId() : stable,
      source: p.source,
      target: p.target,
      amount: p.amount,
      smooth: p.smooth[0],
      enabled: true,
    });
  });
  return next;
}
