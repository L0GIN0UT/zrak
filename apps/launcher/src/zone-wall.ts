import type { InputGate } from './input';
import { isOwnId } from './model/own';
import { MAX_RENDER_PIXELS, ThemeView } from './theme-view';
import { themeBackground, type SchemeChoices } from './model/scheme';
import type { OwnStyle } from './model/own';
import { activeZones, zoneBox, zoneBudget, zoneRects, type ZoneConfig } from './model/zones';

export interface ZoneWallOptions {
  /** The wallpaper page's full-window host; zones are positioned inside it. */
  host: HTMLElement;
  /** The theme the shell started the window with: the whole picture while no layout is stored. */
  launchTheme: string;
  /** Needed by the views; also told about a zone that fails to load. */
  onError: (err: unknown, themeId: string | null) => void;
  /** A zone could not load its theme (the zone stays black). */
  onLoadFailed: (themeId: string, err: unknown) => void;
}

interface Slot {
  el: HTMLElement;
  view: ThemeView | null;
  themeId: string | null;
}

/**
 * The picture of one wallpaper window: one canvas and renderer per zone, one frame loop for all of
 * them. A zone without a theme has no view at all, so nothing renders for it. The layout and the
 * zone themes can change while it runs; windows and canvases are reused where the theme stays.
 */
export class ZoneWall {
  private readonly slots: Slot[] = [];
  private cfg: ZoneConfig;
  /** What a theme may see, by theme id (every theme has its own reaction choices). */
  private gateFor: ((themeId: string) => InputGate) | null = null;
  private schemes: SchemeChoices = {};
  private fps: number | undefined;
  private paused = false;
  private wanted = false;
  private raf = 0;
  private applying = Promise.resolve();
  private readonly observer: ResizeObserver;

  constructor(private readonly o: ZoneWallOptions) {
    this.cfg = { preset: 'one', splits: [], themes: [o.launchTheme] };
    this.observer = new ResizeObserver(() => this.layout());
    this.observer.observe(o.host);
  }

  /** The view whose numbers the shell is told (the first zone that runs a theme). */
  get primary(): ThemeView | null {
    return this.slots.find((s) => s.view)?.view ?? null;
  }

  /** Shows `cfg` (absent = the launch theme alone). Calls queue, so a quick drag never overlaps. */
  setConfig(cfg: ZoneConfig | undefined): Promise<void> {
    const next = cfg ?? { preset: 'one' as const, splits: [], themes: [this.o.launchTheme] };
    const run = this.applying.then(() => this.apply(next));
    this.applying = run.catch(() => undefined);
    return run;
  }

  setGates(gateFor: (themeId: string) => InputGate): void {
    this.gateFor = gateFor;
    for (const s of this.slots) {
      if (s.view && s.themeId !== null) s.view.setGate(gateFor(s.themeId));
    }
  }

  setSchemes(schemes: SchemeChoices): void {
    this.schemes = schemes;
    for (const s of this.slots) {
      if (!s.view || s.themeId === null) continue;
      s.view.setSchemes(schemes);
      this.paintSlot(s.el, s.themeId);
    }
  }

  applyOwnLook(id: string, style: OwnStyle): boolean {
    let changed = false;
    for (const s of this.slots) changed = s.view?.applyOwnLook(id, style) === true || changed;
    return changed;
  }

  private paintSlot(el: HTMLElement, themeId: string): void {
    el.style.background = `rgb(${themeBackground(this.schemes, themeId).join(' ')})`;
  }

  setMaxFps(fps: number | undefined): void {
    this.fps = fps;
    for (const s of this.slots) s.view?.setMaxFps(fps);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    for (const s of this.slots) s.view?.setPaused(paused);
    this.syncLoop();
  }

  setActive(active: boolean): void {
    this.wanted = active;
    for (const s of this.slots) s.view?.setActive(active);
    this.syncLoop();
  }

  private readonly loop = (now: number): void => {
    this.raf = requestAnimationFrame(this.loop);
    for (const s of this.slots) s.view?.frameAt(now);
  };

  private syncLoop(): void {
    const should = this.wanted && !this.paused;
    if (should && this.raf === 0) this.raf = requestAnimationFrame(this.loop);
    else if (!should && this.raf !== 0) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private async apply(cfg: ZoneConfig): Promise<void> {
    this.cfg = cfg;
    const count = cfg.themes.length;
    while (this.slots.length > count) this.dropSlot(this.slots.pop() as Slot);
    while (this.slots.length < count) {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;overflow:hidden;background:#000';
      this.o.host.append(el);
      this.slots.push({ el, view: null, themeId: null });
    }
    this.layout();
    const loads: Promise<void>[] = [];
    cfg.themes.forEach((themeId, i) => {
      const slot = this.slots[i];
      if (slot && slot.themeId !== themeId) loads.push(this.fill(slot, themeId));
    });
    await Promise.all(loads);
    this.layout();
  }

  /** Puts a theme into a zone, or empties it; an empty zone keeps no view. */
  private async fill(slot: Slot, themeId: string | null): Promise<void> {
    slot.themeId = themeId;
    if (themeId === null) {
      slot.view?.dispose();
      slot.view = null;
      slot.el.style.background = '#000';
      return;
    }
    if (!slot.view) {
      slot.view = new ThemeView({
        host: slot.el,
        live: true,
        fullWindow: true,
        ownScreen: true,
        driven: true,
        sound: true,
        onError: (err) => this.o.onError(err, slot.themeId),
      });
      slot.view.setZone(this.cfg.preset !== 'one');
      slot.view.setMaxFps(this.fps);
    }
    // The zone may have had another theme: the new one comes with its own reaction choices.
    if (this.gateFor) slot.view.setGate(this.gateFor(themeId));
    this.paintSlot(slot.el, themeId);
    slot.view.setSchemes(this.schemes);
    const view = slot.view;
    try {
      await view.setTheme(themeId);
    } catch (err) {
      // A whole wallpaper that cannot show its theme is a failed start (the shell reports it); a
      // broken zone, or a missing own file, only leaves that zone black.
      if (this.cfg.preset === 'one' && !isOwnId(themeId)) throw err;
      this.o.onLoadFailed(themeId, err);
      if (slot.view === view && slot.themeId === themeId) {
        view.dispose();
        slot.view = null;
        slot.themeId = null;
        return;
      }
    }
    if (slot.view === view) {
      view.setPaused(this.paused);
      view.setActive(this.wanted);
      this.syncLoop();
    }
  }

  private dropSlot(slot: Slot): void {
    slot.view?.dispose();
    slot.el.remove();
  }

  /** Positions every zone and gives each canvas its share of the pixel budget. */
  private layout(): void {
    const host = this.o.host;
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w <= 0 || h <= 0) return;
    const cfg = this.cfg;
    const rects = zoneRects(cfg.preset, cfg.splits);
    const active = activeZones(cfg).length;
    const multi = cfg.preset !== 'one';
    this.slots.forEach((slot, i) => {
      const r = rects[i];
      if (!r) return;
      const b = zoneBox(r, w, h);
      const st = slot.el.style;
      st.left = `${b.left}px`;
      st.top = `${b.top}px`;
      st.width = `${b.width}px`;
      st.height = `${b.height}px`;
      slot.view?.setZone(multi);
      slot.view?.setMaxPixels(zoneBudget(r, active, MAX_RENDER_PIXELS));
    });
  }

  dispose(): void {
    this.setActive(false);
    this.observer.disconnect();
    for (const s of this.slots) this.dropSlot(s);
    this.slots.length = 0;
  }
}
