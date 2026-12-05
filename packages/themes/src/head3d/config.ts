import type { HeadModel } from './model';

/** What differs between the two heads (the behaviour switches on `kind`). */
export interface HeadConfig {
  readonly kind: 'skull' | 'statue';
  /** The decoded point cloud (memoised by the subject module). */
  readonly model: () => HeadModel;
  /** Direction toward the light in view space (x right, y up, z toward the viewer); normalised. */
  readonly light: readonly [number, number, number];
  /** Lambert gain, ambient (times baked occlusion), rim gain and highlight gain. */
  readonly diffuse: number;
  readonly ambient: number;
  readonly rim: number;
  readonly spec: number;
  /** Gain of the unsharp pass on the shaded head (local contrast). */
  readonly contrast: number;
  /** Crimson fill light gain (it comes from the side opposite to the key). */
  readonly fillGain: number;
  /** Tone curve exponent (above 1 darkens the mid tones) and the model scale (1 = as generated). */
  readonly gamma: number;
  readonly scale: number;
  /** How much baked occlusion darkens (0 = none, 1 = full): the statue keeps soft eye sockets. */
  readonly aoStrength: number;
  /** Shift of the model on screen in design rows (positive = up). */
  readonly offsetY: number;
  /** Fixed camera tilt (radians, positive looks down on the head). */
  readonly tilt: number;
  /** Eye light anchors in model space (rows): the skull's sockets or the statue's eyeballs. */
  readonly embers: readonly (readonly [number, number, number])[];
  /** Largest turn toward the cursor (radians), spring rate (rad/s), sway amplitudes when the cursor is away. */
  readonly yawMax: number;
  readonly pitchMax: number;
  readonly omega: number;
  readonly swayYaw: number;
  readonly swayPitch: number;
  /** Eye lights: largest offset inside the eye (model rows, x / y), size and strength factors, slow blink. */
  readonly eyeReach: readonly [number, number];
  readonly eyeScale: number;
  readonly eyeGlow: number;
  readonly blink: boolean;
  /** Largest jaw opening, radians. */
  readonly jawMax: number;
}

export const HEAD_STEP = 1 / 120;
