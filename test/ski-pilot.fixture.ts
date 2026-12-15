// A test pilot for the eagle on skis, as a careful founder would steer: towards a line down the run
// (the middle of the groomed band by default), round the off-piste's obstacles, and off one it
// stands against. Shared by test/offpiste.test.ts and the off-piste browser evidence; it reads only
// the steered state and the fixed obstacles, as the founder reads the screen.
import type { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { EAGLE_R, OBSTACLES } from "../src/ui/world/regions/mountain/offPiste.ts";
import { LIMIT, leftAt, rightAt, runPoint, type Run } from "../src/ui/world/regions/mountain/steer.ts";

/** Looks this far ahead, and wants this much room beside an obstacle (beyond touching it). */
const AHEAD = 14, ROOM = 0.7;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Whether skis heading `yaw` from plan (x, z) run clear of every obstacle for AHEAD metres. */
export function clearAhead(x: number, z: number, yaw: number): boolean {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  for (const o of OBSTACLES) {
    const dx = o.x - x, dz = o.z - z;
    if (Math.abs(dx) > AHEAD + 3 || Math.abs(dz) > AHEAD + 3) continue;
    const along = dx * fx + dz * fz, side = dx * fz - dz * fx;
    if (along > -0.2 && along < AHEAD && Math.abs(side) < o.r + EAGLE_R + ROOM) return false;
  }
  return true;
}

/** How steeply the snow falls along heading `yaw` at plan (x, z), read as steer.ts reads it (over 2 m). */
export function dropAlong(area: SkiArea, x: number, z: number, yaw: number): number {
  const e = 2, gx = (area.groundAt(x + e, z) - area.groundAt(x - e, z)) / (2 * e), gz = (area.groundAt(x, z + e) - area.groundAt(x, z - e)) / (2 * e);
  return -(gx * Math.sin(yaw) + gz * Math.cos(yaw));
}

/**
 * The key to hold now (-1 A, 1 D, 0 hands off) to head for `target(u)` metres right of the
 * centreline 8 m on (the middle of the groomed band if left out), on the nearest heading that is
 * clear of obstacles and, slow, points well downhill (the off-piste's bumps turn the fall line).
 * Careless, it heads for the target whatever stands in the way.
 */
export function pilot(area: SkiArea, r: Run | null, target?: (u: number) => number, careless = false): number {
  if (!r || r.done || r.fallen > 0) return 0;
  const most = r.v < 0.5 ? 0.35 : 0.8, lo = leftAt(r.u), slope = Math.atan(leftAt(r.u + 0.5) - leftAt(r.u - 0.5));
  const aim = target ? target(r.u + 8) : (leftAt(r.u + 8) + LIMIT) / 2;
  let want = Math.max(-most, Math.min(most, Math.atan2(aim - r.s, 8)));
  // Near a side, only headings back into the band (inside the right side where it closes in, the
  // off-piste's funnel back onto the run, along it).
  const hi = rightAt(r.u), closing = Math.atan(rightAt(r.u + 0.5) - rightAt(r.u - 0.5));
  const least = r.s < lo + 4 ? slope + 0.2 : -Infinity, most2 = r.s > hi - 4 ? closing - 0.2 : Infinity;
  want = Math.min(most2, Math.max(least, want));
  const p = runPoint(area, r.u, r.s), x = p.x, z = p.z, down = p.yaw;
  // The nearest clear heading to the one wanted, either way, up to 1.3 rad off the way down;
  // slow, only one the snow falls along enough to get going.
  const steep = r.v < 1.5 ? 0.12 : -Infinity;
  let best = want;
  for (let k = 0; k <= 12; k++) {
    const tries = k === 0 ? [want] : [want + k * 0.12, want - k * 0.12];
    const found = tries.find((a) => Math.abs(a) <= 1.3 && a >= least && a <= most2 && (careless || clearAhead(x, z, wrap(down - a))) && dropAlong(area, x, z, wrap(down - a)) > steep);
    if (found !== undefined) { best = found; break; }
  }
  return Math.abs(r.a - best) < 0.08 ? 0 : r.a > best ? -1 : 1;
}
