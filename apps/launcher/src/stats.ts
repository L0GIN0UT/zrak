/** Rolling frame-time window: frames within the last `windowMs` of timestamps. */
export class FrameWindow {
  private stamps: number[] = [];

  constructor(private readonly windowMs: number) {}

  push(nowMs: number): void {
    this.stamps.push(nowMs);
    this.prune(nowMs);
  }

  /** Forgets frames older than the window; call it with the current time so a stalled loop reads as 0 FPS. */
  prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    let drop = 0;
    while (drop < this.stamps.length && (this.stamps[drop] ?? 0) < cutoff) drop++;
    if (drop > 0) this.stamps.splice(0, drop);
  }

  /** Forgets every frame, e.g. when the loop resumes after a pause. */
  reset(): void {
    this.stamps = [];
  }

  /** Average FPS, 1 % low FPS and frame-time numbers for the frames currently in the window. */
  summary(): { fps: number; low1: number; avgMs: number; worstMs: number } {
    const n = this.stamps.length - 1;
    if (n < 1) return { fps: 0, low1: 0, avgMs: 0, worstMs: 0 };
    const deltas: number[] = [];
    for (let i = 1; i < this.stamps.length; i++) {
      deltas.push((this.stamps[i] ?? 0) - (this.stamps[i - 1] ?? 0));
    }
    const span = (this.stamps[n] ?? 0) - (this.stamps[0] ?? 0);
    const avgMs = span / n;
    const sorted = [...deltas].sort((a, b) => a - b);
    const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] ?? avgMs;
    return {
      fps: avgMs > 0 ? 1000 / avgMs : 0,
      low1: p99 > 0 ? 1000 / p99 : 0,
      avgMs,
      worstMs: sorted[sorted.length - 1] ?? 0,
    };
  }
}
