/** Search, the All / Built-in / Mine filter, the sort and "Add your own". */
import { t } from '../../copy';
import { FILTERS, SORTS, countKinds, type LibraryFilter, type SortKey } from '../../model/library';
import type { Action, AppState } from '../../model/state';
import { el, setText } from '../dom';
import { icon } from '../icons';
import { Segmented } from '../converter/controls';

export interface ToolbarActions {
  dispatch(a: Action): void;
  addOwn(): void;
}

export class LibraryToolbar {
  readonly root = el('div', { class: 'toolbar' });
  readonly search = el('input', {
    type: 'search',
    placeholder: t('lib.search'),
    'aria-label': t('lib.search.title'),
    title: t('lib.search.title'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  private readonly clearButton = el('button', {
    type: 'button',
    class: 'x clear',
    'aria-label': t('lib.search.clear'),
    title: t('lib.search.clear'),
    hidden: true,
  });
  private readonly filter: Segmented<LibraryFilter>;
  private readonly counts: Record<LibraryFilter, HTMLElement>;
  private readonly sort = el('select', { 'aria-label': t('lib.sort'), title: t('lib.sort') });

  constructor(actions: ToolbarActions) {
    const box = el('div', { class: 'search' });
    this.clearButton.append(icon('close'));
    box.append(icon('search'), this.search, el('kbd', {}, 'Ctrl F'), this.clearButton);
    this.search.addEventListener('input', () =>
      actions.dispatch({ type: 'query', value: this.search.value }),
    );
    this.clearButton.addEventListener('click', () => {
      actions.dispatch({ type: 'query', value: '' });
      this.search.focus();
    });

    this.filter = new Segmented<LibraryFilter>(
      FILTERS.map((f) => ({ value: f, label: t(`lib.filter.${f}`) })),
      t('lib.filter'),
      (value) => actions.dispatch({ type: 'filter', value }),
      'seg sm filters',
    );
    this.counts = { all: el('span'), builtin: el('span'), own: el('span') };
    FILTERS.forEach((f, i) => {
      this.counts[f].className = 'num';
      this.filter.root.children[i]?.append(this.counts[f]);
    });

    for (const s of SORTS) this.sort.append(el('option', { value: s }, t(`lib.sort.${s}`)));
    this.sort.addEventListener('change', () =>
      actions.dispatch({ type: 'sort', value: this.sort.value as SortKey }),
    );

    const add = el(
      'button',
      { type: 'button', class: 'btn add', title: t('own.add.title') },
      icon('plus'),
      el('span', {}, t('own.add')),
    );
    add.addEventListener('click', () => actions.addOwn());
    this.root.append(box, this.filter.root, this.sort, add);
  }

  focusSearch(): void {
    this.search.focus();
    this.search.select();
  }

  render(s: AppState): void {
    if (this.search.value !== s.query) this.search.value = s.query;
    this.clearButton.hidden = s.query === '';
    this.filter.set(s.filter);
    const n = countKinds(s.themes);
    for (const f of FILTERS) setText(this.counts[f], String(n[f]));
    this.sort.value = s.sort;
  }
}
