import { describe, expect, it } from 'vitest';
import { frameDigest, type GoldenFrame } from '../common/golden.testing';
import type { InputScript } from '../types';
import { SERPENT_SCRIPTS, serpentTheme } from './index';

/** A change that is only meant to be faster must keep every digest; a look change updates them. */
const GOLDEN: readonly GoldenFrame[] = [
  ['rest', 3, 168, 74, 1, 'a59519ff24028132'],
  ['click', 3.2, 168, 74, 1, '62f1819b84e1e662'],
  ['typing', 4, 84, 37, 2, '9a21111c0f4f6836'],
  ['night', 6, 168, 74, 1, '81c792b9946d5a5f'],
];

describe('serpent golden frames', { timeout: 60000 }, () => {
  it.each(GOLDEN)('%s at %s s on %sx%s, seed %s', (name, t, cols, rows, seed, digest) => {
    const script = SERPENT_SCRIPTS[name] as InputScript;
    expect(frameDigest(serpentTheme, script, seed, t, { cols, rows })).toBe(digest);
  });
});
