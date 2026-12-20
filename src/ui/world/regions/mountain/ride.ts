// Riding the chairlift as the founder's owl, as pure functions of time on the same loop as the
// chairs (SkiArea.gripAt), so the owl stays on its chair. A ride is fixed when it starts (which
// chair, which seat, where on the loop, when), so a tab hidden for minutes still ends at the top.
import { seatPose, type SeatPose, type Riding, type Skiing } from "./liftRide.ts";
import { CHAIRS, GAUGE, HANGER, LIFT_SPEED, POSE, QUEUE, SEAT, SKIERS, type Placement, placement, type SkiArea } from "./ski.ts";
import { seatedAt } from "../../owlPose.ts";
import { HURRY, STRIDE, V_LEGS } from "./steer.ts";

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

/**
 * A ride as the owl reads it; its scratch grip is its own, so reading it allocates nothing. With
 * `skis`, it rides with them on (skied into the line, or a chair clicked on skis), and at the top
 * skis off on the descent `skis.off` starts then.
 */
export function riding(area: SkiArea, ride: Ride, skis?: { off: (seconds: number) => Skiing | null }): Riding {
  const grip = placement();
  return skis ? { seat: (seconds, out) => seatAt(area, ride, seconds, out, grip), skis: true, skiOff: skis.off } : { seat: (seconds, out) => seatAt(area, ride, seconds, out, grip) };
}

// Skiing onto the lift. The lift line's mouth is the queue's lane, from the loading point back
// past the queue's tail and as far again behind it, from MOUTH_IN inside the queue's lane to
// MOUTH_OUT outside it: the eagle's own lane at the bottom of the run crosses it just behind the
// queue's tail, and its left side (where a turn towards the lift edges to a stop) is inside it.
// Skiing into it with the skis pointing towards the lift (within TOWARD of straight up the line)
// joins the line: the
// eagle skates on up its own lane beside the queue, LANE out from the line, clear of the skiers
// waiting in it, stands at the lane's top, and as its chair comes round the bull wheel it slides
// into the seat's place and the chair takes it up, skis on. Its chair is the first to reach the
// loading point with its outer seat free after it gets there (it takes that seat). All of it is fixed
// the moment it joins, a pure function of time from then, so a hidden tab still finds it riding.

/** The lift line's mouth: back from the loading point to MOUTH_BACK behind the queue's tail, from MOUTH_IN inside the queue's lane to MOUTH_OUT outside it. */
export const MOUTH_BACK = 13, MOUTH_IN = 8, MOUTH_OUT = 12;
/**
 * The skis point at the lift: within this of straight up the line (radians). At the bottom of its
 * lane straight down the run is about 1.6 from it, and steering down the run to a stop beside the
 * base turns no nearer than about 1; skiing onto the lift is a clear turn left, towards it.
 */
export const TOWARD = 0.75;
/** The eagle's lane beside the queue, this far out from the line (the queue's lane is GAUGE out), up to LANE_TOP from the loading point. */
export const LANE = GAUGE + 1.8, LANE_TOP = -1.5;
/** Skating up the line at up to V_LINE; slowing at SLOW m/s², pushing on at GAIN (a skater's push-off, steer.ts's PUSH), and easing to a stop at the lane's top at STOP. */
export const V_LINE = 4;
const SLOW = 1.5, GAIN = 3, STOP = 1.2;
/** Into the seat's place over the last SLIDE seconds before the chair is there; it is at the lane's top at least SLIDE before. */
export const SLIDE = 1.2;
/** It sets off only when no skier on the snow will come within CLEAR of it on its way; else it waits WAIT_STEP longer, at most WAIT_MOST. */
export const CLEAR = 1.3;
const WAIT_STEP = 0.5, WAIT_MOST = 8;
/** Onto its lane BEND metres ahead for each metre across. */
const BEND = 1.8;
const STEP = 1 / 120, EFFORT = 0.25, VIEW = 0.8, LEAN_IN = 0.25;
/** The skis come round onto the way at most this fast (rad/s): joining at speed across the lane, they never snap round. */
const SWING = 2.5;

/** Plan point (x, z) in the lift's frame: metres up the line from the bottom station, and to the right of it. */
export function liftFrame(area: SkiArea, x: number, z: number, out: { along: number; across: number }) {
  const g = area.gripAt(0, SCRATCH), dx = Math.sin(g.yaw), dz = Math.cos(g.yaw);
  // The loading point is GAUGE right of the station's middle.
  const ox = g.x - dz * GAUGE, oz = g.z + dx * GAUGE;
  out.along = (x - ox) * dx + (z - oz) * dz; out.across = (x - ox) * dz - (z - oz) * dx;
  return out;
}
const SCRATCH = placement(), FRAME = { along: 0, across: 0 };
/** Whether skis at (x, z) heading `yaw` (the lift's convention) are skiing into the lift line: in its mouth, pointing towards the lift. */
export function intoLine(area: SkiArea, x: number, z: number, yaw: number): boolean {
  const f = liftFrame(area, x, z, FRAME);
  if (f.along > 0 || f.along < -QUEUE - MOUTH_BACK || f.across < GAUGE - MOUTH_IN || f.across > GAUGE + MOUTH_OUT) return false;
  const up = area.gripAt(0, SCRATCH).yaw;
  return Math.abs(Math.atan2(Math.sin(yaw - up), Math.cos(yaw - up))) <= TOWARD;
}

/** Skiing up the lift line, fixed when it joins: where, when, the way and the chair. */
export interface LineUp {
  /** When it joined, and when it set off up the line (later if it waited for a skier to pass). */
  since: number;
  start: number;
  /** When it reaches the lane's top, and when its chair is at the loading point (`ride.since`). */
  top: number;
  ride: Ride;
  /** The way: plan points every PATH_STEP metres from where it joined to the lane's top; then into the seat's place. */
  path: Float64Array;
  length: number;
  place: { x: number; z: number };
  /** The line's heading (up it). */
  up: number;
  /** Per step of STEP seconds from `since`: metres along the way, the skis' heading, the legs' push and stride, the view's heading, the lean. */
  arc: Float32Array;
  yaw: Float32Array;
  push: Float32Array;
  stride: Float32Array;
  view: Float32Array;
  lean: Float32Array;
}
const PATH_STEP = 0.1;

/** Where the eagle is on its way up the line at a time: plan point, the skis' heading, the view's, the lean, its legs; `done` once its chair has it. */
export interface InLine { x: number; z: number; yaw: number; view: number; lean: number; push: number; stride: number; still: number; done: boolean }
export const inLine = (): InLine => ({ x: 0, z: 0, yaw: 0, view: 0, lean: 0, push: 0, stride: 0, still: 0, done: false });

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
function pointAt(q: { path: Float64Array; length: number }, arc: number, out: { x: number; z: number; yaw: number }) {
  const n = q.path.length / 2, f = Math.max(0, Math.min(n - 1.000001, arc / PATH_STEP)), i = Math.floor(f), t = f - i;
  const ax = q.path[i * 2]!, az = q.path[i * 2 + 1]!, bx = q.path[i * 2 + 2]!, bz = q.path[i * 2 + 3]!;
  out.x = ax + (bx - ax) * t; out.z = az + (bz - az) * t; out.yaw = Math.atan2(bx - ax, bz - az);
  return out;
}

/**
 * Joins the lift line at `seconds` from (x, z), the skis heading `yaw` at `v` m/s, the view heading
 * `view`, the lean and the legs' push and stride as they were: the way up its lane, when it sets off, and its chair.
 */
export function lineUp(area: SkiArea, seconds: number, x: number, z: number, yaw: number, v: number, view: number, push = 0, stride = 0, leaning = 0): LineUp {
  const g = area.gripAt(0, placement()), up = g.yaw, dx = Math.sin(up), dz = Math.cos(up);
  const ox = g.x - dz * GAUGE, oz = g.z + dx * GAUGE, at = (along: number, across: number) => [ox + dx * along + dz * across, oz + dz * along - dx * across] as const;
  const e = liftFrame(area, x, z, { along: 0, across: 0 });
  // Its lane: onto it ahead, further the further across it has to go (and never past the queue's
  // tail before it is out of the queue's lane), then straight on up to the top. The bend onto it
  // leaves the way the skis point.
  const aAlong = Math.min(LANE_TOP - 3, Math.max(e.along + 2.5 + BEND * Math.abs(e.across - LANE), -QUEUE - 3));
  const [ax, az] = at(aAlong, LANE), [bx, bz] = at(LANE_TOP, LANE);
  const k = Math.hypot(ax - x, az - z) / 3, hx = Math.sin(yaw), hz = Math.cos(yaw);
  const pts: number[] = [];
  const bezier = (t: number) => {
    const u = 1 - t, c0 = u * u * u, c1 = 3 * u * u * t, c2 = 3 * u * t * t, c3 = t * t * t;
    return [c0 * x + c1 * (x + hx * k) + c2 * (ax - dx * k) + c3 * ax, c0 * z + c1 * (z + hz * k) + c2 * (az - dz * k) + c3 * az] as const;
  };
  // Dense, then resampled every PATH_STEP metres.
  const dense: number[] = [];
  for (let i = 0; i <= 400; i++) { const [px, pz] = bezier(i / 400); dense.push(px, pz); }
  for (let i = 1; i <= 200; i++) dense.push(ax + (bx - ax) * (i / 200), az + (bz - az) * (i / 200));
  let total = 0, next = 0;
  for (let i = 0; i < dense.length / 2; i++) {
    if (i > 0) total += Math.hypot(dense[i * 2]! - dense[i * 2 - 2]!, dense[i * 2 + 1]! - dense[i * 2 - 1]!);
    while (total >= next - 1e-9 && i > 0) {
      const over = total - next, l = Math.hypot(dense[i * 2]! - dense[i * 2 - 2]!, dense[i * 2 + 1]! - dense[i * 2 - 1]!) || 1, t = 1 - over / l;
      pts.push(dense[i * 2 - 2]! + (dense[i * 2]! - dense[i * 2 - 2]!) * t, dense[i * 2 - 1]! + (dense[i * 2 + 1]! - dense[i * 2 - 1]!) * t);
      next += PATH_STEP;
    }
    if (i === 0) { pts.push(dense[0]!, dense[1]!); next = PATH_STEP; }
  }
  pts.push(bx, bz);
  const path = new Float64Array(pts), length = (pts.length / 2 - 2) * PATH_STEP + Math.hypot(bx - pts[pts.length - 4]!, bz - pts[pts.length - 3]!);
  // The way at its pace: slowing to V_LINE, or pushing on up to it and holding it there (the legs
  // at work), then gliding to a stop at the top.
  const arcs: number[] = [], pushed: number[] = [];
  let s = 0, speed = Math.min(v, 8);
  while (arcs.length < 120 * 60) {
    const target = Math.min(V_LINE, Math.sqrt(2 * STOP * Math.max(0, length - s)));
    pushed.push(speed <= target + 1e-9 && target >= V_LINE - 1e-9 ? 1 : 0);
    speed = speed > target ? Math.max(target, speed - SLOW * STEP) : Math.min(target, speed + GAIN * STEP);
    s = Math.min(length, s + speed * STEP);
    arcs.push(s);
    if (length - s < 1e-4) break;
  }
  // When it sets off: once no skier on the snow will come within CLEAR of it on the way.
  const way = { path, length }, p = { x: 0, z: 0, yaw: 0 }, k2 = placement();
  let wait = 0;
  for (; wait < WAIT_MOST; wait += WAIT_STEP) {
    let clear = true;
    for (let i = 0; i < arcs.length && clear; i += 12) {
      pointAt(way, arcs[i]!, p);
      const t = seconds + wait + i * STEP;
      for (let n = 0; n < SKIERS && clear; n++) if (area.skierAt(n, t, k2, true).kind !== POSE.sit && Math.hypot(k2.x - p.x, k2.z - p.z) < CLEAR) clear = false;
    }
    if (clear) break;
  }
  const start = seconds + wait, top = start + arcs.length * STEP;
  // Its chair: the first at the loading point SLIDE or more after it is at the top with its outer
  // seat (the lane's side) free, so sliding into it never crosses the queue; a skier may have the other.
  const taken = takenSeats(area);
  let ride: Ride | null = null;
  for (let c = 0; c < CHAIRS; c++) {
    const offset = (c * area.loop) / CHAIRS, laps = Math.ceil(((top + SLIDE) * LIFT_SPEED + offset) / area.loop - 1e-9);
    for (let lap = laps; lap < laps + 2; lap++) {
      const when = (lap * area.loop - offset) / LIFT_SPEED, seat = taken[c]!.has(1) ? 0 : 1;
      if (!seat || when < top + SLIDE - 1e-9) continue;
      if (!ride || when < ride.since) ride = { chair: c, seat, start: 0, since: when };
      break;
    }
  }
  // Its place at the loading point: where it will sit on its seat, facing up the line.
  const seat = seatAt(area, ride!, ride!.since, seatPose(), placement()), place = seatedAt(seat, { x: 0, y: 0, z: 0 });
  // Per step from joining: waiting where it joined, then on its way, the legs pushing while it
  // keeps its pace up and gliding as it slows; the view following the skis.
  const steps = Math.round(wait / STEP) + arcs.length, arc = new Float32Array(steps), yaws = new Float32Array(steps), pushes = new Float32Array(steps), strides = new Float32Array(steps), views = new Float32Array(steps), leans = new Float32Array(steps);
  let effort = push, phase = stride, look = view, lean = leaning, before = 0, head = yaw;
  for (let i = 0; i < steps; i++) {
    const j = i - Math.round(wait / STEP), here = j < 0 ? 0 : arcs[j]!, pace = (here - before) / STEP;
    effort += ((j < 0 ? 0 : pushed[j]!) - effort) * (1 - Math.exp(-STEP / EFFORT));
    phase = (phase + STRIDE * (1 + HURRY * (1 - Math.min(1, pace / V_LEGS))) * effort * STEP) % (Math.PI * 2);
    pointAt(way, here, p);
    look = wrap(look + wrap((j < 0 ? yaw : p.yaw) - look) * (1 - Math.exp(-STEP / VIEW)));
    // The skis come round onto the way (no faster than SWING), leaning into the turn they make.
    const was = head;
    if (j >= 0 && here > 0.05) head = wrap(head + Math.max(-SWING * STEP, Math.min(SWING * STEP, wrap(p.yaw - head))));
    const turning = wrap(head - was) / STEP;
    lean += (Math.max(-0.85, Math.min(0.85, Math.atan2(-turning * pace, 9.81))) - lean) * (1 - Math.exp(-STEP / LEAN_IN));
    arc[i] = here; yaws[i] = head; pushes[i] = effort; strides[i] = phase; views[i] = look; leans[i] = lean;
    before = here;
  }
  return { since: seconds, start, top, ride: ride!, path, length, place: { x: place.x, z: place.z }, up, arc, yaw: yaws, push: pushes, stride: strides, view: views, lean: leans };
}

/** Where the eagle is on its way up the line at `seconds`, written into `out`. */
export function lineAt(q: LineUp, seconds: number, joinYaw: number, out: InLine): InLine {
  const i = Math.floor((seconds - q.since) / STEP), n = q.arc.length;
  out.done = seconds >= q.ride.since;
  if (i < n) {
    const k = Math.max(0, i), t = Math.max(0, Math.min(1, (seconds - q.since) / STEP - k)), b = Math.min(n - 1, k + 1);
    const arc = q.arc[k]! + (q.arc[b]! - q.arc[k]!) * t;
    pointAt(q, arc, out);
    out.yaw = arc < 0.05 ? joinYaw : q.yaw[k]! + wrap(q.yaw[b]! - q.yaw[k]!) * t;
    out.view = q.view[k]!; out.lean = q.lean[k]!; out.push = q.push[k]!; out.stride = q.stride[k]!;
    out.still = seconds < q.start ? Math.min(1, (seconds - q.since) / 0.5) : 0;
    return out;
  }
  // At the lane's top, then into the seat's place as the chair comes round.
  const last = n - 1, view = n ? q.view[last]! : q.up, since = q.since + n * STEP;
  const bx = q.path[q.path.length - 2]!, bz = q.path[q.path.length - 1]!;
  const slide = Math.max(0, Math.min(1, (seconds - (q.ride.since - SLIDE)) / SLIDE)), e = slide * slide * (3 - 2 * slide);
  out.x = bx + (q.place.x - bx) * e; out.z = bz + (q.place.z - bz) * e; out.yaw = q.up;
  out.view = q.up + wrap(view - q.up) * Math.exp(-(seconds - since) / VIEW);
  out.lean = 0; out.push = 0; out.stride = n ? q.stride[last]! : 0;
  out.still = slide > 0 ? 0 : Math.min(1, (seconds - since) / 0.5);
  return out;
}
