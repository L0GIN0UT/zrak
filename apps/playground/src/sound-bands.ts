/**
 * Playground audio helpers. The pure part, `reduceToBands`, turns an analyser spectrum into the
 * `AUDIO_BANDS` log-spaced bands a theme expects; `createAudioFile` plays a LOCAL file chosen by the
 * user through WebAudio and feeds the reduction. No microphone, no network, nothing is stored.
 */

/** Lowest and highest band edge (Hz). */
export const BAND_MIN_HZ = 40;
export const BAND_MAX_HZ = 16000;

/**
 * Reduces linear-frequency bins (`AnalyserNode.getByteFrequencyData` style, 0..255, bin `i` at
 * `i * sampleRate / fftSize` Hz) to `out.length` bands, log-spaced from `BAND_MIN_HZ` to
 * `min(BAND_MAX_HZ, Nyquist)`. A band takes the loudest bin it covers (at least the bin nearest its
 * centre), `floor` (0..1 of full scale) is the silence level that maps to 0 and the rest is stretched
 * to 1. Pure: same input, same output; allocates nothing.
 */
export function reduceToBands(
  bins: ArrayLike<number>,
  sampleRate: number,
  fftSize: number,
  out: { length: number; [i: number]: number },
  floor = 0.3,
): void {
  const n = out.length;
  const binHz = sampleRate / fftSize;
  const top = Math.min(BAND_MAX_HZ, sampleRate / 2);
  const ratio = top / BAND_MIN_HZ;
  const span = Math.max(1e-6, 1 - floor);
  for (let b = 0; b < n; b++) {
    const f0 = BAND_MIN_HZ * Math.pow(ratio, b / n);
    const f1 = BAND_MIN_HZ * Math.pow(ratio, (b + 1) / n);
    const last = bins.length - 1;
    let i0 = Math.min(last, Math.max(0, Math.round(f0 / binHz)));
    let i1 = Math.min(last, Math.max(0, Math.round(f1 / binHz)));
    if (i1 < i0) [i0, i1] = [i1, i0];
    if (i1 === i0) {
      const centre = Math.min(last, Math.max(0, Math.round(Math.sqrt(f0 * f1) / binHz)));
      i0 = i1 = centre;
    }
    let peak = 0;
    for (let i = i0; i <= i1; i++) {
      const v = bins[i] as number;
      if (v > peak) peak = v;
    }
    const v = (peak / 255 - floor) / span;
    out[b] = v <= 0 || !Number.isFinite(v) ? 0 : v >= 1 ? 1 : v;
  }
}

export interface AudioFileControl {
  /** The reduced bands (the same array every call; theme hosts must read it right away). */
  readonly bands: Float32Array;
  /** True once a file is playing: `update` then refreshes `bands`. */
  active(): boolean;
  update(): void;
}

/** A small "open audio file" button in the page; the chosen file plays through an analyser. */
export function createAudioFile(parent: HTMLElement, bandCount: number): AudioFileControl {
  const bands = new Float32Array(bandCount);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'open audio file';
  button.title = 'Plays a local file; nothing is uploaded or stored';
  Object.assign(button.style, {
    position: 'fixed',
    top: '40px',
    right: '8px',
    padding: '4px 10px',
    font: '12px/1.4 monospace',
    color: '#fff',
    background: 'rgba(0, 0, 0, 0.6)',
    border: '1px solid #555',
    cursor: 'pointer',
  });
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*';
  input.hidden = true;
  parent.append(button, input);

  let ctx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let bins: Uint8Array<ArrayBuffer> | null = null;
  let element: HTMLAudioElement | null = null;
  let url: string | null = null;
  let live = false;

  button.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    if (!ctx) {
      ctx = new AudioContext();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      analyser.connect(ctx.destination);
      bins = new Uint8Array(analyser.frequencyBinCount);
    }
    if (element) element.pause();
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
    element = new Audio(url);
    element.loop = true;
    ctx.createMediaElementSource(element).connect(analyser as AnalyserNode);
    void ctx.resume();
    void element.play().then(
      () => {
        live = true;
        button.textContent = file.name.length > 28 ? `${file.name.slice(0, 25)}...` : file.name;
      },
      () => {
        live = false;
      },
    );
  });

  return {
    bands,
    active: () => live,
    update: () => {
      if (!live || !analyser || !bins || !ctx) return;
      analyser.getByteFrequencyData(bins);
      reduceToBands(bins, ctx.sampleRate, analyser.fftSize, bands);
    },
  };
}
