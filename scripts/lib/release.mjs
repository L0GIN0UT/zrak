// Pure helpers behind `scripts/release.mjs`: names, version checks, the update manifest and the
// portable archive's note. No file system, no processes (tested in `scripts/release.test.mjs`).

/** The product name; the installed program is `<PRODUCT>.exe`. */
export const PRODUCT = 'Zrak';

/** File names the bundler and this script produce for `version` (x64 Windows). */
export function artefactNames(version) {
  return {
    installer: `${PRODUCT}_${version}_x64-setup.exe`,
    signature: `${PRODUCT}_${version}_x64-setup.exe.sig`,
    portableFolder: `${PRODUCT}-${version}-portable`,
    portableZip: `${PRODUCT}-${version}-portable-x64.zip`,
  };
}

/** The `version` of a Cargo.toml `[package]` table, or null. */
export function cargoVersion(toml) {
  const pkg = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml);
  const m = pkg ? /^version\s*=\s*"([^"]+)"/m.exec(pkg[1]) : null;
  return m ? m[1] : null;
}

/**
 * Checks that the version is edited in one place: `apps/launcher/package.json`. The Tauri config
 * must point at it (or repeat it) and Cargo.toml must equal it. Returns a list of problems.
 */
export function versionProblems({ packageVersion, tauriVersion, cargoToml }) {
  const problems = [];
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(packageVersion ?? '')) {
    problems.push(`apps/launcher/package.json: "${packageVersion}" is not a semantic version`);
  }
  if (tauriVersion !== '../package.json' && tauriVersion !== packageVersion) {
    problems.push(
      `tauri.conf.json version is "${tauriVersion}": it must be "../package.json" (the one place)`,
    );
  }
  const cargo = cargoVersion(cargoToml);
  if (cargo !== packageVersion) {
    problems.push(`Cargo.toml version is "${cargo}", package.json says "${packageVersion}"`);
  }
  return problems;
}

/**
 * The static update manifest the updater reads (`latest.json`): version, notes, date and, per
 * platform, the installer URL and the content of its `.sig` file.
 */
export function latestJson({ version, notes, date, signature, url }) {
  return {
    version,
    notes,
    pub_date: date.toISOString(),
    platforms: {
      'windows-x86_64': { signature: signature.trim(), url },
    },
  };
}

/** `<base>/<file>` with exactly one slash between the two. */
export function joinUrl(base, file) {
  return `${base.replace(/\/+$/, '')}/${encodeURIComponent(file)}`;
}

/** A line of `SHA256SUMS.txt` (the format `sha256sum -c` reads). */
export function sumLine(hash, file) {
  return `${hash}  ${file}`;
}

/** The note inside the portable archive: what it is and what it needs. */
export function portableReadme(version) {
  return [
    `${PRODUCT} ${version} (portable)`,
    '',
    `Run ${PRODUCT}.exe. Nothing is installed: no shortcuts, no uninstaller. Settings and the`,
    'library are kept in your user profile (%APPDATA%\\dev.zrak.app); delete that folder to remove',
    'them. "Start with Windows" writes one value in your user Run key; switch it off in Settings',
    'before deleting the program.',
    '',
    'Needs the Microsoft Edge WebView2 Runtime (part of Windows 10/11).',
    'Exporting needs ffmpeg and ffprobe, which are not included: the converter can download them',
    'after you agree (kept in the data folder above), or you can point it at your own copy.',
    '',
    'THIRD-PARTY.md lists the components used and their licenses. LICENSE is the MIT license of',
    `${PRODUCT} itself.`,
    '',
  ].join('\r\n');
}

/** Human size: 12.3 MB. */
export function megabytes(bytes) {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/**
 * The version a git tag names: `v1.2.3` or `1.2.3` (a pre-release suffix such as `-rc.1` is kept).
 * Returns null when the text is not a semantic version, so a stray tag never reaches a build.
 */
export function versionFromTag(tag) {
  const m = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec((tag ?? '').trim());
  return m ? m[1] : null;
}

/** `package.json` text with its top-level "version" replaced (everything else is left as is). */
export function withPackageVersion(json, version) {
  return json.replace(/^(\s*"version"\s*:\s*)"[^"]*"/m, `$1"${version}"`);
}

/** Cargo.toml text with the `version` of its `[package]` table replaced. */
export function withCargoVersion(toml, version) {
  return toml.replace(
    /^(\[package\]\s*$[\s\S]*?^version\s*=\s*)"[^"]*"/m,
    (_, head) => `${head}"${version}"`,
  );
}

/** Cargo.lock text with the version of the `name` package entry replaced. */
export function withLockVersion(lock, name, version) {
  // Line by line: a `name = "<name>"` line is followed by its `version = "..."` line.
  const lines = lock.split('\n');
  const at = lines.findIndex((l) => l.trimEnd() === `name = "${name}"`);
  if (at < 0 || !/^version = "[^"]*"/.test(lines[at + 1] ?? '')) return lock;
  const eol = lines[at + 1].endsWith('\r') ? '\r' : '';
  lines[at + 1] = `version = "${version}"${eol}`;
  return lines.join('\n');
}

/** Whether a version is a pre-release (`0.2.0-rc.1`): the GitHub release is marked accordingly. */
export function isPrerelease(version) {
  return version.includes('-');
}
