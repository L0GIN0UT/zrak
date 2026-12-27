/** "Cursor" of the selected theme: the set of Settings or one of its own. */
import { t } from '../../copy';
import type { CursorLibrary } from '../../model/cursor-library';
import { globalSet, themeChoice } from '../../model/cursors';
import { selectedItem, type AppState } from '../../model/state';
import { cursorCanvas, paintCursors } from '../cursor-picture';
import { cursorSetName } from '../cursor-settings';
import { clear, el } from '../dom';

export interface CursorRowActions {
  cursors: CursorLibrary;
  setThemeCursor(id: string, set: string | null): void;
  /** Switches the cursor sets on for all themes. */
  enableCursors(): void;
}

export class CursorSection {
  readonly root = el('section', { class: 'sec cursorsec' });
  private readonly arrow = cursorCanvas();
  private readonly select = el('select', { 'aria-label': t('cur.panel.label') });
  private readonly off = el('div', { class: 'collapse' });
  private state: AppState | null = null;
  private listed: string | null = null;
  private pictured = '';

  constructor(private readonly actions: CursorRowActions) {
    const enable = el('button', { type: 'button', class: 'link' }, t('main.enable'));
    enable.addEventListener('click', () => this.actions.enableCursors());
    this.off.append(
      el(
        'div',
        { class: 'collapse-in' },
        el('p', { class: 'hint row-off' }, t('drawer.offInSettings'), ' · ', enable),
      ),
    );
    this.select.addEventListener('change', () => {
      const id = this.state?.selectedId;
      if (id) this.actions.setThemeCursor(id, this.select.value || null);
    });
    this.root.append(
      el('header', {}, el('h2', {}, t('cur.panel.title'))),
      el('div', { class: 'cursorpick' }, this.arrow, this.select),
      this.off,
    );
    actions.cursors.subscribe(() => this.paint());
  }

  render(s: AppState): void {
    this.state = s;
    if (s.tab === 'library' && selectedItem(s)) this.actions.cursors.show();
    this.paint();
  }

  private paint(): void {
    const s = this.state;
    const item = s ? selectedItem(s) : null;
    this.root.hidden = item === null;
    if (!s || !item) return;
    const { sets } = this.actions.cursors;
    const listed = sets.map((set) => set.id).join(' ');
    if (this.listed !== listed) {
      this.listed = listed;
      clear(this.select);
      this.select.append(el('option', { value: '' }, t('cur.panel.same')));
      for (const set of sets) {
        this.select.append(el('option', { value: set.id }, cursorSetName(set)));
      }
    }
    const own = themeChoice(s.settings.themeCursors, item.id, sets);
    this.select.value = own ?? '';
    const enabled = s.settings.cursors.enabled;
    this.off.toggleAttribute('data-open', !enabled);
    this.off.inert = enabled;
    const shown = own ?? globalSet(s.settings.cursors, sets);
    if (sets.length === 0 || this.pictured === shown) return;
    this.pictured = shown;
    const isCurrent = (): boolean => this.pictured === shown;
    void paintCursors(this.actions.cursors, shown, [[this.arrow, 'arrow']], isCurrent).then(
      (ok) => {
        if (isCurrent()) this.arrow.hidden = !ok;
      },
    );
  }
}
