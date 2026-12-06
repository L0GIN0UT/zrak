/** The theme list: search, filtering, selection moves. Pure. */
import type { ThemeReactionId } from '../copy';
import type { CodeMeta, OwnStyle } from './own';
import type { ReactionLink } from './reactions';

export interface ThemeItem {
  id: string;
  /** The name shown in the UI. */
  name: string;
  reacts: readonly ThemeReactionId[];
  grid: { cols: number; rows: number };
  /** One of the user's own photos or videos (not a registered theme). */
  own?: {
    missing: boolean;
    style: OwnStyle;
    links: ReactionLink[];
    code?: CodeMeta;
    /** The video has an audio track (the sound controls show only then). */
    hasAudio: boolean;
  };
}

/** The order reactions are listed in (the drawer, the strip). */
export const REACTION_ORDER: readonly ThemeReactionId[] = [
  'pointer',
  'click',
  'audio',
  'typing',
  'time',
  'load',
];

/** The reactions a theme declares, in list order: the only drawer groups it gets. */
export function declaredReactions(item: Pick<ThemeItem, 'reacts'> | null): ThemeReactionId[] {
  return item ? REACTION_ORDER.filter((r) => item.reacts.includes(r)) : [];
}

/** The search field is visible at once from this many items on (or after Ctrl F). */
export const SEARCH_FROM = 9;

const norm = (s: string): string => s.toLocaleLowerCase('ru').trim();

/** Items whose name contains the query (case-insensitive, whitespace trimmed). */
export function filterItems(items: readonly ThemeItem[], query: string): ThemeItem[] {
  const q = norm(query);
  if (q === '') return [...items];
  return items.filter((i) => norm(i.name).includes(q) || norm(i.id).includes(q));
}

export function searchVisible(itemCount: number, searchOpen: boolean): boolean {
  return itemCount >= SEARCH_FROM || searchOpen;
}

export type Move = 'up' | 'down' | 'home' | 'end';

/**
 * The id selected after a list key. With nothing (or something hidden) selected, "down" and "home"
 * pick the first visible item and "up" and "end" the last. Stays inside the list (no wrap).
 */
export function moveSelection(
  visible: readonly ThemeItem[],
  selectedId: string | null,
  move: Move,
): string | null {
  if (visible.length === 0) return null;
  const at = visible.findIndex((i) => i.id === selectedId);
  const last = visible.length - 1;
  let next: number;
  switch (move) {
    case 'home':
      next = 0;
      break;
    case 'end':
      next = last;
      break;
    case 'down':
      next = at < 0 ? 0 : Math.min(last, at + 1);
      break;
    case 'up':
      next = at < 0 ? last : Math.max(0, at - 1);
      break;
  }
  return (visible[next] as ThemeItem).id;
}

/**
 * The selection to keep after the visible list changed: the same item if still visible, else the
 * first visible one, else none.
 */
export function reconcileSelection(
  visible: readonly ThemeItem[],
  selectedId: string | null,
): string | null {
  if (selectedId !== null && visible.some((i) => i.id === selectedId)) return selectedId;
  return visible[0]?.id ?? null;
}
