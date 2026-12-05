import type { ExportProgress } from './backend';

/**
 * Turns "the encoder has taken N frames" notes into speed and time left. The speed is measured over
 * the last `windowMs` so that it follows a slow stretch (a busy scene) instead of averaging it away.
 */
export class ProgressMeter {
  private readonly samples: Array<{ t: number; frame: number }> = [];

  constructor(
    private readonly frames: number,
    private readonly windowMs = 3000,
  ) {}

  update(frame: number, bytes: number, nowMs: number): ExportProgress {
    const last = this.samples[this.samples.length - 1];
    if (!last || frame >= last.frame) this.samples.push({ t: nowMs, frame });
    while (this.samples.length > 2 && nowMs - (this.samples[1]?.t ?? nowMs) >= this.windowMs) {
      this.samples.shift();
    }
    const first = this.samples[0];
    const tip = this.samples[this.samples.length - 1];
    let fps = 0;
    if (first && tip && tip.t > first.t)
      fps = ((tip.frame - first.frame) * 1000) / (tip.t - first.t);
    const left = Math.max(0, this.frames - frame);
    const etaSec = fps > 0.01 && frame < this.frames ? left / fps : 0;
    return { frame, frames: this.frames, fps, etaSec, bytes };
  }
}
