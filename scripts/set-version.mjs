/* global process, console */
// Sets the app version in the one place it is edited (apps/launcher/package.json) and keeps the
// copies that must agree with it: src-tauri/Cargo.toml and the asci-launcher entry of Cargo.lock.
// tauri.conf.json points at package.json, so it needs no edit.
//
//   node scripts/set-version.mjs v0.2.0     (a git tag, with or without the leading v)
//   node scripts/set-version.mjs 0.2.0
//   node scripts/set-version.mjs --check    (only verify that the three agree)
//
// The release workflow runs it with the tag name; locally it is the way to bump a version.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cargoVersion,
  versionFromTag,
  versionProblems,
  withCargoVersion,
  withLockVersion,
  withPackageVersion,
} from './lib/release.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = join(root, 'apps/launcher/package.json');
const tomlPath = join(root, 'apps/launcher/src-tauri/Cargo.toml');
const lockPath = join(root, 'apps/launcher/src-tauri/Cargo.lock');
const confPath = join(root, 'apps/launcher/src-tauri/tauri.conf.json');

const arg = process.argv[2];
if (!arg) {
  console.error('usage: node scripts/set-version.mjs <v1.2.3 | 1.2.3 | --check>');
  process.exit(2);
}

const read = (p) => readFileSync(p, 'utf8');
function report() {
  const pkg = JSON.parse(read(pkgPath));
  const problems = versionProblems({
    packageVersion: pkg.version,
    tauriVersion: JSON.parse(read(confPath)).version,
    cargoToml: read(tomlPath),
  });
  return { version: pkg.version, problems };
}

if (arg !== '--check') {
  const version = versionFromTag(arg);
  if (!version) {
    console.error(`"${arg}" is not a version: expected v1.2.3 or 1.2.3 (optionally -rc.1).`);
    process.exit(2);
  }
  writeFileSync(pkgPath, withPackageVersion(read(pkgPath), version));
  writeFileSync(tomlPath, withCargoVersion(read(tomlPath), version));
  const lock = read(lockPath);
  const next = withLockVersion(lock, 'asci-launcher', version);
  if (next === lock && !lock.includes(`name = "asci-launcher"\nversion = "${version}"`)) {
    // Not fatal: cargo rewrites the lock itself on the next build.
    console.warn('Cargo.lock: the asci-launcher entry was not found; cargo will update it.');
  }
  writeFileSync(lockPath, next);
}

const { version, problems } = report();
if (problems.length > 0) {
  console.error(`the version is not in one place:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `version ${version} (package.json, Cargo.toml, tauri.conf.json agree; Cargo.toml says ${cargoVersion(read(tomlPath))})`,
);
