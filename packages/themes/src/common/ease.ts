/** Exponential chase: moves `value` towards `goal` with time constant `tc` over `dt` seconds. */
export const chase = (value: number, goal: number, tc: number, dt: number): number =>
  value + (goal - value) * (1 - Math.exp(-dt / tc));

/** Linear ramp of `t` through the points (time, value), held before the first and after the last. */
export function through(t: number, points: readonly (readonly [number, number])[]): number {
  let [pt, pv] = points[0] as readonly [number, number];
  if (t <= pt) return pv;
  for (const [nt, nv] of points) {
    if (t <= nt) return pv + ((nv - pv) * (t - pt)) / (nt - pt);
    [pt, pv] = [nt, nv];
  }
  return pv;
}
