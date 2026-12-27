/** The theme grid: filtering, sorting, keyboard movement, name splitting. Pure. */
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

/** The order reactions are listed in (the panel). */
export const REACTION_ORDER: readonly ThemeReactionId[] = [
  'pointer',
  'click',
  'audio',
  'typing',
  'time',
  'load',
];

/** The reactions a theme declares, in list order: the only rows the panel gets for it. */
export function declaredReactions(item: Pick<ThemeItem, 'reacts'> | null): ThemeReactionId[] {
  return item ? REACTION_ORDER.filter((r) => item.reacts.includes(r)) : [];
}

export const FILTERS = ['all', 'builtin', 'own'] as const;
export type LibraryFilter = (typeof FILTERS)[number];

export const SORTS = ['recent', 'name', 'running'] as const;
export type SortKey = (typeof SORTS)[number];

const norm = (s: string): string => s.toLocaleLowerCase('ru').trim();

/** Items of the chosen kind whose name or id contains the query (case-insensitive, trimmed). */
export function filterItems(
  items: readonly ThemeItem[],
  query: string,
  filter: LibraryFilter = 'all',
): ThemeItem[] {
  const q = norm(query);
  return items.filter(
    (i) =>
      (filter === 'all' || (filter === 'own') === (i.own !== undefined)) &&
      (q === '' || norm(i.name).includes(q) || norm(i.id).includes(q)),
  );
}

export function countKinds(items: readonly ThemeItem[]): Record<LibraryFilter, number> {
  const own = items.filter((i) => i.own !== undefined).length;
  return { all: items.length, builtin: items.length - own, own };
}

/**
 * `recent`: the user's own files, the last added first, then the built-in themes in their own
 * order. `running`: what runs now first, the rest as in `recent`.
 */
export function sortItems(
  items: readonly ThemeItem[],
  sort: SortKey,
  running: ReadonlySet<string>,
): ThemeItem[] {
  if (sort === 'name') {
    return [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }
  const recent = [
    ...items.filter((i) => i.own !== undefined).reverse(),
    ...items.filter((i) => i.own === undefined),
  ];
  if (sort === 'recent') return recent;
  return [...recent.filter((i) => running.has(i.id)), ...recent.filter((i) => !running.has(i.id))];
}

export type GridMove = 'left' | 'right' | 'up' | 'down' | 'home' | 'end' | 'page-up' | 'page-down';

/**
 * The index focused after a key in a grid of `count` cards, `columns` wide, `pageRows` rows to a
 * screen. No wrapping; going down onto a shorter last row lands on the last card.
 */
export function gridMove(
  at: number,
  move: GridMove,
  columns: number,
  count: number,
  pageRows: number,
): number {
  if (count <= 0) return -1;
  const last = count - 1;
  const cols = Math.max(1, columns);
  const down = (rows: number): number => {
    let next = at;
    for (let i = 0; i < rows; i++) {
      if (next + cols <= last) next += cols;
      else if (Math.floor(next / cols) < Math.floor(last / cols)) next = last;
    }
    return next;
  };
  const up = (rows: number): number => at - cols * Math.min(rows, Math.floor(at / cols));
  switch (move) {
    case 'left':
      return Math.max(0, at - 1);
    case 'right':
      return Math.min(last, at + 1);
    case 'up':
      return up(1);
    case 'down':
      return down(1);
    case 'page-up':
      return up(Math.max(1, pageRows));
    case 'page-down':
      return down(Math.max(1, pageRows));
    case 'home':
      return 0;
    case 'end':
      return last;
  }
}

/** Names longer than this keep their last `NAME_TAIL` characters visible when cut. */
const NAME_SPLIT_FROM = 14;
const NAME_TAIL = 8;

/** A name as two parts: the head may be cut with an ellipsis, the tail always shows. */
export function splitName(name: string): [string, string] {
  const chars = Array.from(name);
  if (chars.length <= NAME_SPLIT_FROM) return [name, ''];
  return [chars.slice(0, -NAME_TAIL).join(''), chars.slice(-NAME_TAIL).join('')];
}

/**
 * The selection to keep after the list changed: the same item if it is still there, else the
 * first of `items`, else none.
 */
export function reconcileSelection(
  items: readonly ThemeItem[],
  selectedId: string | null,
): string | null {
  if (selectedId !== null && items.some((i) => i.id === selectedId)) return selectedId;
  return items[0]?.id ?? null;
}
