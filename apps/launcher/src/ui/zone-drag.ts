import { el } from './dom';

/** The pointer must travel this far before a press on a card becomes a drag (a click stays a click). */
export const DRAG_START_PX = 6;

export interface ZoneDragHost {
  /** Cards live in this element (pointer events are delegated); a card carries `data-id`. */
  list: HTMLElement;
  /** Dragging is possible now (the zones panel is open and split). */
  enabled(): boolean;
  /** The zone under a viewport point, or null. */
  zoneAt(x: number, y: number): number | null;
  /** Marks the zone a drop would fill (null = none). */
  mark(zone: number | null): void;
  drop(zone: number, themeId: string): void;
  /** Text on the ghost. */
  label(themeId: string): string;
  onStart(): void;
}

/**
 * Drags a theme card onto a zone with pointer events (HTML5 drag and drop is not reliable in the
 * webview): a ghost follows the pointer, the zone under it is marked, releasing over it assigns.
 * Esc or releasing elsewhere cancels. The click that ends a drag is swallowed once.
 */
export class ZoneDrag {
  private id: string | null = null;
  private start: { x: number; y: number; pointer: number } | null = null;
  private ghost: HTMLElement | null = null;
  private over: number | null = null;
  private active = false;

  constructor(private readonly host: ZoneDragHost) {
    host.list.addEventListener('pointerdown', (e) => this.down(e));
    host.list.addEventListener(
      'click',
      (e) => {
        if (!this.swallow) return;
        this.swallow = false;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
  }

  private swallow = false;

  private readonly move = (e: PointerEvent): void => {
    const s = this.start;
    if (!s || e.pointerId !== s.pointer) return;
    if (!this.active) {
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_START_PX) return;
      this.begin();
    }
    this.follow(e);
  };

  private readonly up = (e: PointerEvent): void => {
    const s = this.start;
    if (!s || e.pointerId !== s.pointer) return;
    const zone = this.active ? this.host.zoneAt(e.clientX, e.clientY) : null;
    const id = this.id;
    const wasActive = this.active;
    this.end();
    // The click after a real drag must not select the card the drag started on.
    if (wasActive) {
      this.swallow = true;
      window.setTimeout(() => (this.swallow = false), 0);
    }
    if (zone !== null && id !== null) this.host.drop(zone, id);
  };

  private readonly key = (e: KeyboardEvent): void => {
    if (e.code !== 'Escape' || !this.active) return;
    e.preventDefault();
    e.stopPropagation();
    this.end();
  };

  private down(e: PointerEvent): void {
    if (e.button !== 0 || e.pointerType === 'touch' || !this.host.enabled()) return;
    const card = (e.target as HTMLElement).closest<HTMLElement>('.item');
    const id = card?.dataset['id'];
    if (!id) return;
    this.id = id;
    this.start = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
    window.addEventListener('pointermove', this.move);
    window.addEventListener('pointerup', this.up);
    window.addEventListener('pointercancel', this.up);
    window.addEventListener('keydown', this.key, true);
  }

  private begin(): void {
    this.active = true;
    this.host.onStart();
    const ghost = el(
      'div',
      { class: 'zghost', 'aria-hidden': 'true' },
      this.host.label(this.id ?? ''),
    );
    document.body.append(ghost);
    document.body.classList.add('zdragging');
    this.ghost = ghost;
    requestAnimationFrame(() => ghost.classList.add('in'));
  }

  private follow(e: PointerEvent): void {
    const g = this.ghost;
    if (g) g.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 12}px, 0)`;
    const zone = this.host.zoneAt(e.clientX, e.clientY);
    if (zone === this.over) return;
    this.over = zone;
    this.host.mark(zone);
    g?.classList.toggle('over', zone !== null);
  }

  private end(): void {
    window.removeEventListener('pointermove', this.move);
    window.removeEventListener('pointerup', this.up);
    window.removeEventListener('pointercancel', this.up);
    window.removeEventListener('keydown', this.key, true);
    this.ghost?.remove();
    this.ghost = null;
    document.body.classList.remove('zdragging');
    this.host.mark(null);
    this.over = null;
    this.active = false;
    this.start = null;
    this.id = null;
  }
}
