// Skiing down as the founder's eagle. A pair of skis stands upright at the top station beside the
// unload point; a click puts them on, and from that moment the founder steers it with A and D
// (steer.ts) down the mountain's snow, the groomed run or off it, to the bottom. Nothing moves it but
// them, gravity and its legs: there is no scripted push-off or glide. It stands at the pair pointing
// straight down the run's first heading, gravity takes it on from there, and hands off it keeps
// whatever heading it has: only A and D turn it.
//
// Keeping out of the skiers' way: they carve S-turns at most 8 m either side of the centreline and
// meet on it at the top and bottom; a skier may step off the chair at the unload point 3.2 m from
// the pair. The eagle slides aside from skiers itself (steer.ts), from the moment the skis go on.
//
// Time: steering is stepped on a fixed grid of the skiers' clock (steer.H), so the frame rate never
// changes the path. A tab hidden mid-run pauses the descent: on its return it goes on from where it
// was, with the skiers where they are by then.
//
// Skiing into the lift line at the bottom (ride.intoLine: its mouth, pointing towards the lift)
// ends the steering there: the eagle skates up its lane and its chair takes it up with the skis on
// (ride.lineUp, a pure function of time from that moment, like the ride itself).
import type { Riding, SkiPose, Skiing } from "./liftRide.ts";
import { inLine, intoLine, lineAt, lineUp, riding, type LineUp, type Ride } from "./ride.ts";
import { OWL_SCALE, SKI_BACK, SKI_FRONT, SKI_GAUGE, SKI_HALF_WIDTH } from "../../owlPose.ts";
import { BOTTOM, TOP } from "./mountain.ts";
import type { SkiArea } from "./ski.ts";
import { FALL, H, copyRun, runPoint, startAt, stepRun, type Run } from "./steer.ts";
import type { Spot } from "./anywhere.ts";

/**
 * The pair's spot from the top station's middle: this far up the line and to the up line's side.
 * That is 3.2 m straight on from the unload point, between the two seats' lines, so it stands in the
 * middle of the view as the eagle steps off (just above its head), and 1.2 m clear of the chairs
 * as they swing round the bull wheel.
 */
const PAIR_ALONG = 3.2, PAIR_RIGHT = 2.8;
/** The eagle's skis (owlPose.ts) as worn, in metres: from the binding to the tip and to the tail, and to their outer edges. */
const FRONT = SKI_FRONT * OWL_SCALE, BACK = SKI_BACK * OWL_SCALE, ACROSS = (SKI_GAUGE + SKI_HALF_WIDTH) * OWL_SCALE;
const CORNERS_ALONG = [FRONT, -BACK], CORNERS_ACROSS = [ACROSS, -ACROSS];
/** A frame this long after the last step means the tab was hidden: the descent pauses, and goes on CATCH_UP seconds back. */
const GAP = 0.25, CATCH_UP = 0.1;

export interface Pair { x: number; y: number; z: number; yaw: number }

/** The pair of skis at the top station: beside the unload point, upright in the snow, facing along the line. */
export function pairAt(area: SkiArea): Pair {
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  // SkiArea.gripAt's right of the up direction, (dz, -dx), is the up line's side.
  const x = TOP.x + dx * PAIR_ALONG + dz * PAIR_RIGHT, z = TOP.z + dz * PAIR_ALONG - dx * PAIR_RIGHT;
  return { x, z, y: area.groundAt(x, z), yaw: Math.atan2(dx, dz) };
}

export interface Descent {
  /** When the skis went on (seconds); steering starts then too (`steers`), with no wait (`wait`, 0). */
  since: number;
  steers: number;
  wait: number;
  /** Where they went on, if not at the pair: put on anywhere on the mountain (anywhere.ts). */
  from: Spot | null;
}

/** Put on anywhere, the skis stand this many seconds more, hands off, before standing on the run-out flat takes them off. */
export const GRACE = 3;
/** Puts the skis on at `seconds`: the eagle steers from the pair at once. */
export function descend(_area: SkiArea, seconds: number): Descent {
  return { since: seconds, steers: seconds, wait: 0, from: null };
}
/** Puts the skis on at `seconds` where the eagle is (`from`, anywhere.skiSpot): it steers from there at once. */
export function descendHere(_area: SkiArea, seconds: number, from: Spot): Descent {
  return { since: seconds, steers: seconds, wait: 0, from: { ...from } };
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
  // Where the snow twists under them (a saddle), a corner stands above the skis' plane and the
  // opposite one falls away from it: no plane lies on both, so they split the difference, lifted by
  // half what the highest corner stands above it.
  const along = (tip - tail) / (FRONT + BACK), side = (right - left) / (2 * ACROSS);
  let twist = 0;
  for (const f of CORNERS_ALONG) for (const r of CORNERS_ACROSS) {
    twist = Math.max(twist, area.groundAt(out.x + fx * f - fz * r, out.z + fz * f + fx * r) - (out.y + f * along + r * side));
  }
  out.rise = Math.max(out.rise, twist / 2);
}

const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/**
 * A crash (steer.ts): the eagle goes over onto its side, away from what it hit, in OVER seconds,
 * lies there rolled LIE radians (its body on the snow, the skis on their edges), twisted TWIST
 * radians round, and gets back up over UP seconds at the end of the FALL.
 */
const OVER = 0.3, UP = 0.6, LIE = 1.3, TWIST = 0.45;
/**
 * Rolled further than the legs lean with it (LEAN_MOST, 0.85 rad), the skis tip an edge into the
 * snow, LIFT metres a radian more, and on a steep slope a few cm more still (CLEAR): lying, the
 * eagle is lifted that much, so they rest on it. It falls downhill (steer.ts), where the snow falls
 * away under it; uphill it would need twice the lift.
 */
const LEAN_MOST = 0.85, LIFT = 0.14, CLEAR = 0.03;
const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** How far over the eagle is with `fallen` seconds still to lie: 0 standing, 1 on its side. */
export const over = (fallen: number) => (fallen <= 0 ? 0 : Math.min(ease((FALL - fallen) / OVER), ease(fallen / UP)));

/** The eagle on its skis between two steered states, `t` of the way from `was` to `now`. */
export function runPose(area: SkiArea, was: Run, now: Run, t: number, out: SkiPose): SkiPose {
  out.x = was.x + (now.x - was.x) * t; out.z = was.z + (now.z - was.z) * t;
  // Down in the snow after a crash: twisted round and rolled over onto its side, then back up.
  const down = over(was.fallen + (now.fallen - was.fallen) * t);
  out.yaw = lerpAngle(was.yaw, now.yaw, t) - now.side * TWIST * down;
  out.roll = was.lean + (now.lean - was.lean) * t + now.side * LIE * down;
  out.heading = lerpAngle(was.view, now.view, t);
  out.done = now.done;
  out.push = was.push + (now.push - was.push) * t;
  out.dig = was.dig + (now.dig - was.dig) * t;
  out.stride = lerpAngle(was.stride, now.stride, t);
  out.still = was.still + (now.still - was.still) * t;
  out.skid = was.skid + (now.skid - was.skid) * t;
  lie(area, out);
  if (down > 0) out.rise += LIFT * Math.max(0, Math.abs(out.roll) - LEAN_MOST) + CLEAR * down;
  return out;
}

/** Skis put on anywhere: the eagle glides down onto them from up to this far (from the pair, the usual 12 m). */
export const LAND_FAR = 40;

/** A descent the founder steers: `pose` moves it on to a time with A or D held meanwhile, `run` is the steered state; `line`, once it skied into the lift line, its way up it. */
export interface Steered extends Skiing {
  readonly descent: Descent;
  run(): Run | null;
  line(): LineUp | null;
}
/** The ride a chair taken from the lift line goes up on, skis on (Ski.tsx adds skiing off at the top); by default, riding with them on and off on foot at the top. */
export type Lap = (ride: Ride) => Riding;

/**
 * The descent as the eagle reads it: from the pair, pointing straight down the run's first heading
 * (or from where it was put on, pointing as anywhere.skiSpot says), standing still, each call takes
 * whole steps of steer.H up to `seconds` with the steer given (-1 left, 1 right, 0 hands off), and
 * draws between the last two. Nothing is allocated per call.
 */
export function skiing(area: SkiArea, d: Descent, lap: Lap = (ride) => riding(area, ride, { off: () => null })): Steered {
  const pair = pairAt(area), first = runPoint(area, 0, 0).yaw, f = d.from;
  const now = f ? startAt(area, d.since, f.x, f.z, f.yaw, 0, f.yaw) : startAt(area, d.since, pair.x, pair.z, first, 0, first);
  // Put on anywhere, on the run-out flat it stands GRACE seconds before standing still there ends the descent.
  if (f) now.idle = -GRACE;
  const was = copyRun(now, { ...now });
  let line: LineUp | null = null, boarded: Riding | null = null;
  const at = inLine();
  return {
    descent: d,
    glide: f ? LAND_FAR : undefined,
    run: () => now,
    line: () => line,
    boarded: () => (line ? (boarded ??= lap(line.ride)) : null),
    pose(seconds, out, steer = 0) {
      if (!line) {
        // Hidden, no frames come: the descent waits, and goes on from there.
        const behind = seconds - now.clock;
        if (behind > GAP) { now.clock += behind - CATCH_UP; was.clock += behind - CATCH_UP; }
        while (!now.done && now.clock + H <= seconds) {
          copyRun(now, was); stepRun(area, was, steer, now);
          // Into the lift line, pointing towards the lift: it joins it there and then.
          if (now.fallen <= 0 && intoLine(area, now.x, now.z, now.yaw)) { line = lineUp(area, now.clock, now.x, now.z, now.yaw, now.v, now.view, now.push, now.stride, now.lean); break; }
        }
        if (!line) return runPose(area, was, now, now.done ? 1 : Math.min(1, Math.max(0, (seconds - now.clock) / H)), out);
      }
      // Up the lift line: a pure function of time from joining it (a hidden tab finds it on its chair).
      lineAt(line, seconds, now.yaw, at);
      out.x = at.x; out.z = at.z; out.yaw = at.yaw; out.roll = at.lean; out.heading = at.view;
      out.push = at.push; out.dig = 0; out.stride = at.stride; out.still = at.still; out.done = at.done; out.skid = 0;
      lie(area, out);
      return out;
    },
  };
}
