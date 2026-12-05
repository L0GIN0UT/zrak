/**
 * Builds the player (`src/player/main.ts`) into one script and exposes it, with the fonts and
 * licence texts it needs, as the module `virtual:zrak-player`. The app imports it only when the
 * user exports a page, writes it out with the setup embedded and needs no build tools at runtime.
 * The same function serves the browser check (`scripts/check-html.mjs`).
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const VIRTUAL = 'virtual:zrak-player';
const WEIGHTS = [400, 500, 600, 700];

/** Exactly what an exported page may do: its own inline script, style, blob media and data fonts. */
const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob:; font-src data:";

/** The fonts reach the page as data in the template; the launcher's css imports are not needed. */
function stubFontCss(): Plugin {
  return {
    name: 'zrak-stub-font-css',
    enforce: 'pre',
    resolveId: (id) => (/@fontsource\/.*\.css$/.test(id) ? '\0empty-css' : null),
    load: (id) => (id === '\0empty-css' ? 'export default {}' : null),
  };
}

export interface PlayerBundle {
  template: string;
  fonts: Record<string, string>;
  ofl: string;
  credits: Record<string, string>;
}

export async function buildPlayer(): Promise<PlayerBundle> {
  const out = await build({
    configFile: false,
    root: here,
    mode: 'production',
    logLevel: 'warn',
    plugins: [stubFontCss()],
    build: {
      write: false,
      target: 'es2023',
      minify: true,
      lib: { entry: resolve(here, 'src/player/main.ts'), formats: ['iife'], name: 'ZrakPlayer' },
    },
  });
  const outputs = Array.isArray(out) ? out : [out];
  const chunk = outputs
    .flatMap((o) => ('output' in o ? o.output : []))
    .find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the player build produced no script');
  // A script must not contain a literal end tag.
  const code = chunk.code.replace(/<\/script/gi, '<\\/script');

  const pkg = createRequire(import.meta.url).resolve('@fontsource/jetbrains-mono/package.json');
  const fontDir = join(dirname(pkg), 'files');
  const fonts: Record<string, string> = {};
  for (const w of WEIGHTS) {
    fonts[String(w)] = readFileSync(
      join(fontDir, `jetbrains-mono-latin-${w}-normal.woff2`),
    ).toString('base64');
  }
  const credits: Record<string, string> = {};
  const themes = resolve(here, '../../packages/themes/src');
  for (const dir of readdirSync(themes)) {
    const file = join(themes, dir, 'ASSETS.md');
    if (existsSync(file)) credits[dir] = readFileSync(file, 'utf8');
  }
  const template = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Zrak</title>',
    '<style>/*ZRAK:FONTS*/html,body{margin:0;height:100%;background:#000;overflow:hidden}#zrak-root{position:fixed;inset:0}</style>',
    '</head><body>',
    '<!--ZRAK:LICENCES-->',
    '<div id="zrak-root"></div>',
    '<!--ZRAK:SETUP-->',
    `<script>${code}</script>`,
    '</body></html>',
  ].join('\n');
  return { template, fonts, ofl: readFileSync(join(dirname(pkg), 'LICENSE'), 'utf8'), credits };
}

export function playerPlugin(): Plugin {
  let bundle: Promise<PlayerBundle> | null = null;
  return {
    name: 'zrak-player',
    resolveId: (id) => (id === VIRTUAL ? `\0${VIRTUAL}` : null),
    async load(id) {
      if (id !== `\0${VIRTUAL}`) return null;
      bundle ??= buildPlayer();
      return `export default ${JSON.stringify(await bundle)};`;
    },
  };
}
