// Flying the founder's eagle by keys alone (Player.tsx), pure so the feel is tested without a
// browser: ↑/↓ fly forward and back the way the eagle points, climb or dive included; W/S tilt
// its nose up and down; A/D (or ←/→) turn it, and it banks into the turn; Q/E sidestep. A drag
// only swings the camera round it (orbit.ts), so nothing needs the trackpad. Nothing here allocates per frame.

/** Turning, rad/s: the old Q/E rate, faster with Shift. */
export const TURN_RATE = 1.8;
export const TURN_FAST = 2.7;
/** Tilting the nose up or down, rad/s. */
export const PITCH_RATE = 0.85;
/** How quickly a turn or a tilt eases in and out, seconds (exponential, frame-rate independent). */
export const EASE = 0.18;
/** The eagle's roll at the full turn rate, radians: it leans into turns as an eagle does. */
export const MAX_BANK = 0.5;
/** The keys tilt the nose no higher than this; the camera's orbit (a drag) still reaches the view's own limit. */
export const NOSE_UP = 0.95;
/** The view's own limits on pitch (the orbiting camera's too). */
export const PITCH_MIN = -1.5;
export const PITCH_MAX = 1.0;
/** Climbing stops this high above the ground below, metres, so the land stays in view under the outdoor fog (48 to 112 m). */
export const CEILING = 40;
/** The eagle, drawn ahead and below the view, keeps this far above the ground as the nose tips down. */
export const CLEARANCE = 0.5;
/** Diving, the flare starts as if the ground were this many seconds of the descent nearer, so it is gentle even at boost speed. */
export const FLARE_AHEAD = 0.45;

/** What the held keys ask for, each -1, 0 or 1. */
export interface FlyInput {
  /** ↑ (1) or ↓ (-1): along the nose. */
  ahead: number;
  /** W (1) or S (-1): nose up or down. */
  climb: number;
  /** D or → (1), A or ← (-1): turn right or left. */
  turn: number;
  /** E (1) or Q (-1): sidestep. */
  side: number;
  fast: boolean;
  boost: boolean;
}

export const flyInput = (): FlyInput => ({ ahead: 0, climb: 0, turn: 0, side: 0, fast: false, boost: false });

const axis = (held: ReadonlySet<string>, plus: readonly string[], minus: readonly string[]) =>
  Number(plus.some((code) => held.has(code))) - Number(minus.some((code) => held.has(code)));

/** Reads held key codes (KeyboardEvent.code) into `out`. */
export function readKeys(held: ReadonlySet<string>, out: FlyInput = flyInput()): FlyInput {
  out.ahead = axis(held, ["ArrowUp"], ["ArrowDown"]);
  out.climb = axis(held, ["KeyW"], ["KeyS"]);
  out.turn = axis(held, ["KeyD", "ArrowRight"], ["KeyA", "ArrowLeft"]);
  out.side = axis(held, ["KeyE"], ["KeyQ"]);
  out.fast = held.has("ShiftLeft") || held.has("ShiftRight");
  out.boost = held.has("KeyB");
  return out;
}

/** The eased turn and tilt rates, rad/s; positive turns right and tilts the nose up. */
export interface Rates {
  yaw: number;
  pitch: number;
}

export const rates = (): Rates => ({ yaw: 0, pitch: 0 });

/** Eases the turn and tilt rates towards what the keys ask, so a tap never snaps the view. Writes into `rate`. */
export function easeRates(rate: Rates, input: FlyInput, seconds: number): Rates {
  const k = 1 - Math.exp(-Math.max(0, seconds) / EASE);
  rate.yaw += (input.turn * (input.fast ? TURN_FAST : TURN_RATE) - rate.yaw) * k;
  rate.pitch += (input.climb * PITCH_RATE - rate.pitch) * k;
  // Settled: exactly still, so an idle view stops asking for frames.
  if (!input.turn && Math.abs(rate.yaw) < 1e-4) rate.yaw = 0;
  if (!input.climb && Math.abs(rate.pitch) < 1e-4) rate.pitch = 0;
  return rate;
}

/** How far the eagle rolls into a turn at this turn rate, radians; positive rolls its right wing down. */
export function bank(yawRate: number): number {
  return Math.max(-1, Math.min(1, yawRate / TURN_FAST)) * MAX_BANK;
}

/**
 * The lowest the nose may point (camera pitch) with the view `above` metres over the ground, so the
 * eagle, drawn `distance` ahead and `drop` below along the view, stays CLEARANCE above it. Flying
 * down to the ground, the nose flares up to this: the eagle lands rather than diving into the hill.
 * `sinking` (m/s, descending) starts the flare higher, FLARE_AHEAD seconds early.
 */
export function lowestPitch(above: number, framing: { distance: number; drop: number }, sinking = 0): number {
  // Conservative on drop (cos of the pitch is at most 1): the eagle is at most this low.
  const room = (above - Math.max(0, sinking) * FLARE_AHEAD - framing.drop - CLEARANCE) / framing.distance;
  return room >= 1 ? PITCH_MIN : room <= 0 ? 0 : Math.max(PITCH_MIN, -Math.asin(room));
}

/**
 * The view's pitch after a frame of tilting at `rate`. W never tilts it past NOSE_UP nor S below
 * `lowest` (a pitch a drag left beyond them stays until a key moves it back). While `flying`, the
 * nose flares up with `lowest` as the ground nears; one a drag left far below it eases up instead.
 */
export function tilt(pitch: number, rate: number, seconds: number, lowest: number, flying: boolean): number {
  let p = pitch + rate * Math.max(0, seconds);
  if (rate > 0) p = Math.min(p, Math.max(pitch, NOSE_UP));
  if (rate < 0) p = Math.max(p, Math.min(pitch, lowest));
  if (flying && p < lowest) p = pitch >= lowest - 0.05 ? lowest : p + (lowest - p) * Math.min(1, Math.max(0, seconds) * 4);
  return Math.max(PITCH_MIN, Math.min(PITCH_MAX, p));
}

/** A unit direction in the world: x east, y up, z south (yaw 0 looks to -z, the camera's default). */
export interface Direction {
  x: number;
  y: number;
  z: number;
}

/**
 * Which way the keys move the eagle: `ahead` along its nose, `climb` radians above level (the
 * view's pitch less its level pitch), and `side` straight right. Writes a unit vector into `out`
 * (all zero with no movement asked).
 */
export function along(yaw: number, climb: number, ahead: number, side: number, out: Direction): Direction {
  const c = Math.cos(climb);
  out.x = Math.sin(yaw) * c * ahead + Math.cos(yaw) * side;
  out.y = Math.sin(climb) * ahead;
  out.z = -Math.cos(yaw) * c * ahead + Math.sin(yaw) * side;
  const len = Math.hypot(out.x, out.y, out.z);
  if (len > 0) { out.x /= len; out.y /= len; out.z /= len; }
  return out;
}

/** The eagle's height: `alt` is the view's height (before an overview lift); `grounded`, it follows the ground. */
export interface Height {
  alt: number;
  grounded: boolean;
}

/**
 * A frame's climb or dive of `dy` metres with the lowest view height `floor` and the ground below
 * at `ground`. On the ground the eagle follows it, up and down, until it climbs away; in the air it
 * holds its height as the land passes under it, never sinks below `floor` (meeting the ground, it
 * has landed) and climbs no higher than CEILING over the ground (a falling slope may leave it higher).
 */
export function rise(height: Height, dy: number, floor: number, ground: number): Height {
  if (height.grounded && dy <= 0) { height.alt = floor; return height; }
  let alt = height.alt + dy;
  if (dy > 0) alt = Math.min(alt, Math.max(height.alt, ground + CEILING));
  if (alt <= floor) { height.alt = floor; height.grounded = true; }
  else { height.alt = alt; height.grounded = false; }
  return height;
}
