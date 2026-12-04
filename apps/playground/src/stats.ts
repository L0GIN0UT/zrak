/** Rolling frame-time statistics over a time window, backed by preallocated ring buffers. */
export class FrameStats {
  private readonly stamps: Float64Array;
  private readonly deltas: Float64Array;
  private head = 0;
  private size = 0;

  constructor(
    private readonly windowMs = 2000,
    capacity = 1024,
  ) {
    this.stamps = new Float64Array(capacity);
    this.deltas = new Float64Array(capacity);
  }

  /** Records a frame that ended at `nowMs` and took `deltaMs` since the previous one. */
  push(nowMs: number, deltaMs: number): void {
    this.stamps[this.head] = nowMs;
    this.deltas[this.head] = deltaMs;
    this.head = (this.head + 1) % this.stamps.length;
    if (this.size < this.stamps.length) this.size++;
  }

  /** Average and worst frame time (ms) and FPS over the window ending at `nowMs`. */
  summary(nowMs: number): { fps: number; avgMs: number; worstMs: number; frames: number } {
    const cap = this.stamps.length;
    let sum = 0;
    let worst = 0;
    let frames = 0;
    for (let n = 0; n < this.size; n++) {
      const idx = (this.head - 1 - n + cap * 2) % cap;
      if (nowMs - (this.stamps[idx] ?? 0) > this.windowMs) break;
      const d = this.deltas[idx] ?? 0;
      sum += d;
      if (d > worst) worst = d;
      frames++;
    }
    const avgMs = frames > 0 ? sum / frames : 0;
    return { fps: avgMs > 0 ? 1000 / avgMs : 0, avgMs, worstMs: worst, frames };
  }
}
