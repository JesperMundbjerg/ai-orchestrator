// Putting the skis on anywhere on the mountain's snow: where the founder's eagle, on foot or flying
// over the ski area, can put its skis on and set off from, and which way they point. Pure and
// allocation-free (the button's availability is read every frame).
//
// Skiable is what the skis run on (steer.ts): any snow the mountain draws white, the groomed run,
// the off-piste, the open snow either side and the flat run-out, clear of every obstacle the skis
// meet (the world's trees and rocks, the off-piste's, the lift's towers and stations), of the top
// station's keep-out and of the base station (within BASE of it the eagle is at the lift). Off
// snow or on an obstacle, the skis go on at the nearest skiable snow, if that is within REACH plan
// metres; further than that the eagle is not on the mountain, and there is no button (founder,
// 2026-12-21: "whenever skiing on snow"; until then only on the run's band down to the top of the
// apron, docs/WILDS.md).
//
// They point the way the eagle faces when the snow falls that way (FALLS), so the founder chooses the
// line by looking down it. Facing up or across the hill, where it would stand or only skate along on
// its legs, they point down the fall line instead, and on the flat down the run.
import type { SkiArea } from "./ski.ts";
import { BAND, BOTTOM, OFF_WIDE, RUN, RUN_LENGTH, TOP, snowMargin, snowWeight } from "./mountain.ts";
import { obstaclesOf } from "./obstacles.ts";
import { STILL, U_STOP, U_TOP, fallLine, runFrom, runPoint, station } from "./steer.ts";

/** Within this many plan metres of skiable snow the eagle is on the mountain, and the skis can go on. */
export const REACH = 25;
/** The top of the flat apron, where standing still ends a descent (skis put on below it get descent.ts's GRACE first). */
export const START_LAST = U_STOP - STILL;
/** Starts at least this far into the snow, in snow weight (0.5 is drawn half white; steer.ts runs to 0). */
export const INSIDE = 0.05;
/** Facing a way the snow falls at least this steeply (rise over run), the skis point that way. */
export const FALLS = 0.08;
/** Gentler than this all round is the flat: the skis point down the run. */
const LEVEL = 0.02;
/** Within this many plan metres of the base station the eagle is at the lift, not on the mountain: the station and its line's mouth (13.8 m out) kept clear. (The run itself passes 24 m from it.) */
export const BASE = 15;
/** Further off the run's centreline than this, the run's frame (which way is down the run) means nothing: not the ski area. */
const FRAME = 120;
/** The rings searched for the nearest skiable snow: every FINE metres out to FINE_TO (points 2 FINE apart round each), then every STEP (STEP apart). */
const FINE = 0.125, FINE_TO = 2, STEP = 1;
/** Within this of the base station, off the snow, the skis do not go on at the nearest snow (there is the lift's meadow and its gate, the lift-base view), nor on the snow past the run's end: kept clear. */
export const BASE_NEAR = 45;

/** Where the skis go on: in the run's frame and the plan, which way they point (lift convention, atan2(dx, dz)), and how far that is from where the eagle was. */
export interface Spot { u: number; s: number; x: number; z: number; yaw: number; moved: number }
export const spot = (): Spot => ({ u: 0, s: 0, x: 0, z: 0, yaw: 0, moved: 0 });

/** A plan box round everything within REACH of the ski area's snow: outside it there is nothing to work out. */
const BOX = (() => {
  const pad = Math.max(FRAME, BAND + OFF_WIDE) + REACH + Math.abs(U_TOP) + 2;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < RUN.length; i += 2) { minX = Math.min(minX, RUN[i]!); maxX = Math.max(maxX, RUN[i]!); minZ = Math.min(minZ, RUN[i + 1]!); maxZ = Math.max(maxZ, RUN[i + 1]!); }
  return [minX - pad, maxX + pad, minZ - pad, maxZ + pad] as const;
})();
/** Whether plan (x, z) is anywhere near the ski area: a cheap first look before skiSpot. */
export const nearSkiArea = (x: number, z: number) => x >= BOX[0] && x <= BOX[1] && z >= BOX[2] && z <= BOX[3];

const AT = { u: 0, s: 0 }, SLOPE = { yaw: 0, slope: 0 };

// Whether a point is within FRAME of the run's centreline, worked out once per CELL-metre cell (at
// its middle) the first time it is asked: the run's frame is the costly look, and the button asks
// round the eagle every frame. 0 not yet known, 1 in, 2 out.
const CELL = 4, NX = Math.ceil((BOX[1] - BOX[0]) / CELL), NZ = Math.ceil((BOX[3] - BOX[2]) / CELL);
const FRAMED = new Uint8Array(NX * NZ);
let framedFor: SkiArea | null = null;
function inFrame(area: SkiArea, x: number, z: number): boolean {
  if (framedFor !== area) { FRAMED.fill(0); framedFor = area; }
  const i = Math.min(NX - 1, Math.floor((x - BOX[0]) / CELL)), k = Math.min(NZ - 1, Math.floor((z - BOX[2]) / CELL)), c = i * NZ + k;
  if (FRAMED[c] === 0) { runFrom(area, BOX[0] + (i + 0.5) * CELL, BOX[2] + (k + 0.5) * CELL, AT); FRAMED[c] = Math.abs(AT.s) <= FRAME ? 1 : 2; }
  return FRAMED[c] === 1;
}
/** Within this of the top station's middle, its keep-out (steer.ts's station) is looked at. */
const NEAR_TOP = 30;

/** Whether skis at plan (x, z) stand on skiable snow: snow they run on, clear of every obstacle, the top station's keep-out and the base station. */
export function skiableAt(area: SkiArea, x: number, z: number): boolean {
  if (!nearSkiArea(x, z) || Math.hypot(x - BOTTOM.x, z - BOTTOM.z) < BASE) return false;
  // The cheap looks first: the meadow below the snow line is most of what is not snow.
  const y = area.groundAt(x, z);
  if (snowWeight(x, z, y) - 0.5 < INSIDE || snowMargin(x, z, y, fallLine(area, x, z, SLOPE).slope) < INSIDE) return false;
  if (!inFrame(area, x, z)) return false;
  // Round the base station past the run's end (behind it and beside its line) is the lift's, kept clear too.
  const toBase = Math.hypot(x - BOTTOM.x, z - BOTTOM.z);
  if (toBase < BASE_NEAR) { runFrom(area, x, z, AT); if (AT.u >= RUN_LENGTH - 1) return false; }
  if (Math.hypot(x - TOP.x, z - TOP.z) < NEAR_TOP) { runFrom(area, x, z, AT); if (AT.u < 12 && station(area, AT) > 0) return false; }
  return obstaclesOf(area).touching(x, z) < 0;
}
/** Whether skis at (u, s) in the run's frame stand on skiable snow (skiableAt at that point). */
export function skiable(area: SkiArea, u: number, s: number): boolean {
  const p = runPoint(area, u, s);
  return skiableAt(area, p.x, p.z);
}

// The last search's answer (off skiable snow), kept while the eagle stays within STEP / 2 of where
// it was asked: the button asks every frame, and the search is the costly part.
const LAST = { area: null as SkiArea | null, x: NaN, z: NaN, found: false, fx: 0, fz: 0 };

/** The nearest skiable snow to plan (x, z) within REACH, into LAST; false if none. */
function nearest(area: SkiArea, x: number, z: number): boolean {
  if (skiableAt(area, x, z)) { LAST.area = null; LAST.found = true; LAST.fx = x; LAST.fz = z; return true; }
  if (LAST.area === area && Math.abs(LAST.x - x) <= STEP / 2 && Math.abs(LAST.z - z) <= STEP / 2) return LAST.found;
  LAST.area = area; LAST.x = x; LAST.z = z; LAST.found = false;
  // Ring by ring outwards; on a ring, the nearest found to the way down the run (a fixed start, so
  // the answer is the same every time).
  // (Finely at first, so the skis go on just clear of an obstacle; then a metre at a time.)
  // By the base station only right there: its meadow is the lift's, not the mountain's.
  if (Math.hypot(x - BOTTOM.x, z - BOTTOM.z) < BASE_NEAR) return false;
  for (let r = FINE; r <= REACH + 1e-9; r += r < FINE_TO ? FINE : STEP) {
    const gap = r < FINE_TO ? 2 * FINE : STEP, n = Math.max(8, Math.ceil((2 * Math.PI * r) / gap));
    for (let k = 0; k < n; k++) {
      const a = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * ((2 * Math.PI) / n), px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
      if (skiableAt(area, px, pz)) { LAST.found = true; LAST.fx = px; LAST.fz = pz; return true; }
    }
  }
  return false;
}

/**
 * Where skis put on by the eagle at plan (x, z), facing `facing` (lift convention), go on: there if
 * that is skiable snow, otherwise the nearest skiable snow; written into `out`. Null when that is
 * further than REACH: the eagle is not on the mountain.
 */
export function skiSpot(area: SkiArea, x: number, z: number, facing: number, out: Spot): Spot | null {
  if (!nearSkiArea(x, z) || Math.hypot(x - BOTTOM.x, z - BOTTOM.z) < BASE) return null;
  if (!nearest(area, x, z)) return null;
  const px = LAST.fx, pz = LAST.fz;
  runFrom(area, px, pz, AT);
  out.u = AT.u; out.s = AT.s; out.x = px; out.z = pz;
  out.moved = Math.hypot(px - x, pz - z);
  if (out.moved > REACH) return null;
  // Which way: the eagle's facing if the snow falls that way, else the fall line, else down the run.
  const fall = fallLine(area, px, pz, SLOPE), gx = -Math.sin(fall.yaw) * fall.slope, gz = -Math.cos(fall.yaw) * fall.slope;
  const drop = -(gx * Math.sin(facing) + gz * Math.cos(facing));
  out.yaw = drop >= FALLS ? Math.atan2(Math.sin(facing), Math.cos(facing)) : fall.slope >= LEVEL ? fall.yaw : runPoint(area, AT.u, AT.s).yaw;
  return out;
}

