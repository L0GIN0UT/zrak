/**
 * Hash channels of the eye theme: the fourth argument of `rand4`. Every use has its own number, so
 * two different features can never read the same random stream.
 */
export const CH = {
  // static per-cell tables
  NOISE_A: 1,
  NOISE_B: 2,
  SKIN_PICK: 3,
  SKIN_GLYPH: 4,
  TRI_OFFSET: 6,
  TRI_RUN: 7,
  SKIN_BOTTOM_ROW: 8,
  NOISE_C: 9,
  // per-spoke tables
  SPOKE_JITTER: 11,
  SPOKE_LENGTH: 12,
  SPOKE_WIDTH: 13,
  SPOKE_PHASE: 14,
  SPOKE_LONG: 15,
  SPOKE_CURVE: 16,
  SPOKE_TIP: 17,
  SPOKE_DETACHED: 18,
  SPOKE_START: 19,
  // timing and seeds
  BLINK_JITTER: 21,
  SACCADE: 26,
  SACCADE_GAP: 27,
  BURST_SEED: 31,
  OVERDRIVE_SEED: 32,
  // closed-lid and overdrive stroke noise
  BAR_ON: 41,
  BAR_LEN: 42,
  BAR_TONE: 43,
  // short-burst tears
  TEAR_COUNT: 61,
  TEAR_ROW: 63,
  TEAR_LEN: 64,
  TEAR_MID: 65,
  TEAR_DIR: 66,
  TEAR_MAG: 67,
  TEAR_SIDE: 68,
  TEAR_DASH: 69,
  // overdrive tears
  OD_BLOCK: 71,
  OD_ON: 72,
  OD_MAG: 73,
  OD_DIR: 74,
  OD_LINES: 75,
  OD_LINE_ROW: 76,
  OD_LINE_GAPS: 77,
  // skin speck clusters
  SKIN_LEFT: 78,
  SKIN_MID: 80,
  SKIN_RIGHT: 81,
  SKIN_STREAK: 82,
  // lid skin speckle (inside the almond)
  LID_PICK: 103,
  LID_GLYPH: 104,
  // shading tables
  FIBRE: 90,
  ROW_BAND: 91,
  SPOKE_TONE: 92,
  BURST_BAND: 93,
  BURST_COL: 94,
  BURST_FULL: 95,
} as const;
