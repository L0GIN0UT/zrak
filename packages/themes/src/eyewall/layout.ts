import { lerp, rand4 } from '../math';
import * as K from './constants';

/** One place in the wall where an eye can be: fixed for the life of a seed. */
export interface Site {
  /** Centre in rows from the middle of the wall (x right, y down). */
  readonly x: number;
  readonly y: number;
  /** 0 large, 1 medium, 2 small. */
  readonly size: number;
  /** Wall rows per design row of the photograph. */
  readonly scale: number;
  /** Half width and half heights of the opening, rows. */
  readonly a: number;
  readonly up: number;
  readonly lo: number;
  readonly cos: number;
  readonly sin: number;
  /** 1, or -1 for the mirrored eye. */
  readonly mirror: number;
  /** Rest opening of the lids. */
  readonly rest: number;
  /** 1 for a bloodshot eye (more veins on the same white); iris brightness, within a few percent. */
  readonly kind: number;
  readonly gain: number;
}

type Draft = { x: number; y: number; size: number; scale: number };

const CANDIDATES = 400;

/** Clearance of two openings in units of their summed radii (1 = just touching). */
function clearance(x: number, y: number, scale: number, o: Draft): number {
  const sum = scale + o.scale;
  const dx = (x - o.x) / (K.EYE_HALF * sum * 1.0 + 0.8);
  const dy = (y - o.y) / (K.EYE_UP * sum * 1.14 + 1.2);
  return Math.sqrt(dx * dx + dy * dy);
}

/** Best-candidate packing at `shrink`; null when some eye cannot be placed without overlap. */
function pack(seed: number, shrink: number): Draft[] | null {
  const out: Draft[] = [];
  let n = 0;
  for (let size = 0; size < K.SIZES.length; size++) {
    const spec = K.SIZES[size] as (typeof K.SIZES)[number];
    for (let j = 0; j < spec.count; j++, n++) {
      const scale = spec.scale * shrink * lerp(0.96, 1.04, rand4(n, 0, seed, K.CH.SHAPE));
      // The large eyes stay whole; the others may be cut by the edge of the frame.
      const spanX = K.HALF_W - K.EYE_HALF * scale * (size === 0 ? 1.05 : 0.55);
      const spanY = K.HALF_H - K.EYE_UP * scale * (size === 0 ? 1.15 : 0.5);
      let best = 0;
      let bx = 0;
      let by = 0;
      for (let k = 0; k < CANDIDATES; k++) {
        const x = (rand4(n, k, seed, K.CH.PLACE) * 2 - 1) * spanX;
        const y = (rand4(n, k + CANDIDATES, seed, K.CH.PLACE) * 2 - 1) * spanY;
        let min = 3;
        for (const o of out) min = Math.min(min, clearance(x, y, scale, o));
        if (min > best) {
          best = min;
          bx = x;
          by = y;
        }
      }
      if (best < 1) return null;
      out.push({ x: bx, y: by, size, scale });
    }
  }
  return out;
}

export function buildSites(seed: number): Site[] {
  let drafts: Draft[] | null = null;
  for (let shrink = 1; drafts === null; shrink *= 0.97) drafts = pack(seed, shrink);
  // Three bloodshot eyes, picked by a seeded score.
  const score = drafts.map((_, i) => rand4(i, 0, seed, K.CH.LOOK));
  const rank = score.map((v) => score.filter((o) => o < v).length);
  return drafts.map((d, i) => {
    const r = (k: number): number => rand4(i, k, seed, K.CH.LOOK);
    const tilt = (r(1) - 0.5) * 0.52;
    const order = rank[i] as number;
    return {
      x: d.x,
      y: d.y,
      size: d.size,
      scale: d.scale,
      a: K.EYE_HALF * d.scale,
      up: K.EYE_UP * d.scale,
      lo: K.EYE_LO * d.scale,
      cos: Math.cos(tilt),
      sin: Math.sin(tilt),
      mirror: r(2) < 0.5 ? -1 : 1,
      // The large eyes are never nearly shut.
      rest: K.REST_OPEN[Math.floor(r(3) * (d.size === 0 ? 3 : K.REST_OPEN.length))] as number,
      kind: order < 3 ? 1 : 0,
      gain: lerp(0.96, 1.04, r(4)),
    };
  });
}
