/**
 * The converter's "ffmpeg is missing" state: what is missing, one line on how to get it, a way to
 * check again and a way to point at ffmpeg.exe. Shown only while ffmpeg cannot be used; photos still
 * open in the preview, only video and export need it.
 */
import { t } from '../../copy';
import { el, setAttr, setText } from '../dom';
import { icon } from '../icons';

export interface FfmpegCardModel {
  /** ffmpeg cannot be used right now. */
  missing: boolean;
  /** A check or the file dialog is running. */
  busy: boolean;
  /** Why the last attempt did not help; empty when there is nothing to say. */
  problem: string;
}

export interface FfmpegCardActions {
  recheck(): void;
  pick(): void;
}

export class FfmpegCard {
  readonly root = el('div', { class: 'alert in-panel ffcard', role: 'group', hidden: true });
  private readonly title = el('b', { id: 'ffcard-title' }, t('ff.title'));
  private readonly problem = el('span', { class: 'ffcard-problem', role: 'status' });
  private readonly pickBtn = el('button', { type: 'button', class: 'btn small primary' });
  private readonly recheckBtn = el('button', { type: 'button', class: 'btn small' });

  constructor(actions: FfmpegCardActions) {
    setAttr(this.root, 'aria-labelledby', 'ffcard-title');
    const warn = icon('alert');
    warn.classList.add('ic');
    this.pickBtn.append(icon('folder'), t('ff.pick'));
    this.pickBtn.addEventListener('click', () => actions.pick());
    this.recheckBtn.append(icon('refresh'), t('ff.recheck'));
    this.recheckBtn.addEventListener('click', () => actions.recheck());
    this.root.append(
      warn,
      el(
        'div',
        { class: 'msg' },
        this.title,
        el('span', {}, t('ff.body')),
        el('span', {}, t('ff.how')),
        this.problem,
      ),
      el('div', { class: 'btns' }, this.pickBtn, this.recheckBtn),
    );
  }

  render(m: FfmpegCardModel): void {
    this.root.hidden = !m.missing;
    this.pickBtn.disabled = m.busy;
    this.recheckBtn.disabled = m.busy;
    setAttr(this.root, 'aria-busy', m.busy);
    setText(this.problem, m.busy ? t('ff.checking') : m.problem);
    this.problem.hidden = this.problem.textContent === '';
  }
}
