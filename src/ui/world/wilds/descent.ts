// Skiing down as the founder's owl. A pair of skis stands upright at the top station beside the
// unload point; a click puts them on, and the owl carves down the groomed run with the skiers' own
// carve (SkiArea.carve) to a stop beside the base station. A descent is fixed when it starts (its
// pace, turn phase and push-off moment, picked clear of the skiers), and every pose is a pure
// function of time, so a tab hidden for minutes still ends at the bottom.
//
// Keeping out of the skiers' way: they carve S-turns at most 8 m either side of the centreline and
// meet on it at the top and bottom. The owl skis its own lane parallel to it, LANE metres out on
// the run's outer side (right going down: north-east at the top, south at the bottom, away from the
// lift line and the queue), with smaller turns, so the two bands do not overlap. It glides from the
// pair straight to that lane and stops in it, south of the queue, so it never joins the skiers'
// glide off the chairs or their skate into the queue. The push-off moment, pace and turn phase are
// then picked, from a few, to keep furthest from every skier on the snow once it is moving (standing
// at the pair, a skier may step off the chair at the unload point 3.2 m away, whatever is picked).
import type { SkiPose, Skiing } from "./liftRide.ts";
import { OWL_SCALE, SKI_BACK, SKI_FRONT, SKI_GAUGE, SKI_HALF_WIDTH } from "../owlPose.ts";
import { BOTTOM, RUN_LENGTH, TOP, between } from "./mountain.ts";
import { GLIDE, POSE, SKIERS, type Lane, type Placement, placement, profile, runProgress, runTime, type SkiArea } from "./ski.ts";

/**
 * The pair's spot from the top station's middle: this far up the line and to the up line's side.
 * That is 3.2 m straight on from the unload point, between the two seats' lines, so it stands in the
 * middle of the view as the owl steps off (just above the owl's head), and 1.2 m clear of the chairs
 * as they swing round the bull wheel.
 */
const PAIR_ALONG = 3.2, PAIR_RIGHT = 2.8;
/** The owl's lane, metres right of the centreline going down, and its S-turns' half-width and wavelength. */
export const LANE = 11.5;
const AMP = 2.5, WAVE = 24;
/** The owl leaves the piste this far before its end (by then the turns have faded out), and runs straight on, slowing evenly to a stop. */
const LEAVE = 14, RUN_OUT = 6;
/** Seconds standing at the pair, clicking in and turning to face down, before the push-off. */
const WAITS = [0.6, 1.4, 2.2, 3.0];
const PACES = [7.2, 6.4, 8.0];
/** The descent is checked against the skiers every STEP seconds; one this clear of all of them is taken at once. */
const STEP = 0.1, ROOMY = 4;
/** The owl's skis (owlPose.ts) as worn, in metres: from the binding to the tip and to the tail, and to their outer edges. */
const FRONT = SKI_FRONT * OWL_SCALE, BACK = SKI_BACK * OWL_SCALE, ACROSS = (SKI_GAUGE + SKI_HALF_WIDTH) * OWL_SCALE;
/** The view's heading looks this many seconds ahead along the lane, so it turns with the run, not with each turn. */
const LOOK = 1.5;
const U_END = RUN_LENGTH - LEAVE;

export interface Pair { x: number; y: number; z: number; yaw: number }

/** The pair of skis at the top station: beside the unload point, upright in the snow, facing along the line. */
export function pairAt(area: SkiArea): Pair {
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  // SkiArea.gripAt's right of the up direction, (dz, -dx), is the up line's side.
  const x = TOP.x + dx * PAIR_ALONG + dz * PAIR_RIGHT, z = TOP.z + dz * PAIR_ALONG - dx * PAIR_RIGHT;
  return { x, z, y: area.groundAt(x, z), yaw: Math.atan2(dx, dz) };
}

export interface Descent extends Lane {
  /** When the skis went on (seconds), and how long the owl stands before pushing off. */
  since: number;
  wait: number;
  /** Seconds from the skis going on to the stop at the bottom. */
  total: number;
  /** The least plan distance to any skier on the snow from pushing off to the stop, as worked out when it started. */
  clearance: number;
}

/** Seconds carving the lane, at a pace. */
const carving = (pace: number) => runTime(U_END) / pace;
/** Seconds to slow evenly from the speed where the owl leaves the piste to a stop, RUN_OUT further on. */
const runOut = (pace: number) => (2 * RUN_OUT) / (pace * profile(U_END));
const totalOf = (wait: number, pace: number) => wait + GLIDE + carving(pace) + runOut(pace);
/** The lane without its turns (amp 0); reused, so reading a pose allocates nothing. */
const TRACK: Lane = { pace: 1, amp: 0, wave: 1, phase: 0, shift: LANE };

/**
 * The owl's plan position and the skis' heading at t seconds into a descent; with `flat`, nothing
 * else, otherwise also the snow height and the skis' slope and lean. Returns whether it has stopped.
 */
function place(area: SkiArea, pair: Pair, d: Descent, t: number, out: Placement, flat: boolean, lane: Lane = d): boolean {
  if (t < d.wait + GLIDE) {
    // Standing at the pair, then gliding to the top of its lane, as the skiers glide off the chair.
    area.carve(TRACK, 0, out, true);
    const e = between(0, 1, (t - d.wait) / GLIDE), sx = out.x, sz = out.z;
    out.x = pair.x + (sx - pair.x) * e; out.z = pair.z + (sz - pair.z) * e; out.yaw = Math.atan2(sx - pair.x, sz - pair.z);
    return settle(area, out, flat, false);
  }
  const r = t - d.wait - GLIDE, skiing = carving(d.pace);
  if (r < skiing) {
    area.carve(lane, runProgress(r * d.pace), out, flat);
    if (!flat) out.y = area.groundAt(out.x, out.z);
    out.kind = POSE.ski;
    return false;
  }
  // Off the end of its lane: straight on at the speed it left with, slowing evenly to a stop.
  area.carve(TRACK, U_END, out, true);
  const q = r - skiing, T = runOut(d.pace), v0 = d.pace * profile(U_END), s = q < T ? v0 * q - (v0 / (2 * T)) * q * q : RUN_OUT;
  out.x += Math.sin(out.yaw) * s; out.z += Math.cos(out.yaw) * s;
  return settle(area, out, flat, q >= T);
}
/** On the snow, pitched with the slope along the skis (as SkiArea.carve does), level across. */
function settle(area: SkiArea, out: Placement, flat: boolean, done: boolean): boolean {
  out.kind = POSE.ski; out.pitch = 0; out.roll = 0;
  if (flat) return done;
  const fx = Math.sin(out.yaw), fz = Math.cos(out.yaw);
  out.y = area.groundAt(out.x, out.z);
  out.pitch = Math.atan2(area.groundAt(out.x - fx, out.z - fz) - area.groundAt(out.x + fx, out.z + fz), 2);
  return done;
}

/**
 * Puts the skis on at `seconds` and fixes the whole descent: how long the owl stands before pushing
 * off, its pace and its turn phase. Each candidate is checked against all sixteen skiers over its
 * whole length (they are functions of time too), and the one keeping furthest from any skier on the
 * snow is taken; riders on the chairs don't count.
 */
export function descend(area: SkiArea, seconds: number): Descent {
  const pair = pairAt(area), p = placement();
  const samples = Math.ceil(Math.max(...PACES.map((pace) => totalOf(Math.max(...WAITS), pace))) / STEP) + 1;
  const others = new Float64Array(samples * SKIERS * 2);
  for (let k = 0; k < samples; k++) for (let i = 0; i < SKIERS; i++) {
    area.skierAt(i, seconds + k * STEP, p, true);
    const at = (k * SKIERS + i) * 2;
    others[at] = p.kind === POSE.sit ? NaN : p.x; others[at + 1] = p.z;
  }
  let best: Descent | null = null;
  search: for (const wait of WAITS) for (const pace of PACES) for (const phase of [0, Math.PI]) {
    const d: Descent = { since: seconds, wait, pace, amp: AMP, wave: WAVE, phase, shift: LANE, total: totalOf(wait, pace), clearance: Infinity };
    for (let k = Math.ceil(wait / STEP); k * STEP <= d.total && d.clearance > (best?.clearance ?? -1); k++) {
      place(area, pair, d, k * STEP, p, true);
      for (let i = 0; i < SKIERS; i++) {
        const at = (k * SKIERS + i) * 2, x = others[at]!;
        if (x === x) d.clearance = Math.min(d.clearance, Math.hypot(x - p.x, others[at + 1]! - p.z));
      }
    }
    if (!best || d.clearance > best.clearance) best = d;
    if (best.clearance >= ROOMY) break search;
  }
  return best!;
}

/** The owl on its skis at a time: standing at the pair, gliding off, carving down its lane, and stopped (done) at the bottom. */
export function skiAt(area: SkiArea, d: Descent, seconds: number, out: SkiPose, scratch: Placement = placement(), pair: Pair = pairAt(area)): SkiPose {
  const t = Math.min(Math.max(0, seconds - d.since), d.total);
  out.done = place(area, pair, d, t, scratch, false) || seconds - d.since >= d.total;
  out.x = scratch.x; out.y = scratch.y; out.z = scratch.z; out.yaw = scratch.yaw; out.pitch = scratch.pitch; out.roll = scratch.roll;
  // The skis lie on the snow under their own ends and outer edges: their slope along and across
  // them, and in a hollow the rise of their middle above the snow there. Right is (-cos yaw, sin yaw).
  const fx = Math.sin(out.yaw), fz = Math.cos(out.yaw);
  const tip = area.groundAt(out.x + fx * FRONT, out.z + fz * FRONT), tail = area.groundAt(out.x - fx * BACK, out.z - fz * BACK);
  const right = area.groundAt(out.x - fz * ACROSS, out.z + fx * ACROSS), left = area.groundAt(out.x + fz * ACROSS, out.z - fx * ACROSS);
  out.pitch = Math.atan2(tail - tip, FRONT + BACK);
  out.bank = Math.atan2(right - left, 2 * ACROSS);
  out.rise = Math.max(0, tail + (tip - tail) * BACK / (FRONT + BACK) - out.y) + Math.max(0, (left + right) / 2 - out.y);
  // The heading: along the lane without its turns, from where it will be to where it will be LOOK seconds later.
  const a = Math.max(d.wait, Math.min(t, d.total - LOOK));
  TRACK.pace = d.pace;
  place(area, pair, d, a, scratch, true, TRACK);
  const ax = scratch.x, az = scratch.z;
  place(area, pair, d, a + LOOK, scratch, true, TRACK);
  out.heading = Math.atan2(scratch.x - ax, scratch.z - az);
  return out;
}

/** A descent as the owl reads it; its scratch is its own, so reading it allocates nothing. */
export function skiing(area: SkiArea, d: Descent): Skiing {
  const scratch = placement(), pair = pairAt(area);
  return { pose: (seconds, out) => skiAt(area, d, seconds, out, scratch, pair) };
}
