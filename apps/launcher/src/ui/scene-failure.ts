/**
 * The message over a code theme that was ended (no answer in time, an error, nonsense): what
 * happened, then «Перезапустить» and, where the theme is in a list, «Удалить». Plain text only.
 */
import { t } from '../copy';
import { el } from './dom';

export interface SceneFailureActions {
  restart(): void;
  remove?: () => void;
}

/** `kind` and `message` come from the sandbox host: the message is already sanitised text. */
export function failureText(kind: 'timeout' | 'error' | 'invalid', message: string): string {
  return kind === 'timeout' ? t('scene.timeout') : t('scene.error', { message });
}

export function showSceneFailure(
  host: HTMLElement,
  text: string,
  actions: SceneFailureActions,
): HTMLElement {
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const restart = el('button', { type: 'button', class: 'btn primary' }, t('scene.restart'));
  restart.addEventListener('click', () => actions.restart());
  const buttons: HTMLElement[] = [restart];
  if (actions.remove) {
    const remove = el('button', { type: 'button', class: 'btn' }, t('scene.remove'));
    const onRemove = actions.remove;
    remove.addEventListener('click', () => onRemove());
    buttons.push(remove);
  }
  const box = el(
    'div',
    { class: 'scene-fail', role: 'alert' },
    el('p', { class: 'scene-fail-title' }, t('scene.title')),
    el('p', { class: 'scene-fail-text' }, text),
    el('div', { class: 'scene-fail-btns' }, ...buttons),
  );
  host.append(box);
  restart.focus({ preventScroll: true });
  return box;
}
