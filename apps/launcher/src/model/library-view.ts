/**
 * Where the user is in the library (search, filter, sort, view, scroll), kept across the reload
 * that applies a new language. Pure.
 */
import { FILTERS, SORTS, type LibraryFilter, type SortKey } from './library';

export type LibraryMode = 'grid' | 'expanded';

export interface LibraryPlace {
  query: string;
  filter: LibraryFilter;
  sort: SortKey;
  view: LibraryMode;
  /** Scroll position of the grid, px. */
  scroll: number;
}

/** The stored place; anything that does not read as one is dropped. */
export function parseLibraryPlace(raw: string | null): LibraryPlace | null {
  if (raw === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Partial<Record<keyof LibraryPlace, unknown>>;
  const filter = FILTERS.find((f) => f === o.filter);
  const sort = SORTS.find((s) => s === o.sort);
  if (typeof o.query !== 'string' || !filter || !sort) return null;
  return {
    query: o.query,
    filter,
    sort,
    view: o.view === 'expanded' ? 'expanded' : 'grid',
    scroll: typeof o.scroll === 'number' && o.scroll > 0 ? o.scroll : 0,
  };
}
