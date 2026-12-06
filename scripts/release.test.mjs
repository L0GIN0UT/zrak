import { describe, expect, it } from 'vitest';
import {
  artefactNames,
  cargoVersion,
  joinUrl,
  latestJson,
  portableReadme,
  sumLine,
  isPrerelease,
  versionFromTag,
  versionProblems,
  withCargoVersion,
  withLockVersion,
  withPackageVersion,
} from './lib/release.mjs';

const toml = '[package]\nname = "x"\nversion = "0.1.0"\n\n[lib]\nname = "y"\nversion = "9.9.9"\n';

describe('release names and versions', () => {
  it('names the installer and the archive after the product and version', () => {
    expect(artefactNames('0.1.0')).toEqual({
      installer: 'Zrak_0.1.0_x64-setup.exe',
      signature: 'Zrak_0.1.0_x64-setup.exe.sig',
      portableFolder: 'Zrak-0.1.0-portable',
      portableZip: 'Zrak-0.1.0-portable-x64.zip',
    });
  });

  it('reads the version of the package table only', () => {
    expect(cargoVersion(toml)).toBe('0.1.0');
    expect(cargoVersion('[lib]\nname = "y"\n')).toBeNull();
  });

  it('accepts one version in one place and names every drift', () => {
    const ok = { packageVersion: '0.1.0', tauriVersion: '../package.json', cargoToml: toml };
    expect(versionProblems(ok)).toEqual([]);
    expect(versionProblems({ ...ok, tauriVersion: '0.1.0' })).toEqual([]);
    expect(versionProblems({ ...ok, tauriVersion: '0.0.0' })).toHaveLength(1);
    expect(versionProblems({ ...ok, packageVersion: '0.2.0' })[0]).toMatch(/Cargo.toml/);
    expect(versionProblems({ ...ok, packageVersion: 'v1' }).length).toBeGreaterThan(0);
  });
});

describe('update manifest', () => {
  it('has the shape the updater reads', () => {
    const json = latestJson({
      version: '0.2.0',
      notes: 'n',
      date: new Date('2026-12-06T10:00:00Z'),
      signature: 'SIG\n',
      url: joinUrl('https://example.org/dl/', 'Zrak_0.2.0_x64-setup.exe'),
    });
    expect(json).toEqual({
      version: '0.2.0',
      notes: 'n',
      pub_date: '2026-12-06T10:00:00.000Z',
      platforms: {
        'windows-x86_64': {
          signature: 'SIG',
          url: 'https://example.org/dl/Zrak_0.2.0_x64-setup.exe',
        },
      },
    });
  });

  it('writes sums in the sha256sum format and a portable note that is honest about needs', () => {
    expect(sumLine('ab12', 'a.zip')).toBe('ab12  a.zip');
    const note = portableReadme('0.1.0');
    expect(note).toMatch(/WebView2/);
    expect(note).toMatch(/ffmpeg/);
    expect(note).toMatch(/dev\.zrak\.app/);
  });
});

describe('version from a git tag', () => {
  it('accepts v-prefixed and bare semantic versions and rejects everything else', () => {
    expect(versionFromTag('v0.2.0')).toBe('0.2.0');
    expect(versionFromTag('1.10.3')).toBe('1.10.3');
    expect(versionFromTag('v1.0.0-rc.1')).toBe('1.0.0-rc.1');
    for (const bad of ['v1', 'v1.2', 'latest', 'v1.2.3.4', 'refs/tags/v1.2.3', '', undefined]) {
      expect(versionFromTag(bad)).toBeNull();
    }
    expect(isPrerelease('1.0.0-rc.1')).toBe(true);
    expect(isPrerelease('1.0.0')).toBe(false);
  });

  it('rewrites only the app version in package.json, Cargo.toml and Cargo.lock', () => {
    const pkg = JSON.stringify(
      { name: '@asci/launcher', version: '0.1.0', dependencies: { v: '1.0.0' } },
      null,
      2,
    );
    expect(withPackageVersion(pkg, '0.2.0')).toContain('"version": "0.2.0"');
    expect(withPackageVersion(pkg, '0.2.0')).toContain('"v": "1.0.0"');
    const next = withCargoVersion(toml, '0.2.0');
    expect(cargoVersion(next)).toBe('0.2.0');
    expect(next).toContain('version = "9.9.9"');
    const lock = [
      '[[package]]',
      'name = "other"',
      'version = "1.0.0"',
      '',
      '[[package]]',
      'name = "asci-launcher"',
      'version = "0.1.0"',
      '',
    ].join('\n');
    const locked = withLockVersion(lock, 'asci-launcher', '0.2.0');
    expect(locked).toContain('name = "asci-launcher"\nversion = "0.2.0"');
    expect(locked).toContain('name = "other"\nversion = "1.0.0"');
  });
});
