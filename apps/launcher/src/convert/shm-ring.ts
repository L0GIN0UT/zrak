/**
 * Page side of the shared-memory frame transport (Rust side: `src-tauri/src/shm.rs`).
 *
 * Rust creates the buffers of one export session and posts each one to the page with
 * `{"session":n,"kind":"src"|"sink","slot":i}`. They can arrive before the `start` command has
 * returned, so the ring listens for the whole life of the page and `take` waits for one session's
 * buffers. Buffers of a session nobody takes (a start that failed half way) are released at once.
 */

export interface SharedBufferEvent {
  additionalData: { session: number; kind: 'src' | 'sink'; slot: number };
  getBuffer(): ArrayBuffer;
}

/** The part of `window.chrome.webview` this module uses. */
export interface WebviewLike {
  addEventListener(type: 'sharedbufferreceived', cb: (e: SharedBufferEvent) => void): void;
  removeEventListener(type: 'sharedbufferreceived', cb: (e: SharedBufferEvent) => void): void;
  releaseBuffer(buffer: ArrayBuffer): void;
}

export interface SessionBuffers {
  src: Uint8Array[];
  sink: Uint8Array[];
  /** Gives the mappings back to WebView2 (the memory is freed when Rust has closed its side too). */
  release(): void;
}

interface Partial_ {
  src: Array<{ view: Uint8Array; raw: ArrayBuffer }>;
  sink: Array<{ view: Uint8Array; raw: ArrayBuffer }>;
}

interface Waiter {
  src: number;
  sink: number;
  resolve: (b: SessionBuffers) => void;
}

export function chromeWebview(): WebviewLike {
  const wv = (window as unknown as { chrome?: { webview?: WebviewLike } }).chrome?.webview;
  if (!wv) throw new Error('shared-memory: chrome.webview is not available');
  return wv;
}

export class SharedRing {
  private readonly sessions = new Map<number, Partial_>();
  private readonly waiters = new Map<number, Waiter>();
  private readonly onBuffer = (e: SharedBufferEvent): void => {
    const { session, kind, slot } = e.additionalData;
    let entry = this.sessions.get(session);
    if (!entry) {
      entry = { src: [], sink: [] };
      this.sessions.set(session, entry);
    }
    const raw = e.getBuffer();
    entry[kind][slot] = { view: new Uint8Array(raw), raw };
    this.check(session);
  };

  constructor(private readonly wv: WebviewLike) {
    wv.addEventListener('sharedbufferreceived', this.onBuffer);
  }

  dispose(): void {
    this.wv.removeEventListener('sharedbufferreceived', this.onBuffer);
    for (const id of [...this.sessions.keys()]) this.drop(id);
  }

  private count(list: unknown[]): number {
    let n = 0;
    for (const x of list) if (x) n++;
    return n;
  }

  private drop(session: number): void {
    const entry = this.sessions.get(session);
    this.sessions.delete(session);
    if (!entry) return;
    for (const b of [...entry.src, ...entry.sink]) {
      if (b) {
        try {
          this.wv.releaseBuffer(b.raw);
        } catch {
          // Already released: nothing to give back.
        }
      }
    }
  }

  private check(session: number): void {
    const w = this.waiters.get(session);
    const entry = this.sessions.get(session);
    if (!w || !entry) return;
    if (this.count(entry.src) < w.src || this.count(entry.sink) < w.sink) return;
    this.waiters.delete(session);
    w.resolve({
      src: entry.src.map((b) => b.view),
      sink: entry.sink.map((b) => b.view),
      release: () => this.drop(session),
    });
  }

  /** Waits until all `srcSlots + sinkSlots` buffers of `session` have arrived. */
  take(
    session: number,
    srcSlots: number,
    sinkSlots: number,
    timeoutMs = 10_000,
  ): Promise<SessionBuffers> {
    // Leftovers of other sessions (a failed start) must not accumulate.
    for (const id of [...this.sessions.keys()]) {
      if (id !== session && !this.waiters.has(id) && id < session) this.drop(id);
    }
    return new Promise<SessionBuffers>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(session);
        this.drop(session);
        reject(new Error('shared-memory: the shared buffers were not received'));
      }, timeoutMs);
      this.waiters.set(session, {
        src: srcSlots,
        sink: sinkSlots,
        resolve: (b) => {
          clearTimeout(timer);
          resolve(b);
        },
      });
      this.check(session);
    });
  }
}
