/** A colour stop: position 0..1, then red, green, blue (0..255). */
export type ColorStop = readonly [number, number, number, number];

/** Colour ramp as a 256-entry RGB table (linear between the stops, which ascend in position). */
export function buildColorLut(stops: readonly ColorStop[]): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    while (j < stops.length - 2 && v > (stops[j + 1] as ColorStop)[0]) j++;
    const a = stops[j] as ColorStop;
    const b = stops[j + 1] as ColorStop;
    const m = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0])));
    for (let k = 0; k < 3; k++) {
      lut[i * 3 + k] = Math.round(
        (a[k + 1] as number) + ((b[k + 1] as number) - (a[k + 1] as number)) * m,
      );
    }
  }
  return lut;
}
