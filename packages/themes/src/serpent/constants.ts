/** Units are rows of the design grid: the frame is 74 tall and about 118 wide, y up, z to the viewer. */

import type { SplatLook } from '../common/splat3d';

export const STEP = 1 / 120;
export const FONT_WEIGHT = 700;
export const DESIGN_ROWS = 74;
/** Radius around the origin that holds every point. */
export const CLOUD_RADIUS = 110;
export const FOOTPRINT = 1.15;

/** Glyphs from sparse to dense; a subset of the ramp the shared output stage draws from. */
export const CHARSET = ' .,-:=+*#$@';

export const LOOK: SplatLook = {
  light: [0, 0.6, 0.8],
  diffuse: 0,
  ambient: 0,
  rim: 0,
  spec: 0,
  fillGain: 0,
  gamma: 1,
  contrast: 0,
  aoStrength: 0,
};

/**
 * Palette coordinate 0..1: pale, mid and deep grey, then the crimson of the glow. The greys are
 * neutral on purpose: a colour scheme leaves them alone and recolours only the glow.
 */
export const PALETTE: readonly (readonly [number, number, number])[] = [
  [242, 242, 242],
  [178, 178, 178],
  [104, 104, 104],
  [255, 28, 62],
];

export const Q_PALE = 0;
export const Q_SLATE = 0.333;
export const Q_DEEP = 0.667;
export const Q_GLOW = 1;

/** Rest position, tilt (nose down, radians) and size of the head. */
export const HEAD_Y = 15;
export const HEAD_Z = 24;
export const HEAD_PITCH = 0.92;
/** The tilt at the peak of a strike: the snout stays well below the eyes as the mouth opens. */
export const STRIKE_PITCH = 0.45;

/** At rest the head lies off the middle, a little turned and tilted. */
export const HEAD_X = 2.6;
export const HEAD_YAW = -0.1;
export const HEAD_ROLL = 0.13;

/** How far the head turns and nods after the pointer, radians. */
export const YAW_REACH = 0.42;
export const PITCH_REACH = 0.22;

/** The strike: how long the head is driven forward and the two spring rates. */
export const STRIKE_HOLD = 0.5;
export const STRIKE_OMEGA = 22;
export const RECOIL_OMEGA = 7.5;
export const STRIKE_FORWARD = 14;
export const STRIKE_GROW = 0.26;
/** Opening of the lower and of the upper jaw at full strike, radians. */
export const JAW_DOWN = 0.66;
export const JAW_UP = 0.06;

/** Seconds after a click before the next flick of the tongue. */
export const TONGUE_REST = 1.8;

export const BURST_LEN = 0.5;
export const TONGUE_LEN = 0.6;
/** Seconds for the agitation left by clicks to fall by a factor of e. */
export const CALM_TC = 2.4;
