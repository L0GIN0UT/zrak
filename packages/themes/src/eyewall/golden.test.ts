import { describe, expect, it } from 'vitest';
import { frameDigest, type GoldenFrame } from '../common/golden.testing';
import { eyewallTheme, EYEWALL_SCRIPTS } from './index';

/** Recorded frames of the accepted look; re-take them only for a deliberate look change. */
const GOLDEN: readonly GoldenFrame[] = [
  ['rest', 2, 168, 74, 7, '53ba7b491b975299'],
  ['sweep', 1.8, 168, 74, 7, '1cf3ac5c77ad6751'],
  ['click', 2.1, 168, 74, 7, '8e8aa2ca279dbf4e'],
  ['click', 3, 168, 74, 7, 'a89d7d25e8363253'],
  ['idle', 45, 168, 74, 7, '751dd5bf50056bae'],
  ['typing', 4, 84, 37, 3, '12400930b9fa968a'],
  ['music', 2.05, 168, 74, 7, '9857105df12f57cb'],
  ['night', 20, 168, 74, 7, '3a16824786891f4d'],
];

describe('eyewall: golden frames', () => {
  it.each(GOLDEN)('%s t=%s %sx%s seed %s', (script, t, cols, rows, seed, digest) => {
    expect(frameDigest(eyewallTheme, EYEWALL_SCRIPTS[script]!, seed, t, { cols, rows })).toBe(
      digest,
    );
  });
});
