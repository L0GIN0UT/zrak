import { describe, expect, it, vi } from 'vitest';
import { SharedRing, type SharedBufferEvent, type WebviewLike } from './shm-ring';

function fakeWebview() {
  let listener: ((e: SharedBufferEvent) => void) | null = null;
  const released: ArrayBuffer[] = [];
  const wv: WebviewLike = {
    addEventListener: (_t, cb) => {
      listener = cb;
    },
    removeEventListener: () => {
      listener = null;
    },
    releaseBuffer: (b) => released.push(b),
  };
  const post = (session: number, kind: 'src' | 'sink', slot: number, bytes = 8): ArrayBuffer => {
    const buf = new ArrayBuffer(bytes);
    listener?.({ additionalData: { session, kind, slot }, getBuffer: () => buf });
    return buf;
  };
  return { wv, post, released };
}

describe('SharedRing', () => {
  it('collects the buffers of a session that arrived before take', async () => {
    const { wv, post } = fakeWebview();
    const ring = new SharedRing(wv);
    for (let i = 0; i < 4; i++) post(1, 'src', i);
    post(1, 'sink', 0);
    post(1, 'sink', 1);
    const b = await ring.take(1, 4, 2, 100);
    expect(b.src).toHaveLength(4);
    expect(b.sink).toHaveLength(2);
  });

  it('waits for buffers that arrive after take, and keeps sessions apart', async () => {
    const { wv, post } = fakeWebview();
    const ring = new SharedRing(wv);
    const p = ring.take(2, 1, 1, 1000);
    post(1, 'src', 0); // a stale session
    post(2, 'src', 0);
    post(2, 'sink', 0);
    const b = await p;
    expect(b.src).toHaveLength(1);
  });

  it('times out and releases what did arrive', async () => {
    vi.useFakeTimers();
    const { wv, post, released } = fakeWebview();
    const ring = new SharedRing(wv);
    const raw = post(3, 'src', 0);
    const p = ring.take(3, 4, 2, 50);
    const settled = expect(p).rejects.toThrow(/not received/);
    await vi.advanceTimersByTimeAsync(60);
    await settled;
    expect(released).toContain(raw);
    vi.useRealTimers();
  });

  it('release gives every buffer of the session back exactly once', async () => {
    const { wv, post, released } = fakeWebview();
    const ring = new SharedRing(wv);
    post(4, 'src', 0);
    post(4, 'sink', 0);
    const b = await ring.take(4, 1, 1);
    b.release();
    b.release();
    expect(released).toHaveLength(2);
  });

  it('drops leftovers of an older failed session when the next one is taken', async () => {
    const { wv, post, released } = fakeWebview();
    const ring = new SharedRing(wv);
    const stale = post(5, 'src', 0);
    post(6, 'src', 0);
    post(6, 'sink', 0);
    await ring.take(6, 1, 1);
    expect(released).toContain(stale);
  });
});
