// Putting the skis on anywhere on the mountain: where the founder's eagle, on foot or flying over
// the ski area, can put its skis on and set off from, and which way they point. Pure and
// allocation-free (the button's availability is read every frame).
//
// Skiable snow is what steer.ts lets the skis go: the groomed band, and the off-piste where it opens
// off the right side, from the pair's level at the top down to the top of the flat apron, clear of
// the top station's bull wheel and low chairs and of the off-piste's trees, rocks and stumps. Over
// anything else (forest, rock, the lift and station keep-out, just past an edge) the skis go on at
// the nearest skiable snow, if that is within REACH plan metres; further from the run than that the
// eagle is not on the mountain, and there is no button (the founder's choice is recorded in
// docs/WILDS.md, "Putting the skis on anywhere").
//
// They point the way the eagle faces when the snow falls that way (FALLS), so the founder chooses the
// line by looking down it. Facing up or across the hill, where it would stand or only creep along at the minimum push, they point
// down the fall line instead, and on the flat down the run. Near a side they never point out of the
// band (where the side moves in, as the finish's left side and the off-piste's funnel do, down the
// run would): there they point just back in, along the side.
import type { SkiArea } from "./ski.ts";
import { BAND, OFF_WIDE, RUN } from "./mountain.ts";
import { EAGLE_R, OBSTACLES, touching } from "./offPiste.ts";
import { EDGE, STILL, U_STOP, U_TOP, leftAt, rightAt, runFrom, runPoint, station } from "./steer.ts";

/** Within this many plan metres of skiable snow the eagle is on the mountain, and the skis can go on. */
export const REACH = 25;
/** The lowest start: the top of the flat apron, where standing still ends a descent. */
export const START_LAST = U_STOP - STILL;
/** Starts this far inside the band's sides, so the edge's stop doesn't hold the skis at once. */
export const INSIDE = 1;
/** Facing a way the snow falls at least this steeply (rise over run), the skis point that way. */
export const FALLS = 0.08;
/** Gentler than this all round is the flat: the skis point down the run. */
const LEVEL = 0.02;
/** The snow's slope is read over this half-length, as steer.ts reads it. */
const SPAN = 2;
/** Pushed out of an obstacle to this much beyond touching it. */
const CLEAR = 0.05;
/** Near a side, the skis point at least this far (radians) back in from its line. */
const ALONG = 0.15;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Where the skis go on: in the run's frame and the plan, which way they point (lift convention, atan2(dx, dz)), and how far that is from where the eagle was. */
export interface Spot { u: number; s: number; x: number; z: number; yaw: number; moved: number }
export const spot = (): Spot => ({ u: 0, s: 0, x: 0, z: 0, yaw: 0, moved: 0 });

/** A plan box round everything within REACH of skiable snow (the band, the off-piste, the frame up to the pair): outside it there is nothing to work out. */
const BOX = (() => {
  const pad = BAND + OFF_WIDE + REACH + Math.abs(U_TOP) + 2;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < RUN.length; i += 2) { minX = Math.min(minX, RUN[i]!); maxX = Math.max(maxX, RUN[i]!); minZ = Math.min(minZ, RUN[i + 1]!); maxZ = Math.max(maxZ, RUN[i + 1]!); }
  return [minX - pad, maxX + pad, minZ - pad, maxZ + pad] as const;
})();
/** Whether plan (x, z) is anywhere near the ski area: a cheap first look before skiSpot. */
export const nearSkiArea = (x: number, z: number) => x >= BOX[0] && x <= BOX[1] && z >= BOX[2] && z <= BOX[3];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const AT = { u: 0, s: 0 };

/** (u, s) held inside the skiable band: below the pair's level, above the apron, INSIDE the sides. */
function inBand(at: { u: number; s: number }) {
  at.u = clamp(at.u, U_TOP, START_LAST);
  at.s = clamp(at.s, leftAt(at.u) + INSIDE, rightAt(at.u) - INSIDE);
}

/** Whether skis at (u, s) stand on skiable snow: in the band, clear of the station and of every obstacle. */
export function skiable(area: SkiArea, u: number, s: number): boolean {
  if (u < U_TOP || u > START_LAST || s < leftAt(u) + INSIDE - 1e-6 || s > rightAt(u) - INSIDE + 1e-6) return false;
  AT.u = u; AT.s = s;
  if (station(area, AT) > 0) return false;
  const p = runPoint(area, u, s);
  return touching(p.x, p.z) < 0;
}

/**
 * Where skis put on by the eagle at plan (x, z), facing `facing` (lift convention), go on: there if
 * that is skiable snow, otherwise the nearest skiable snow; written into `out`. Null when that is
 * further than REACH: the eagle is not on the mountain.
 */
export function skiSpot(area: SkiArea, x: number, z: number, facing: number, out: Spot): Spot | null {
  if (!nearSkiArea(x, z)) return null;
  runFrom(area, x, z, AT);
  // The frame's crossing lines fan out beyond the bends' radius: far off the run is not on it.
  if (Math.abs(AT.s) > 120) return null;
  let u = AT.u, s = AT.s;
  // Into the band, out of the station, out of any obstacle; each push can only bring it nearer the
  // band's middle or out into open snow, so a few rounds settle it.
  for (let round = 0; round < 6; round++) {
    AT.u = u; AT.s = s;
    inBand(AT);
    if (AT.u < 12) station(area, AT);
    inBand(AT);
    const p = runPoint(area, AT.u, AT.s), px = p.x, pz = p.z, hit = touching(px, pz);
    u = AT.u; s = AT.s;
    if (hit < 0) break;
    // Straight out from the obstacle's middle; right on it, across towards the groomed run.
    const o = OBSTACLES[hit]!, dx = px - o.x, dz = pz - o.z, d = Math.hypot(dx, dz);
    const ux = d > 1e-6 ? dx / d : Math.cos(p.yaw), uz = d > 1e-6 ? dz / d : -Math.sin(p.yaw), reach = o.r + EAGLE_R + CLEAR;
    runFrom(area, o.x + ux * reach, o.z + uz * reach, AT);
    u = AT.u; s = AT.s;
  }
  if (!skiable(area, u, s)) return null;
  const p = runPoint(area, u, s), down = p.yaw;
  out.u = u; out.s = s; out.x = p.x; out.z = p.z;
  out.moved = Math.hypot(p.x - x, p.z - z);
  if (out.moved > REACH) return null;
  // Which way: the eagle's facing if the snow falls that way, else the fall line, else down the run.
  const gx = (area.groundAt(p.x + SPAN, p.z) - area.groundAt(p.x - SPAN, p.z)) / (2 * SPAN);
  const gz = (area.groundAt(p.x, p.z + SPAN) - area.groundAt(p.x, p.z - SPAN)) / (2 * SPAN);
  const drop = -(gx * Math.sin(facing) + gz * Math.cos(facing));
  out.yaw = drop >= FALLS ? Math.atan2(Math.sin(facing), Math.cos(facing)) : Math.hypot(gx, gz) >= LEVEL ? Math.atan2(-gx, -gz) : down;
  // Within EDGE of a side, never pointing out of the band (where a side moves in, down the run
  // would): turned just back in, along the side's own line, so the edge's stop doesn't hold the
  // skis from the start.
  const a = wrap(down - out.yaw), lo = leftAt(u), hi = rightAt(u);
  const least = s < lo + EDGE ? Math.atan(leftAt(u + 0.5) - leftAt(u - 0.5)) + ALONG : -Infinity;
  const most = s > hi - EDGE ? Math.atan(rightAt(u + 0.5) - rightAt(u - 0.5)) - ALONG : Infinity;
  if (a < least || a > most) out.yaw = wrap(down - Math.min(most, Math.max(least, a)));
  return out;
}
