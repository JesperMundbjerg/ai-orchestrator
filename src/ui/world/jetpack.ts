// The owl's jetpack (hold B outdoors): pure easing, speed and look, so the mesh and the
// movement only read numbers and nothing allocates per frame.

/** Boost cruise speed, m/s: three times the Shift speed (9). Checked against terrain streaming. */
export const BOOST_SPEED = 27;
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
export function boostSpeed(base: number, level: number): number {
  return base + (BOOST_SPEED - base) * smooth(unit(level));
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
