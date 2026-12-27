/** One card of the grid (and of the strip): a 16:9 still and the name under it. */
import { reactionName, t } from '../../copy';
import { splitName, type ThemeItem } from '../../model/library';
import type { ThemeRunState } from '../../model/run-state';
import { clear, el, setAttr, setText } from '../dom';
import { glyphArt, hashId } from '../glyph-art';
import { icon } from '../icons';

export interface CardState {
  selected: boolean;
  run: ThemeRunState;
  /** How many monitors the computer has (a wallpaper mark names its monitor then). */
  monitors: number;
}

export class ThemeCard {
  readonly root: HTMLButtonElement;
  /** The picture box: the live view of a hovered card is put into it. */
  readonly picture = el('span', { class: 'th', 'aria-hidden': 'true' });
  private readonly placeholder: HTMLElement;
  private readonly head = el('span');
  private readonly tail = el('span');
  private readonly runMark = el('span', { class: 'mark run', hidden: true });
  private readonly missMark = el(
    'span',
    { class: 'mark miss', hidden: true },
    el('span', { class: 'dot warn' }),
    el('span', { class: 'tt' }, t('own.missing.tag')),
  );
  private readonly reading = el('span', { class: 'reading', hidden: true }, t('lib.reading'));
  private readonly sr = el('span', { class: 'sr' });
  private item: ThemeItem;
  private runText = '';

  constructor(item: ThemeItem) {
    this.item = item;
    this.root = el('button', {
      type: 'button',
      class: item.own ? 'card own' : 'card',
      role: 'option',
      'aria-selected': 'false',
      tabindex: -1,
      'data-id': item.id,
    });
    this.placeholder = el(
      'pre',
      { class: 'ph', 'aria-hidden': 'true' },
      glyphArt(hashId(item.id), 48, 16),
    );
    this.picture.append(this.placeholder, this.reading);
    const name = el('span', { class: 'nm' });
    if (item.own) {
      name.append(el('span', { class: 'own-mark', title: t('lib.ownMark') }, icon('file')));
    }
    name.append(el('span', { class: 'mid-trunc' }, this.head, this.tail));
    this.root.append(this.picture, name, this.runMark, this.missMark, this.sr);
    this.setItem(item);
  }

  get id(): string {
    return this.item.id;
  }

  get missing(): boolean {
    return this.item.own?.missing === true;
  }

  setItem(item: ThemeItem): void {
    this.item = item;
    const [head, tail] = splitName(item.name);
    setText(this.head, head);
    setText(this.tail, tail);
    const names = item.reacts.map((r) => reactionName(r).toLowerCase()).join(', ');
    const about = names ? t('lib.reactsOn', { names }) : '';
    this.root.title = about ? `${item.name}\n${about}` : item.name;
    setText(this.sr, about);
    this.missMark.hidden = !this.missing;
    this.root.classList.toggle('missing', this.missing);
  }

  setStill(url: string | null): void {
    this.picture.querySelector('img')?.remove();
    this.placeholder.hidden = url !== null;
    if (url === null) return;
    this.picture.prepend(el('img', { alt: '', src: url, draggable: 'false' }));
  }

  setReading(on: boolean): void {
    this.reading.hidden = !on;
    this.root.classList.toggle('busy', on);
  }

  render(s: CardState): void {
    setAttr(this.root, 'aria-selected', s.selected);
    const run = s.run;
    this.runMark.hidden = run.kind === 'stopped';
    if (run.kind === 'stopped') {
      this.runText = '';
      return;
    }
    const text = run.kind === 'window' ? t('lib.tag.window') : t('lib.tag.wallpaper');
    this.runMark.title =
      run.kind === 'wallpaper' && s.monitors > 1
        ? t('lib.tag.wallpaperOn', { n: run.monitors.join(',') })
        : text;
    if (this.runText !== text) {
      this.runText = text;
      clear(this.runMark);
      this.runMark.append(el('span', { class: 'dot' }), el('span', { class: 'tt' }, text));
    }
  }
}
