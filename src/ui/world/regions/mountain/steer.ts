// Steering the founder's eagle down the groomed run with A and D: a pure, fixed-step carve or skid.
//
// Where the eagle is, is kept in the run's own frame: metres down the centreline (u) and metres right
// of it (s). Which way the skis point is kept in the world: the heading (yaw), which only A and D
// change. The skis' angle to the way down (a, positive turned right, as the founder sees it from
// behind) follows from the two, so where the run bends under straight skis, a changes and yaw does
// not. A turn the edges can hold (GRIP) carves: the skis go where they point. A tighter one skids:
// the way the eagle goes (yaw + skid) lags the skis, which scrape across and brake (SKID_BRAKE), so
// a tap costs little and a held turn at speed brakes hard. Turning is all the founder decides;
// gravity does the rest. The pull along the skis is read from
// the drawn snow itself (`SkiArea.groundAt`), so the fall line, not the centreline, is fastest;
// turning across it slows the eagle, and pointing back up stops it and never climbs on its own. The air's
// drag alone sets the top speed (about 16 m/s on the steep upper run). Pointing down the run or
// across it, or anywhere on the flat apron (towards the lift as much as down the run), a hard
// skating push keeps it going (V_MIN at least, its legs pushing it on towards V_LEGS, a brisk
// skate) wherever the snow alone would stop it (gentle or bumpy snow, the flat, across the hill,
// just up after a crash), so the skis are never stuck unless pointed back up a real hill, at an
// edge's stop, or squarely at an obstacle; pointing out of the band by less than a side
// EDGE_REACH metres away along the skis is going down the run, not out of it. Wherever that push
// (or skating on the flat) is what keeps it going, its legs work: an alternating skating stride
// (`stride`, `push`), quicker and kicking deeper the slower it is, each push of the legs timed with
// a surge of the push's pull. Standing still on purpose, it only shuffles (`still`). Steering works
// through the run-out's brake too, so a late turn left still takes it into the lift line (ride.ts).
//
// Every step is H seconds of the skiers' own clock, whatever the frame rate: `stepRun` is a pure
// function of (state, steer) to the next state, and a frame takes as many whole steps as fit (the
// runner in descent.ts draws between the last two). Hands off, the skis keep the heading they have:
// no autopilot, no S-turns, no straightening down the run. A held key turns them; let go, the turn
// eases out and the skis hold the heading they were left at.
//
// Nothing else turns the skis, the edges included. Bounds without walls: within EDGE of either side
// of the groomed band, skis pointing out of it brake evenly to a stop SHORT inside the side, and the
// eagle stands there until A or D points them back in (the founder's choice: stop at the edge, never
// steered round it). Sliding aside from a skier, round the top station and the run-out move the eagle
// or slow it and leave its heading as it was. Towards the bottom the band's left side moves right,
// so the eagle finishes in its own lane south of the skiers' line and the queue, and runs out to a
// stop LEAVE metres before the run's end, its skis pointing the way they came in.
//
// Skiers: within AVOID metres the eagle slides aside, away from the skier (across the run), and no
// closer than GAP: a skier closing faster than the slide is undone by pushing the eagle back out
// to GAP, straight away from the skier. The skiers themselves never notice; their motion is theirs.
//
// The top: steering starts at the pair, before the run's own start, so above u = 0 the frame
// carries on straight up the run's first heading (to U_TOP, the pair's level). The top station's
// bull wheel and the low chairs coming into it are kept out of: the eagle slides round them.
//
// The off-piste (mountain.ts, offPiste.ts): from OFF_IN to OFF_OUT the right side is a gap onto
// rough snow, and the band's right side there is the off-piste's outer side (`rightAt`), with the
// same stop at the edge. Its trees, rocks and stumps are never skied into: running into one faster
// than CRASH_V is a crash. The eagle falls over beside it, downhill, lies FALL seconds and gets up
// where it fell, skis on and heading as it was (the founder's choice, `offpiste-crash`). Slower,
// or a glancing touch, it is held at the obstacle's side and keeps only the speed that carries it
// past. Up again, the minimum push slides it round the obstacle and on, unless it points squarely
// at it: then it stands against it until A or D turn it off.
import type { Lane, SkiArea } from "./ski.ts";
import { POSE, SKIERS, placement } from "./ski.ts";
import { BOTTOM, RUN, RUN_LENGTH, RUN_LENGTHS, TOP as STATION, between, outerAt } from "./mountain.ts";
import { EAGLE_R, OBSTACLES, touching } from "./offPiste.ts";

/** Seconds per step: every descent is stepped on this grid of the skiers' clock. */
export const H = 1 / 120;
/** The groomed band: skis pointing out of it stop SHORT inside a side, braking from EDGE inside it; never past LIMIT; at the finish the left side is at FINISH_LEFT. */
export const LIMIT = 17.5, EDGE = 3.5, SHORT = 0.5, FINISH_LEFT = 9;
/** The left side moves from -LIMIT to FINISH_LEFT between these distances down the run. */
const HERD_FROM = 175, HERD_TO = 255;
/** The run-out: braking begins LEAVE metres before the run's end and stops within RUN_OUT. */
export const LEAVE = 14, RUN_OUT = 6;
export const U_STOP = RUN_LENGTH - LEAVE;
/** The frame reaches this far above the run's start: the pair's level, a little above. */
export const U_TOP = -13;
/** Kept this far (plan metres) from the top station's bull wheel and from the line's first STATION_DOWN metres below it. */
export const STATION_R = 3.6;
export const STATION_DOWN = 6;
/** Above this far down the run the station is near enough to check. */
const STATION_BELOW = 12;
/** Standing still hands off for STILL_FOR seconds within STILL metres of the run-out (on the flat apron) ends the descent there. */
export const STILL = 30;
const STILL_FOR = 1.6;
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
/** The snow's slope is read over this half-length, longer than the skis, so the apron's small bumps don't stop it. */
const SPAN = 2;
/** Within this of level (half a degree uphill; the apron's undulations) counts as the flat, where it may skate. */
const FLAT = -0.008;
/** Turn rate in rad/s standing still (a pivot) and at speed (a carve). */
const PIVOT = 0.8, CARVE = 1.2;
/** The turn eases towards the key held (or let go) over these time constants: weighty, never a snap. */
const TURN_IN = 0.2, TURN_OUT = 0.35;
/** Within this of the stop at an edge, and pointing out, the eagle has stopped. */
const STOPPED = 0.005;
/** On the flat (any way it points, never uphill) the eagle skates, SKATE m/s² from standing, up to V_SKATE: a skater's pace. */
const SKATE = 4.5, V_SKATE = 5;
/** Snow within LEVEL (the gradient's size, about 3°) of flat is the flat: the legs work whichever way the skis point on it, towards the lift as much as down the run. */
const LEVEL = 0.05;
/**
 * The minimum push: pointing down the run or across it (within UPHILL of the way down), or on
 * snow that is flat (LEVEL: the apron, whichever way the skis point), the legs push the skis
 * on, PUSH m/s² from standing (a hard skating push-off) and less as they go, to V_LEGS (a brisk
 * skate, short of a crash's speed) wherever the snow underfoot would hold them slower (the
 * off-piste's bumps, a gentle stretch, the flat apron, getting up after a crash): never slower
 * than V_MIN for long, so they are never stuck. Pointing back up a real hill there is none, and
 * the edge's stop and the run-out's brake override it.
 */
export const V_MIN = 1.5, V_LEGS = 5, PUSH = 4.5, UPHILL = Math.PI / 2;
/**
 * The legs at work: while the push or the skate on the flat is what keeps the skis going (slower
 * than V_LEGS on snow that gives little, or skating), the eagle skates: STRIDE radians a second of
 * an alternating stride, each leg's push a surge of the pull (PULSE either side of its mean, so on
 * average it is the push above). Slow or stuck, it works harder: the stride quickens by up to
 * HURRY (from standing) and the surge deepens to PULSE_STUCK, so a clear dig-in and kick with each
 * leg. The effort shown eases over EFFORT seconds; standing still on purpose (not pushing, slower
 * than RESTING), `still` eases in over STILL_IN.
 */
export const STRIDE = 7, HURRY = 0.55, PULSE = 0.6, PULSE_STUCK = 0.9, RESTING = 0.05;
const EFFORT = 0.25, STILL_IN = 0.5;
/** The lean eases over LEAN_IN seconds; the view's heading follows the skis over VIEW seconds. */
const LEAN_IN = 0.12, LEAN_MOST = 0.85, VIEW = 0.8;
/**
 * Into an obstacle faster than this (m/s, the speed straight at it, a brisk jog) is a crash. At the
 * top speed a brush up to about 14° off the side slides past; anything more square at speed falls.
 */
export const CRASH_V = 4;
/** An edge's stop brakes at no more than this (m/s², a firm hockey stop) where there is room: faster, it starts braking further in, up to half the band. */
export const EDGE_BRAKE = 6;
/** Pointing out of the band so little that the side is further than this along the skis (metres) is going down the run, not out of it: no stop (a hair's turn, 0.1°, would otherwise cancel gravity and the legs for good). */
export const EDGE_REACH = 40;
/** Pointed out of the band while already at a side's stop at speed (carried there by a side that moves in), it brakes this hard (m/s²). */
const PINNED = 12;
/** Held at an obstacle's side, the legs step it round with at least SLIDE of their push; pointing within SQUARE (the sine, 3°) of its middle, it stands against it. */
export const SLIDE = 0.5, SQUARE = 0.05;
/** Seconds a crash keeps the eagle down: falling over, lying in the snow and getting up. */
export const FALL = 1.8;

export interface Run {
  /** The skiers' clock this state is at (seconds, as performance.now() / 1000). */
  clock: number;
  /** Plan metres down the centreline, and metres right of it going down. */
  u: number;
  s: number;
  /** The skis' angle to the way down the run, positive turned right (radians). */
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
  /** The run-out's even deceleration once it has begun (m/s²), else 0; done once stopped. */
  brake: number;
  done: boolean;
  /** Steps on which a skier closed in faster than the eagle slid aside, so it was pushed back out to GAP. */
  shoved: number;
  /** Seconds still to lie in the snow after a crash (0 standing); which way it fell (1 to its right, -1 left). */
  fallen: number;
  side: number;
  /** Crashes so far; the obstacle last crashed into (its index in OBSTACLES, -1 none) and when (the clock). */
  crashes: number;
  hit: number;
  hitAt: number;
  /** The obstacle it is held at the side of (-1 none). */
  touch: number;
  /**
   * The legs pushing on, 0 to 1 (eased): the minimum push or the skate on the flat is what keeps it
   * going. Where it is in its stride (radians, 0 to 2π; the right leg pushes over the first half).
   * How far it stands still on purpose, 0 to 1 (eased): an edge's stop, against an obstacle, pointed up.
   */
  push: number;
  stride: number;
  still: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const TRACK: Lane = { pace: 1, amp: 0, wave: 1, phase: 0, shift: 0 };
const AT = placement(), SK = placement(), TOP_AT = { u: 0, s: 0 };
const OTHERS = new Float64Array(SKIERS * 4);

/** The plan point s metres right of the centreline at u, and the centreline's heading there (AT.yaw). Reuses AT. */
export function runPoint(area: SkiArea, u: number, s: number) {
  TRACK.shift = s;
  area.carve(TRACK, Math.max(0, u), AT, true);
  // Above the run's start, straight on up its first heading.
  if (u < 0) { AT.x += Math.sin(AT.yaw) * u; AT.z += Math.cos(AT.yaw) * u; }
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
 * Pushes (u, s) out of the top station: the bull wheel, with the chairs swinging round it, and the
 * line's first STATION_DOWN metres below it, where the chairs still hang low. Returns the push in
 * metres (0 when clear).
 */
export function station(area: SkiArea, at: { u: number; s: number }): number {
  const p = runPoint(area, at.u, at.s), dx = (STATION.x - BOTTOM.x) / area.line, dz = (STATION.z - BOTTOM.z) / area.line;
  const down = clamp(-((p.x - STATION.x) * dx + (p.z - STATION.z) * dz), 0, STATION_DOWN);
  const ox = p.x - (STATION.x - dx * down), oz = p.z - (STATION.z - dz * down), d = Math.hypot(ox, oz);
  if (d >= STATION_R) return 0;
  const tx = Math.sin(p.yaw), tz = Math.cos(p.yaw), push = STATION_R - d;
  // Straight out from the line (to the run's right, the pair's side, when right on it).
  const ux = d > 1e-6 ? ox / d : -tz, uz = d > 1e-6 ? oz / d : tx;
  at.s = clamp(at.s + push * (ux * -tz + uz * tx), -LIMIT, LIMIT);
  at.u = clamp(at.u + push * (ux * tx + uz * tz), U_TOP, RUN_LENGTH);
  return push;
}
/** How fast the centreline turns at u, radians a metre (positive turning left, as yaw grows). */
function bend(area: SkiArea, u: number): number {
  const a = Math.max(0, u - 1), b = Math.min(RUN_LENGTH, u + 1);
  const ya = runPoint(area, a, 0).yaw, yb = runPoint(area, b, 0).yaw;
  return wrap(yb - ya) / (b - a);
}
/** The groomed band's left side at u (metres right of the centreline; negative is left); its right side is LIMIT. */
export const leftAt = (u: number) => -LIMIT + (LIMIT + FINISH_LEFT) * between(HERD_FROM, HERD_TO, u);
/** How far the band's left side moves right per metre down the run at u. */
const leftSlope = (u: number) => (leftAt(u + 0.5) - leftAt(u - 0.5));
/** The band's right side at u: LIMIT, or where the off-piste opens, its outer side. */
export const rightAt = (u: number) => outerAt(u);
const rightSlope = (u: number) => (rightAt(u + 0.5) - rightAt(u - 0.5));
/** Where a side moves in, skis pointing up to this far out of the way down (radians; no further than the side moves in) still count as going down the run: the run bends under straight skis by about this much beside them. */
export const CARRY_SLACK = 0.1;
/**
 * The angle off the way down (a, positive right) past which skis at the left side point out of the
 * band: the side's own line where it moves out or runs straight; where it moves in (it carries
 * the eagle along), the way down, less CARRY_SLACK.
 */
export function outLeft(u: number): number {
  const line = Math.atan(leftSlope(u));
  return line > 0 ? -Math.min(CARRY_SLACK, line) : line;
}
/** As outLeft, for the right side: skis at it pointing right of this point out. */
export function outRight(u: number): number {
  const line = Math.atan(rightSlope(u));
  return line < 0 ? Math.min(CARRY_SLACK, -line) : line;
}

export const copyRun = (from: Run, to: Run): Run => Object.assign(to, from);

/**
 * A steered state at (x, z), at or above the run's start (the pair, as the skis go on), the skis
 * heading `yaw`, moving at `v` along them, the view's heading `view`.
 */
export function startAt(area: SkiArea, clock: number, x: number, z: number, yaw: number, v: number, view: number): Run {
  const at = runAt(area, x, z, { u: 0, s: 0 });
  return startOn(area, clock, at.u, at.s, yaw, v, view);
}
/** A steered state at (u, s) in the run's frame (anywhere on the mountain, anywhere.ts), otherwise as startAt. */
export function startOn(area: SkiArea, clock: number, u: number, s: number, yaw: number, v: number, view: number): Run {
  const a = wrap(runPoint(area, u, s).yaw - yaw);
  return { clock, u, s, a, v, skid: 0, turn: 0, idle: 0, yaw, lean: 0, view, brake: 0, done: false, shoved: 0, fallen: 0, side: 1, crashes: 0, hit: -1, hitAt: -1, touch: -1, push: 0, stride: 0, still: 0 };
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
    r.push -= r.push * (1 - Math.exp(-H / EFFORT)); r.still -= r.still * (1 - Math.exp(-H / STILL_IN));
    r.idle = steer === 0 ? Math.min(STILL_FOR, r.idle + H) : 0;
    r.lean -= r.lean * (1 - Math.exp(-H / LEAN_IN));
    r.view = wrap(r.view + wrap(r.yaw - r.view) * (1 - Math.exp(-H / VIEW)));
    return r;
  }
  let { u, s, a, v } = r;
  const lo = leftAt(u), hi = rightAt(u), v0 = v;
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
  const at = runPoint(area, u, s), fx = Math.sin(travel), fz = Math.cos(travel), e = SPAN;
  a = wrap(at.yaw - yaw);
  const ta = wrap(at.yaw - travel);
  const gx = (area.groundAt(at.x + e, at.z) - area.groundAt(at.x - e, at.z)) / (2 * e);
  const gz = (area.groundAt(at.x, at.z + e) - area.groundAt(at.x, at.z - e)) / (2 * e);
  const drop = -(gx * fx + gz * fz), norm = Math.sqrt(1 + drop * drop);
  // Whether the legs push this step: the push or the skate is what keeps it going.
  let pushing = false, hurry = 1;
  if (r.brake > 0) v = Math.max(0, v - r.brake * H);
  else {
    const swing = Math.abs(wrap(travel - went)) / H;
    const snow = (G * drop) / norm - (MU * G) / norm - DRAG * v * v - CARVE_LOSS * v * swing - SKID_BRAKE * slip;
    const level = Math.hypot(gx, gz) < LEVEL;
    const skate = drop > FLAT && (level || Math.abs(a) < 1) ? SKATE * Math.max(0, 1 - v / V_SKATE) * (level ? 1 : 1 - Math.abs(a)) : 0;
    const floor = (Math.abs(a) <= UPHILL || level) && slip < SKID_PUSH ? PUSH * (1 - v / V_LEGS) : -Infinity;
    // Each leg's push is a surge of the pull, in time with the stride shown (none until it shows),
    // deeper the slower it is.
    const slow = 1 - clamp(v / V_LEGS, 0, 1);
    hurry = 1 + HURRY * slow;
    const kick = 1 - (PULSE + (PULSE_STUCK - PULSE) * slow) * r.push * Math.cos(2 * r.stride);
    let accel = snow + skate * kick;
    if (floor > -Infinity) accel = Math.max(accel, floor > 0 ? floor * kick : floor);
    pushing = skate > 0.1 || (floor > -Infinity && v < V_LEGS && snow + skate < PUSH / 2);
    // Near a side going out of the band: gravity no longer pushes, and it brakes evenly to a stop
    // SHORT inside the side, from EDGE inside it, or faster, from where a stop at EDGE_BRAKE needs (no
    // further in than half the band). Pointing back in, it goes again. Out is out of the side's own
    // line where it moves out (the off-piste opening); where it moves in (the finish's left side, the
    // off-piste's funnel) it is out of the run's way down (CARRY_SLACK aside): going down the run or
    // between that and the side's line, the side carries it along (below), as the founder chose
    // (`ski-real-edges`).
    const zone = clamp(SHORT + (v * v) / (2 * EDGE_BRAKE), EDGE, Math.max(EDGE, (hi - lo) / 2));
    const out = s > hi - zone ? Math.sin(ta - outRight(u)) : s < lo + zone ? Math.sin(outLeft(u) - ta) : 0;
    const room = s > hi - zone ? hi - SHORT - s : s - lo - SHORT;
    if (out > 1e-6 && (room <= STOPPED || room < out * EDGE_REACH)) {
      // (Already at the stop, or pressed against a side that carried it, it stops at once when slow,
      // else as hard as a skier can, PINNED, held at the side.)
      accel = room > STOPPED ? Math.min(0, accel) - (v * v * out) / (2 * room) : v < V_MIN ? -Infinity : Math.min(0, accel) - PINNED;
      pushing = false;
    }
    v = Math.max(0, v + accel * H);
  }
  // Along the run and across it. The band's sides hold it in; at a side that moves in, going
  // between the run's way down and the side's line, it goes along the side's line, carried by it,
  // at its speed. Once outside the band (pushed by a skier) it goes no further out.
  const lineL = Math.atan(leftSlope(u)), lineR = Math.atan(rightSlope(u));
  const go = s <= lo + 1e-6 && lineL > 0 && ta >= outLeft(u) && ta < lineL ? lineL : s >= hi - 1e-6 && lineR < 0 && ta <= outRight(u) && ta > lineR ? lineR : ta;
  const along = v * Math.cos(go) * H, across = v * Math.sin(go) * H;
  // (Nudged past the left side by a skier, it moves in with the side by `carry`, never further out.)
  const k = bend(area, u), held = (to: number, was: number, carry: number) => clamp(to, was >= lo - 1e-6 ? leftAt(u) : Math.min(leftAt(u), was + carry), was <= hi + 1e-6 ? rightAt(u) : Math.max(rightAt(u), hi));
  u = clamp(u + along / Math.max(0.3, 1 + s * k), U_TOP, RUN_LENGTH);
  s = held(s + across, s, Math.max(0, leftAt(u) - lo));
  // Out of the skiers' way: slide aside within AVOID (now, or LEAD seconds on), and never closer than GAP.
  const now = r.clock;
  for (let i = 0; i < SKIERS; i++) {
    area.skierAt(i, now, SK, true);
    OTHERS[i * 4] = SK.kind === POSE.sit ? NaN : SK.x; OTHERS[i * 4 + 1] = SK.z;
    area.skierAt(i, now + LEAD, SK, true);
    OTHERS[i * 4 + 2] = SK.kind === POSE.sit ? NaN : SK.x; OTHERS[i * 4 + 3] = SK.z;
  }
  const middle = (leftAt(u) + LIMIT) / 2;
  let p = runPoint(area, u, s), nx = -Math.cos(p.yaw), nz = Math.sin(p.yaw);
  const ex = p.x + Math.sin(travel) * v * LEAD, ez = p.z + Math.cos(travel) * v * LEAD;
  const nudged = s;
  for (let i = 0; i < SKIERS; i++) {
    const x = OTHERS[i * 4]!, xl = OTHERS[i * 4 + 2]!;
    let dx = Infinity, dz = 0, d = Infinity;
    if (x === x) { dx = p.x - x; dz = p.z - OTHERS[i * 4 + 1]!; d = Math.hypot(dx, dz); }
    if (xl === xl) {
      const lx = ex - xl, lz = ez - OTHERS[i * 4 + 3]!, l = Math.hypot(lx, lz);
      if (l < d) { dx = lx; dz = lz; d = l; }
    }
    if (d >= AVOID) continue;
    const sideways = dx * nx + dz * nz, side = sideways > 0.25 ? 1 : sideways < -0.25 ? -1 : middle >= s ? 1 : -1;
    s += side * NUDGE * (1 - d / AVOID) * H;
  }
  s = held(s, nudged, 0);
  p = runPoint(area, u, s);
  let tx = Math.sin(p.yaw), tz = Math.cos(p.yaw);
  nx = -tz; nz = tx;
  for (let i = 0; i < SKIERS; i++) {
    const x = OTHERS[i * 4]!;
    if (x !== x) continue;
    const dx = p.x - x, dz = p.z - OTHERS[i * 4 + 1]!, d = Math.hypot(dx, dz);
    if (d >= GAP) continue;
    // Straight away from the skier (across the run when right on top of it), back out to GAP; on the
    // groomed run, though maybe past the finish's moving left side.
    const ux = d > 1e-6 ? dx / d : nx * (middle >= s ? 1 : -1), uz = d > 1e-6 ? dz / d : nz * (middle >= s ? 1 : -1), push = GAP - d;
    s = clamp(s + push * (ux * nx + uz * nz), -LIMIT, Math.max(hi, rightAt(u)));
    u = clamp(u + (push * (ux * tx + uz * tz)) / Math.max(0.3, 1 + s * k), U_TOP, RUN_LENGTH);
    r.shoved++;
    p = runPoint(area, u, s); tx = Math.sin(p.yaw); tz = Math.cos(p.yaw); nx = -tz; nz = tx;
  }
  // Round the top station, never into it.
  if (u < STATION_BELOW) { TOP_AT.u = u; TOP_AT.s = s; if (station(area, TOP_AT) > 0) { u = TOP_AT.u; s = TOP_AT.s; } p = runPoint(area, u, s); }
  // Never into an obstacle: held at its side, out along the line from its middle. Straight at it
  // faster than CRASH_V is a crash; otherwise only the speed that carries the skis past it is kept,
  // and held there, only that share of the pull gets it going: turned well off it, it slides round.
  const struck = touching(p.x, p.z);
  if (struck >= 0) {
    const o = OBSTACLES[struck]!, dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz);
    tx = Math.sin(p.yaw); tz = Math.cos(p.yaw);
    // Out from its middle (back the way the skis came, if right on it).
    const ox = d > 1e-6 ? dx / d : -Math.sin(travel), oz = d > 1e-6 ? dz / d : -Math.cos(travel);
    const into = -(Math.sin(travel) * ox + Math.cos(travel) * oz), push = o.r + EAGLE_R + 1e-6 - d;
    s = clamp(s + push * (ox * -tz + oz * tx), -LIMIT, Math.max(hi, rightAt(u)));
    u = clamp(u + (push * (ox * tx + oz * tz)) / Math.max(0.3, 1 + s * k), U_TOP, RUN_LENGTH);
    if (v * into > CRASH_V) {
      r.crashes++; r.hit = struck; r.hitAt = r.clock; r.turn = 0; v = 0;
      // Falls over sideways, downhill: to its left where the snow rises to its right.
      r.side = gx * -Math.cos(yaw) + gz * Math.sin(yaw) > 0 ? -1 : 1;
      r.fallen = FALL;
    } else if (into > 0) {
      // Held at its side: of the speed it came with, the share that carries it past; of what the
      // snow and the legs add, the same share, but the legs step it round with at least SLIDE of
      // theirs, unless it points squarely at it (within SQUARE): then it stands against it.
      const past = Math.sqrt(Math.max(0, 1 - into * into)), step = past >= SQUARE && v0 < V_LEGS && Math.abs(a) <= UPHILL;
      // (Squarely at it, none leaks past: the stronger legs would otherwise creep it round.)
      v = (r.touch === struck ? v0 : v0 * past) + Math.max(0, v - v0) * (step ? Math.max(past, SLIDE) : past >= SQUARE ? past : 0);
      if (step) pushing = true;
    }
    p = runPoint(area, u, s);
  }
  r.touch = struck;
  // The legs: pushing on wherever the push carries it, and not against an obstacle it stands at;
  // standing still on purpose (an edge's stop, an obstacle, pointed up), a shuffle now and then.
  if (struck >= 0 && v < RESTING) pushing = false;
  r.push += (Number(pushing) - r.push) * (1 - Math.exp(-H / EFFORT));
  r.stride = (r.stride + STRIDE * hurry * r.push * H) % (Math.PI * 2);
  r.still += (Number(!pushing && v < RESTING && r.brake === 0) - r.still) * (1 - Math.exp(-H / STILL_IN));
  // The run-out: an even stop within RUN_OUT, whatever the speed it arrives with. Standing still on
  // the last stretch, hands off a while, it has stopped there.
  if (r.brake === 0 && u >= U_STOP) r.brake = Math.max(0.6, (v * v) / (2 * RUN_OUT));
  if (r.brake === 0 && u >= U_STOP - STILL && r.idle >= STILL_FOR && v < 0.05) { r.brake = 0.6; v = 0; }
  if ((r.brake > 0 && v === 0) || u >= RUN_LENGTH - 0.5) r.done = true;
  // The heading holds in the world; the angle to the way down follows from where the eagle now is.
  // The lean into the turn against the snow's sideways force on the skis (the carve's pull, or a
  // skid's full grip across them), and the view following the way it goes.
  r.yaw = yaw;
  r.skid = v > 0 && r.fallen <= 0 ? wrap(travel - yaw) : 0;
  a = wrap(p.yaw - yaw);
  const side = slip > 0 ? -Math.sign(gap) * Math.hypot(GRIP * Math.cos(gap), SKID_BRAKE * slip) : (v * -wrap(travel - went)) / H;
  r.lean += (clamp(Math.atan2(v > 0 ? side : 0, G), -LEAN_MOST, LEAN_MOST) - r.lean) * (1 - Math.exp(-H / LEAN_IN));
  r.view = wrap(r.view + wrap((r.skid ? travel : yaw) - r.view) * (1 - Math.exp(-H / VIEW)));
  r.u = u; r.s = s; r.a = a; r.v = v;
  return r;
}
