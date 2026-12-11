// The owl's jetpack (hold B, anywhere): pure easing, speed, the building's outside wall and the
// look, so the mesh and the movement only read numbers and nothing allocates per frame.
import type { Rect } from "./building.ts";

/** Boost cruise speed, m/s: three times the Shift speed (9). Checked against terrain streaming. */
export const BOOST_SPEED = 27;
/** Indoors the boost tops out at 1.5× Shift: the hall (29 m across) takes about two seconds, not one. */
export const INDOOR_BOOST_SPEED = 13.5;
/** Beyond the outside wall the top speed rises to the full boost over this many metres, so leaving never snaps. */
export const OPEN_AFTER = 12;
/** Boosting keeps this far from the outside wall, and needs this much clearance on each side of the door. */
export const WALL_PAD = 0.5;
/** How quickly the boost spools up and dies down, per second (exponential, frame-rate independent). */
const SPOOL_UP = 3.2;
const SPOOL_DOWN = 5;
/** Below this the pack is fully away: hidden, no draw calls, no movement. */
export const BOOST_OFF = 0.002;

const unit = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Ease the boost level (0 off, 1 full) towards whether B is held; it never snaps. */
export function boostLevel(current: number, held: boolean, seconds: number): number {
  const level = unit(current);
  const rate = held ? SPOOL_UP : SPOOL_DOWN;
  const next = level + (Number(held) - level) * (1 - Math.exp(-rate * Math.max(0, seconds)));
  return !held && next < BOOST_OFF ? 0 : next;
}

/**
 * Ground speed at a boost level. With direction keys held, it blends from their speed (walk or
 * Shift) up to the boost; with none, the jetpack alone pushes forward, from nothing.
 */
export function boostSpeed(base: number, level: number, top = BOOST_SPEED): number {
  return base + (top - base) * smooth(unit(level));
}

/**
 * The boost's top speed, given how far the owl is beyond the building's outside wall (0 inside):
 * the indoor speed in the building, rising smoothly to the full boost over the first metres out.
 */
export function boostTop(beyond: number): number {
  return INDOOR_BOOST_SPEED + (BOOST_SPEED - INDOOR_BOOST_SPEED) * smooth(unit(beyond / OPEN_AFTER));
}

/**
 * Where a boosted step from (fx, fz) towards (tx, tz) may end: it crosses the building's outside
 * wall only through the front door (in the wall at `outline.maxZ`), and otherwise slides along the
 * wall on the side it started, never pushed back if it already stands closer. Writes into `out`.
 */
export function boostStep(fx: number, fz: number, tx: number, tz: number, outline: Rect, door: { x: number; width: number }, out: { x: number; z: number }): { x: number; z: number } {
  const o = outline, pad = WALL_PAD;
  const inside = (x: number, z: number) => x > o.minX && x < o.maxX && z > o.minZ && z < o.maxZ;
  const from = inside(fx, fz);
  out.x = tx; out.z = tz;
  if (from === inside(tx, tz)) return out;
  if (fz < o.maxZ !== tz < o.maxZ) {
    const x = fx + ((tx - fx) * (o.maxZ - fz)) / (tz - fz);
    if (Math.abs(x - door.x) <= door.width / 2 - pad) return out;
  }
  if (from) {
    out.x = Math.min(Math.max(tx, Math.min(o.minX + pad, fx)), Math.max(o.maxX - pad, fx));
    out.z = Math.min(Math.max(tz, Math.min(o.minZ + pad, fz)), Math.max(o.maxZ - pad, fz));
  } else if (fx <= o.minX) out.x = Math.min(tx, Math.max(o.minX - pad, fx));
  else if (fx >= o.maxX) out.x = Math.max(tx, Math.min(o.maxX + pad, fx));
  else if (fz <= o.minZ) out.z = Math.min(tz, Math.max(o.minZ - pad, fz));
  else out.z = Math.max(tz, Math.min(o.maxZ + pad, fz));
  return out;
}

/** The pack unfolds early in the spool-up and folds away last as it dies down. */
export function packScale(level: number): number {
  return smooth(unit(level * 3));
}

/** Flame length as a fraction of full: grows with the boost and flickers, the same at any frame rate. */
export function flameLength(level: number, seconds: number, nozzle: number): number {
  const l = unit(level);
  if (l <= 0) return 0;
  const t = seconds + nozzle * 0.37;
  const flicker = 0.86 + 0.09 * Math.sin(t * 47) + 0.06 * Math.sin(t * 29 + 1.3) + 0.04 * Math.sin(t * 83 + 2.1);
  return smooth(l) * flicker;
}

/** A small wide-angle kick while boosting, in degrees, for a sense of speed. */
export function boostFovKick(level: number): number {
  return 9 * smooth(unit(level));
}
