import { describe, expect, it } from 'vitest';
import {
  cell,
  copyrightLines,
  flattenPnpmLicenses,
  groupLicenceTexts,
  licenceBody,
  shippedCrates,
} from './lib/third-party.mjs';

const pkg = (id, name) => ({ id, name, version: '1.0.0' });

describe('which crates ship', () => {
  it('follows normal dependencies only, from the root', () => {
    const metadata = {
      packages: [
        pkg('r', 'root'),
        pkg('a', 'a'),
        pkg('b', 'b'),
        pkg('build', 'buildtool'),
        pkg('dev', 'devtool'),
      ],
      resolve: {
        root: 'r',
        nodes: [
          {
            id: 'r',
            deps: [
              { pkg: 'a', dep_kinds: [{ kind: null }] },
              { pkg: 'build', dep_kinds: [{ kind: 'build' }] },
              { pkg: 'dev', dep_kinds: [{ kind: 'dev' }] },
            ],
          },
          { id: 'a', deps: [{ pkg: 'b', dep_kinds: [{ kind: 'build' }, { kind: null }] }] },
          { id: 'b', deps: [] },
          { id: 'build', deps: [] },
          { id: 'dev', deps: [] },
        ],
      },
    };
    expect(shippedCrates(metadata).map((p) => p.name)).toEqual(['a', 'b']);
  });
});

describe('licence texts', () => {
  const mit = (who) => `MIT License\n\nCopyright (c) ${who}\n\nPermission is hereby granted.\n`;

  it('reads copyright lines and compares texts without them', () => {
    expect(copyrightLines(mit('2020 A'))).toEqual(['Copyright (c) 2020 A']);
    expect(licenceBody(mit('2020 A'))).toBe(licenceBody(mit('2021 B')));
    expect(licenceBody(mit('x'))).not.toMatch(/Copyright/);
  });

  it('lists each distinct text once with everyone who uses it', () => {
    const groups = groupLicenceTexts([
      { name: 'a', version: '1', texts: [mit('A')] },
      { name: 'b', version: '2', texts: [mit('B'), 'Other licence\n'] },
      { name: 'c', version: '3', texts: [] },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].users).toEqual(['a 1', 'b 2']);
    expect(groups[1].users).toEqual(['b 2']);
  });
});

describe('tables', () => {
  it('keeps a cell on one line without breaking the table', () => {
    expect(cell('a | b\n c')).toBe('a \\| b c');
    expect(cell(undefined)).toBe('');
  });

  it('flattens the pnpm licence listing by name', () => {
    const rows = flattenPnpmLicenses({
      MIT: [{ name: 'z', versions: ['1'], paths: ['/z'], license: 'MIT' }],
      'OFL-1.1': [{ name: 'f', versions: ['2', '3'], paths: ['/f2', '/f3'], license: 'OFL-1.1' }],
    });
    expect(rows.map((r) => `${r.name}@${r.version}:${r.path}`)).toEqual([
      'f@2:/f2',
      'f@3:/f3',
      'z@1:/z',
    ]);
  });
});
