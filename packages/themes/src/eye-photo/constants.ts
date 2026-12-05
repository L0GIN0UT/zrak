/**
 * Tuning of the photo eye. Behaviour constants (timings, pupil, threat, spokes, palette) are the
 * crimson eye's (`../eye/constants`); this file holds what is specific to the picture layers.
 * Lengths are design rows of the 168 x 74 grid unless a name says otherwise.
 */

/** Skin layer texels per grid cell, both ways (the layers are built for this, see the script). */
export const TEXELS = 2.5;
/** Iris radius and the share of it that the limbal ring takes (rows). */
export const IRIS_R = 31;
export const RING_W = 2.6;
/** Iris brightness: floor and span over the polar texture (0..1). */
export const IRIS_BASE = 0.5;
export const IRIS_GAIN = 0.62;
/** Opening columns whose lid gap is below this many rows count as skin. */
export const MIN_GAP = 0.4;
/** Skin brightness scale (the layer is already tone-mapped) and the tone of skin (palette q). */
export const SKIN_GAIN = 0.92;
/** The lower skin is dragged up by this many rows (clamped at the picture edge) while the lid is shut. */
export const DRAG_BOTTOM = 11;
/** Rows over which the bottom drag ramps in. */
export const DRAG_BOTTOM_ROWS = 16;
/** The top-left patch: skin pulled up by this many rows at full closure, columns and rows it covers. */
export const DRAG_TOPLEFT = 20;
export const TOPLEFT_COLS: readonly [number, number] = [0.02, 0.3];
export const TOPLEFT_ROWS = 20;
/** Opening spans design columns of the skin layer (sclera shading is normalised to it). */
export const OPEN_COL_MID = 83.5;
export const OPEN_COL_HALF = 71.5;
/** Horizontal offset (texels) of the two diagonal taps that are averaged per cell. */
export const TAP = 0.8;
/** Closing lid tilt: the left end of the upper lid leads the right by this share of the gap. */
export const LID_TILT = 0.5;

/** Ball shading: the photo's sclera is bright to the corners, so softer than the crimson eye's. */
export const BALL_DIM = 0.6;
export const SHADE_UP_MIN = 0.42;
export const SHADE_UP_ROWS = 8;
export const SHADE_LO_MIN = 0.6;
export const SHADE_LO_ROWS = 4;
export const SCLERA_L = 1.12;
/** Pink cast of the sclera toward the corners (palette q), where it starts, and the share of the click flush it takes. */
export const SCLERA_TINT = 0.5;
export const SCLERA_TINT_FROM = 0.3;
export const SCLERA_FLUSH = 0.7;
/** How much of the brightness the skin of a closing upper lid loses (0..1 at full closure). */
export const LID_FADE = 0.85;

// --- shut lid -----------------------------------------------------------------------------------
/** Below this lid opening the lids meet and the seam shows (it thins out as the lid opens). */
export const SEAM_OPEN_MAX = 0.12;
/** Share of the seam row left empty by static noise, and share of the lash row beneath it drawn. */
export const SEAM_GAP_SHARE = 0.08;
export const SEAM_LASH_SHARE = 0.5;
/** Largest row step between neighbouring columns that is bridged with dashes. */
export const SEAM_BRIDGE_MAX = 3;
/** Seam tone (palette q: warm white) and brightness. */
export const SEAM_Q = 0.08;
export const SEAM_L = 0.92;
/** Lid speckle: closure from which it shows (full at 1), share of the lid cells kept, brightness. */
export const SPECK_CLOSURE_FROM = 0.5;
export const SPECK_KEEP = 0.3;
export const SPECK_GAIN = 0.9;
/** Lid columns fade the speckle in over this share of the widest gap. */
export const SPECK_EDGE = 0.35;
