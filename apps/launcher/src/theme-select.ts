import { isOwnId } from './model/own';

/** Theme used when `--theme` is absent. */
export const DEFAULT_THEME_ID = 'eye-photo';

export interface ThemeChoice {
  /** The id to run (always registered, as long as the default is). */
  id: string;
  /** Set when the requested id is unknown and the default was used instead. */
  notice: string | null;
}

/** Resolves the requested theme id against the registered ones; unknown ids fall back with a notice. */
export function resolveThemeId(
  requested: string | null | undefined,
  registered: ReadonlySet<string>,
  fallback: string = DEFAULT_THEME_ID,
): ThemeChoice {
  if (requested === null || requested === undefined || requested === '') {
    return { id: fallback, notice: null };
  }
  if (registered.has(requested) || isOwnId(requested)) return { id: requested, notice: null };
  return { id: fallback, notice: `Unknown theme "${requested}", showing ${fallback}` };
}
