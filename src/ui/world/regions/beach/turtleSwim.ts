// Green sea turtles in the beach sea round the reef, as pure functions of time (no three.js, no
// React, no clock): where each one is, how it is turned, how its flippers stroke and where its head
// looks. Everything repeats exactly every LOOP seconds, so the scene loops seamlessly and a tab hidden
// for minutes finds the turtles where the clock says.
//
// Four turtles. Two cruise round and across the reef on smooth closed paths (sums of whole harmonics
// of the loop), rising and sinking gently between the seabed and the water; one rests on the sand at
// the reef's shore side, now and then shifting its flippers and turning its head; one swims a small
// loop nearer the beach and comes up to breathe at the surface three times a loop, slowing there with
// its head raised out of the water, so it can be seen from the beach. Front flippers beat in a slow
// flying stroke (with glides, held back along the shell), the rear ones steer. The seabed is the
// caller's (`floor`): the drawing passes the world's ground, a test its own.

import { BOTTOM, FLIPPER_SPAN, TOP, TURTLES } from "./turtleShape.ts";

/** The loop, seconds. */
export const LOOP = 180;
const TAU = Math.PI * 2;
/** Clearance kept between a swimming turtle's plastron and the seabed (corals stand up to about this). */
export const CLEAR = 1.6;
/** The shallowest a cruising turtle's middle swims below the water. */
export const SHALLOWEST = 1.05;
/** At the surface, breathing: the shell's middle this far below the water (its top just awash). */
export const SURFACE_MIDDLE = 0.07;
/** A turtle whose top comes within this of the water is drawn from above it too. */
export const NEAR_SURFACE = 0.5;
/** Samples of each swimmer's seabed along its loop. */
const SAMPLES = 720;
/** The breathing turtle's breaths a loop; each takes BREATH_RISE up, BREATH_HOLD at the surface, BREATH_RISE down. */
export const BREATHS = 3, BREATH_RISE = 11, BREATH_HOLD = 10;
/** The resting turtle shifts its flippers and turns its head this many times a loop, for SHIFT seconds. */
export const SHIFTS = 4, SHIFT = 6;

export type Sea = { centre: { x: number; z: number }; radius: number; water: number; floor: (x: number, z: number) => number };

/** One harmonic of a path: x += ax cos(k θ + px), z += az sin(k θ + pz), θ = 2π u / LOOP. */
type Wave = readonly [k: number, ax: number, px: number, az: number, pz: number];
export type Swimmer = {
  kind: "cruise" | "breathe";
  /** The path: a centre offset and harmonics, metres (already scaled to the sea's radius). */
  cx: number; cz: number; waves: readonly Wave[];
  /** Depth between the seabed's clearance (0) and the shallowest (1): mean, swing, whole cycles a loop and phase. */
  depth: number; swing: number; cycles: number; phase: number;
  /** Strokes a loop, glides a loop, and phases. */
  strokes: number; glides: number; strokePhase: number;
  /** The seabed under the path plus clearance, sampled along the loop (smoothed and never below the real one). */
  floor: Float32Array;
};
export type Rester = { kind: "rest"; x: number; y: number; z: number; yaw: number; pitch: number; roll: number };
export type Turtle = { scale: number; tint: number; swim: Swimmer | Rester };
/** A bale (a group of turtles): the sea and its turtles. */
export type Bale = { centre: { x: number; z: number }; radius: number; water: number; turtles: Turtle[] };

export type Pose = {
  x: number; y: number; z: number; yaw: number; pitch: number; roll: number; scale: number;
  /** The front flippers' stroke phase (radians) and amplitude, the rear flippers' steering, and how far the front ones are tucked back (0 to 1). */
  phase: number; amp: number; steer: number; tuck: number;
  /** The head's turn (yaw, pitch up) and the shell's tint. */
  headYaw: number; headPitch: number; tint: number;
  /** Whether anything of it visibly moves now (the resting one between its shifts does not). */
  moving: boolean;
};
export const newPose = (): Pose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, scale: 1, phase: 0, amp: 0, steer: 0, tuck: 0, headYaw: 0, headPitch: 0, tint: 1, moving: false });

/** t into [0, LOOP). */
export const wrap = (t: number) => ((t % LOOP) + LOOP) % LOOP;
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** The paths, for a sea of radius 34 m round the reef's middle (scaled to the sea's radius). */
const REFERENCE = 34;
/** The breathing turtle comes up at its loop's shore-most point (+z), BREATH_AT seconds into each breath cycle. */
const BREATH_AT = BREATH_RISE + BREATH_HOLD / 2;
const CYCLE = LOOP / BREATHS;
/** Its path is slowed by up to this fraction at the surface (a time warp, whole cycles, so still seamless). */
const SLOW = 0.62;
const BREATH_PHASE = Math.PI / 2 - (TAU * BREATHS * BREATH_AT) / LOOP;

/** The sea's turtles: their paths, the seabed under them and where the resting one lies. */
export function createTurtles(sea: Sea): Bale {
  const k = sea.radius / REFERENCE;
  const swimmer = (kind: Swimmer["kind"], cx: number, cz: number, waves: Wave[], depth: number, swing: number, cycles: number, phase: number, strokes: number, glides: number, strokePhase: number): Swimmer =>
    ({ kind, cx: cx * k, cz: cz * k, waves: waves.map(([n, ax, px, az, pz]) => [n, ax * k, px, az * k, pz] as const), depth, swing, cycles, phase, strokes, glides, strokePhase, floor: new Float32Array(SAMPLES) });
  const turtles: Turtle[] = [
    // Round the reef, a wide wobbling ellipse, mid-water.
    { scale: 1, tint: 1, swim: swimmer("cruise", 0, -1, [[1, 18, 0, 15.5, 0], [3, 2.2, 0.7, 1.8, 1.9]], 0.55, 0.38, 2, 0.4, 66, 9, 0) },
    // Across the reef in a figure of eight, lower down, looking over the corals.
    { scale: 0.88, tint: 0.9, swim: swimmer("cruise", -1, -2, [[1, 12, -Math.PI / 2, 0, 0], [2, 0, 0, 8.5, 0.6]], 0.3, 0.25, 3, 2.1, 60, 7, 1.3) },
    // Resting on the sand off the reef's shore side, its head towards the reef.
    { scale: 1.06, tint: 0.95, swim: { kind: "rest", x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 } },
    // Between the reef and the beach, coming up to breathe three times a loop.
    { scale: 0.95, tint: 1.08, swim: swimmer("breathe", -2, 25.5, [[BREATHS, 6, BREATH_PHASE, 3.2, BREATH_PHASE]], 0.6, 0.2, BREATHS, 0.9, 72, 0, 2.2) },
  ];
  if (turtles.length !== TURTLES) throw new Error("turtles: the drawing holds TURTLES");
  const out = { centre: { x: sea.centre.x, z: sea.centre.z }, radius: sea.radius, water: sea.water, turtles };
  const p = { x: 0, z: 0 };
  for (const t of turtles) {
    const s = t.swim;
    if (s.kind === "rest") {
      // On the sand at 23 m from the reef's middle towards the shore (just outside its corals), a
      // little west, facing back towards the reef; tilted to the seabed's slope.
      s.x = sea.centre.x - 9 * k; s.z = sea.centre.z + 21.5 * k;
      s.yaw = Math.atan2(-(sea.centre.z - s.z), sea.centre.x - s.x) + 0.5;
      const f = 0.35 * t.scale, fx = Math.cos(s.yaw) * f, fz = -Math.sin(s.yaw) * f, rx = Math.sin(s.yaw) * f, rz = Math.cos(s.yaw) * f;
      s.pitch = Math.atan2(sea.floor(s.x + fx, s.z + fz) - sea.floor(s.x - fx, s.z - fz), 2 * f);
      s.roll = Math.atan2(sea.floor(s.x - rx, s.z - rz) - sea.floor(s.x + rx, s.z + rz), 2 * f);
      // The plastron's lowest on the highest of the ground under it.
      let ground = -Infinity;
      for (let a = 0; a < 8; a++) ground = Math.max(ground, sea.floor(s.x + Math.cos(a) * 0.3 * t.scale, s.z + Math.sin(a) * 0.3 * t.scale));
      s.y = Math.max(ground, sea.floor(s.x, s.z)) + (BOTTOM - 0.02) * t.scale;
      continue;
    }
    // The seabed under the path: the highest under the turtle's reach at each sample, then the most
    // over a second either side, then a moving average (which never drops below the original).
    const raw = new Float32Array(SAMPLES), reach = FLIPPER_SPAN * t.scale + 0.3;
    for (let i = 0; i < SAMPLES; i++) {
      planAt(out, s, (i / SAMPLES) * LOOP, p);
      let most = sea.floor(p.x, p.z);
      for (let a = 0; a < 6; a++) most = Math.max(most, sea.floor(p.x + Math.cos(a * 1.047) * reach, p.z + Math.sin(a * 1.047) * reach));
      raw[i] = most + CLEAR + BOTTOM * t.scale;
    }
    const W = 4, maxed = new Float32Array(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) { let m = -Infinity; for (let d = -2 * W; d <= 2 * W; d++) m = Math.max(m, raw[(i + d + SAMPLES) % SAMPLES]!); maxed[i] = m; }
    for (let i = 0; i < SAMPLES; i++) { let m = 0; for (let d = -W; d <= W; d++) m += maxed[(i + d + SAMPLES) % SAMPLES]!; s.floor[i] = m / (2 * W + 1); }
  }
  return out;
}

/** The breathing turtle's path time: slowed round each breath (u(t + LOOP) = u(t) + LOOP). */
const warp = (s: Swimmer, t: number) => (s.kind === "breathe" ? t - (SLOW / (TAU * BREATHS / LOOP)) * Math.sin((TAU * BREATHS * (t - BREATH_AT)) / LOOP) : t);

/** Where a swimmer is in plan at time t. */
export function planAt(sea: Bale, s: Swimmer, t: number, out: { x: number; z: number }) {
  const th = (TAU * warp(s, wrap(t))) / LOOP;
  let x = sea.centre.x + s.cx, z = sea.centre.z + s.cz;
  for (const [n, ax, px, az, pz] of s.waves) { x += ax * Math.cos(n * th + px); z += az * Math.sin(n * th + pz); }
  out.x = x; out.z = z;
  return out;
}

/** How far into a breath the breathing turtle is: 0 cruising, 1 at the surface. */
export function breathAt(t: number): number {
  const c = wrap(t) % CYCLE;
  if (c < BREATH_RISE) return smooth(c / BREATH_RISE);
  if (c < BREATH_RISE + BREATH_HOLD) return 1;
  return 1 - smooth((c - BREATH_RISE - BREATH_HOLD) / BREATH_RISE);
}

/** The seabed's clearance under a swimmer at time t (interpolated from its samples). */
function floorAt(s: Swimmer, t: number) {
  const f = (wrap(t) / LOOP) * SAMPLES, i = Math.floor(f), a = f - i;
  return s.floor[i % SAMPLES]! * (1 - a) + s.floor[(i + 1) % SAMPLES]! * a;
}

/** A swimmer's height at time t: between its clearance over the seabed and the shallowest, or at the surface for a breath. */
export function heightAt(sea: Bale, s: Swimmer, scale: number, t: number): number {
  const lo = floorAt(s, t), hi = sea.water - SHALLOWEST;
  const f = clamp(s.depth + s.swing * Math.sin((TAU * s.cycles * wrap(t)) / LOOP + s.phase), 0, 1);
  const y = lo + f * Math.max(0, hi - lo);
  if (s.kind !== "breathe") return y;
  return y + (sea.water - SURFACE_MIDDLE * scale - y) * breathAt(t);
}

// Scratch for poseAt: nothing is allocated per call.
const a = { x: 0, z: 0 }, b = { x: 0, z: 0 }, c = { x: 0, z: 0 };
const H = 0.25;

/** Turtle i's pose at time t, written into `out`. */
export function poseAt(sea: Bale, i: number, t: number, out: Pose): Pose {
  const turtle = sea.turtles[i]!, s = turtle.swim;
  out.scale = turtle.scale; out.tint = turtle.tint;
  if (s.kind === "rest") {
    out.x = s.x; out.y = s.y; out.z = s.z; out.yaw = s.yaw; out.pitch = s.pitch; out.roll = s.roll;
    // Now and then it shifts: a few slow strokes and a look round, then still again.
    const c0 = wrap(t + 7) % (LOOP / SHIFTS), w = c0 < SHIFT ? Math.sin((Math.PI * c0) / SHIFT) : 0;
    out.phase = (TAU * c0) / 3 - Math.PI / 2; out.amp = 0.16 * w; out.steer = 0; out.tuck = 1;
    out.headYaw = 0.35 * w * Math.sin((TAU * c0) / SHIFT); out.headPitch = 0.12 * w - 0.05;
    out.moving = w > 0;
    return out;
  }
  planAt(sea, s, t - H, a); planAt(sea, s, t, b); planAt(sea, s, t + H, c);
  out.x = b.x; out.z = b.z; out.y = heightAt(sea, s, turtle.scale, t);
  const dx = c.x - a.x, dz = c.z - a.z, speed = Math.hypot(dx, dz) / (2 * H);
  out.yaw = Math.atan2(-dz, dx);
  // The turn: the change of heading over the step, wrapped.
  let turn = Math.atan2(-(c.z - b.z), c.x - b.x) - Math.atan2(-(b.z - a.z), b.x - a.x);
  if (turn > Math.PI) turn -= TAU; else if (turn < -Math.PI) turn += TAU;
  const rate = turn / H;
  const climb = (heightAt(sea, s, turtle.scale, t + H) - heightAt(sea, s, turtle.scale, t - H)) / (2 * H);
  const breath = s.kind === "breathe" ? breathAt(t) : 0;
  // Nose up with the climb, and up a little more at the surface (the head lifted out to breathe).
  out.pitch = clamp(Math.atan2(climb, Math.max(speed, 0.15)), -0.5, 0.6) * (1 - breath) + 0.1 * breath;
  // Banked into the turn, steering with the rear flippers.
  out.roll = clamp(-rate * 1.6, -0.35, 0.35);
  out.steer = clamp(rate * 2.2, -0.45, 0.45);
  // The stroke: a whole number of beats a loop, its amplitude swelling and falling with the glides;
  // gliding, the front flippers are held back along the shell. At the surface, a gentle paddle.
  const u = wrap(t) / LOOP;
  out.phase = TAU * s.strokes * u + s.strokePhase;
  const g = s.glides > 0 ? smooth(0.5 + 0.9 * Math.sin(TAU * s.glides * u + s.strokePhase)) : 1;
  const effort = clamp(0.6 + climb * 0.9, 0.45, 1);
  out.amp = (0.2 + 0.6 * g * effort) * (1 - 0.55 * breath);
  out.tuck = (1 - g) * 0.55 * (1 - breath);
  out.headYaw = 0.1 * Math.sin(TAU * 5 * u + i) * (1 - breath);
  out.headPitch = 0.05 + 0.32 * breath;
  out.moving = true;
  return out;
}

/** Whether a turtle in this pose reaches near the water's surface (drawn from above it too). */
export const nearSurface = (pose: Pose, water: number, near = NEAR_SURFACE) => pose.y + (TOP + 0.08) * pose.scale > water - near;
