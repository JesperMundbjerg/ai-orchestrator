// A small pod of bottlenose dolphins off the beach, as pure functions of time (no three.js, no
// React): where each one is, how it is turned, how its tail beats, and the spray, blows and ripple
// rings it makes. Everything repeats exactly every LOOP seconds, so the scene loops seamlessly and
// a tab hidden for minutes finds the pod where the clock says.
//
// The pod follows one smooth closed path (a wide, gently wobbling loop round the centre),
// each dolphin at its own distance behind the lead and in its own lane beside the path, weaving a
// little in and out of it; the calf keeps close to its mother's flank. Under way they cruise a metre
// or two down. Each has its own timetable of breaths (the back rolls through the surface, the
// blowhole puffs) and leaps (a dive and a hard swim up, a ballistic arc clear of the water, and the
// splash and rings where it goes back in); pairs sometimes leap together.

import { BLOWHOLE, HALF_DEPTH, LENGTH, NOSE_X } from "./dolphinShape.ts";

/** Seconds before it all repeats. */
export const LOOP = 150;
export const GRAVITY = 9.81;
/** Most dolphins in a pod; the drawing's capacity. */
export const POD = 5;
/** Cruising speed along the path, m/s (the exact speed fits a whole number of laps into LOOP). */
export const CRUISE = 4.2;
/** Vertical speed as a leaping dolphin leaves the water, m/s, from the lowest leap to the highest: 1.5 to 2.4 m up, 1.1 to 1.4 s in the air. */
export const LEAP_SPEED = 5.4, LEAP_SPEED_MOST = 6.85;
/** Swim-up before a leap, and the dive back down after it, s. */
export const LEAP_UP = 1.4, LEAP_DOWN = 1.7;
/**
 * A breath: a gentle rise to just under the surface over BREATH seconds either side, and a quick
 * roll through it over ROLL seconds either side; the body's centre comes to BREATH_TOP (m) at the crest, so the back and the dorsal fin break the surface and the flukes follow under.
 */
export const BREATH = 2.6, ROLL = 0.9, SHALLOW = 0.7, BREATH_TOP = -0.08;
/** The most a dolphin arches its body, m (the ends below the middle). */
export const ARCH = 0.25;
/** The deepest the body's centre goes, m under the surface: the sea must be deeper than this plus a body's half depth. */
export const DEEPEST = 3;
/** Slots in the loop for a breath or a leap, per dolphin. */
const SLOTS = 12;

/** Most spray particles and ripple rings at once (the drawing's capacity). */
export const SPRAY = 160, RINGS = 12;
/** Floats per spray particle (x, y, z, size, alpha) and per ring (x, z, radius, alpha). */
export const SPRAY_STRIDE = 5, RING_STRIDE = 4;

export type Kind = "breath" | "leap";
export type Event = {
  kind: Kind;
  /** For a breath its crest; for a leap the moment it leaves the water. */
  at: number;
  /** A leap's vertical speed leaving the water (0 for a breath). */
  speed: number;
};
export type Dolphin = {
  /** Metres behind the lead along the path. */
  lag: number;
  /** Metres to the side of the path (+ left of the way it swims), and the weave about that lane. */
  lane: number; weave: number; weaveTurns: number; weavePhase: number;
  /** Cruising depth of the body's centre, and how much it drifts up and down. */
  depth: number; drift: number; driftTurns: number; driftPhase: number;
  /** Tail beats per loop and the starting phase. */
  beats: number; beatPhase: number;
  /** Peak heave of the flukes while cruising, m; and the dolphin's size against an adult's. */
  amp: number; scale: number;
  events: Event[];
};
export type Pod = {
  centre: { x: number; z: number }; water: number; radius: number;
  /** The path's samples by arc length: x and z (relative to the centre) and cumulative length. */
  xs: Float64Array; zs: Float64Array; cum: Float64Array; length: number;
  /** The centre of the pod goes round this many times per loop. */
  laps: number;
  dolphins: Dolphin[];
};
export type Pose = {
  x: number; y: number; z: number;
  /** Heading about +y (0 = nose along +x, rising towards -z), pitch (nose up +) and roll (about the body's length). */
  yaw: number; pitch: number; roll: number;
  /** The tail beat's phase (radians) and the flukes' peak heave, m, and the body's arch (m), for the shader. */
  beat: number; amp: number; arch: number;
  scale: number;
};
/** A pose to write into. */
export const newPose = (): Pose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, beat: 0, amp: 0, arch: 0, scale: 1 });
export type Effects = { spray: Float32Array; sprayCount: number; rings: Float32Array; ringCount: number };

// --- deterministic noise -------------------------------------------------------------------------
/** A number in [0, 1) from integers, the same everywhere. */
export function hash(a: number, b = 0, c = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const TAU = Math.PI * 2;
/** t into [0, LOOP). */
export const wrap = (t: number) => ((t % LOOP) + LOOP) % LOOP;
/** The signed time from `at` to `t`, the nearer way round the loop. */
const since = (t: number, at: number) => { const d = wrap(t - at); return d >= LOOP / 2 ? d - LOOP : d; };

// --- the path --------------------------------------------------------------------------------------
/** The path's shape on a unit scale: a wide loop, longer along x (the shore), gently wobbling. Its points stay within 0.92 of the centre. */
function shape(th: number, out: { x: number; z: number }) {
  out.x = 0.82 * Math.cos(th) + 0.08 * Math.cos(2 * th + 0.4);
  out.z = 0.52 * Math.sin(th) + 0.06 * Math.sin(3 * th + 1.1) + 0.03 * Math.cos(2 * th);
  return out;
}
const SAMPLES = 720;

// The pod: lane (m at full spread), lag (m), cruising depth, and its leaping partner (dolphins that share an id leap together).
const MEMBERS = [
  { lane: 0.4, lag: 0, depth: 1.5, pair: 0, scale: 1.0 },
  { lane: 2.6, lag: 2.8, depth: 1.7, pair: 0, scale: 0.96 },
  { lane: -2.2, lag: 6.5, depth: 1.6, pair: 1, scale: 1.05 },
  { lane: -0.4, lag: 10.5, depth: 1.45, pair: 2, scale: 0.98 },
  // The calf, beside its mother's flank (dolphin 2), a little ahead and above; it breathes and does not leap.
  { lane: -1.15, lag: 5.9, depth: 1.3, pair: -1, scale: 0.6 },
];
// When each pair's leaps fall, as a slot offset within the loop (s).
const PAIR_OFFSET = [0, 4.3, 8.1];

/** The pod for a sea centred at `centre` with surface `water`, keeping within `radius` of the centre. */
export function createPod(sea: { centre: { x: number; z: number }; water: number; radius: number }, count = POD): Pod {
  const n = Math.max(1, Math.min(POD, Math.floor(count)));
  // Lanes shrink with a small sea; the path takes what is left inside the radius, a body length short of it.
  const spread = Math.min(1, Math.max(0.2, sea.radius / 40));
  const reach = 2.6 * spread + 0.6 + LENGTH * 0.6;
  const scale = Math.max(1, sea.radius - reach) / 0.92;
  const xs = new Float64Array(SAMPLES + 1), zs = new Float64Array(SAMPLES + 1), cum = new Float64Array(SAMPLES + 1);
  const p = { x: 0, z: 0 };
  for (let i = 0; i <= SAMPLES; i++) {
    shape((i / SAMPLES) * TAU, p);
    xs[i] = p.x * scale; zs[i] = p.z * scale;
    cum[i] = i === 0 ? 0 : cum[i - 1]! + Math.hypot(xs[i]! - xs[i - 1]!, zs[i]! - zs[i - 1]!);
  }
  const length = cum[SAMPLES]!;
  const laps = Math.max(1, Math.floor((LOOP * CRUISE) / length));
  const dolphins: Dolphin[] = [];
  const calf = (i: number) => (MEMBERS[i]!.pair < 0 ? 2 : i);
  for (let i = 0; i < n; i++) {
    const m = MEMBERS[i]!;
    const events: Event[] = [];
    for (let k = 0; k < SLOTS; k++) {
      const slot = LOOP / SLOTS;
      // Adults leap in two of every five slots, pairs together (the partner a beat later and a little
      // lower); half of those leaps are followed by a second straight after, porpoising. The other
      // slots are breaths, at each dolphin's own time. The calf only breathes, twice as often.
      const leap = m.pair >= 0 && ((k + m.pair) % 5 === 1 || (k + m.pair) % 5 === 3);
      const lead = MEMBERS.findIndex((o) => o.pair === m.pair) === i;
      const at = leap
        ? k * slot + PAIR_OFFSET[m.pair]! + 1.5 * hash(k, m.pair, 7) + (lead ? 0 : 0.45)
        : k * slot + 2.1 * i + 0.3 + (m.pair < 0 ? 0.8 : 3) * hash(k, i, 3);
      const speed = LEAP_SPEED + (LEAP_SPEED_MOST - LEAP_SPEED) * hash(k, m.pair, 8) * (lead ? 1 : 0.85);
      events.push({ kind: leap ? "leap" : "breath", at: wrap(at), speed: leap ? speed : 0 });
      if (leap && hash(k, m.pair, 9) < 0.5) events.push({ kind: "leap", at: wrap(at + 5.2), speed: LEAP_SPEED + 0.6 * (speed - LEAP_SPEED) });
      if (m.pair < 0) events.push({ kind: "breath", at: wrap(at + slot / 2), speed: 0 });
    }
    events.sort((a, b) => a.at - b.at);
    // No two events of one dolphin overlap (round the loop too): a late one waits for the one before.
    for (let k = 1; k < events.length; k++) {
      const prev = events[k - 1]!, e = events[k]!, gap = until(prev) - from(e) + 0.5;
      if (e.at - prev.at < gap) e.at = prev.at + gap;
    }
    const first = events[0]!, last = events[events.length - 1]!;
    if (first.at + LOOP - last.at < until(last) - from(first) + 0.5) throw new Error("dolphin timetable overfull");
    dolphins.push({
      // The calf weaves with its mother, so it stays at her flank.
      lag: m.lag * spread, lane: m.lane * spread, weave: 0.55 * spread, weaveTurns: 2 + (calf(i) % 3), weavePhase: TAU * hash(calf(i), 1),
      depth: m.depth, drift: 0.15, driftTurns: 3 + i, driftPhase: TAU * hash(i, 2),
      beats: Math.round(LOOP * (1.45 + 0.25 * hash(i, 4)) / Math.sqrt(m.scale)), beatPhase: TAU * hash(i, 5),
      amp: 0.13 * m.scale, scale: m.scale, events,
    });
  }
  return { centre: { ...sea.centre }, water: sea.water, radius: sea.radius, xs, zs, cum, length, laps, dolphins };
}

/** The path point `s` metres round (any s), its unit tangent, written into `out`. */
function along(pod: Pod, s: number, out: { x: number; z: number; tx: number; tz: number }) {
  const L = pod.length, d = ((s % L) + L) % L, cum = pod.cum;
  let lo = 0, hi = SAMPLES;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid]! <= d) lo = mid; else hi = mid; }
  const f = (d - cum[lo]!) / (cum[hi]! - cum[lo]! || 1);
  out.x = pod.xs[lo]! + (pod.xs[hi]! - pod.xs[lo]!) * f; out.z = pod.zs[lo]! + (pod.zs[hi]! - pod.zs[lo]!) * f;
  // The tangent from the neighbouring samples, blended, so it turns smoothly.
  const a = Math.max(0, lo - 1), b = Math.min(SAMPLES, hi + 1);
  const tax = pod.xs[hi]! - pod.xs[a]!, taz = pod.zs[hi]! - pod.zs[a]!, tbx = pod.xs[b]! - pod.xs[lo]!, tbz = pod.zs[b]! - pod.zs[lo]!;
  const tx = tax + (tbx - tax) * f, tz = taz + (tbz - taz) * f, l = Math.hypot(tx, tz) || 1;
  out.tx = tx / l; out.tz = tz / l;
  return out;
}

const scratch = { x: 0, z: 0, tx: 0, tz: 0 };
/** A dolphin's place in plan at time t, relative to the pod's centre. */
function plan(pod: Pod, i: number, t: number, out: { x: number; z: number }) {
  const d = pod.dolphins[i]!, u = wrap(t) / LOOP;
  along(pod, u * pod.laps * pod.length - d.lag, scratch);
  // Left of the way it swims is the tangent turned a quarter towards -z... (x, z) -> (z, -x) is to the left when y is up.
  const side = d.lane + d.weave * Math.sin(TAU * d.weaveTurns * u + d.weavePhase);
  out.x = scratch.x + scratch.tz * side; out.z = scratch.z - scratch.tx * side;
  return out;
}

// --- up and down -----------------------------------------------------------------------------------
/** C2 bump: 1 at 0, 0 from |x| >= 1. */
const bump = (x: number) => (Math.abs(x) >= 1 ? 0 : (1 - x * x) ** 3);
/** Cubic Hermite from (0, y0, slope m0) to (T, y1, slope m1), at time τ. */
function hermite(tau: number, T: number, y0: number, m0: number, y1: number, m1: number) {
  const s = tau / T, s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * y0 + (s3 - 2 * s2 + s) * T * m0 + (-2 * s3 + 3 * s2) * y1 + (s3 - s2) * T * m1;
}
/** Time in the air of a leap (0 for a breath). */
export const airtime = (e: Event) => (2 * e.speed) / GRAVITY;
/** How long an event changes the dolphin's depth, before and after its `at`. */
export const from = (e: Event) => (e.kind === "breath" ? -BREATH : -LEAP_UP);
export const until = (e: Event) => (e.kind === "breath" ? BREATH : airtime(e) + LEAP_DOWN);

/** The cruising depth (negative, metres from the surface) at time t. */
const cruise = (d: Dolphin, t: number) => -d.depth + d.drift * Math.sin((TAU * d.driftTurns * wrap(t)) / LOOP + d.driftPhase);

/** The event a dolphin is in at time t, or null between events; `hit.tau` is then the time since its `at`. */
const hit = { tau: 0 };
export function eventAt(d: Dolphin, t: number, found = hit): Event | null {
  for (let k = 0; k < d.events.length; k++) {
    const e = d.events[k]!;
    const tau = since(t, e.at);
    if (tau >= from(e) && tau <= until(e)) { found.tau = tau; return e; }
  }
  return null;
}

/** The body centre's height relative to the surface (negative is under it) at time t. */
export function heightAt(d: Dolphin, t: number): number {
  for (let k = 0; k < d.events.length; k++) {
    const e = d.events[k]!;
    const tau = since(t, e.at), a = from(e), b = until(e), air = airtime(e), v0 = e.speed;
    if (tau < a || tau > b) continue;
    if (e.kind === "breath") {
      const base = cruise(d, t), shallow = -SHALLOW * d.scale;
      return base + (shallow - base) * bump(tau / BREATH) + (BREATH_TOP * d.scale - shallow) * bump(tau / ROLL);
    }
    // A leap: a swim up that leaves the surface at its speed (dipping a little first), the arc, the dive back to cruising depth.
    if (tau < 0) return hermite(tau - a, -a, cruise(d, e.at + a), 0, 0, v0);
    if (tau <= air) return v0 * tau - 0.5 * GRAVITY * tau * tau;
    return hermite(tau - air, LEAP_DOWN, 0, -v0, cruise(d, e.at + b), 0);
  }
  return cruise(d, t);
}

/** How hard the tail works at time t (a multiple of the cruising beat), and the extra phase from beating faster before a leap. */
const work = { amp: 1, phase: 0 };
function effort(d: Dolphin, t: number): typeof work {
  const event = eventAt(d, t);
  work.amp = 1; work.phase = 0;
  if (!event) return work;
  const tau = hit.tau;
  if (event.kind === "breath") { work.amp = 1 - 0.85 * bump(tau / (ROLL * 1.6)); return work; }
  // Gliding through the roll of a breath, the tail nearly still. Beating harder and one beat faster on the way up, gliding with the tail nearly still in the air, then cruising again.
  const up = Math.min(1, Math.max(0, (tau + LEAP_UP) / LEAP_UP));
  work.phase = TAU * (up * up * (3 - 2 * up));
  if (tau < 0) work.amp = 1 + 0.7 * Math.sin(Math.PI * up);
  else if (tau <= airtime(event)) work.amp = 0.15;
  else work.amp = 0.15 + 0.85 * Math.min(1, (tau - airtime(event)) / LEAP_DOWN);
  return work;
}

// --- the pose --------------------------------------------------------------------------------------
const pa = { x: 0, z: 0 }, pb = { x: 0, z: 0 }, pc = { x: 0, z: 0 };
const H = 0.05;
/** Dolphin i's pose at time t (seconds, any value), written into `out`. */
export function poseAt(pod: Pod, i: number, t: number, out: Pose): Pose {
  const d = pod.dolphins[i]!;
  plan(pod, i, t - H, pa); plan(pod, i, t, pb); plan(pod, i, t + H, pc);
  const vx = (pc.x - pa.x) / (2 * H), vz = (pc.z - pa.z) / (2 * H), ax = (pc.x - 2 * pb.x + pa.x) / (H * H), az = (pc.z - 2 * pb.z + pa.z) / (H * H);
  const y = heightAt(d, t), vy = (heightAt(d, t + H) - heightAt(d, t - H)) / (2 * H);
  const v = Math.hypot(vx, vz) || 1e-6;
  out.x = pod.centre.x + pb.x; out.z = pod.centre.z + pb.z; out.y = pod.water + y;
  out.yaw = Math.atan2(-vz, vx);
  // The body follows its own track up and down: the nose is where the path will be half a body
  // length on, the flukes where it was half a body length back. Pitched along the chord between
  // them, and arched by how far the middle stands above it (over a crest the ends hang lower).
  const half = (LENGTH / 2) * d.scale, lag = half / Math.hypot(v, vy);
  const yn = heightAt(d, t + lag), yt = heightAt(d, t - lag);
  out.pitch = Math.atan2(yn - yt, 2 * lag * v);
  out.arch = Math.max(-ARCH * d.scale, Math.min(ARCH * d.scale, (y - (yn + yt) / 2) * Math.cos(out.pitch)));
  // Banked into the turn (left turns raise the yaw and lower the left flank, which is -z in the body).
  const yawRate = (vz * ax - vx * az) / (v * v);
  out.roll = -Math.max(-0.6, Math.min(0.6, Math.atan((v * yawRate) / GRAVITY) * 0.9));
  const e = effort(d, t);
  out.beat = (TAU * d.beats * wrap(t)) / LOOP + d.beatPhase + e.phase;
  out.amp = d.amp * e.amp;
  out.scale = d.scale;
  return out;
}

/** Whether any part of the dolphin is above the water (by its centre's height and pitch). */
export function breaks(pose: Pose, water: number): boolean {
  const reach = (HALF_DEPTH + Math.abs(Math.sin(pose.pitch)) * LENGTH * 0.62) * pose.scale;
  return pose.y + reach > water;
}

// --- spray, blows and rings --------------------------------------------------------------------------
/** How long a blow, a splash and a ring last, s. */
const BLOW_LIFE = 1.3, SPLASH_LIFE = 1.3, RING_LIFE = 3.2;

const at = { x: 0, z: 0 }, ahead = { x: 0, z: 0 }, ev = newPose();
export function emptyEffects(): Effects {
  return { spray: new Float32Array(SPRAY * SPRAY_STRIDE), sprayCount: 0, rings: new Float32Array(RINGS * RING_STRIDE), ringCount: 0 };
}

function ring(out: Effects, x: number, z: number, age: number, size: number) {
  if (age < 0 || age > RING_LIFE || out.ringCount >= RINGS) return;
  const f = age / RING_LIFE, o = out.ringCount++ * RING_STRIDE;
  out.rings[o] = x; out.rings[o + 1] = z;
  out.rings[o + 2] = size * (0.35 + 2.2 * Math.sqrt(f));
  out.rings[o + 3] = 0.4 * (1 - f) * (1 - f) * Math.min(1, age * 6);
}

function sprite(out: Effects, x: number, y: number, z: number, size: number, alpha: number) {
  if (out.sprayCount >= SPRAY || alpha <= 0) return;
  const o = out.sprayCount++ * SPRAY_STRIDE;
  out.spray[o] = x; out.spray[o + 1] = y; out.spray[o + 2] = z; out.spray[o + 3] = size; out.spray[o + 4] = alpha;
}

/**
 * A splash from (x, z) on the surface `age` seconds ago, carried along (fx, fz): fine droplets
 * thrown up and out in a crown, the fastest up the middle.
 */
function splash(out: Effects, water: number, seed: number, x: number, z: number, fx: number, fz: number, age: number, count: number, up: number) {
  if (age < 0 || age > SPLASH_LIFE * 1.6) return;
  for (let j = 0; j < count; j++) {
    const a = TAU * hash(seed, j, 1), k = hash(seed, j, 2), vy = up * (0.35 + 0.85 * (1 - k) * hash(seed, j, 3) + 0.3 * (1 - k));
    const y = vy * age - 0.5 * GRAVITY * age * age;
    if (y < -0.02) continue;
    const r = 0.25 * k + 0.05, spread = 0.4 + 2.2 * k;
    sprite(out, x + Math.cos(a) * (r + spread * age) + fx * age, water + y, z + Math.sin(a) * (r + spread * age) + fz * age,
      0.03 + 0.06 * hash(seed, j, 5), 0.95 * Math.min(1, age * 14) * (1 - Math.min(1, age / (SPLASH_LIFE * 1.6))));
  }
}

/** A blow: mist rising from the blowhole and spreading as it fades. */
function blow(out: Effects, seed: number, x: number, y: number, z: number, age: number, scale: number) {
  if (age < 0 || age > BLOW_LIFE) return;
  const f = age / BLOW_LIFE;
  for (let j = 0; j < 16; j++) {
    const a = TAU * hash(seed, j, 11), rise = (0.5 + 0.6 * hash(seed, j, 12)) * scale, spread = (0.15 + 0.35 * hash(seed, j, 13)) * scale;
    // A quick chuff: fast out of the blowhole, hanging and spreading as it fades.
    const lift = rise * (1 - Math.exp(-age * 5));
    sprite(out, x + Math.cos(a) * spread * Math.sqrt(f), y + lift, z + Math.sin(a) * spread * Math.sqrt(f),
      (0.06 + 0.22 * Math.sqrt(f)) * scale * (0.7 + 0.6 * hash(seed, j, 14)), 0.5 * Math.min(1, age * 12) * (1 - f) * (1 - f));
  }
}

/** All the pod's spray and rings at time t, written into `out` (its buffers are reused). */
export function effectsAt(pod: Pod, t: number, out: Effects): Effects {
  out.sprayCount = 0; out.ringCount = 0;
  for (let i = 0; i < pod.dolphins.length; i++) {
    const d = pod.dolphins[i]!;
    for (let k = 0; k < d.events.length; k++) {
      const e = d.events[k]!, tau = since(t, e.at), seed = i * 64 + k, air = airtime(e);
      if (tau < -BREATH || tau > air + RING_LIFE + 0.5) continue;
      if (e.kind === "breath") {
        // The blowhole clears the water just before the crest.
        const tb = -0.15;
        if (tau >= tb && tau <= tb + BLOW_LIFE) {
          poseAt(pod, i, e.at + tb, ev);
          const c = Math.cos(ev.yaw), s = -Math.sin(ev.yaw), bx = (BLOWHOLE.x) * ev.scale;
          blow(out, seed, ev.x + c * bx, pod.water + 0.05, ev.z + s * bx, tau - tb, ev.scale);
        }
        plan(pod, i, e.at, at);
        ring(out, pod.centre.x + at.x, pod.centre.z + at.z, tau + 0.4, 0.8 * d.scale);
        continue;
      }
      // A leap: a small splash and a ring where it leaves the water, a big one and two rings where it goes back in.
      plan(pod, i, e.at, at); plan(pod, i, e.at + 0.1, ahead);
      let fx = (ahead.x - at.x) * 3, fz = (ahead.z - at.z) * 3;
      // The nose leaves first: the splash is where the body's middle crosses, a little behind.
      splash(out, pod.water, seed, pod.centre.x + at.x, pod.centre.z + at.z, fx, fz, tau, 24, 2.6);
      ring(out, pod.centre.x + at.x, pod.centre.z + at.z, tau, 1);
      plan(pod, i, e.at + air, at); plan(pod, i, e.at + air + 0.1, ahead);
      fx = (ahead.x - at.x) * 2; fz = (ahead.z - at.z) * 2;
      const back = tau - air - 0.08;
      // The higher the leap, the bigger the splash going back in.
      splash(out, pod.water, seed + 31, pod.centre.x + at.x, pod.centre.z + at.z, fx, fz, back, 60, 3.6 + 0.2 * e.speed);
      ring(out, pod.centre.x + at.x, pod.centre.z + at.z, back, 1.3);
      ring(out, pod.centre.x + at.x, pod.centre.z + at.z, back - 0.45, 1.0);
    }
  }
  return out;
}

/** Whether anything of the pod shows at t: a dolphin breaking or near the surface, or spray and rings. */
/** How near the surface (m) a dolphin's highest point counts as showing, through clear or shallow water. */
export const NEAR_SURFACE = 0.6;
export function showing(pod: Pod, t: number, pose: Pose, effects: Effects, near = NEAR_SURFACE): boolean {
  if (effects.sprayCount > 0 || effects.ringCount > 0) return true;
  for (let i = 0; i < pod.dolphins.length; i++) {
    poseAt(pod, i, t, pose);
    if (breaks(pose, pod.water - near)) return true;
  }
  return false;
}

/** Nose position of a pose in plan (for tests and the camera). */
export function nose(pose: Pose, out: { x: number; z: number }) {
  const r = NOSE_X * pose.scale * Math.cos(pose.pitch);
  out.x = pose.x + Math.cos(pose.yaw) * r; out.z = pose.z - Math.sin(pose.yaw) * r;
  return out;
}
