import { describe, expect, it } from 'vitest';
import { hasInputFields } from './ipc';

const good = {
  x: 10,
  y: -20,
  left: false,
  right: false,
  middle: false,
  primary: false,
  secondary: false,
  inVirtualScreen: true,
  client: { x: 0, y: 0, width: 100, height: 50 },
  audioPeak: 0.5,
  keyPresses: 3,
};

describe('hasInputFields', () => {
  it('accepts a well-formed sample, with or without a client area', () => {
    expect(hasInputFields(good)).toBe(true);
    expect(hasInputFields({ ...good, client: null })).toBe(true);
  });

  it('rejects non-objects and missing fields', () => {
    for (const v of [null, undefined, 5, 'x', []]) expect(hasInputFields(v)).toBe(false);
    const noClient: Record<string, unknown> = { ...good };
    delete noClient.client;
    expect(hasInputFields(noClient)).toBe(false);
    expect(hasInputFields({ ...good, x: undefined })).toBe(false);
  });

  it('rejects wrong types and out-of-range values', () => {
    expect(hasInputFields({ ...good, x: Number.NaN })).toBe(false);
    expect(hasInputFields({ ...good, y: '3' })).toBe(false);
    expect(hasInputFields({ ...good, audioPeak: 1.5 })).toBe(false);
    expect(hasInputFields({ ...good, audioPeak: -0.1 })).toBe(false);
    expect(hasInputFields({ ...good, audioPeak: Number.NaN })).toBe(false);
    expect(hasInputFields({ ...good, keyPresses: 1.5 })).toBe(false);
    expect(hasInputFields({ ...good, keyPresses: -1 })).toBe(false);
    expect(hasInputFields({ ...good, primary: 1 })).toBe(false);
    expect(hasInputFields({ ...good, inVirtualScreen: 'yes' })).toBe(false);
    expect(hasInputFields({ ...good, client: { x: 0, y: 0, width: 'a', height: 1 } })).toBe(false);
    expect(hasInputFields({ ...good, client: 7 })).toBe(false);
  });
});
