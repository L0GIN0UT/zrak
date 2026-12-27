/** Cursor sets: what the shell reports about them and the choices stored for them. Pure. */

export const BRAND_SET = 'glyph';

/** The cursors a set card shows, in this order. */
export const CARD_ROLES = ['arrow', 'hand', 'ibeam', 'wait', 'cross'] as const;
export type CursorRole = (typeof CARD_ROLES)[number];

/** The colour of the previews: the brand carmine. */
export const PREVIEW_TINT = [200, 30, 60] as const;

export interface CursorChoice {
  enabled: boolean;
  set: string;
}

export const DEFAULT_CURSORS: CursorChoice = Object.freeze({ enabled: false, set: BRAND_SET });

export type BuiltinSet = 'glyph' | 'blade' | 'reticle';

export type CursorSet =
  { id: string; builtin: true; key: BuiltinSet } | { id: string; builtin: false; name: string };

export interface CursorImport {
  id: string;
  name: string;
  roles: readonly string[];
  skipped: number;
}

/** One cursor picture, straight alpha, top row first. */
export interface CursorPicture {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isBuiltin = (v: unknown): v is BuiltinSet =>
  v === 'glyph' || v === 'blade' || v === 'reticle';

export function parseCursorChoice(raw: unknown): CursorChoice {
  const r = isObj(raw) ? raw : {};
  return {
    enabled: r['enabled'] === true,
    set: isText(r['set']) ? r['set'] : BRAND_SET,
  };
}

export function parseThemeCursors(raw: unknown): Readonly<Record<string, string>> {
  if (!isObj(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => isText(e[1])));
}

export function parseCursorSets(raw: unknown): CursorSet[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v: unknown): CursorSet[] => {
    if (!isObj(v) || !isText(v['id'])) return [];
    const id = v['id'];
    if (v['builtin'] === true) return isBuiltin(id) ? [{ id, builtin: true, key: id }] : [];
    return isText(v['name']) ? [{ id, builtin: false, name: v['name'] }] : [];
  });
}

export function parseCursorImport(raw: unknown): CursorImport {
  if (!isObj(raw) || !isText(raw['id'])) throw new Error('internal: unexpected answer');
  const roles = Array.isArray(raw['roles']) ? raw['roles'].filter(isText) : [];
  const skipped = raw['skipped'];
  return {
    id: raw['id'],
    name: typeof raw['name'] === 'string' ? raw['name'] : '',
    roles,
    skipped: typeof skipped === 'number' && skipped > 0 ? Math.floor(skipped) : 0,
  };
}

export function parseCursorPicture(raw: unknown): CursorPicture {
  const r = isObj(raw) ? raw : {};
  const { width, height, rgba } = r;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Array.isArray(rgba) ||
    !(width > 0 && height > 0) ||
    rgba.length !== width * height * 4
  ) {
    throw new Error('cursor_preview: unexpected answer shape');
  }
  return { width, height, rgba: new Uint8ClampedArray(rgba as number[]) };
}

export type ImportErrorKey =
  | 'cur.err.empty'
  | 'cur.err.too-large'
  | 'cur.err.unreadable'
  | 'cur.err.limit'
  | 'cur.err.internal';

/** What to say about a failed import; null = the user closed the dialog, nothing to say. */
export function importErrorKey(code: string): ImportErrorKey | null {
  switch (code) {
    case 'cancelled':
      return null;
    case 'empty':
    case 'too-large':
    case 'unreadable':
    case 'limit':
      return `cur.err.${code}`;
    default:
      return 'cur.err.internal';
  }
}

/** A theme's own choice while that set exists; null = as in Settings. */
export function themeChoice(
  choices: Readonly<Record<string, string>>,
  themeId: string,
  sets: readonly CursorSet[],
): string | null {
  const own = Object.hasOwn(choices, themeId) ? choices[themeId] : undefined;
  return own !== undefined && sets.some((s) => s.id === own) ? own : null;
}

/** The set chosen for all themes; the brand set when the stored one is gone. */
export function globalSet(choice: CursorChoice, sets: readonly CursorSet[]): string {
  return sets.some((s) => s.id === choice.set) ? choice.set : BRAND_SET;
}
