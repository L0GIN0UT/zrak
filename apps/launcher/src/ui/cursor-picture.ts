/** Cursor previews painted on small canvases. */
import type { CursorLibrary } from '../model/cursor-library';
import type { CursorRole } from '../model/cursors';
import { el } from './dom';

/** The size of a preview on screen, in CSS pixels. */
const SHOWN = 32;

export function cursorCanvas(): HTMLCanvasElement {
  return el('canvas', { class: 'curpic', width: 1, height: 1, 'aria-hidden': 'true' });
}

/**
 * Fetches and paints one picture per canvas; false when any of them cannot be had. Nothing is
 * painted when `isCurrent` says the answer came too late.
 */
export async function paintCursors(
  library: CursorLibrary,
  set: string,
  targets: readonly (readonly [HTMLCanvasElement, CursorRole])[],
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  const size = Math.min(256, Math.max(16, Math.round(SHOWN * devicePixelRatio)));
  try {
    const pictures = await Promise.all(targets.map(([, role]) => library.picture(set, role, size)));
    if (!isCurrent()) return true;
    pictures.forEach((picture, i) => {
      const canvas = targets[i]?.[0];
      if (!canvas) return;
      canvas.width = picture.width;
      canvas.height = picture.height;
      const data = new ImageData(picture.rgba, picture.width, picture.height);
      canvas.getContext('2d')?.putImageData(data, 0, 0);
    });
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}
