/** What Escape does, by priority (SPEC section 10). Pure. */

export interface EscContext {
  dialogOpen: boolean;
  /** A native menu or list is open (standard behaviour: the control closes itself). */
  menuOpen: boolean;
  /** The hover mini-preview is shown. */
  peekOpen: boolean;
  searchFocused: boolean;
  searchValue: string;
  /** An export is running (Escape leads to it and asks before cancelling). */
  exporting: boolean;
  clean: boolean;
  expanded: boolean;
}

export type EscTarget =
  | 'dialog'
  | 'menu'
  | 'peek'
  | 'search-clear'
  | 'search-blur'
  | 'export'
  | 'clean'
  | 'collapse'
  | 'none';

/**
 * 1. an open dialog (closes as "cancel"), 2. an open menu or list, 3. the live card, 4. the
 * search field (not empty: clear it; empty: leave it), 5. a running export, 6. clean mode, 7. the
 * expanded view. Otherwise nothing: Escape never closes the app.
 */
export function escTarget(c: EscContext): EscTarget {
  if (c.dialogOpen) return 'dialog';
  if (c.menuOpen) return 'menu';
  if (c.peekOpen) return 'peek';
  if (c.searchFocused) return c.searchValue === '' ? 'search-blur' : 'search-clear';
  if (c.exporting) return 'export';
  if (c.clean) return 'clean';
  if (c.expanded) return 'collapse';
  return 'none';
}
