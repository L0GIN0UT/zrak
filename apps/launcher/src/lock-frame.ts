import { IDLE_GATE } from './model/settings-model';
import type { OwnStyle } from './model/own';
import type { SchemeChoices } from './model/scheme';
import { ThemeView } from './theme-view';

/** Theme time of the frame: the same moment the library thumbnails show. */
const FRAME_SECONDS = 3;
const JPEG_QUALITY = 0.92;

export interface LockFrameRequest {
  themeId: string;
  /** The look of an own picture (absent for built-in themes). */
  own?: OwnStyle | undefined;
  /** The colour schemes of the built-in themes. */
  schemes: SchemeChoices;
  /** The size of the picture in device pixels (the primary monitor's). */
  width: number;
  height: number;
}

/**
 * One still frame of a theme at rest, as JPEG bytes: drawn off screen with the same engine and
 * theme code as everything else, at the size of the monitor. `null` when the theme gives no
 * picture (a missing file, a failed renderer).
 */
export async function renderLockFrame(req: LockFrameRequest): Promise<Uint8Array | null> {
  const width = Math.max(1, Math.round(req.width));
  const height = Math.max(1, Math.round(req.height));
  const scale = devicePixelRatio || 1;
  const host = document.createElement('div');
  host.className = 'thumb-host';
  host.setAttribute('aria-hidden', 'true');
  host.style.width = `${width / scale}px`;
  host.style.height = `${height / scale}px`;
  document.body.append(host);
  let failed = false;
  const view = new ThemeView({
    host,
    live: false,
    onError: () => {
      failed = true;
    },
  });
  try {
    view.setGate(IDLE_GATE);
    view.setSchemes(req.schemes);
    view.setActive(false);
    view.setMaxPixels(width * height);
    if (req.own) view.setOwnStyle(req.themeId, req.own);
    await view.setTheme(req.themeId);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    view.renderStill(FRAME_SECONDS);
    const canvas = host.querySelector('canvas');
    if (!canvas || failed) return null;
    // toBlob snapshots the canvas when it is called, in the task that drew it.
    const blob = await new Promise<Blob | null>((res) =>
      canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY),
    );
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  } finally {
    view.dispose();
    host.remove();
  }
}
