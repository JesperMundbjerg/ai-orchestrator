// Riding the chairlift as the founder's owl, as pure functions of time on the same loop as the
// chairs (SkiArea.gripAt), so the owl stays on its chair. A ride is fixed when it starts (which
// chair, which seat, where on the loop, when), so a tab hidden for minutes still ends at the top.
import type { SeatPose, Riding } from "./liftRide.ts";
import { CHAIRS, HANGER, LIFT_SPEED, SEAT, type Placement, placement, type SkiArea } from "./ski.ts";

/** Boarding needs this much line left, so a click near the top does not end the ride at once. */
export const MIN_RIDE = 15;

export interface Ride {
  chair: number;
  /** -1 or 1: the side of the double chair the owl takes. */
  seat: number;
  /** Loop distance of the chair's grip when the owl got on, and the time then (seconds). */
  start: number;
  since: number;
}

/** The seats skiers take on each chair; a skier always rides their own chair, on their own side. */
export function takenSeats(area: SkiArea): Array<Set<number>> {
  const out = Array.from({ length: CHAIRS }, () => new Set<number>());
  for (const k of area.skiers) out[k.chair]!.add(k.seat);
  return out;
}

/** Chair c's grip at a time, as a distance round the loop from the loading point (0 to loop). */
export function loopDistance(area: SkiArea, chair: number, seconds: number): number {
  const s = (chair * area.loop) / CHAIRS + seconds * LIFT_SPEED;
  return ((s % area.loop) + area.loop) % area.loop;
}

/**
 * Gets on a chair going up with a free seat: `prefer` (the chair clicked) if it can be ridden,
 * otherwise the one whose grip is nearest the point clicked. Null if none can (never with 26
 * chairs and 16 skiers, but the caller need not rely on it).
 */
export function board(area: SkiArea, seconds: number, x: number, z: number, prefer: number | null = null, grip: Placement = placement()): Ride | null {
  const taken = takenSeats(area);
  let best: Ride | null = null, bestDistance = Infinity;
  for (let c = 0; c < CHAIRS; c++) {
    const s = loopDistance(area, c, seconds);
    if (s > area.line - MIN_RIDE) continue;
    const seat = !taken[c]!.has(-1) ? -1 : !taken[c]!.has(1) ? 1 : 0;
    if (!seat) continue;
    area.gripAt(s, grip);
    const distance = c === prefer ? -1 : Math.hypot(grip.x - x, grip.z - z);
    if (distance < bestDistance) { best = { chair: c, seat, start: s, since: seconds }; bestDistance = distance; }
  }
  return best;
}

/**
 * The owl's seat at a time: on its chair's seat while going up, and the unload point (the seat at
 * the top station) once the chair gets there, with `done` set.
 */
export function seatAt(area: SkiArea, ride: Ride, seconds: number, out: SeatPose, grip: Placement): SeatPose {
  const travelled = ride.start + Math.max(0, seconds - ride.since) * LIFT_SPEED;
  out.done = travelled >= area.line;
  out.along = Math.min(travelled, area.line);
  out.left = area.line - out.along;
  area.gripAt(out.along, grip);
  const offset = ride.seat * SEAT;
  out.x = grip.x + Math.cos(grip.yaw) * offset;
  out.z = grip.z - Math.sin(grip.yaw) * offset;
  out.y = grip.y - HANGER;
  out.yaw = grip.yaw;
  out.side = ride.seat;
  return out;
}

/** A ride as the owl reads it; its scratch grip is its own, so reading it allocates nothing. */
export function riding(area: SkiArea, ride: Ride): Riding {
  const grip = placement();
  return { seat: (seconds, out) => seatAt(area, ride, seconds, out, grip) };
}
