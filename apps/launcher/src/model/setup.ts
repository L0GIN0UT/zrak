/**
 * Setups on the page side: the header of a shared setup (checked, never trusted), the words that
 * describe one before it is added, the sizes shown before it is written, and the exported page's
 * template filled with the fonts and licence notices it needs. Pure; the file format itself and
 * its validation live in `src-tauri/src/setup.rs`.
 */
import type { ThemeReactionId } from '../copy';
import { parseCodeMeta, reactsOf } from './own';
import { defaultLinks, normalizeLinks } from './reactions';
import { parseSchemeChoice, type SchemeChoice } from './scheme';

export type SetupKind = 'builtin' | 'image' | 'video' | 'code';

/** What the shell says about a setup file waiting to be added. */
export interface SetupSummary {
  token: string;
  name: string;
  kind: SetupKind;
  themeId: string | null;
  /** `null` = never edited: the default list applies. */
  links: unknown;
  bytes: number;
  /** What a code setup declares it reacts to. */
  reacts: ThemeReactionId[];
  /** A built-in theme that arrives with colours of its own. */
  recoloured: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A summary from the shell, shape-checked; null when it is not one. */
export function parseSummary(raw: unknown): SetupSummary | null {
  if (!isObj(raw)) return null;
  const { token, name, kind, themeId, links, bytes, reacts } = raw;
  if (typeof token !== 'string' || typeof name !== 'string') return null;
  if (kind !== 'builtin' && kind !== 'image' && kind !== 'video' && kind !== 'code') return null;
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return null;
  return {
    token,
    name,
    kind,
    themeId: typeof themeId === 'string' ? themeId : null,
    links,
    bytes,
    reacts: parseCodeMeta({ reacts, cols: 1, rows: 1 })?.reacts ?? [],
    recoloured: raw['recoloured'] === true,
  };
}

/** What a media setup reacts to and how many links it holds (the default list when never edited). */
export function describeLinks(links: unknown): { count: number; reacts: ThemeReactionId[] } {
  const list = normalizeLinks(links) ?? defaultLinks();
  return { count: list.length, reacts: reactsOf(list) };
}

/** The header as the exported page reads it (only the fields the player uses). */
export interface SetupHeader {
  name: string;
  kind: 'builtin' | 'media';
  themeId?: string;
  /** The colour scheme of a recoloured built-in theme. */
  scheme?: SchemeChoice;
  media?: { mime: string; kind: 'image' | 'video' };
  style?: unknown;
  links?: unknown;
}

export function parseHeader(raw: unknown): SetupHeader | null {
  if (!isObj(raw) || typeof raw['name'] !== 'string') return null;
  const name = raw['name'];
  if (raw['kind'] === 'builtin') {
    if (typeof raw['themeId'] !== 'string') return null;
    const scheme = parseSchemeChoice(raw['scheme']);
    return { name, kind: 'builtin', themeId: raw['themeId'], ...(scheme ? { scheme } : {}) };
  }
  const m = raw['media'];
  if (raw['kind'] !== 'media' || !isObj(m) || typeof m['mime'] !== 'string') return null;
  if (m['kind'] !== 'image' && m['kind'] !== 'video') return null;
  return {
    name,
    kind: 'media',
    media: { mime: m['mime'], kind: m['kind'] },
    style: raw['style'],
    links: raw['links'],
  };
}

/** What the share dialog may offer for an entry, from the sizes the shell reported. */
export interface ShareInfo {
  kind: SetupKind;
  mediaBytes: number;
  limitBytes: number;
  htmlLimitBytes: number;
  /** Size of the program itself: a shared program is a copy of it plus the setup. */
  exeBytes: number;
}

export interface ShareSizes {
  zrak: { bytes: number; ok: boolean };
  html: { bytes: number; ok: boolean };
  exe: { bytes: number; ok: boolean };
}

const HEADER_SLACK = 2048;

/** Sizes shown before anything is written: the container is the media plus a header, the page is base64 plus the player. */
export function shareSizes(info: ShareInfo, templateBytes: number): ShareSizes {
  return {
    zrak: { bytes: info.mediaBytes + HEADER_SLACK, ok: info.mediaBytes <= info.limitBytes },
    html: {
      bytes: Math.ceil((info.mediaBytes * 4) / 3) + templateBytes + HEADER_SLACK,
      ok: info.mediaBytes <= info.htmlLimitBytes && info.kind !== 'code',
    },
    exe: {
      bytes: info.exeBytes + info.mediaBytes + HEADER_SLACK,
      ok: info.mediaBytes <= info.limitBytes,
    },
  };
}

/** Every code the shell can reject a setup with; each has `setup.err.<code>` in `copy.ts`. */
export const SETUP_ERROR_CODES = [
  'not-setup',
  'truncated',
  'damaged',
  'too-large',
  'version-newer',
  'bad-media',
  'bad-code',
  'bad-look',
  'unreadable',
  'unsupported',
  'write-failed',
  'source-gone',
  'internal',
] as const;
export type SetupErrorCode = (typeof SETUP_ERROR_CODES)[number];

export const asSetupErrorCode = (code: string): SetupErrorCode =>
  (SETUP_ERROR_CODES as readonly string[]).includes(code) ? (code as SetupErrorCode) : 'internal';
