/* global process, console */
// One command: pnpm release
//   checks (lint, typecheck, test, lint:app, test:app)
//   -> THIRD-PARTY.md -> release build and NSIS installer
//   -> a portable zip -> artefacts folder with SHA-256 sums (and latest.json when the updater is on).
// Everything is written under the cargo target directory (outside the project). Nothing is
// uploaded, tagged or published: that is a separate, deliberate step.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { EOL, homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRODUCT,
  artefactNames,
  joinUrl,
  latestJson,
  megabytes,
  portableReadme,
  sumLine,
  versionProblems,
} from './lib/release.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const launcher = join(root, 'apps/launcher');
const tauriDir = join(launcher, 'src-tauri');

// Cargo lives in the user's profile and may be missing from the PATH of an older shell.
const cargoBin = join(homedir(), '.cargo', 'bin');
const env = { ...process.env };
if (!env.PATH?.split(delimiter).includes(cargoBin)) env.PATH = `${cargoBin}${delimiter}${env.PATH}`;

function fail(message) {
  console.error(`\nrelease: ${message}`);
  process.exit(1);
}

function step(title) {
  console.log(`\n== ${title}`);
}

/** Runs a command with the output shown; stops the release on failure. */
function run(command, args, options = {}) {
  const entry = env.npm_execpath ?? '';
  const viaNode = command === 'pnpm' && /pnpm\.c?js$/.test(entry);
  const r = viaNode
    ? spawnSync(process.execPath, [entry, ...args], {
        cwd: root,
        env,
        stdio: 'inherit',
        ...options,
      })
    : spawnSync(command, args, {
        cwd: root,
        env,
        stdio: 'inherit',
        shell: process.platform === 'win32' && command === 'pnpm',
        ...options,
      });
  if (r.status !== 0) fail(`"${command} ${args.join(' ')}" failed (exit ${r.status}).`);
}

function capture(command, args) {
  const r = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) fail(`"${command} ${args.join(' ')}" failed:\n${r.stderr}`);
  return r.stdout;
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

// --- version: one place -------------------------------------------------------------------------
const pkg = readJson(join(launcher, 'package.json'));
const tauriConf = readJson(join(tauriDir, 'tauri.conf.json'));
const problems = versionProblems({
  packageVersion: pkg.version,
  tauriVersion: tauriConf.version,
  cargoToml: readFileSync(join(tauriDir, 'Cargo.toml'), 'utf8'),
});
if (problems.length > 0) fail(`the version is not in one place:\n  ${problems.join('\n  ')}`);
const version = pkg.version;
const names = artefactNames(version);
console.log(`${PRODUCT} ${version}`);

// --- checks -------------------------------------------------------------------------------------
if (!process.argv.includes('--skip-checks')) {
  // `build` comes before the Rust checks: Tauri embeds the built page (apps/launcher/dist).
  for (const script of ['lint', 'typecheck', 'test', 'build', 'lint:app', 'test:app']) {
    step(`check: ${script}`);
    run('pnpm', [script]);
  }
}

// --- notices and build --------------------------------------------------------------------------
step('THIRD-PARTY.md');
run(process.execPath, [join(root, 'scripts/third-party.mjs')]);

// The updater is compiled in only when the config names a key and an endpoint (docs/release.md);
// then the installer must be signed too. `createUpdaterArtifacts` is not in tauri.conf.json (the
// Tauri CLI would then demand the private key for every build, even a local one): it is added here,
// through a config override, only for a signed build.
const updater = tauriConf.plugins?.updater;
const updaterOn = Boolean(updater?.pubkey?.trim()) && (updater?.endpoints?.length ?? 0) > 0;
if (updaterOn && !process.env.TAURI_SIGNING_PRIVATE_KEY) {
  fail('the updater is configured: set TAURI_SIGNING_PRIVATE_KEY (see docs/release.md).');
}
if (!updaterOn) {
  console.log(
    'Unsigned build: plugins.updater.pubkey is empty, so the updater is not compiled in and no latest.json is made (docs/release.md).',
  );
}
step(`release build and NSIS installer${updaterOn ? ' (with the updater)' : ''}`);
const overridePath = join(mkdtempSync(join(tmpdir(), 'zrak-release-')), 'updater.conf.json');
if (updaterOn) {
  writeFileSync(overridePath, JSON.stringify({ bundle: { createUpdaterArtifacts: true } }));
}
run('pnpm', [
  '--filter',
  '@asci/launcher',
  'tauri',
  'build',
  '--bundles',
  'nsis',
  ...(updaterOn ? ['--features', 'updater', '--config', overridePath] : []),
]);

// --- artefacts ----------------------------------------------------------------------------------
const targetDir = JSON.parse(
  capture('cargo', [
    'metadata',
    '--format-version',
    '1',
    '--no-deps',
    '--manifest-path',
    join(tauriDir, 'Cargo.toml'),
  ]),
).target_directory;
const releaseDir = join(targetDir, 'release');
const exe = join(releaseDir, `${PRODUCT}.exe`);
const builtInstaller = join(releaseDir, 'bundle', 'nsis', names.installer);
for (const file of [exe, builtInstaller]) {
  if (!existsSync(file)) fail(`expected build output not found: ${file}`);
}

const out = join(targetDir, 'release-artifacts', version);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

step('portable archive');
const staging = join(out, names.portableFolder);
mkdirSync(staging);
copyFileSync(exe, join(staging, `${PRODUCT}.exe`));
copyFileSync(join(root, 'THIRD-PARTY.md'), join(staging, 'THIRD-PARTY.md'));
copyFileSync(join(root, 'LICENSE'), join(staging, 'LICENSE'));
writeFileSync(join(staging, 'README.txt'), portableReadme(version));
const zip = join(out, names.portableZip);
// Windows ships bsdtar as System32\tar.exe; `-a` picks the zip format from the extension. The full
// path matters: another tar earlier on PATH (Git for Windows) reads "C:" as a remote host.
const tar = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe');
run(tar, ['-a', '-c', '-f', zip, '-C', out, names.portableFolder]);
rmSync(staging, { recursive: true, force: true });

const installer = join(out, names.installer);
copyFileSync(builtInstaller, installer);
const files = [installer, zip];

// --- update manifest (only when the updater is switched on and the build was signed) ------------
const sigFile = `${builtInstaller}.sig`;
const base = process.env.ZRAK_UPDATE_BASE_URL;
if (updaterOn && !existsSync(sigFile)) fail(`the signature was not produced: ${sigFile}`);
if (existsSync(sigFile) && base) {
  const manifest = latestJson({
    version,
    notes: process.env.ZRAK_RELEASE_NOTES ?? `${PRODUCT} ${version}`,
    date: new Date(),
    signature: readFileSync(sigFile, 'utf8'),
    url: joinUrl(base, names.installer),
  });
  const latest = join(out, 'latest.json');
  writeFileSync(latest, `${JSON.stringify(manifest, null, 2)}\n`);
  copyFileSync(sigFile, join(out, names.signature));
  files.push(latest, join(out, names.signature));
} else {
  console.log(
    updaterOn
      ? 'latest.json skipped: set ZRAK_UPDATE_BASE_URL to the folder the installer will be downloaded from (docs/release.md).'
      : 'latest.json skipped: this build is unsigned (no updater key), so there is nothing to announce.',
  );
}

const sums = files
  .filter((f) => !f.endsWith('latest.json') && !f.endsWith('.sig'))
  .map((f) => sumLine(sha256(f), f.split(/[\\/]/).pop()));
writeFileSync(join(out, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);

step('artefacts');
for (const file of files) {
  const size = statSync(file).size;
  console.log(`${file}\n  ${megabytes(size)} (${size} bytes)\n  SHA-256 ${sha256(file)}`);
}
console.log(`\nSums file: ${join(out, 'SHA256SUMS.txt')}`);
// A CI step reads these to find what to attach to the release.
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, [`dir=${out}`, `version=${version}`, ''].join(EOL));
}
console.log('Nothing was uploaded, tagged or published.');
