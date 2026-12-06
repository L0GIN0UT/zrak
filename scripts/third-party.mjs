/* global process, console */
// Writes THIRD-PARTY.md at the repository root from the real dependency trees:
//   - Rust: `cargo metadata` of the launcher, normal dependencies only (Windows target);
//   - JavaScript: `pnpm licenses list --prod` of the launcher (what the page bundles);
//   - the font, and the pictures behind the themes (`packages/themes/src/*/ASSETS.md`).
// The file ships inside the installer and is shown in Settings, About. Run: pnpm third-party
// (`pnpm release` runs it first). The output is deterministic.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cell,
  copyrightLines,
  flattenPnpmLicenses,
  groupLicenceTexts,
  shippedCrates,
} from './lib/third-party.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = join(root, 'apps/launcher/src-tauri/Cargo.toml');
const LICENCE_FILE = /^(licen[cs]e|copying|unlicense|notice)([-_.].*)?$/i;

function run(command, args) {
  // `pnpm` is a script on Windows; when this runs under pnpm its own entry point is known.
  const pnpmEntry = process.env.npm_execpath ?? '';
  const viaNode = command === 'pnpm' && /pnpm\.c?js$/.test(pnpmEntry);
  const r = viaNode
    ? spawnSync(process.execPath, [pnpmEntry, ...args], { cwd: root, encoding: 'utf8' })
    : spawnSync(command, args, {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        shell: process.platform === 'win32' && command === 'pnpm',
      });
  if (r.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:
${r.stderr}`);
  }
  return r.stdout;
}

/** Licence files found in a package folder (text only, at most 64 KB each). */
function licenceTexts(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENCE_FILE.test(e.name))
    .map((e) => readFileSync(join(dir, e.name), 'utf8').slice(0, 65536))
    .sort();
}

function rustSection() {
  const metadata = JSON.parse(
    run('cargo', [
      'metadata',
      '--format-version',
      '1',
      '--manifest-path',
      manifest,
      '--filter-platform',
      'x86_64-pc-windows-msvc',
    ]),
  );
  const crates = shippedCrates(metadata).map((p) => {
    const texts = licenceTexts(dirname(p.manifest_path));
    return {
      name: p.name,
      version: p.version,
      license: p.license ?? p.license_file ?? 'see source',
      source: p.repository ?? p.homepage ?? '',
      copyright: [...new Set(texts.flatMap(copyrightLines))],
      texts,
    };
  });
  return crates;
}

function jsSection() {
  const byLicense = JSON.parse(
    run('pnpm', ['--filter', '@asci/launcher', 'licenses', 'list', '--prod', '--json']),
  );
  return flattenPnpmLicenses(byLicense)
    .filter((p) => !p.name.startsWith('@asci/'))
    .map((p) => {
      const texts = licenceTexts(p.path);
      return { ...p, copyright: [...new Set(texts.flatMap(copyrightLines))], texts };
    });
}

function assetNotes() {
  const base = join(root, 'packages/themes/src');
  return readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(base, e.name, 'ASSETS.md')))
    .map((e) => e.name)
    .sort()
    .map((name) => ({
      name,
      text: readFileSync(join(base, name, 'ASSETS.md'), 'utf8').trim(),
    }));
}

function table(rows) {
  const lines = ['| Component | Version | License | Source | Copyright |', '|---|---|---|---|---|'];
  for (const r of rows) {
    lines.push(
      `| ${cell(r.name)} | ${cell(r.version)} | ${cell(r.license)} | ${cell(r.source ?? r.homepage)} | ${cell(r.copyright.join('; '))} |`,
    );
  }
  return lines.join('\n');
}

const rust = rustSection();
const js = jsSection();
const own = readFileSync(join(root, 'LICENSE'), 'utf8').trim();
const out = [];
out.push('# Third-party notices', '');
out.push(
  'Zrak is free and open source software under the MIT license (text below). It includes the',
  'components listed here. Each stays under its own license; the texts follow the tables.',
  '',
);
out.push('## Zrak', '', '```', own, '```', '');
out.push('## Not distributed with Zrak', '');
out.push(
  '- **ffmpeg** and **ffprobe** are not included in the installer or the portable archive. If you',
  '  press "Download ffmpeg" in the converter, Zrak fetches one pinned build (ffmpeg 9.1, "essentials",',
  '  built by gyan.dev, file from github.com/GyanD/codexffmpeg) after you agree, checks its SHA-256 and',
  '  keeps it in its own data folder. That build is licensed under the GNU GPL v3 (it includes',
  '  libx264); its license text and source are on https://www.gyan.dev/ffmpeg/builds/ and',
  '  https://ffmpeg.org/. You can also point Zrak at an ffmpeg you installed yourself; that copy',
  '  keeps its own license (LGPL or GPL, depending on the build).',
  '- **Microsoft Edge WebView2 Runtime** draws the window. It is part of Windows 10/11 or is',
  '  downloaded by the installer from Microsoft when missing; Microsoft’s terms apply to it.',
  '',
);
out.push('## Font', '');
out.push(
  'JetBrains Mono, packaged by Fontsource: SIL Open Font License 1.1 (see the JavaScript packages',
  'table and the license texts below).',
  '',
);
out.push('## Theme pictures and scans', '');
for (const note of assetNotes()) {
  // The notes carry their own headings: push them below this one.
  const text = note.text.replace(/^(#+)/gm, (h) => '#'.repeat(Math.min(6, h.length + 3)));
  out.push(`### ${note.name}`, '', text, '');
}
out.push(`## JavaScript packages (${js.length})`, '', table(js), '');
out.push(`## Rust crates (${rust.length})`, '', table(rust), '');
out.push('## License texts', '');
out.push(
  'Each distinct text once, with the components that use it. Copyright lines of each component are',
  'in the tables above.',
  '',
);
const groups = groupLicenceTexts([...js, ...rust]);
for (const [i, g] of groups.entries()) {
  const shown = g.users.slice(0, 12).join(', ');
  const more = g.users.length > 12 ? ` and ${g.users.length - 12} more` : '';
  out.push(`### Text ${i + 1}: ${shown}${more}`, '', '```', g.body, '```', '');
}
const text = `${out.join('\n').replace(/\r\n/g, '\n').trimEnd()}\n`;
writeFileSync(join(root, 'THIRD-PARTY.md'), text);
console.log(
  `THIRD-PARTY.md: ${js.length} JavaScript packages, ${rust.length} Rust crates, ` +
    `${groups.length} license texts, ${(text.length / 1024).toFixed(0)} KB`,
);
