/**
 * The exported page's template filled with the font and the licence notices it needs. Pure and
 * free of imports: the browser check (`scripts/check-html.mjs`) runs it under plain Node.
 */

/** The pieces the build provides (see `vite-player.ts`). */
export interface PlayerParts {
  template: string;
  /** Base64 woff2 per weight. */
  fonts: Readonly<Record<string, string>>;
  /** Licence text of the font. */
  ofl: string;
  /** Picture credits per built-in theme id. */
  credits: Readonly<Record<string, string>>;
}

const safeComment = (s: string): string => s.replace(/--!?>|<!--/g, ' ');

/** The page template with only the font weight the setup uses and the notices that apply to it. */
export function fillTemplate(
  parts: PlayerParts,
  want: { weight: number; themeId?: string | undefined },
): string {
  const font = parts.fonts[String(want.weight)];
  if (!font) throw new Error(`no font for weight ${want.weight}`);
  const face = `@font-face{font-family:"JetBrains Mono";font-style:normal;font-weight:${want.weight};src:url(data:font/woff2;base64,${font}) format("woff2")}`;
  const credit = want.themeId ? parts.credits[want.themeId] : undefined;
  const notice = [
    'Made with Zrak (MIT licence). Everything this page needs is inside it; it makes no network requests.',
    'Font: JetBrains Mono, SIL Open Font License 1.1.',
    parts.ofl.trim(),
    credit ? `Picture credits (${want.themeId}):\n${credit.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return parts.template
    .replace('/*ZRAK:FONTS*/', () => face)
    .replace('<!--ZRAK:LICENCES-->', () => `<!--\n${safeComment(notice)}\n-->`);
}
