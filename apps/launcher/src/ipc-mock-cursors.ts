/** DEVELOPMENT ONLY: the cursor sets of the browser preview and simple pictures for them. */

export interface MockCursorSet {
  id: string;
  builtin: boolean;
  name_key?: string;
  name?: string;
}

export function mockCursorSets(): MockCursorSet[] {
  return ['glyph', 'blade', 'reticle'].map((id) => ({
    id,
    builtin: true,
    name_key: `cursors.set.${id}`,
  }));
}

/** Whether a point of the unit square belongs to the shape of a role. */
function inShape(role: string, x: number, y: number): boolean {
  const dx = x - 0.5;
  const dy = y - 0.5;
  switch (role) {
    case 'arrow':
      return x > 0.2 && y > 0.1 && x - 0.2 < (y - 0.1) * 0.75 && y < 0.85 - (x - 0.2) * 0.5;
    case 'hand':
      return (
        (x > 0.4 && x < 0.55 && y > 0.1 && y < 0.6) || (x > 0.25 && x < 0.75 && y > 0.45 && y < 0.9)
      );
    case 'ibeam':
      return (
        (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.38) ||
        (Math.abs(dx) < 0.17 && Math.abs(Math.abs(dy) - 0.38) < 0.05)
      );
    case 'wait':
      return Math.abs(Math.hypot(dx, dy) - 0.3) < 0.09 && !(dx > 0 && dy < 0);
    default:
      return (
        (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.4) || (Math.abs(dy) < 0.05 && Math.abs(dx) < 0.4)
      );
  }
}

export function mockCursorPicture(
  set: string,
  role: string,
  size: number,
  tint: readonly [number, number, number],
): { width: number; height: number; hotspot_x: number; hotspot_y: number; rgba: number[] } {
  const rgba: number[] = [];
  const edge = 2 / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let x = (px + 0.5) / size;
      let y = (py + 0.5) / size;
      // Each set has its own treatment of the same shapes, so they can be told apart.
      if (set === 'glyph') {
        x = (Math.floor(x * 10) + 0.5) / 10;
        y = (Math.floor(y * 10) + 0.5) / 10;
      }
      let on = inShape(role, x, y);
      if (on && set === 'reticle') {
        on = !(
          inShape(role, x - edge, y) &&
          inShape(role, x + edge, y) &&
          inShape(role, x, y - edge) &&
          inShape(role, x, y + edge)
        );
      }
      if (on && set.startsWith('set-')) on = (Math.floor(px / 4) + Math.floor(py / 4)) % 2 === 0;
      const pale = set === 'blade' && x + y < 0.9;
      rgba.push(...(pale ? [232, 228, 218] : tint), on ? 255 : 0);
    }
  }
  return { width: size, height: size, hotspot_x: 0, hotspot_y: 0, rgba };
}
