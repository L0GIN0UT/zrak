/**
 * The page a shared setup runs in (see `vite-player.ts`: this file is built into one script and
 * written into every exported `.html`). It reads the setup the app embedded, shows it through the
 * same `ThemeView` the launcher uses, and feeds it the pointer and clicks of this page. Other
 * inputs are absent, so themes fall back as they do in the launcher; time of day comes from the
 * page's own clock. No network: the media is decoded from the page itself into a blob.
 */
import { ThemeView } from '../theme-view';
import { OPEN_GATE, type InputGate } from '../input';
import type { InputSample } from '../ipc';
import { normalizeOwnStyle } from '../model/own';
import { defaultLinks, normalizeLinks } from '../model/reactions';
import { parseHeader, type SetupHeader } from '../model/setup';
import type { SourceInfo } from '../convert/backend';

const GATE: InputGate = {
  ...OPEN_GATE,
  audio: false,
  typing: false,
  load: false,
  battery: false,
  focus: false,
};

const OWN_ID = 'own-setup';

function say(message: string): void {
  const p = document.createElement('p');
  p.style.cssText =
    'position:fixed;left:12px;bottom:12px;margin:0;color:#c9c9c9;font:13px/1.4 system-ui,sans-serif';
  p.textContent = message;
  document.body.append(p);
}

function text(id: string): string | null {
  return document.getElementById(id)?.textContent ?? null;
}

function decode(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The pointer of this page, as the sample the launcher's input model takes. */
function pointerSample(): () => Promise<InputSample> {
  const p = { x: 0, y: 0, seen: false, down: false, pulse: false };
  const at = (e: PointerEvent): void => {
    p.x = e.clientX;
    p.y = e.clientY;
    p.seen = true;
  };
  addEventListener('pointermove', at);
  addEventListener('pointerdown', (e) => {
    at(e);
    if (e.button === 0) {
      p.down = true;
      p.pulse = true; // a press shorter than one poll still counts as one click
    }
  });
  const up = (): void => {
    p.down = false;
  };
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  addEventListener('blur', up);
  return () => {
    const k = devicePixelRatio || 1;
    const pressed = p.down || p.pulse;
    p.pulse = false;
    return Promise.resolve({
      x: p.x * k,
      y: p.y * k,
      left: pressed,
      right: false,
      middle: false,
      primary: pressed,
      secondary: false,
      inVirtualScreen: true,
      // Before the first move there is no cursor to follow: the theme keeps its resting gaze.
      client: p.seen ? { x: 0, y: 0, width: innerWidth * k, height: innerHeight * k } : null,
      audioPeak: 0,
      keyPresses: 0,
    });
  };
}

function ownSource(header: SetupHeader) {
  const media = header.media;
  if (!media) throw new Error('the setup has no picture or video');
  const data = text('zrak-media');
  if (!data) throw new Error('the page has lost its picture');
  const url = URL.createObjectURL(new Blob([decode(data)], { type: media.mime }));
  const info: SourceInfo = {
    token: 'setup',
    name: header.name,
    kind: media.kind,
    width: 0,
    height: 0,
    fps: 0,
    frames: 0,
    durationSec: 0,
    hasAudio: false,
    previewUrl: url,
    previewPlayable: true,
  };
  const style = normalizeOwnStyle(header.style);
  const links = normalizeLinks(header.links) ?? defaultLinks();
  return () => Promise.resolve({ info, code: null, style, links });
}

async function main(): Promise<void> {
  const raw = text('zrak-setup');
  if (!raw) throw new Error('the page has lost its setup');
  const header = parseHeader(JSON.parse(raw) as unknown);
  if (!header) throw new Error('the setup is not valid');
  document.title = header.name;
  const host = document.getElementById('zrak-root');
  if (!host) throw new Error('the page is incomplete');
  const own = header.kind === 'media';
  const view = new ThemeView({
    host,
    live: true,
    fullWindow: true,
    pointerSource: pointerSample(),
    ...(own ? { openOwn: ownSource(header) } : {}),
    onError: (err) => say(String(err instanceof Error ? err.message : err)),
  });
  view.setGate(GATE);
  if (header.themeId && header.scheme) view.setSchemes({ [header.themeId]: header.scheme });
  await view.setTheme(own ? OWN_ID : (header.themeId ?? ''));
  view.setActive(!document.hidden);
  document.addEventListener('visibilitychange', () => view.setActive(!document.hidden));
}

main().catch((err: unknown) => say(String(err instanceof Error ? err.message : err)));
