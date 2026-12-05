/**
 * The reference surface the themes are drawn for, shared by every theme that does not derive from
 * the eye: a 168 x 74 grid of cells 0.7 as wide as tall, in a dark maroon room.
 */
export const REFERENCE_GRID = { cols: 168, rows: 74 } as const;
/** Cell width / height of the reference grid. */
export const REFERENCE_CELL_ASPECT = 0.7;
/** Font weight the themes are drawn for. */
export const REFERENCE_FONT_WEIGHT = 600;
/** Colour of everything that is not glyph ink: a very dark maroon. */
export const REFERENCE_BACKGROUND = [14, 5, 7] as const;
/** The engine's default red-cyan separation in cell widths (a test pins it to the engine constant). */
export const DEFAULT_SPLIT_CELLS = 0.75;
