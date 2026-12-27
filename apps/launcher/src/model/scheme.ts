/**
 * The colour scheme of a built-in theme as the settings and a shared setup hold it (`#rrggbb`
 * text), and what it means for a theme: which themes can take one, the colours its swatches show
 * and the colour behind the glyphs. Pure.
 */
import type { RGB } from '@asci/engine';
import {
  SCHEME_PRESETS,
  THEMES,
  createSchemeRemap,
  deriveScheme,
  normalizeScheme,
  type ColorScheme,
  type SchemePresetId,
} from '@asci/themes';
import { parseHex, toHex } from '../ui/converter/style-model';
import { normalizeHex } from './color';

export const SCHEME_TONES = ['main', 'shadows', 'highlights', 'background'] as const;
export type SchemeTone = (typeof SCHEME_TONES)[number];

export interface SchemeChoice {
  main: string;
  shadows?: string;
  highlights?: string;
  background?: string;
}

export type SchemeChoices = Readonly<Record<string, SchemeChoice>>;

export const SCHEME_IDS = Object.keys(SCHEME_PRESETS) as SchemePresetId[];

/**
 * The one list of built-in themes that offer no colour row, with the reason. Code themes and own
 * files are not registered themes, so they are out without being listed.
 */
export const NO_SCHEME_THEMES: Readonly<Record<string, string>> = {
  rain: 'its source colours are blue-violet, and the remap turns them into wrong hues',
};

export function schemeSupported(id: string): boolean {
  return Object.hasOwn(THEMES, id) && !Object.hasOwn(NO_SCHEME_THEMES, id);
}

/** A choice from untrusted JSON: `main` is required, any other tone is kept only when valid. */
export function parseSchemeChoice(raw: unknown): SchemeChoice | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const source = raw as Record<string, unknown>;
  const main = normalizeHex(source['main']);
  if (main === null) return null;
  const out: SchemeChoice = { main };
  for (const tone of SCHEME_TONES) {
    if (source[tone] === undefined || source[tone] === null) continue;
    const colour = normalizeHex(source[tone]);
    if (colour === null) return null;
    out[tone] = colour;
  }
  return out;
}

/** The stored map: entries that are no scheme are dropped. */
export function parseSchemes(raw: unknown): SchemeChoices {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, SchemeChoice> = {};
  for (const [id, value] of Object.entries(raw)) {
    const choice = parseSchemeChoice(value);
    if (choice) out[id] = choice;
  }
  return out;
}

/** What the theme runner takes for a choice. */
export function toColorScheme(choice: SchemeChoice): ColorScheme | null {
  const rgb: Record<string, RGB> = {};
  for (const tone of SCHEME_TONES) {
    const colour = choice[tone];
    if (colour !== undefined) rgb[tone] = parseHex(colour);
  }
  return normalizeScheme(rgb);
}

/** The scheme a theme is drawn with; null = as designed (no choice, or the theme takes none). */
export function themeScheme(choices: SchemeChoices, id: string): ColorScheme | null {
  const choice = schemeSupported(id) ? choices[id] : undefined;
  return choice ? toColorScheme(choice) : null;
}

/** The colour behind a theme's glyphs under its scheme. */
export function themeBackground(choices: SchemeChoices, id: string): RGB {
  const scheme = themeScheme(choices, id);
  const own = scheme ? createSchemeRemap(scheme).background : null;
  return own ?? THEMES[id]?.theme.background ?? [0, 0, 0];
}

const presetMain = (id: SchemePresetId): string => toHex(SCHEME_PRESETS[id].main);

/** The choice a ready set stands for; carmine is the theme as designed, so nothing is stored. */
export function presetChoice(id: SchemePresetId): SchemeChoice | null {
  return id === 'carmine' ? null : { main: presetMain(id) };
}

/** The ready set the choice is, or null once any colour was set by hand. */
export function matchingPreset(choice: SchemeChoice | undefined): SchemePresetId | null {
  if (!choice) return 'carmine';
  if (SCHEME_TONES.some((t) => t !== 'main' && choice[t] !== undefined)) return null;
  return SCHEME_IDS.find((id) => presetMain(id) === choice.main) ?? null;
}

/** The four colours in effect (what the swatches show): chosen ones, the rest derived. */
export function shownColors(
  choices: SchemeChoices,
  id: string,
): Readonly<Record<SchemeTone, string>> {
  const choice = choices[id];
  const main = choice?.main ?? presetMain('carmine');
  const derived = deriveScheme(parseHex(main));
  return {
    main,
    shadows: choice?.shadows ?? toHex(derived.shadows),
    highlights: choice?.highlights ?? toHex(derived.highlights),
    background: choice?.background ?? toHex(themeBackground(choices, id)),
  };
}

/**
 * The choice with one tone set, or (null) back to automatic; `main` itself cannot be cleared. The
 * tones come out in the order the shell stores them, whatever order they were set in.
 */
export function withTone(
  choice: SchemeChoice | undefined,
  tone: SchemeTone,
  value: string | null,
): SchemeChoice | null {
  const base: SchemeChoice = { ...(choice ?? { main: presetMain('carmine') }) };
  if (value !== null) base[tone] = value;
  else if (tone !== 'main') delete base[tone];
  return matchingPreset(base) === 'carmine' ? null : parseSchemeChoice(base);
}

/** The map with a theme's choice replaced (null removes it). */
export function withScheme(
  choices: SchemeChoices,
  id: string,
  choice: SchemeChoice | null,
): SchemeChoices {
  const out: Record<string, SchemeChoice> = { ...choices };
  if (choice) out[id] = choice;
  else delete out[id];
  return out;
}
