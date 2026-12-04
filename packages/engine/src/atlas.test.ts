import { describe, expect, it } from 'vitest';
import { faceMatches } from './atlas';

const face = (family: string, weight: string, status = 'loaded') => ({ family, weight, status });

describe('faceMatches', () => {
  const font = { family: '"JetBrains Mono"', weight: 700 };
  it('requires a loaded face of the same family and weight', () => {
    expect(faceMatches(face('JetBrains Mono', '700'), font)).toBe(true);
    expect(faceMatches(face('"JetBrains Mono"', '700'), font)).toBe(true);
    expect(faceMatches(face('JetBrains Mono', '400'), font)).toBe(false);
    expect(faceMatches(face('Other', '700'), font)).toBe(false);
    expect(faceMatches(face('JetBrains Mono', '700', 'unloaded'), font)).toBe(false);
  });
  it('understands weight ranges and keywords', () => {
    expect(faceMatches(face('JetBrains Mono', '100 800'), font)).toBe(true);
    expect(faceMatches(face('JetBrains Mono', 'normal'), { family: 'JetBrains Mono' })).toBe(true);
    expect(faceMatches(face('JetBrains Mono', 'bold'), font)).toBe(true);
  });
});
