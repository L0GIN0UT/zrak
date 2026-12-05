import { smoothstep } from '../math';
import * as C from './constants';
import { lattice } from '../common/noise';

/**
 * The fallback spectrum: when the host supplies no `audioBands`, bands are SYNTHESISED from the one
 * level the theme receives. Same output as a real spectrum (`C.BANDS` energies, low frequency first,
 * about 0..1.2), shaped like sound rather than like a test pattern: energy decays with frequency, a
 * few slowly drifting formant humps carry the sustained part, a beat is a soft-edged broadband
 * burst (strong in the lows) whose tail is the decaying `kick`, hats are a shimmer in the highs.
 * Nothing here is periodic, so no equally spaced stripes appear.
 */
const gauss = (u: number, c: number, w: number): number => Math.exp(-((u - c) * (u - c)) / (w * w));

export function synthBands(
  out: Float32Array,
  lat: Float32Array,
  time: number,
  env: number,
  fast: number,
  slow: number,
  kick: number,
): void {
  const B = C.BANDS;
  const flux = fast > slow ? fast - slow : 0;
  const f1 = 0.1 + 0.16 * lattice(lat, C.LAT, time * 0.07 + 3.1, 1.5);
  const f2 = 0.36 + 0.18 * lattice(lat, C.LAT, time * 0.06 + 8.4, 3.5);
  const f3 = 0.66 + 0.2 * lattice(lat, C.LAT, time * 0.05 + 13.3, 5.5);
  const a1 = 0.45 + 0.55 * lattice(lat, C.LAT, time * 0.5 + 1.7, 7.5);
  const a2 = 0.35 + 0.65 * lattice(lat, C.LAT, time * 0.42 + 21.9, 9.5);
  const a3 = 0.3 + 0.7 * lattice(lat, C.LAT, time * 0.6 + 33.1, 11.5);
  const bed = env + 0.04;
  for (let b = 0; b < B; b++) {
    const u = b / (B - 1);
    const form =
      a1 * gauss(u, f1, 0.09) + 0.8 * a2 * gauss(u, f2, 0.1) + 0.6 * a3 * gauss(u, f3, 0.12);
    const tilt = 0.18 + 0.82 * Math.pow(1 - u, 1.4);
    const sustain = bed * (0.14 + 1.4 * form) * tilt;
    const grain = 0.85 + 0.15 * lattice(lat, C.LAT, u * 7 + 41.3, time * 3 + 17);
    const thump = kick * (1.0 * gauss(u, 0, 0.2) + 0.34 * Math.exp(-2.4 * u)) * grain;
    const shimmer = 0.6 + 0.4 * lattice(lat, C.LAT, u * 16 + 9.7, time * 12 + 5);
    const hat = flux * 1.5 * smoothstep(0.45, 0.95, u) * shimmer;
    const floor =
      C.FLOOR_LO + C.FLOOR_SPAN * lattice(lat, C.LAT, u * 4 + 23.5, time * 0.2 + 3) * tilt;
    const v = floor + sustain + thump + hat;
    out[b] = v > 1.2 ? 1.2 : v;
  }
}
