import { afterEach, describe, expect, it, vi } from 'vitest';
import { SandboxScene } from './host';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SandboxScene', () => {
  it('puts its frame on the body, out of every picture the page moves', () => {
    const added: unknown[] = [];
    const frame = { style: {}, setAttribute: vi.fn(), addEventListener: vi.fn(), remove: vi.fn() };
    vi.stubGlobal('document', {
      createElement: () => frame,
      body: { append: (node: unknown) => added.push(node) },
    });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const scene = new SandboxScene({ reacts: [], now: () => 0 });
    scene.start('', 1).catch(() => undefined);
    expect(added).toEqual([frame]);
    scene.dispose();
    expect(frame.remove).toHaveBeenCalled();
  });
});
