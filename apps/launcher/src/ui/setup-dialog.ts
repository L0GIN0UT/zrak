/**
 * One sheet for both halves of sharing: «Поделиться…» (choose a file or a page) and «Добавить
 * сетап?» (what an incoming file contains). The app sets the content (`update`); the sheet only
 * draws it and gives the keyboard and mouse the same ways out as the other dialogs: the cross,
 * the quiet button, a click on the backdrop and Esc.
 */
import type { AppState } from '../model/state';
import { icon } from './icons';
import { clear, el, setText } from './dom';

export interface SetupChoice {
  label: string;
  /** The consequence, shown under the label (size, where it opens, or why it is unavailable). */
  sub?: string;
  disabled?: boolean;
  primary?: boolean;
  onClick(): void;
}

export interface SetupDialogView {
  title: string;
  body: readonly string[];
  choices: readonly SetupChoice[];
  status: { kind: 'busy' | 'done' | 'error'; text: string } | null;
  closeLabel: string;
  /** Work is running: the choices and the way out wait for it. */
  busy: boolean;
}

export class SetupDialog {
  readonly root = el('div', { class: 'modal', inert: true });
  private readonly title = el('h2', { id: 'setup-title' });
  private readonly body = el('div', { class: 'setup-body' });
  private readonly choices = el('div', { class: 'choices' });
  private readonly status = el('p', { class: 'status', role: 'status' });
  private readonly close = el('button', { type: 'button', class: 'btn' });
  private readonly x = el('button', { type: 'button', class: 'x' });
  private opener: Element | null = null;
  private busy = false;

  constructor(private readonly onClose: () => void) {
    this.x.append(icon('close'));
    this.x.addEventListener('click', () => this.cancel());
    this.close.addEventListener('click', () => this.cancel());
    const dialog = el(
      'div',
      { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'setup-title' },
      this.x,
      this.title,
      this.body,
      this.choices,
      this.status,
      el('div', { class: 'btns' }, this.close),
    );
    dialog.addEventListener('keydown', (e) => {
      if (e.code !== 'Tab') return;
      const list = [this.x, ...this.choices.querySelectorAll('button'), this.close].filter(
        (b) => !b.disabled,
      );
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      const target = list[(at + (e.shiftKey ? -1 : 1) + list.length) % list.length];
      if (target) {
        e.preventDefault();
        target.focus();
      }
    });
    this.root.append(dialog);
    this.root.addEventListener('mousedown', (e) => {
      if (e.target === this.root) this.cancel();
    });
  }

  /** Escape, the cross, the backdrop: the same as «Закрыть». Nothing while a file is being written. */
  cancel(): void {
    if (!this.busy) this.onClose();
  }

  update(view: SetupDialogView): void {
    this.busy = view.busy;
    setText(this.title, view.title);
    clear(this.body);
    for (const line of view.body) this.body.append(el('p', {}, line));
    const focused = [...this.choices.children].indexOf(document.activeElement as Element);
    clear(this.choices);
    for (const c of view.choices) {
      const b = el('button', {
        type: 'button',
        class: `btn wide two${c.primary ? ' primary' : ''}`,
      });
      b.disabled = c.disabled === true || view.busy;
      b.append(el('span', {}, c.label));
      if (c.sub) b.append(el('small', {}, c.sub));
      b.addEventListener('click', () => c.onClick());
      this.choices.append(b);
    }
    (this.choices.children[focused] as HTMLElement | undefined)?.focus({ preventScroll: true });
    this.status.hidden = view.status === null;
    this.status.dataset['kind'] = view.status?.kind ?? '';
    this.status.setAttribute('role', view.status?.kind === 'error' ? 'alert' : 'status');
    setText(this.status, view.status?.text ?? '');
    setText(this.close, view.closeLabel);
    this.close.disabled = view.busy;
    this.x.disabled = view.busy;
    this.x.setAttribute('aria-label', view.closeLabel);
    this.x.title = view.closeLabel;
  }

  render(s: AppState, prev: AppState | null): void {
    const open = s.dialog?.kind === 'setup';
    if (open === (prev?.dialog?.kind === 'setup')) return;
    this.root.toggleAttribute('data-open', open);
    this.root.inert = !open;
    if (open) {
      this.opener = document.activeElement;
      const first = this.choices.querySelector('button:not(:disabled)') ?? this.close;
      (first as HTMLElement).focus({ preventScroll: true });
    } else if (this.opener instanceof HTMLElement) {
      this.opener.focus();
      this.opener = null;
    }
  }
}
