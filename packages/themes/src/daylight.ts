/**
 * Night-to-day scalar from the time of day. Pure: the host supplies `dayPhase` (0 = midnight,
 * 0.5 = noon); this module has no clock. It returns a number only, never colours.
 */

const HOUR = 1 / 24;
/** Dawn ramps from night to day between these hours, dusk from day to night. */
const DAWN_START = 6 * HOUR;
const DAWN_END = 8 * HOUR;
const DUSK_START = 18 * HOUR;
const DUSK_END = 21 * HOUR;

/** Threshold of `isNight`: below this the scene counts as night. */
export const NIGHT_THRESHOLD = 0.3;

function ramp(x: number, from: number, to: number): number {
  const u = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return 0.5 - 0.5 * Math.cos(Math.PI * u);
}

/**
 * 0 = full night, 1 = full day. Dawn about 06:00-08:00 and dusk about 18:00-21:00, both cosine
 * ramps, so the value and its slope are continuous. Out-of-range input wraps around the day;
 * non-finite input counts as noon.
 */
export function daylight(dayPhase: number): number {
  if (!Number.isFinite(dayPhase)) return 1;
  const p = dayPhase - Math.floor(dayPhase);
  return ramp(p, DAWN_START, DAWN_END) * (1 - ramp(p, DUSK_START, DUSK_END));
}

export function isNight(dayPhase: number): boolean {
  return daylight(dayPhase) < NIGHT_THRESHOLD;
}
