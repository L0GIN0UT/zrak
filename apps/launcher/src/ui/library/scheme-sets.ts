/** The ready colour sets as a radio group: in the panel and inside the colour popover. */
import { SCHEME_PRESETS, type SchemePresetId } from '@asci/themes';
import { t } from '../../copy';
import { SCHEME_IDS } from '../../model/scheme';
import { toHex } from '../converter/style-model';
import { el, setAttr } from '../dom';

const COLUMNS = 3;
const STEPS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -COLUMNS,
  ArrowDown: COLUMNS,
};

export class SchemeSets {
  readonly root = el('div', { class: 'sets', role: 'radiogroup', 'aria-label': t('sch.sets') });
  private readonly buttons = new Map<SchemePresetId, HTMLButtonElement>();

  constructor(private readonly pick: (id: SchemePresetId) => void) {
    SCHEME_IDS.forEach((id, i) => {
      const colour = el('i', { 'aria-hidden': 'true' });
      colour.style.background = toHex(SCHEME_PRESETS[id].main);
      const b = el('button', {
        type: 'button',
        class: 'set',
        role: 'radio',
        'aria-checked': 'false',
        'data-set': id,
      });
      b.append(colour, el('span', {}, t(`sch.set.${id}`)));
      b.addEventListener('click', () => this.pick(id));
      b.addEventListener('keydown', (e) => {
        const step = STEPS[e.code];
        if (step === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
        e.preventDefault();
        const next = SCHEME_IDS[(i + step + SCHEME_IDS.length) % SCHEME_IDS.length];
        if (next === undefined) return;
        this.pick(next);
        this.buttons.get(next)?.focus();
      });
      this.buttons.set(id, b);
      this.root.append(b);
    });
  }

  /** Null: the colours were set by hand, no set is checked (the first one takes the Tab stop). */
  set(active: SchemePresetId | null): void {
    for (const [id, b] of this.buttons) {
      setAttr(b, 'aria-checked', id === active);
      b.tabIndex = id === (active ?? SCHEME_IDS[0]) ? 0 : -1;
    }
  }
}
