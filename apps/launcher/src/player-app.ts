/**
 * A shared program: the setup in the whole window, plus a small bar that shows when the pointer
 * moves or a control has focus (full screen, wallpaper on / off, close, and the two inputs that a
 * file from someone else must not listen to unless asked). The theme itself runs through the same
 * theme window as everywhere; this adds only the bar.
 */
import { t } from './copy';
import {
  playerFullscreen,
  playerStatus,
  playerWallpaper,
  settingsGet,
  settingsSave,
  windowClose,
  type LaunchInfo,
  type Settings,
  type ShellEvent,
} from './ipc';
import { startThemeWindow } from './theme-window';
import { el } from './ui/dom';

const SHOW_MS = 2500;

export async function startPlayer(info: LaunchInfo): Promise<void> {
  const bar = buildBar();
  const handle = bar.onShell;
  await startThemeWindow(info, {
    onShell: handle,
    onSceneStatus: (status) => void playerStatus(status).catch(() => undefined),
  });
  bar.init(await settingsGet());
}

function buildBar(): { onShell: (e: ShellEvent) => void; init: (s: Settings) => void } {
  let fullscreen = false;
  let wallpaper = false;
  let hideTimer = 0;

  const button = (label: string): HTMLButtonElement =>
    el('button', { type: 'button', class: 'btn' }, label);
  const full = button(t('player.fullscreen'));
  const wall = button(t('player.wallpaper'));
  const close = button(t('player.close'));
  const check = (label: string): { root: HTMLElement; input: HTMLInputElement } => {
    const input = el('input', { type: 'checkbox' });
    return { root: el('label', { class: 'check' }, input, label), input };
  };
  const audio = check(t('player.audio'));
  const typing = check(t('player.typing'));
  const hint = el('p', { class: 'player-hint' }, t('player.inputs'));
  const root = el(
    'div',
    { class: 'player-bar', role: 'toolbar' },
    audio.root,
    typing.root,
    full,
    wall,
    close,
    hint,
  );
  document.body.append(root);

  const show = (): void => {
    root.setAttribute('data-show', '');
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (!root.contains(document.activeElement)) root.removeAttribute('data-show');
    }, SHOW_MS);
  };
  const setFullscreen = (on: boolean): void => {
    fullscreen = on;
    full.textContent = t(on ? 'player.fullscreen.exit' : 'player.fullscreen');
    void playerFullscreen(on).catch(() => undefined);
  };
  const setWallpaper = (on: boolean): void => {
    wallpaper = on;
    wall.textContent = t(on ? 'player.wallpaper.off' : 'player.wallpaper');
  };
  const syncHint = (): void => {
    hint.hidden = audio.input.checked || typing.input.checked;
  };

  document.addEventListener('pointermove', show);
  root.addEventListener('focusin', show);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F11') {
      e.preventDefault();
      setFullscreen(!fullscreen);
    } else if (e.key === 'Escape' && fullscreen) {
      setFullscreen(false);
    } else if (e.key === 'Tab') {
      show();
    }
  });
  full.addEventListener('click', () => setFullscreen(!fullscreen));
  close.addEventListener('click', () => void windowClose().catch(() => undefined));
  wall.addEventListener('click', () => {
    const next = !wallpaper;
    wall.disabled = true;
    playerWallpaper(next)
      .then(() => setWallpaper(next))
      .catch((err: unknown) => {
        console.error(err);
        wall.textContent = t('player.wallpaper.failed');
      })
      .finally(() => {
        wall.disabled = false;
      });
  });
  audio.input.addEventListener('change', () => {
    void settingsSave({ reactions: { audio: audio.input.checked } }).catch(() => undefined);
    syncHint();
  });
  typing.input.addEventListener('change', () => {
    void settingsSave({ reactions: { typing: typing.input.checked } }).catch(() => undefined);
    syncHint();
  });
  show();

  return {
    init: (s) => {
      audio.input.checked = s.reactions.audio;
      typing.input.checked = s.reactions.typing;
      syncHint();
    },
    onShell: (e) => {
      if (e.type === 'runtime') {
        const on = e.snapshot.runs.some((r) => r.kind === 'wallpaper');
        if (on !== wallpaper) setWallpaper(on);
      } else if (e.type === 'settings') {
        audio.input.checked = e.settings.reactions.audio;
        typing.input.checked = e.settings.reactions.typing;
        syncHint();
      }
    },
  };
}
