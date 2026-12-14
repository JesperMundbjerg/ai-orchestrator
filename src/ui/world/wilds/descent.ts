// Skiing down as the founder's eagle. A pair of skis stands upright at the top station beside the
// unload point; a click puts them on. The eagle stands a moment, turning to face down, glides off to
// the top of its own lane, and from there the founder steers it with A and D (steer.ts) down the
// groomed run to a stop beside the base station. It sets off pointing straight down the run's first
// heading, and hands off it keeps whatever heading it has: only A and D turn it. Pointing out of the
// groomed run, it stops at the edge until they turn it back in.
//
// Keeping out of the skiers' way: they carve S-turns at most 8 m either side of the centreline and
// meet on it at the top and bottom. The eagle's lane starts LANE metres out on the run's outer side
// (right going down: north-east at the top, away from the lift line and the skiers stepping off the
// chairs), and finishes there (south at the bottom, away from the queue). Standing and gliding off
// are fixed when the skis go on: the moment it pushes off is picked, from a few, to keep furthest
// from every skier on the snow while it glides (standing at the pair, a skier may step off the chair
// at the unload point 3.2 m away, whatever is picked). Once steering, it slides aside from skiers
// itself (steer.ts). A or D pressed while it stands or glides off starts the steering there and
// then, from where it is, the way its skis point and as fast as it glides: the rest of the wait and
// the glide are skipped, and from then on the slide aside is its only way round the skiers.
//
// Time: standing and gliding off are functions of time. Steering is stepped on a fixed grid of the
// skiers' clock (steer.H), so the frame rate never changes the path. A tab hidden mid-run pauses
// the descent: on its return it goes on from where it was, with the skiers where they are by then.
import type { SkiPose, Skiing } from "./liftRide.ts";
import { OWL_SCALE, SKI_BACK, SKI_FRONT, SKI_GAUGE, SKI_HALF_WIDTH } from "../owlPose.ts";
import { BOTTOM, TOP, between } from "./mountain.ts";
import { GLIDE, POSE, SKIERS, type Lane, type Placement, placement, type SkiArea } from "./ski.ts";
import { H, LANE, copyRun, runPoint, startAt, startRun, stepRun, type Run } from "./steer.ts";

export { LANE };
/**
 * The pair's spot from the top station's middle: this far up the line and to the up line's side.
 * That is 3.2 m straight on from the unload point, between the two seats' lines, so it stands in the
 * middle of the view as the eagle steps off (just above its head), and 1.2 m clear of the chairs
 * as they swing round the bull wheel.
 */
const PAIR_ALONG = 3.2, PAIR_RIGHT = 2.8;
/** Seconds standing at the pair, clicking in and turning to face down, before the push-off. */
const WAITS = [0.6, 1.4, 2.2, 3.0];
/** The glide is checked against the skiers every STEP seconds; one this clear of all of them is taken at once. */
const STEP = 0.1, ROOMY = 4;
/** The eagle's skis (owlPose.ts) as worn, in metres: from the binding to the tip and to the tail, and to their outer edges. */
const FRONT = SKI_FRONT * OWL_SCALE, BACK = SKI_BACK * OWL_SCALE, ACROSS = (SKI_GAUGE + SKI_HALF_WIDTH) * OWL_SCALE;
/** Standing and gliding off, the view's heading looks this many seconds ahead, past the glide at this speed down the lane. */
const LOOK = 1.5, LOOK_SPEED = 2;
/** A frame this long after the last step means the tab was hidden: the descent pauses, and goes on CATCH_UP seconds back. */
const GAP = 0.25, CATCH_UP = 0.1;
/** The glide's speed, when A or D takes over from it, is read over this last stretch of seconds. */
const SPEED_SPAN = 0.02;

export interface Pair { x: number; y: number; z: number; yaw: number }

/** The pair of skis at the top station: beside the unload point, upright in the snow, facing along the line. */
export function pairAt(area: SkiArea): Pair {
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  // SkiArea.gripAt's right of the up direction, (dz, -dx), is the up line's side.
  const x = TOP.x + dx * PAIR_ALONG + dz * PAIR_RIGHT, z = TOP.z + dz * PAIR_ALONG - dx * PAIR_RIGHT;
  return { x, z, y: area.groundAt(x, z), yaw: Math.atan2(dx, dz) };
}

export interface Descent {
  /** When the skis went on (seconds), and how long the eagle stands before pushing off. */
  since: number;
  wait: number;
  /** When steering starts hands off: the top of its lane, at the end of the glide off (A or D starts it sooner). */
  steers: number;
  /** The least plan distance to any skier on the snow while gliding off, as worked out when it started. */
  clearance: number;
}

/** The lane at the top of the run, without turns; reused, so reading a pose allocates nothing. */
const TRACK: Lane = { pace: 1, amp: 0, wave: 1, phase: 0, shift: LANE };
const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/**
 * Standing at the pair and gliding off to the top of its lane, t seconds after the skis went on
 * (at most wait + GLIDE): the plan position and the skis' heading, turning from the way it glides to
 * face down the run as it arrives. With `flat` nothing else, otherwise the snow height too.
 */
function glide(area: SkiArea, pair: Pair, wait: number, t: number, out: Placement, flat: boolean): Placement {
  area.carve(TRACK, 0, out, true);
  const down = out.yaw, e = between(0, 1, (t - wait) / GLIDE), sx = out.x, sz = out.z;
  out.x = pair.x + (sx - pair.x) * e; out.z = pair.z + (sz - pair.z) * e;
  out.yaw = lerpAngle(Math.atan2(sx - pair.x, sz - pair.z), down, between(0.5, 1, e));
  out.kind = POSE.ski; out.pitch = 0; out.roll = 0;
  out.y = flat ? 0 : area.groundAt(out.x, out.z);
  return out;
}
/** Where the view looks, standing and gliding off: from where it is (or pushes off) to LOOK seconds further, past the glide down the lane. */
function lookOf(area: SkiArea, pair: Pair, wait: number, t: number, scratch: Placement): number {
  const ahead = (when: number) => {
    if (when <= wait + GLIDE) return glide(area, pair, wait, when, scratch, true);
    return area.carve(TRACK, (when - wait - GLIDE) * LOOK_SPEED, scratch, true);
  };
  const a = Math.max(wait, t), from = ahead(a), x = from.x, z = from.z, to = ahead(a + LOOK);
  return Math.atan2(to.x - x, to.z - z);
}

/**
 * Puts the skis on at `seconds` and fixes standing and gliding off: how long the eagle stands before
 * pushing off. Each candidate's glide is checked against all sixteen skiers (functions of time), and
 * the one keeping furthest from any skier on the snow is taken; riders on the chairs don't count.
 */
export function descend(area: SkiArea, seconds: number): Descent {
  const pair = pairAt(area), p = placement(), q = placement();
  let best: Descent | null = null;
  for (const wait of WAITS) {
    const d: Descent = { since: seconds, wait, steers: seconds + wait + GLIDE, clearance: Infinity };
    for (let k = Math.ceil(wait / STEP); k * STEP <= wait + GLIDE + 1e-9; k++) {
      glide(area, pair, wait, k * STEP, p, true);
      for (let i = 0; i < SKIERS; i++) {
        if (area.skierAt(i, seconds + k * STEP, q, true).kind === POSE.sit) continue;
        d.clearance = Math.min(d.clearance, Math.hypot(q.x - p.x, q.z - p.z));
      }
    }
    if (!best || d.clearance > best.clearance) best = d;
    if (best.clearance >= ROOMY) break;
  }
  return best!;
}

/**
 * The skis on the snow under the eagle at (x, z) facing yaw: their slope along and across them, and
 * in a hollow the rise of their middle above the snow there. Right is (-cos yaw, sin yaw).
 */
function lie(area: SkiArea, out: SkiPose) {
  const fx = Math.sin(out.yaw), fz = Math.cos(out.yaw);
  out.y = area.groundAt(out.x, out.z);
  const tip = area.groundAt(out.x + fx * FRONT, out.z + fz * FRONT), tail = area.groundAt(out.x - fx * BACK, out.z - fz * BACK);
  const right = area.groundAt(out.x - fz * ACROSS, out.z + fx * ACROSS), left = area.groundAt(out.x + fz * ACROSS, out.z - fx * ACROSS);
  out.pitch = Math.atan2(tail - tip, FRONT + BACK);
  out.bank = Math.atan2(right - left, 2 * ACROSS);
  out.rise = Math.max(0, tail + (tip - tail) * BACK / (FRONT + BACK) - out.y) + Math.max(0, (left + right) / 2 - out.y);
}

/** The eagle on its skis between two steered states, `t` of the way from `was` to `now`. */
export function runPose(area: SkiArea, was: Run, now: Run, t: number, out: SkiPose): SkiPose {
  const u = was.u + (now.u - was.u) * t, s = was.s + (now.s - was.s) * t;
  const p = runPoint(area, u, s);
  out.x = p.x; out.z = p.z;
  out.yaw = lerpAngle(was.yaw, now.yaw, t);
  out.roll = was.lean + (now.lean - was.lean) * t;
  out.heading = lerpAngle(was.view, now.view, t);
  out.done = now.done;
  lie(area, out);
  return out;
}

/** A descent the founder steers: `pose` moves it on to a time with A or D held meanwhile, `run` is the steered state (null standing and gliding off). */
export interface Steered extends Skiing {
  readonly descent: Descent;
  run(): Run | null;
}

/**
 * The descent as the eagle reads it. Standing and gliding off, every pose is a function of time; from
 * the top of its lane, or from the first call with A or D held if that is sooner, each call takes
 * whole steps of steer.H up to `seconds` with the steer given (-1 left, 1 right, 0 hands off), and
 * draws between the last two. Nothing is allocated per call.
 */
export function skiing(area: SkiArea, d: Descent): Steered {
  const pair = pairAt(area), scratch = placement();
  let now: Run | null = null, was: Run | null = null;
  return {
    descent: d,
    run: () => now,
    pose(seconds, out, steer = 0) {
      if (!now && seconds < d.steers) {
        const t = Math.max(0, seconds - d.since);
        if (steer !== 0) {
          // A or D: steering starts here, from the glide as it is (standing still before the push-off).
          const view = lookOf(area, pair, d.wait, t, scratch), b = glide(area, pair, d.wait, Math.max(0, t - SPEED_SPAN), scratch, true), bx = b.x, bz = b.z;
          const g = glide(area, pair, d.wait, t, scratch, true), v = Math.hypot(g.x - bx, g.z - bz) / SPEED_SPAN;
          now = startAt(area, seconds, g.x, g.z, g.yaw, v, view);
          was = copyRun(now, { ...now });
        } else {
          glide(area, pair, d.wait, t, scratch, true);
          out.x = scratch.x; out.z = scratch.z; out.yaw = scratch.yaw; out.roll = 0; out.done = false;
          out.heading = lookOf(area, pair, d.wait, t, scratch);
          lie(area, out);
          return out;
        }
      }
      if (!now || !was) {
        now = startRun(area, d.steers, lookOf(area, pair, d.wait, d.wait + GLIDE, scratch));
        was = copyRun(now, { ...now });
      }
      // Hidden, no frames come: the descent waits, and goes on from there.
      const behind = seconds - now.clock;
      if (behind > GAP) { now.clock += behind - CATCH_UP; was.clock += behind - CATCH_UP; }
      while (!now.done && now.clock + H <= seconds) { copyRun(now, was); stepRun(area, was, steer, now); }
      return runPose(area, was, now, now.done ? 1 : Math.min(1, Math.max(0, (seconds - now.clock) / H)), out);
    },
  };
}
