import { t, type CopyKey } from '../copy';
import { el } from './dom';
import { icon } from './icons';

/**
 * A privacy line: one short sentence, with "Подробнее" opening the full wording in place.
 * `extra` is appended after the text (a link, say).
 */
export function privacyNote(short: CopyKey, full: CopyKey, extra?: HTMLElement): HTMLElement {
  const text = el('span', { class: 'ptext' }, t(short));
  const more = el(
    'button',
    { type: 'button', class: 'link', 'aria-expanded': 'false' },
    t('common.more'),
  );
  more.addEventListener('click', () => {
    const open = more.getAttribute('aria-expanded') !== 'true';
    more.setAttribute('aria-expanded', String(open));
    text.textContent = t(open ? full : short);
    more.textContent = t(open ? 'common.less' : 'common.more');
  });
  const body = el('span', {}, text, ' ', more);
  if (extra) body.append(' ', extra);
  return el('p', { class: 'privacy' }, icon('shield'), body);
}
