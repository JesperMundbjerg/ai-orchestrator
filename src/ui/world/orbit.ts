// The camera orbiting round the founder's animal (Player.tsx), pure so it is tested without a browser.
// The founder asked: "dragging the cursor around should no longer change direction avatar is facing.
// I should instead be able to see the avatar from multiple angles i can see it from front for
// instance when dragging". So the animal's heading (the view's yaw and pitch, which the keys turn and
// tilt and along which they move it) is kept apart from the camera's: a drag changes only an orbit,
// an offset in yaw (all the way round) and pitch (within the view's limits) added to the heading.
// The camera stands back from the animal along the orbited direction, as it stood back along the
// heading before, so with no orbit nothing is drawn differently. Nothing here allocates per frame.

import { PITCH_MAX, PITCH_MIN } from "./flyControls.ts";

/** Radians the orbit turns per pixel dragged at the usual zoom: the old drag-to-look rates. */
export const DRAG_YAW = 0.004;
export const DRAG_PITCH = 0.003;
/** Moving under its own steam, the camera swings back behind the animal with this time constant, seconds: 95% back in about 1 s. */
export const EASE_BACK = 1 / 3;
/** The camera keeps this far above the ground (or the water's surface) under it, metres. */
export const CAMERA_CLEAR = 0.6;

/** The camera's offset from the animal's heading, radians. Yaw positive turns the camera to the right round the animal (as dragging right does). */
export interface Orbit {
  yaw: number;
  pitch: number;
}

export const orbit = (): Orbit => ({ yaw: 0, pitch: 0 });

export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
export const clampPitch = (p: number) => Math.max(PITCH_MIN, Math.min(PITCH_MAX, p));

/**
 * A drag of (dx, dy) pixels: drag right swings the camera round to the right, drag up looks up
 * (from lower down), as the old look-around did. `gain` slows it zoomed in (fov / usual fov). The
 * orbit's pitch is kept so that the camera's pitch (heading pitch + orbit pitch) stays in the view's
 * limits. The heading is not touched: there is none here to touch.
 */
export function dragOrbit(o: Orbit, dx: number, dy: number, gain: number, headingPitch: number): Orbit {
  o.yaw = wrap(o.yaw + dx * DRAG_YAW * gain);
  o.pitch = clampPitch(headingPitch + o.pitch - dy * DRAG_PITCH * gain) - headingPitch;
  return o;
}

/** Moving, the orbit eases back to behind the animal (frame-rate independent, along the shorter way round); still, it stays where it was left. */
export function easeOrbit(o: Orbit, moving: boolean, seconds: number): Orbit {
  if (!moving) return o;
  const keep = Math.exp(-Math.max(0, seconds) / EASE_BACK);
  o.yaw = wrap(o.yaw) * keep;
  o.pitch *= keep;
  // Settled: exactly behind, so an idle view stops asking for frames.
  if (Math.abs(o.yaw) < 1e-4) o.yaw = 0;
  if (Math.abs(o.pitch) < 1e-4) o.pitch = 0;
  return o;
}

export const orbiting = (o: Orbit) => o.yaw !== 0 || o.pitch !== 0;

/** The camera's yaw and pitch: the heading's plus the orbit, the pitch in the view's limits. */
export function cameraAngles(headingYaw: number, headingPitch: number, o: Orbit, out = { yaw: 0, pitch: 0 }): { yaw: number; pitch: number } {
  out.yaw = headingYaw + o.yaw;
  out.pitch = clampPitch(headingPitch + o.pitch);
  return out;
}

export interface Vec3 { x: number; y: number; z: number }

/**
 * Where the animal is drawn from a camera at the origin looking along (yaw, pitch): (0, -drop,
 * -distance) in the camera's frame, an Euler (pitch, -yaw, 0) in YXZ order, as three.js turns the
 * camera (yaw 0 looks to -z, yaw π/2 to +x). The camera stands at the animal less this.
 */
export function standBack(yaw: number, pitch: number, framing: { distance: number; drop: number }, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const d = framing.drop, D = framing.distance;
  const reach = d * Math.sin(pitch) + D * Math.cos(pitch);
  out.x = reach * Math.sin(yaw);
  out.y = D * Math.sin(pitch) - d * Math.cos(pitch);
  out.z = -reach * Math.cos(yaw);
  return out;
}

/**
 * How far to tilt the camera down round the animal (radians, 0 to `most`) so that standing back from
 * it the camera keeps clear of the ground: `clear(pitch)` is the camera's height over what it must
 * stay above at that pitch (negative is inside). Tilting down lifts the camera up behind the animal.
 */
export function dipFor(pitch: number, most: number, clear: (pitch: number) => number): number {
  if (clear(pitch) >= 0) return 0;
  if (clear(pitch - most) < 0) return most;
  let lo = 0, hi = most;
  for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (clear(pitch - mid) < 0) lo = mid; else hi = mid; }
  return hi;
}
