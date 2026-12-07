/**
 * The user's own photos and videos as library entries: the shapes the shell sends, the checks on
 * them and how they become list items. Pure. The path never reaches the page; the shell sends a
 * `missing` flag instead.
 */
import type { CharsetName } from '@asci/engine';
import type { ThemeReactionId } from '../copy';
import {
  CHARSET_IDS,
  COLS_MAX,
  COLS_MIN,
  DEFAULT_STYLE_SETTINGS,
  PALETTES,
  WEIGHTS,
  gridFor,
  type PaletteId,
  type StyleSettings,
  type Weight,
} from '../ui/converter/style-model';
import type { Fit } from '../ui/converter/targets';
import type { ThemeItem } from './library';
import { defaultLinks, normalizeLinks, type ReactionLink, type SourceId } from './reactions';

export const OWN_PREFIX = 'own-';
export const isOwnId = (id: string): boolean => id.startsWith(OWN_PREFIX);

/** What a library theme keeps of the converter's look. */
export interface OwnStyle {
  palette: PaletteId;
  /** Grid columns; the rows follow the shape of the window. */
  cols: number;
  charset: CharsetName;
  weight: Weight;
  fit: Fit;
  /** Play the video's own sound (video entries only; off by default). */
  sound: boolean;
  /** Sound volume in percent, an integer 0..100. */
  volume: number;
}

export const DEFAULT_OWN_VOLUME = 50;

/**
 * The palettes offered for an own photo or video: the file's own colours first (a new entry starts
 * with them, it is the user's picture), then the product's palettes.
 */
export const OWN_PALETTES: readonly OwnStyle['palette'][] = [
  'source',
  ...PALETTES.filter((p) => p !== 'source'),
];

export const DEFAULT_OWN_STYLE: OwnStyle = Object.freeze({
  palette: 'source',
  cols: 168,
  charset: 'symbols',
  weight: 500,
  fit: 'cover',
  sound: false,
  volume: DEFAULT_OWN_VOLUME,
});

/** A volume in percent from anything: clamped to 0..100, whole, the default when not a number. */
export function clampVolume(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.round(Math.min(100, Math.max(0, v)))
    : DEFAULT_OWN_VOLUME;
}

/** The element volume (0..1) a percent stands for. */
export const volumeGain = (percent: number): number => clampVolume(percent) / 100;

/**
 * The element volume (0..1) a view plays at, or `null` when it must stay silent: the switch is
 * off, the view is not running (paused, hidden, covered) or another view owns the entry's sound.
 * The shell names the one owner (`sound_claim`); a view that is not it never plays.
 */
export function audibleGain(
  sound: boolean,
  volume: number,
  running: boolean,
  holder: string | null,
  owner: string | null,
): number | null {
  return sound && running && holder !== null && holder === owner ? volumeGain(volume) : null;
}

/** The sound controls of an entry show only for a video that really has an audio track. */
export function canHaveSound(v: Pick<OwnView, 'hasAudio' | 'missing' | 'code'>): boolean {
  return v.hasAudio && !v.missing && v.code === undefined;
}

/** The three density steps (columns on a 16:9 grid), the same numbers as the converter. */
export const OWN_DENSITY: Readonly<Record<'low' | 'medium' | 'high', number>> = {
  low: 112,
  medium: 168,
  high: 224,
};

/** An entry as the shell reports it. */
export interface OwnView {
  id: string;
  name: string;
  /** The file is gone (moved, deleted, drive missing). */
  missing: boolean;
  style: OwnStyle;
  /** The file has an audio track (false while the shell does not know yet). */
  hasAudio: boolean;
  /** The links «event -> parameter»; an entry never edited has the default list. */
  links: ReactionLink[];
  /** Set for a code theme: what its manifest declares. */
  code?: CodeMeta;
}

/** What a code theme declares in its manifest (nothing is read from the code itself). */
export interface CodeMeta {
  reacts: ThemeReactionId[];
  cols: number;
  rows: number;
}

const KNOWN_REACTS: readonly ThemeReactionId[] = [
  'pointer',
  'click',
  'audio',
  'typing',
  'time',
  'load',
];

export function parseCodeMeta(raw: unknown): CodeMeta | undefined {
  if (!isObj(raw) || !Array.isArray(raw['reacts'])) return undefined;
  const reacts = KNOWN_REACTS.filter((r) => (raw['reacts'] as unknown[]).includes(r));
  const dim = (v: unknown, max: number): number =>
    typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : 0;
  const cols = dim(raw['cols'], 320);
  const rows = dim(raw['rows'], 160);
  return cols > 0 && rows > 0 ? { reacts, cols, rows } : undefined;
}

/** The reactions an own theme can show, in display order (see `reactions.ts` for the sources). */
export const OWN_REACTS: readonly ThemeReactionId[] = [
  'pointer',
  'click',
  'audio',
  'typing',
  'time',
  'load',
];

const REACTION_OF: Readonly<Partial<Record<SourceId, ThemeReactionId>>> = {
  pointerX: 'pointer',
  pointerY: 'pointer',
  click: 'click',
  sound: 'audio',
  bass: 'audio',
  mid: 'audio',
  treble: 'audio',
  typing: 'typing',
  daylight: 'time',
  load: 'load',
};

/** What the entry really reacts to: the sources of its enabled links (true text, not a claim). */
export function reactsOf(links: readonly ReactionLink[]): ThemeReactionId[] {
  const used = new Set(links.filter((l) => l.enabled).map((l) => REACTION_OF[l.source]));
  return OWN_REACTS.filter((r) => used.has(r));
}

/** Own cells are 2:3 like the converter's. */
export const OWN_CELL_ASPECT = 2 / 3;
const FRAME_16_9 = { width: 16, height: 9 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A style from the shell; anything it does not offer falls back to the default. */
export function normalizeOwnStyle(raw: unknown): OwnStyle {
  const d = DEFAULT_OWN_STYLE;
  if (!isObj(raw)) return d;
  const cols =
    typeof raw['cols'] === 'number' && Number.isFinite(raw['cols']) ? raw['cols'] : d.cols;
  return {
    palette: PALETTES.find((p) => p === raw['palette']) ?? d.palette,
    cols: Math.round(Math.min(COLS_MAX, Math.max(COLS_MIN, cols))),
    charset: CHARSET_IDS.find((c) => c === raw['charset']) ?? d.charset,
    weight: WEIGHTS.find((w) => w === raw['weight']) ?? d.weight,
    fit: raw['fit'] === 'contain' ? 'contain' : 'cover',
    sound: raw['sound'] === true,
    volume: clampVolume(raw['volume']),
  };
}

/** The shell's list, checked: a malformed entry is skipped, never trusted. */
export function parseOwnList(raw: unknown): OwnView[] {
  if (!Array.isArray(raw)) return [];
  const out: OwnView[] = [];
  for (const r of raw as unknown[]) {
    if (!isObj(r)) continue;
    const id = r['id'];
    const name = r['name'];
    if (typeof id !== 'string' || !isOwnId(id) || typeof name !== 'string') continue;
    if (out.some((o) => o.id === id)) continue;
    out.push({
      id,
      name,
      missing: r['missing'] === true,
      style: normalizeOwnStyle(r['style']),
      hasAudio: r['hasAudio'] === true,
      // An entry saved before the links existed keeps what it did: the default list is that mapping.
      links: normalizeLinks(r['links']) ?? defaultLinks(),
      ...(parseCodeMeta(r['code']) ? { code: parseCodeMeta(r['code']) as CodeMeta } : {}),
    });
  }
  return out;
}

/** The converter's settings for an own look (what `renderConfig` takes). */
export function ownStyleSettings(style: OwnStyle): StyleSettings {
  return {
    ...DEFAULT_STYLE_SETTINGS,
    palette: style.palette,
    density: style.cols,
    charset: style.charset,
    weight: style.weight,
  };
}

/** The list item of an entry: the grid is the 16:9 one the preview box is cut to. */
export function ownItem(v: OwnView): ThemeItem {
  if (v.code) {
    // A code theme draws its own grid; what it reacts to is what its manifest says.
    return {
      id: v.id,
      name: v.name,
      reacts: v.code.reacts,
      grid: { cols: v.code.cols, rows: v.code.rows },
      own: {
        missing: v.missing,
        style: v.style,
        links: v.links,
        code: v.code,
        hasAudio: false,
      },
    };
  }
  const g = gridFor(v.style.cols, FRAME_16_9, OWN_CELL_ASPECT);
  return {
    id: v.id,
    name: v.name,
    reacts: reactsOf(v.links),
    grid: { cols: g.width, rows: g.height },
    own: {
      missing: v.missing,
      style: v.style,
      links: v.links,
      hasAudio: canHaveSound(v),
    },
  };
}

/** Registered themes first, then the user's own, in the order the shell keeps them. */
export function withOwn(items: readonly ThemeItem[], own: readonly OwnView[]): ThemeItem[] {
  return [...items.filter((i) => i.own === undefined), ...own.map(ownItem)];
}

/** A string that changes exactly when the look does (the sound switch and volume are not in it). */
export const lookKey = (style: OwnStyle): string =>
  JSON.stringify({ ...style, sound: false, volume: DEFAULT_OWN_VOLUME });

/**
 * `a` and `b` describe the same look (a change of any field restarts the preview). The sound
 * switch and volume are not part of the look: they change live, the video keeps playing.
 */
export function sameOwnStyle(a: OwnStyle, b: OwnStyle): boolean {
  return (
    a.palette === b.palette &&
    a.cols === b.cols &&
    a.charset === b.charset &&
    a.weight === b.weight &&
    a.fit === b.fit
  );
}
