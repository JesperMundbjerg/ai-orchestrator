// Steering the founder's eagle on skis with A and D: a pure, fixed-step carve or skid, anywhere on
// the mountain's snow.
//
// Where the eagle is, is kept in the world's plan (x, z). Which way the skis point is kept in the
// world too: the heading (yaw), which only A and D change. A turn the edges can hold (GRIP) carves:
// the skis go where they point. A tighter one skids: the way the eagle goes (yaw + skid) lags the
// skis, which scrape across and brake (SKID_BRAKE), so a tap costs little and a held turn at speed
// brakes hard. Turning is all the founder decides; gravity does the rest. The pull along the skis is
// read from the drawn snow itself (`SkiArea.groundAt`), so the fall line is fastest wherever the
// eagle is (on the groomed run, beside it, in the off-piste, on the open snow beyond), turning
// across it slows the eagle, and pointing back up a real slope stops it. The air's drag alone sets
// the top speed (about 16 m/s on the steep upper run).
//
// Since December 2026 nothing invisible holds it: there are no lanes, no edge stops at the groomed
// run's sides and no run-out brake (the founder: "whenever skiing on snow it should be able to go
// down"). What stops it is real: where the snow ends (the meadow below the snow line, bare rock;
// it slides along that edge, keeping the share of its speed that goes along it), and what stands on
// the snow (the world's trees and rocks, the off-piste's obstacles, the lift's towers, the stations;
// obstacles.ts), and the top station's bull wheel, which it slides round.
//
// The legs: wherever the snow alone would leave it slower than V_LEGS (the flat, gentle snow, across
// the hill, a little uphill, just up after a crash) and it isn't skidding to brake, it skates: PUSH
// m/s² from standing, less as it goes, up to V_LEGS, against no more than CLIMB of uphill. Slow or
// stuck, it digs in harder (`dig`, up to DIG_MORE more push, a quicker stride and a deeper, wider
// stroke, owlPose.ts), so it piles up speed and moves on; it never sits stuck on snow it can skate.
// Pointed up a real slope (steeper than CLIMB) it stands until A or D turn it, as a skier would.
// Standing still on purpose (pointed up, against an obstacle or the snow's edge), it only shuffles.
//
// Every step is H seconds of the skiers' own clock, whatever the frame rate: `stepRun` is a pure
// function of (state, steer) to the next state, and a frame takes as many whole steps as fit (the
// runner in descent.ts draws between the last two). Hands off, the skis keep the heading they have:
// no autopilot, no S-turns, no straightening down the run. A held key turns them; let go, the turn
// eases out and the skis hold the heading they were left at.
//
// The run's own frame (u metres down the centreline, s metres right of it) is still read out every
// step (`Run.u`, `.s`, `.a`): where skis go on (anywhere.ts), the bottom (standing still hands off
// near the run's end ends the descent) and the checks read it. It never bounds the eagle.
//
// Skiers: within AVOID metres the eagle slides aside, away from the skier, and no closer than GAP:
// a skier closing faster than the slide is undone by pushing the eagle back out to GAP, straight
// away from the skier. The skiers themselves never notice; their motion is theirs.
//
// Crashes: running into an obstacle faster than CRASH_V is a crash. The eagle falls over beside
// it, downhill, lies FALL seconds and gets up where it fell, skis on and heading as it was (the
// founder's choice, `offpiste-crash`). Slower, or a glancing touch, it is held at the obstacle's
// side and keeps only the speed that carries it past. Up again, the legs slide it round the
// obstacle and on, unless it points squarely at it: then it stands against it until A or D turn it.
import type { Lane, SkiArea } from "./ski.ts";
import { GAUGE, POSE, SKIERS, placement } from "./ski.ts";
import { BOTTOM, RUN, RUN_LENGTH, RUN_LENGTHS, TOP as STATION, outerAt, skiableSnow, snowMargin } from "./mountain.ts";
import { obstaclesOf, type Post } from "./obstacles.ts";
import { EAGLE_R } from "./offPiste.ts";

/** Seconds per step: every descent is stepped on this grid of the skiers' clock. */
export const H = 1 / 120;
/** The groomed run's left side, metres left of the centreline (its right side is `rightAt`): where skis go on (anywhere.ts) and what is groomed; never a bound. */
export const LIMIT = 17.5;
/** The bottom: the last LEAVE metres of the run, where standing still hands off for STILL_FOR seconds within STILL metres above it ends the descent. */
export const LEAVE = 14;
export const U_STOP = RUN_LENGTH - LEAVE;
/** The frame reaches this far above the run's start: the pair's level, a little above. */
export const U_TOP = -13;
/** Kept this far (plan metres) from the top station's bull wheel and from the line's first STATION_DOWN metres below it. */
export const STATION_R = 3.6;
export const STATION_DOWN = 6;
/** Standing still hands off for STILL_FOR seconds within STILL metres of the bottom ends the descent there. */
export const STILL = 30;
const STILL_FOR = 1.6;
/**
 * How far either side of the centreline (m) the run's end is: only there does standing still end the
 * descent (and the bottom's plough stop it). Further out the frame's u reads "the end" for snow far
 * below the run (its nearest centreline point), 90 m from the base station; there it stands as anywhere.
 */
export const ENDS = 30;
/**
 * Arriving there hands off, it stops skating and snowploughs to a stop at PLOUGH m/s², unless it
 * is headed for the lift line, where the legs carry it on: pointing within MOUTH_AIM (radians) of
 * its mouth's middle (MOUTH_ALONG metres behind the loading point, MOUTH_ACROSS out from the line:
 * the middle of ride.ts's mouth), or near the mouth (within NEAR_MOUTH metres of it) and pointing
 * within MOUTH_AIM of straight up the line, the way ride.ts takes it in.
 */
export const PLOUGH = 2;
const MOUTH_AIM = 0.75, MOUTH_ALONG = -13, MOUTH_ACROSS = GAUGE + 2, NEAR_MOUTH = 25;
/** Skiers: slid away from within AVOID, never closer than GAP (plan metres, centre to centre). */
export const AVOID = 8, GAP = 3;
/** Sliding aside: up to NUDGE m/s, judged on where both will be LEAD seconds on as well as where they are. */
const NUDGE = 8, LEAD = 0.6;
/**
 * Gravity, the snow's friction (waxed skis on packed snow, 0.04) and the air's drag, k = ½ρ·CdA/m
 * per metre: a bald eagle of about 4.5 kg crouched on its skis shows about 0.11 m² of drag area
 * (CdA), so k ≈ 0.015. Straight down the fall line drag balances gravity at about 16 m/s (58 km/h)
 * on the steep upper run (slope 0.5), 14.5 m/s mid-mountain (0.4), 12 m/s lower down (0.27) and
 * under 8 m/s on the gentle finish: a quick skier's pace, and no cap but the air.
 */
const G = 9.81, MU = 0.04, DRAG = 0.015;
/** At the bottom, where the snow no longer pulls it on (by more than this, m/s²) is the flat, where hands off it ploughs to a stop. */
const ARRIVED = 0;
/**
 * The skis' grip: carving, their edges swing the way the eagle goes round with up to GRIP m/s²
 * sideways (0.45 g: at 7 m/s a carve turns 0.65 rad/s, at 14 m/s 0.3), losing CARVE_LOSS of that
 * as drag. Ask more (a held turn at speed) and they skid: the skis swing on round while the way it
 * goes lags behind, turned by the grip's share along it (cos of the skid), and the skis scraping
 * sideways brake it, up to SKID_BRAKE m/s² square across (sin of the skid; 0.8 g, a hockey stop).
 * So a gentle carve loses little, a hard skid brakes hard, and the skis turn no further than square
 * across the way they go (SKID_MOST) until it has slowed.
 */
export const GRIP = 4.5, SKID_BRAKE = 8, CARVE_LOSS = 0.05, SKID_MOST = Math.PI / 2;
/** Skidding more than this (the sine of the skid), the legs don't push: braking, a skier doesn't skate. */
const SKID_PUSH = 0.25;
/** The snow's slope is read over this half-length, longer than the skis, so small bumps don't stop it. */
export const SPAN = 2;
/** Turn rate in rad/s standing still (a pivot: a quick step-turn on the spot, 0.8 until December 2026) and at speed (a carve). */
const PIVOT = 1.4, CARVE = 1.2;
/** The turn eases towards the key held (or let go) over these time constants: weighty, never a snap. */
const TURN_IN = 0.2, TURN_OUT = 0.35;
/**
 * The legs: wherever the snow would hold the skis slower (and they aren't skidding to brake), they
 * skate them on, PUSH m/s² from standing (a hard skating push-off) and less as they go, to V_LEGS
 * (a brisk skate, short of a crash's speed), so they are never slower than V_MIN for long. Up a
 * slope gentler than CLIMB (rise over run, 4°) they still skate, less the slope's pull; steeper,
 * there is no push and the skis stop, pointed up the hill. Slow with A or D held, though, or once
 * they are digging in (DIG_CLIMB of the way), they herringbone up to HERRING (rise over run, 22°)
 * standing, less as they go: a key always frees the eagle, even from a hollow where the snow ends
 * below it, and let go it climbs on the way it points. Never pressed, it never climbs on its own.
 */
export const V_MIN = 1.5, V_LEGS = 6, PUSH = 6, CLIMB = 0.07, HERRING = 0.4;
const DIG_CLIMB = 0.3;
/**
 * Digging in: slow or stuck (slower than V_LEGS while the legs work), the legs push up to DIG_MORE
 * harder again, eased in over DIG_IN seconds and out over EFFORT; owlPose.ts draws the stroke
 * deeper and wider with it.
 */
export const DIG_MORE = 0.5;
const DIG_IN = 0.3;
/**
 * Side-stepping: stuck with a key held (slower than V_MIN), the grit eases in over GRIT_IN seconds
 * and the slope the legs climb grows from HERRING up to SIDESTEP (rise over run) with it, slowly,
 * the legs' push less the slope's pull: never stuck while a key is held, wherever the snow and the
 * trees have shut it in. It eases out over GRIT_OUT once going or let go.
 */
export const SIDESTEP = 1.1;
const GRIT_IN = 1, GRIT_OUT = 0.5;
/**
 * The legs at work: while the legs are what keeps the skis going, the eagle skates: STRIDE radians
 * a second of an alternating stride, each leg's push a surge of the pull (PULSE either side of its
 * mean, so on average it is the push above). Slow or stuck, it works harder: the stride quickens by
 * up to HURRY (from standing) and the surge deepens to PULSE_STUCK, so a clear dig-in and kick with
 * each leg. The effort shown eases over EFFORT seconds; standing still on purpose (not pushing,
 * slower than RESTING), `still` eases in over STILL_IN.
 */
export const STRIDE = 7, HURRY = 0.9, PULSE = 0.6, PULSE_STUCK = 1, RESTING = 0.05;
const EFFORT = 0.25, STILL_IN = 0.5;
/** The lean eases over LEAN_IN seconds; the view's heading follows the skis over VIEW seconds. */
const LEAN_IN = 0.12, LEAN_MOST = 0.85, VIEW = 0.8;
/**
 * Into an obstacle faster than this (m/s, the speed straight at it, a brisk jog) is a crash. At the
 * top speed a brush up to about 14° off the side slides past; anything more square at speed falls.
 */
export const CRASH_V = 4;
/** Held at an obstacle's side, the legs step it round with at least SLIDE of their push; pointing within SQUARE (the sine, 3°) of its middle, it stands against it. */
export const SLIDE = 0.5, SQUARE = 0.05;
/** Seconds a crash keeps the eagle down: falling over, lying in the snow and getting up. */
export const FALL = 1.8;
/**
 * At the snow's edge: its direction is read over RIM_D metres either side; the skis turn along it at
 * up to RIM_TURN rad/s (towards the way they point along it, or within RIM_SQUARE, the cosine, 8°,
 * of square on, the way down it), and until they point more along it than that they stand.
 */
const RIM_D = 0.5, RIM_SQUARE = 0.14, RIM_TURN = 2;

export interface Run {
  /** The skiers' clock this state is at (seconds, as performance.now() / 1000). */
  clock: number;
  /** Where the eagle is: plan metres in the world. */
  x: number;
  z: number;
  /** Read out from (x, z): plan metres down the run's centreline, and metres right of it going down. */
  u: number;
  s: number;
  /** The skis' angle to the way down the run there, positive turned right (radians). */
  a: number;
  /** Speed, m/s, the way it goes: along the skis, less the skid. */
  v: number;
  /** How far the skis are turned right of the way it goes (radians; 0 carving, up to SKID_MOST skidding square across). */
  skid: number;
  /** The turn being carved, -1 (hard left) to 1 (hard right), easing towards the key held. */
  turn: number;
  /** Seconds since a key was last held (up to STILL_FOR). */
  idle: number;
  /** The skis' heading in the world, in the lift's convention (atan2(dx, dz)): only A and D change it. The lean into the turn (positive right). */
  yaw: number;
  lean: number;
  /** The view's heading: the skis' heading, smoothed so a carve doesn't whip the view. */
  view: number;
  /** Stopped at the bottom: the descent is over. */
  done: boolean;
  /** Steps on which a skier closed in faster than the eagle slid aside, so it was pushed back out to GAP. */
  shoved: number;
  /** Seconds still to lie in the snow after a crash (0 standing); which way it fell (1 to its right, -1 left). */
  fallen: number;
  side: number;
  /** Crashes so far; the obstacle last crashed into (obstacles.ts's id, -1 none) and when (the clock). */
  crashes: number;
  hit: number;
  hitAt: number;
  /** The obstacle it is held at the side of (-1 none); whether it is held at the snow's edge. */
  touch: number;
  rim: boolean;
  /**
   * The legs pushing on, 0 to 1 (eased): they are what keeps it going. How hard they dig in, 0 to 1
   * (eased): slow or stuck while pushing. Where it is in its stride (radians, 0 to 2π; the right leg
   * pushes over the first half). How far it stands still on purpose, 0 to 1 (eased).
   */
  push: number;
  dig: number;
  stride: number;
  still: number;
  /** Grit, 0 to 1: how long a key has been held while it is stuck (slower than V_MIN), eased in over GRIT_IN; the legs side-step up steeper with it (SIDESTEP). */
  grit: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const TRACK: Lane = { pace: 1, amp: 0, wave: 1, phase: 0, shift: 0 };
const AT = placement(), SK = placement(), POST: Post = { x: 0, z: 0, r: 0 }, NEAR = { u: 0, s: 0, yaw: 0 };
const OTHERS = new Float64Array(SKIERS * 4);
/** The frame reaches this far past the run's end, straight on (the apron and the lift's mouth beyond it). */
const U_PAST = 60;

/** The plan point s metres right of the centreline at u, and the centreline's heading there (AT.yaw). Reuses AT. */
export function runPoint(area: SkiArea, u: number, s: number) {
  TRACK.shift = s;
  area.carve(TRACK, clamp(u, 0, RUN_LENGTH), AT, true);
  // Above the run's start, and past its end, straight on along its first and last headings.
  const over = u < 0 ? u : u > RUN_LENGTH ? u - RUN_LENGTH : 0;
  if (over !== 0) { AT.x += Math.sin(AT.yaw) * over; AT.z += Math.cos(AT.yaw) * over; }
  return AT;
}
/** (u, s) of a plan point at or above the run's start (exact there, where the frame is straight), written into `out`. */
export function runAt(area: SkiArea, x: number, z: number, out: { u: number; s: number }) {
  const o = runPoint(area, 0, 0), tx = Math.sin(o.yaw), tz = Math.cos(o.yaw), dx = x - o.x, dz = z - o.z;
  out.u = Math.min(0, dx * tx + dz * tz); out.s = dx * -tz + dz * tx;
  return out;
}
/**
 * (u, s) of any plan point near the run (skis put on anywhere, anywhere.ts): u where the frame's
 * crossing line through the point meets the centreline (straight on up above the run's start, held
 * at the run's end below it), s how far right of it. Where the point is within the bends' radius
 * of the centreline (on the run and the off-piste), runPoint(u, s) is the point again. Written into
 * `out`; no allocation.
 */
export function runFrom(area: SkiArea, x: number, z: number, out: { u: number; s: number }) {
  // The nearest centreline segment, or the line straight on up above the start.
  const o = runPoint(area, 0, 0), up = (x - o.x) * Math.sin(o.yaw) + (z - o.z) * Math.cos(o.yaw);
  let u = 0, best = up < 0 ? (x - o.x) ** 2 + (z - o.z) ** 2 - up * up : Infinity;
  if (up < 0) u = up;
  for (let i = 0; i < RUN.length / 2 - 1; i++) {
    const ax = RUN[i * 2]!, az = RUN[i * 2 + 1]!, dx = RUN[i * 2 + 2]! - ax, dz = RUN[i * 2 + 3]! - az, l = Math.hypot(dx, dz) || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (l * l))), ex = x - ax - dx * t, ez = z - az - dz * t, d = ex * ex + ez * ez;
    if (d < best) { best = d; u = RUN_LENGTHS[i]! + t * l; }
  }
  // Then onto the frame's own crossing line (its tangents are blended between the samples).
  for (let k = 0; k < 24; k++) {
    const p = runPoint(area, u, 0), along = (x - p.x) * Math.sin(p.yaw) + (z - p.z) * Math.cos(p.yaw);
    const next = Math.min(RUN_LENGTH, u + along);
    if (Math.abs(next - u) < 1e-7) break;
    u = next;
  }
  const p = runPoint(area, u, 0);
  out.u = u; out.s = (x - p.x) * -Math.cos(p.yaw) + (z - p.z) * Math.sin(p.yaw);
  return out;
}
/**
 * The read-out of (x, z) in the run's frame, from `u` (where it was a step ago, so a few rounds
 * along the crossing lines settle it): u, s and the centreline's heading there, into NEAR.
 */
function frameNear(area: SkiArea, x: number, z: number, u: number) {
  let p = runPoint(area, u, 0);
  for (let k = 0; k < 6; k++) {
    const along = (x - p.x) * Math.sin(p.yaw) + (z - p.z) * Math.cos(p.yaw);
    const next = clamp(u + clamp(along, -5, 5), U_TOP - U_PAST, RUN_LENGTH + U_PAST);
    if (Math.abs(next - u) < 1e-6) break;
    u = next; p = runPoint(area, u, 0);
  }
  NEAR.u = u; NEAR.s = (x - p.x) * -Math.cos(p.yaw) + (z - p.z) * Math.sin(p.yaw); NEAR.yaw = p.yaw;
  return NEAR;
}
/**
 * Pushes (u, s) out of the top station: the bull wheel, with the chairs swinging round it, and the
 * line's first STATION_DOWN metres below it, where the chairs still hang low. Returns the push in
 * metres (0 when clear).
 */
export function station(area: SkiArea, at: { u: number; s: number }): number {
  const p = runPoint(area, at.u, at.s), px = p.x, pz = p.z, tx = Math.sin(p.yaw), tz = Math.cos(p.yaw);
  const push = keepOut(area, px, pz, KEPT);
  if (push === 0) return 0;
  const ox = KEPT.x - px, oz = KEPT.z - pz;
  at.s = at.s + (ox * -tz + oz * tx);
  at.u = clamp(at.u + (ox * tx + oz * tz), U_TOP, RUN_LENGTH);
  return push;
}
const KEPT = { x: 0, z: 0 };
/** The plan point (x, z) pushed out of the top station's keep-out, into `out`; returns the push (0 when clear). */
function keepOut(area: SkiArea, x: number, z: number, out: { x: number; z: number }): number {
  out.x = x; out.z = z;
  const dx = (STATION.x - BOTTOM.x) / area.line, dz = (STATION.z - BOTTOM.z) / area.line;
  const down = clamp(-((x - STATION.x) * dx + (z - STATION.z) * dz), 0, STATION_DOWN);
  const ox = x - (STATION.x - dx * down), oz = z - (STATION.z - dz * down), d = Math.hypot(ox, oz);
  if (d >= STATION_R - 1e-9) return 0;
  const push = STATION_R - d;
  // Straight out from the line (to the line's right, the pair's side, when right on it).
  const ux = d > 1e-6 ? ox / d : dz, uz = d > 1e-6 ? oz / d : -dx;
  out.x = x + ux * push; out.z = z + uz * push;
  return push;
}
/** Whether skis at (x, z) going `travel` are headed for the lift line (see MOUTH_AIM). */
function towardMouth(area: SkiArea, x: number, z: number, travel: number): boolean {
  const g = area.gripAt(0, GRIP_AT), dx = Math.sin(g.yaw), dz = Math.cos(g.yaw);
  // The loading point is GAUGE right of the station's middle (ride.ts's liftFrame).
  const mx = g.x - dz * GAUGE + dx * MOUTH_ALONG + dz * MOUTH_ACROSS, mz = g.z + dx * GAUGE + dz * MOUTH_ALONG - dx * MOUTH_ACROSS;
  if (Math.abs(wrap(Math.atan2(mx - x, mz - z) - travel)) < MOUTH_AIM) return true;
  return Math.hypot(mx - x, mz - z) < NEAR_MOUTH && Math.abs(wrap(g.yaw - travel)) < MOUTH_AIM;
}
const GRIP_AT = placement();
/** The groomed run's left side at u (metres right of the centreline; negative is left): where skis go on (anywhere.ts). Never a bound. */
export const leftAt = (_u: number) => -LIMIT;
/** The groomed run's right side at u: LIMIT, or where the off-piste opens, its outer side. */
export const rightAt = (u: number) => outerAt(u);

/** Whether skis at plan (x, z), on snow sloping `steep` (rise over run), are on snow they run on. */
export const onSnow = (area: SkiArea, x: number, z: number, steep: number) => skiableSnow(x, z, area.groundAt(x, z), steep);
const margin = (area: SkiArea, x: number, z: number, steep: number) => snowMargin(x, z, area.groundAt(x, z), steep);
/** The nearest point on snow round a circle (centre cx, cz, radius `rad`) from (x, z) on it, into `out`; false if none within a half turn. */
function round(area: SkiArea, cx: number, cz: number, rad: number, x: number, z: number, steep: number, out: { x: number; z: number }): boolean {
  const from = Math.atan2(x - cx, z - cz);
  for (let k = 1; k <= 80; k++) for (let side = -1; side <= 1; side += 2) {
    const a = from + side * k * 0.04;
    out.x = cx + Math.sin(a) * rad; out.z = cz + Math.cos(a) * rad;
    if (onSnow(area, out.x, out.z, steep)) return true;
  }
  return false;
}
const ROUND = { x: 0, z: 0 };

/** How steeply the snow at (x, z) falls along heading `yaw` (rise over run, read over SPAN as the steps read it; negative uphill). */
export function dropAlong(area: SkiArea, x: number, z: number, yaw: number): number {
  const gx = (area.groundAt(x + SPAN, z) - area.groundAt(x - SPAN, z)) / (2 * SPAN), gz = (area.groundAt(x, z + SPAN) - area.groundAt(x, z - SPAN)) / (2 * SPAN);
  return -(gx * Math.sin(yaw) + gz * Math.cos(yaw));
}
/** The snow's fall line at (x, z) (a heading, lift convention) and how steep it is (rise over run), into `out`. */
export function fallLine(area: SkiArea, x: number, z: number, out: { yaw: number; slope: number }) {
  const gx = (area.groundAt(x + SPAN, z) - area.groundAt(x - SPAN, z)) / (2 * SPAN), gz = (area.groundAt(x, z + SPAN) - area.groundAt(x, z - SPAN)) / (2 * SPAN);
  out.yaw = Math.atan2(-gx, -gz); out.slope = Math.hypot(gx, gz);
  return out;
}
/** Whether the skis of `r` point up a slope too steep to skate (steeper than CLIMB): no legs there. */
export const uphill = (area: SkiArea, r: Run) => dropAlong(area, r.x, r.z, r.yaw) < -CLIMB;

export const copyRun = (from: Run, to: Run): Run => Object.assign(to, from);

/**
 * A steered state at (x, z), at or above the run's start (the pair, as the skis go on), the skis
 * heading `yaw`, moving at `v` along them, the view's heading `view`.
 */
export function startAt(area: SkiArea, clock: number, x: number, z: number, yaw: number, v: number, view: number): Run {
  const at = runFrom(area, x, z, { u: 0, s: 0 }), r = startOn(area, clock, at.u, at.s, yaw, v, view);
  // Exactly there: far off the run its frame folds, and (u, s) would put it somewhere else.
  r.x = x; r.z = z;
  return r;
}
/** A steered state at (u, s) in the run's frame (anywhere on the mountain, anywhere.ts), otherwise as startAt. */
export function startOn(area: SkiArea, clock: number, u: number, s: number, yaw: number, v: number, view: number): Run {
  const p = runPoint(area, u, s), a = wrap(p.yaw - yaw);
  return { clock, x: p.x, z: p.z, u, s, a, v, skid: 0, turn: 0, idle: 0, yaw, lean: 0, view, done: false, shoved: 0, fallen: 0, side: 1, crashes: 0, hit: -1, hitAt: -1, touch: -1, rim: false, push: 0, dig: 0, stride: 0, still: 0, grit: 0 };
}

/**
 * One step of H seconds: from `from` with the founder's steer held (-1 is A, left; 1 is D, right;
 * 0 hands off) to the next state, written into `out` (which may be `from`). Pure: the same state
 * and steer always give the same next state; the skiers are read at the new clock.
 */
export function stepRun(area: SkiArea, from: Run, steer: number, out: Run): Run {
  if (out !== from) copyRun(from, out);
  const r = out;
  r.clock = from.clock + H;
  if (r.done) return r;
  // Lying in the snow after a crash: nothing moves and no key turns the skis until it is up.
  if (r.fallen > 0) {
    r.fallen = Math.max(0, r.fallen - H); r.v = 0; r.turn = 0; r.skid = 0;
    r.push -= r.push * (1 - Math.exp(-H / EFFORT)); r.dig -= r.dig * (1 - Math.exp(-H / EFFORT)); r.still -= r.still * (1 - Math.exp(-H / STILL_IN));
    r.idle = steer === 0 ? Math.min(STILL_FOR, r.idle + H) : 0;
    r.lean -= r.lean * (1 - Math.exp(-H / LEAN_IN));
    r.view = wrap(r.view + wrap(r.yaw - r.view) * (1 - Math.exp(-H / VIEW)));
    return r;
  }
  let { x, z, v } = r;
  let v0 = v;
  const obstacles = obstaclesOf(area);
  // What the skis are asked to do: the key held, else nothing (the turn eases out and the heading holds).
  const command = steer === 0 ? 0 : Math.sign(steer);
  r.idle = steer === 0 ? Math.min(STILL_FOR, r.idle + H) : 0;
  // Into a turn over TURN_IN; out of one (or through straight into the other way) over TURN_OUT.
  const into = Math.abs(command) > Math.abs(r.turn) && command * r.turn >= 0;
  r.turn += (command - r.turn) * (1 - Math.exp(-H / (into ? TURN_IN : TURN_OUT)));
  // Eased out all but a trace: done, so hands off the heading holds exactly.
  if (command === 0 && Math.abs(r.turn) < 1e-3) r.turn = 0;
  const spin = r.turn * (PIVOT + (CARVE - PIVOT) * Math.min(1, v / 5));
  // The heading is the world's: only the turn changes it (turning right, yaw falls).
  let yaw = spin === 0 ? r.yaw : wrap(r.yaw - spin * H);
  // The way it goes: where it was going, swung towards the skis by their grip. The skis turn no
  // further than square across it; carving (the swing within the grip) it goes where they point,
  // otherwise it skids: the swing is the grip's share along it, and the rest of the grip brakes.
  const went = wrap(r.yaw + r.skid);
  if (Math.abs(wrap(went - yaw)) > SKID_MOST) yaw = wrap(went - Math.sign(wrap(went - yaw)) * SKID_MOST);
  const gap = wrap(yaw - went), reach = (GRIP / Math.max(v, 1e-6)) * H;
  const travel = Math.abs(gap) <= reach ? yaw : wrap(went + Math.sign(gap) * reach * Math.cos(gap));
  const slip = travel === yaw ? 0 : Math.abs(Math.sin(gap));
  // Gravity along the way it goes, from the snow's own slope under it.
  const fx = Math.sin(travel), fz = Math.cos(travel), e = SPAN;
  const gx = (area.groundAt(x + e, z) - area.groundAt(x - e, z)) / (2 * e);
  const gz = (area.groundAt(x, z + e) - area.groundAt(x, z - e)) / (2 * e);
  const steep = Math.hypot(gx, gz), drop = -(gx * fx + gz * fz), norm = Math.sqrt(1 + drop * drop);
  const swing = Math.abs(wrap(travel - went)) / H;
  const snow = (G * drop) / norm - (MU * G) / norm - DRAG * v * v - CARVE_LOSS * v * swing - SKID_BRAKE * slip;
  // The legs: skating on wherever the snow gives less, harder when slow (digging in), each leg's
  // push a surge of the pull in time with the stride shown (none until it shows), deeper the slower
  // it is; never up a real slope, never while skidding to brake (but along the snow's edge, where the
  // skis skid round to follow it, they skate on).
  const slow = 1 - clamp(v / V_LEGS, 0, 1), hurry = 1 + HURRY * slow;
  const kick = 1 - (PULSE + (PULSE_STUCK - PULSE) * slow) * r.push * Math.cos(2 * r.stride);
  // At the bottom, hands off a while and not pointed at the lift's mouth, it has arrived: no more
  // skating, and it snowploughs to a stop (then the descent is over, below). Only where the snow
  // alone no longer carries it on (the flat): on a slope down there, hands off, the hill still takes it.
  const stopping = r.u >= U_STOP - STILL && Math.abs(r.s) < ENDS && r.idle >= STILL_FOR && snow < ARRIVED && !towardMouth(area, x, z, travel);
  const climb = CLIMB + (command !== 0 || r.dig > DIG_CLIMB ? (HERRING - CLIMB) * slow : 0) + (command !== 0 ? (SIDESTEP - HERRING) * r.grit : 0);
  const legs = !stopping && drop >= -climb && (slip < SKID_PUSH || r.rim) ? PUSH * (1 + DIG_MORE * r.dig) * (1 - v / V_LEGS) * kick + Math.min(0, (G * drop) / norm) : -Infinity;
  const accel = stopping ? Math.min(snow, -PLOUGH) : Math.max(snow, legs);
  let pushing = legs > snow + 0.05 && v < V_LEGS;
  v = Math.max(0, v + accel * H);
  // On: along the way it goes, never off the snow it runs on. At the snow's edge (the meadow below
  // the snow line, bare rock) the way it goes turns along it, the nearest way round that stays on
  // snow (downhill first), keeping the share of its speed that goes that way: the skis, still
  // pointing where they did, skid along the edge (and brake as a skid does) until A or D turn
  // them along it or away. Square on, it stands there.
  const wasOn = onSnow(area, x, z, steep), step = v * H;
  let nx = x + fx * step, nz = z + fz * step, rim = false, way = travel;
  if (step > 0 && wasOn && !onSnow(area, nx, nz, steep)) {
    rim = true;
    // The edge's inward normal: where the snow's margin grows, round where it is now; the edge runs
    // square to it. Along it the way the skis point, unless that climbs it (steeper than CLIMB) or
    // they point square on: then the way down it.
    const mx = margin(area, x + RIM_D, z, steep) - margin(area, x - RIM_D, z, steep), mz = margin(area, x, z + RIM_D, steep) - margin(area, x, z - RIM_D, steep), ml = Math.hypot(mx, mz);
    if (ml > 0) {
      const inx = mx / ml, inz = mz / ml, along = fx * -inz + fz * inx, down = gx * inz - gz * inx;
      const sign = Math.abs(along) > RIM_SQUARE && down * Math.sign(along) >= -CLIMB ? Math.sign(along) : down !== 0 ? Math.sign(down) : 1, tx = -inz * sign, tz = inx * sign;
      const share = Math.max(0, fx * tx + fz * tz);
      // Hands off, the skis follow the edge round, as a skier does where the snow ends. With a key
      // held the founder turns them (the edge turning them back faster than a standing turn would
      // pin them there, a key held and nothing happening).
      const edge = Math.atan2(tx, tz);
      if (command === 0) yaw = wrap(yaw - clamp(wrap(yaw - edge), -RIM_TURN * H, RIM_TURN * H));
      let found = false;
      if (share > RIM_SQUARE) {
        nx = x + tx * share * step; nz = z + tz * share * step;
        // (Round a curving edge: eased back onto the snow a little at a time.)
        for (let k = 0; k < 4 && !(found = onSnow(area, nx, nz, steep)); k++) { nx += inx * step * 0.25; nz += inz * step * 0.25; }
      }
      if (found) { way = edge; v *= share; }
      else {
        // No way along it (square on, or a pinched corner): it stops against the edge, keeping only
        // the share of its speed along it, eased back off the edge onto the snow (so it is never
        // pinned there: the skis, turning along it, or a held key, free it); nowhere better, it stands.
        v *= share;
        nx = x + inx * step; nz = z + inz * step;
        if (!(margin(area, nx, nz, steep) > margin(area, x, z, steep))) { nx = x; nz = z; v = 0; }
      }
    } else { nx = x; nz = z; v = 0; pushing = false; }
  }
  x = nx; z = nz;
  r.rim = rim;
  // Out of the skiers' way: slide aside within AVOID (now, or LEAD seconds on), and never closer than GAP.
  const now = r.clock;
  for (let i = 0; i < SKIERS; i++) {
    area.skierAt(i, now, SK, true);
    OTHERS[i * 4] = SK.kind === POSE.sit ? NaN : SK.x; OTHERS[i * 4 + 1] = SK.z;
    area.skierAt(i, now + LEAD, SK, true);
    OTHERS[i * 4 + 2] = SK.kind === POSE.sit ? NaN : SK.x; OTHERS[i * 4 + 3] = SK.z;
  }
  // Across the way it goes: (-cos, sin) is to its right.
  const rx = -Math.cos(travel), rz = Math.sin(travel);
  const ex = x + fx * v * LEAD, ez = z + fz * v * LEAD;
  for (let i = 0; i < SKIERS; i++) {
    const sx = OTHERS[i * 4]!, lx0 = OTHERS[i * 4 + 2]!;
    let dx = Infinity, dz = 0, d = Infinity;
    if (sx === sx) { dx = x - sx; dz = z - OTHERS[i * 4 + 1]!; d = Math.hypot(dx, dz); }
    if (lx0 === lx0) {
      const lx = ex - lx0, lz = ez - OTHERS[i * 4 + 3]!, l = Math.hypot(lx, lz);
      if (l < d) { dx = lx; dz = lz; d = l; }
    }
    if (d >= AVOID) continue;
    const sideways = dx * rx + dz * rz, side = sideways > 0.25 ? 1 : sideways < -0.25 ? -1 : r.s >= 0 ? 1 : -1;
    const ax = x + rx * side * NUDGE * (1 - d / AVOID) * H, az = z + rz * side * NUDGE * (1 - d / AVOID) * H;
    if (!wasOn || onSnow(area, ax, az, steep)) { x = ax; z = az; }
  }
  for (let i = 0; i < SKIERS; i++) {
    const sx = OTHERS[i * 4]!;
    if (sx !== sx) continue;
    const dx = x - sx, dz = z - OTHERS[i * 4 + 1]!, d = Math.hypot(dx, dz);
    if (d >= GAP) continue;
    // Straight away from the skier (to its right when right on top of it), back out to GAP.
    const ux = d > 1e-6 ? dx / d : rx, uz = d > 1e-6 ? dz / d : rz, push = GAP - d;
    x += ux * push; z += uz * push;
    if (wasOn && !onSnow(area, x, z, steep) && round(area, sx, OTHERS[i * 4 + 1]!, GAP, x, z, steep, ROUND)) { x = ROUND.x; z = ROUND.z; v = Math.min(v, Math.hypot(x - r.x, z - r.z) / H); }
    // Held up behind it, it loses the speed it had into it (it doesn't keep gathering speed on the spot).
    v *= 1 - clamp(-(ux * fx + uz * fz), 0, 1);
    r.shoved++;
  }
  // Round the top station, never into it.
  if (keepOut(area, x, z, KEPT) > 0) { x = KEPT.x; z = KEPT.z; }
  // Never into an obstacle: held at its side, out along the line from its middle. Straight at it
  // faster than CRASH_V is a crash; otherwise only the speed that carries the skis past it is kept,
  // and held there, only that share of the pull gets it going: turned well off it, it slides round.
  const struck = obstacles.touching(x, z);
  if (struck >= 0) {
    const o = obstacles.post(struck, POST), dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz);
    // Out from its middle (back the way the skis came, if right on it).
    const ox = d > 1e-6 ? dx / d : -fx, oz = d > 1e-6 ? dz / d : -fz;
    const into = -(fx * ox + fz * oz), push = o.r + EAGLE_R + 1e-6 - d;
    x += ox * push; z += oz * push;
    // (An obstacle at the snow's edge: held at its side on the snow, never pushed off it.)
    let wedged = rim;
    if (wasOn && !onSnow(area, x, z, steep) && round(area, o.x, o.z, o.r + EAGLE_R + 1e-6, x, z, steep, ROUND)) { x = ROUND.x; z = ROUND.z; wedged = true; }
    // (Pushed out of it into another: too narrow a gap between them to pass; it stays where it was.)
    const other = obstacles.touching(x, z);
    const pinched = other >= 0 && other !== struck;
    if (pinched) { x = r.x; z = r.z; }
    // Wedged between it and the snow's edge it keeps none of the speed it came with: only what the
    // snow and the legs give it now takes it on, round it or (the skis turned) back out. Between two
    // obstacles it stands, until A or D turn the skis out of the gap.
    if (wedged) { v = Math.max(0, v - v0); v0 = 0; }
    if (v * into > CRASH_V) {
      r.crashes++; r.hit = struck; r.hitAt = r.clock; r.turn = 0; v = 0;
      // Falls over sideways, downhill: to its left where the snow rises to its right.
      r.side = gx * -Math.cos(yaw) + gz * Math.sin(yaw) > 0 ? -1 : 1;
      r.fallen = FALL;
    } else if (into > 0) {
      // Held at its side: of the speed it came with, the share that carries it past; of what the
      // snow and the legs add, the same share, but the legs step it round with at least SLIDE of
      // theirs, unless it points squarely at it (within SQUARE): then it stands against it. (Hands
      // off they step round only where the snow falls on past it, else it stands: never shuffling
      // round and round a tree in the flat forest.)
      const past = Math.sqrt(Math.max(0, 1 - into * into)), stepRound = past >= SQUARE && v0 < V_LEGS && (drop > CLIMB || (command !== 0 && drop >= -CLIMB));
      // (Squarely at it, none leaks past: the stronger legs would otherwise creep it round.)
      // (Still against it, it keeps the speed it slides round with; square on, none: it stands.)
      const gain = stepRound || command !== 0 ? Math.max(0, v - v0) : Math.max(0, Math.min(v - v0, snow * H));
      v = (r.touch === struck ? (past >= SQUARE ? v0 : 0) : v0 * past) + gain * (stepRound ? Math.max(past, SLIDE) : past >= SQUARE ? past : 0);
      if (stepRound) pushing = true;
      else if (command === 0) pushing = false;
    }
    if (pinched) { v = 0; pushing = false; }
  }
  r.touch = struck;
  // The legs: pushing on wherever they carry it, and not against an obstacle or edge it stands at;
  // digging in when slow; standing still on purpose (pointed up, at an obstacle or the edge), a
  // shuffle now and then.
  if ((struck >= 0 || rim) && v < RESTING) pushing = false;
  r.push += (Number(pushing) - r.push) * (1 - Math.exp(-H / EFFORT));
  const digging = pushing ? slow : 0;
  r.dig += (digging - r.dig) * (1 - Math.exp(-H / (digging > r.dig ? DIG_IN : EFFORT)));
  r.stride = (r.stride + STRIDE * hurry * r.push * H) % (Math.PI * 2);
  r.still += (Number(!pushing && v < RESTING) - r.still) * (1 - Math.exp(-H / STILL_IN));
  const gritty = command !== 0 && v < V_MIN && r.fallen <= 0 ? 1 : 0;
  r.grit += (gritty - r.grit) * (1 - Math.exp(-H / (gritty > r.grit ? GRIT_IN : GRIT_OUT)));
  // Where it is now in the run's frame. Standing still near the bottom, hands off a while, it has
  // stopped there: the descent is over.
  const f = frameNear(area, x, z, r.u);
  if (f.u >= U_STOP - STILL && Math.abs(f.s) < ENDS && r.idle >= STILL_FOR && v < 0.05) { v = 0; r.done = true; }
  // The heading holds in the world. The lean into the turn against the snow's sideways force on the
  // skis (the carve's pull, or a skid's full grip across them), and the view following the way it goes.
  r.yaw = yaw;
  r.skid = v > 0 && r.fallen <= 0 ? wrap(way - yaw) : 0;
  const side = slip > 0 ? -Math.sign(gap) * Math.hypot(GRIP * Math.cos(gap), SKID_BRAKE * slip) : (v * -wrap(travel - went)) / H;
  r.lean += (clamp(Math.atan2(v > 0 ? side : 0, G), -LEAN_MOST, LEAN_MOST) - r.lean) * (1 - Math.exp(-H / LEAN_IN));
  r.view = wrap(r.view + wrap((r.skid ? way : yaw) - r.view) * (1 - Math.exp(-H / VIEW)));
  r.x = x; r.z = z; r.u = f.u; r.s = f.s; r.a = wrap(f.yaw - yaw); r.v = v;
  return r;
}
