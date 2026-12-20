// Sitting on a beach-volley bench (founder): the benches' seats in world metres, the click on one,
// where the eagle flies to sit there, and the moment on it, all pure. A click on a bench (its shade
// and all) flies the eagle there, or jumps it, by the Areas' rule; it sits facing the court, picks up
// the sunglasses lying beside it in its beak and puts them on (GLASSES_ON after it sits), then
// watches the rally, its head following the ball. Bench.tsx draws and clicks; Player.tsx reads the
// ride through benchSit.ts.
//
// The benches are court.ts's, placed by benchPlace.ts (BENCH: two per court on its outer side, at local (outer × out,
// ±along), turned to face the court), on the outer sides of Draw.tsx's LOOKS (the first court's
// −x, the second's +x). Each bench's own frame: origin on the sand under its middle, +z towards the
// court, the seat along x.
import type { SeatPose } from "../mountain/liftRide.ts";
import { BENCH } from "./benchPlace.ts";
import { COURT_YAW, COURTS, LEVEL } from "./region.ts";

export const BENCH_OUT = BENCH.out, BENCH_ALONG = BENCH.along;
/** The seat's top above the sand, its half-length along x and its front edge (local z). */
export const SEAT_Y = BENCH.seatTop, SEAT_HALF = BENCH.seatHalf, SEAT_FRONT_Z = BENCH.seatFront;
/** Each court's outer side (Draw.tsx LOOKS): where its benches stand. */
const OUTER = [-1, 1] as const;
/** The click box round each bench, its shade included (local, metres): x ±, y from the sand up, z ±. */
export const HIT = { x: 1.25, y: 2.5, z: 0.9 } as const;
/** A click reaches a bench up to this far (the beach is drawn to about this far). */
export const HIT_FAR = 160;

/** Where the eagle's middle sits along the seat (local x), and the glasses lie beside it on its left (+x: it faces +z), on the towel's edge (court.ts: 2 cm thick on the seat from x 0.3). */
export const SIT_X = 0.05, GLASSES_X = 0.41, GLASSES_Z = 0.02, GLASSES_Y = SEAT_Y + 0.03;
/** The chair's seat pose convention (liftRide.ts SEAT_TOP, SEAT_FRONT): the pose is this far behind the seat's front edge, its surface this far under the seat. */
const SEAT_FRONT = 0.43, SEAT_TOP = -0.005, SEAT_INSET = 0.06;

export interface Bench {
  /** Which court (0 by the water, 1 inland) and which end of its outer side (−1, 1, along the court's local z). */
  court: number;
  end: number;
  /** The middle of the bench on the sand, world. */
  x: number;
  y: number;
  z: number;
  /** The way it faces (towards the court), in the lift's convention: atan2(dx, dz). */
  yaw: number;
}

/** A local point of a bench (x along the seat, z towards the court) in world plan metres. */
export function toWorld(b: Bench, lx: number, lz: number, out: { x: number; z: number }) {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  out.x = b.x + lx * c + lz * s;
  out.z = b.z - lx * s + lz * c;
  return out;
}

/** The four benches, in court order, then end order. */
export const BENCHES: readonly Bench[] = COURTS.flatMap((court, i) => [-1, 1].map((end) => {
  const o = OUTER[i]!, cy = Math.cos(COURT_YAW), sy = Math.sin(COURT_YAW);
  const lx = o * BENCH_OUT, lz = end * BENCH_ALONG;
  return { court: i, end, x: court.x + lx * cy + lz * sy, y: LEVEL, z: court.z - lx * sy + lz * cy, yaw: COURT_YAW + (o > 0 ? -Math.PI / 2 : Math.PI / 2) };
}));

/**
 * The seat as the lift's SeatPose takes it (seatedAt in owlPose.ts puts the eagle's middle from
 * it): facing the court, its front edge SEAT_FRONT ahead, the eagle's middle at SIT_X along it.
 */
export function benchSeat(b: Bench, out: SeatPose): SeatPose {
  // seatedAt moves the middle SEAT_INSET along side × (−cos yaw, sin yaw), local −x for side 1.
  toWorld(b, SIT_X + SEAT_INSET, SEAT_FRONT_Z - SEAT_FRONT, out);
  out.y = b.y + SEAT_Y - SEAT_TOP;
  out.yaw = b.yaw;
  out.side = 1;
  // It never moves on, and never arrives: Player's ride ends only on a movement control.
  out.along = 0; out.left = Infinity; out.done = false;
  return out;
}

/**
 * The first bench a ray (world: origin, unit direction) meets within HIT_FAR, and how far along it;
 * -1 for none. Each bench's box is tested in its own frame (a slab test), so nothing is drawn for it.
 */
export function benchHit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, benches: readonly Bench[] = BENCHES): { bench: number; distance: number } {
  let best = -1, near = HIT_FAR;
  for (let i = 0; i < benches.length; i++) {
    const b = benches[i]!, c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    // Into the bench's frame: the inverse of toWorld's turn.
    const rx = ox - b.x, rz = oz - b.z;
    const lo = [rx * c - rz * s, oy - b.y - HIT.y / 2, rx * s + rz * c];
    const ld = [dx * c - dz * s, dy, dx * s + dz * c];
    const half = [HIT.x, HIT.y / 2, HIT.z];
    let t0 = 0, t1 = near;
    for (let k = 0; k < 3 && t0 <= t1; k++) {
      if (Math.abs(ld[k]!) < 1e-12) { if (Math.abs(lo[k]!) > half[k]!) t0 = Infinity; continue; }
      let a = (-half[k]! - lo[k]!) / ld[k]!, z = (half[k]! - lo[k]!) / ld[k]!;
      if (a > z) [a, z] = [z, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, z);
    }
    if (t0 <= t1 && t0 < near) { near = t0; best = i; }
  }
  return { bench: best, distance: best < 0 ? Infinity : near };
}

/** On the bench the view first looks at the eagle from its left, a little in front: its face, the glasses beside it and the court past it all show. */
export const VIEW_TURN = 2.2;
/** The view's pitch on the bench, low enough to see its face under the shade, and how far back its camera stands then, in plan (birdFraming at 62°: 3.2 m back, 0.55 m drop). */
export const VIEW_PITCH = -0.18;
const VIEW_BACK = 3.2 * Math.cos(VIEW_PITCH) - 0.55 * Math.sin(-VIEW_PITCH);

/** The view's yaw (0 looks to −z) that Player gives a seat facing `yaw` (lift convention), turned `turn` round. */
export const viewYaw = (yaw: number, turn = 0) => Math.atan2(Math.sin(yaw), -Math.cos(yaw)) + turn;

/**
 * Where the view flies to for the eagle to sit on bench `b`: the camera's place, yaw and pitch once
 * it sits there (the eagle drawn ahead of the view lands on the seat). `middle` is where seatedAt puts
 * the eagle's middle (plan, world).
 */
export function approach(b: Bench, middle: { x: number; z: number }) {
  const yaw = viewYaw(b.yaw, VIEW_TURN);
  return { pos: [middle.x - Math.sin(yaw) * VIEW_BACK, middle.z + Math.cos(yaw) * VIEW_BACK] as [number, number], yaw, pitch: VIEW_PITCH };
}

// The moment on the bench, in seconds after it sits (the ride begins as it lands): it settles, then
// over GLASSES_ON − SETTLE (1.5 s) turns its head down to the glasses on its left, takes them in its
// beak, lifts its head forward again and slides them on; then it watches.
export const SETTLE = 0.5;
const REACH = 0.42, TAKE = 0.14, LIFT = 0.4, DON = 0.54;
export const TAKEN = SETTLE + REACH + TAKE, LIFTED = TAKEN + LIFT;
export const GLASSES_ON = LIFTED + DON;
/** Standing up, the glasses slip off and are back where they lay over this long. */
export const DROP = 0.4;

const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const ease = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

/**
 * Where the glasses are, `t` seconds after it sat: `held` from lying on the bench (0) to carried by
 * its head (1), and, carried, `on` from in its beak (0) to on its eyes (1).
 */
export function glassesAt(t: number, out: { held: number; on: number }) {
  out.held = ease((t - SETTLE - REACH) / TAKE);
  out.on = ease((t - LIFTED) / DON);
  return out;
}

/**
 * The head and body's turn on top of the seated pose, `t` seconds after it sat: `look` (radians,
 * positive to its left), `nod` (positive lifts the face), `roll` (the body's sway, positive leans
 * to its left) and `lean` (forward). `watch` is where the ball is (radians to its left, as `look`),
 * or NaN with no ball: once the glasses are on, the head follows it. `control` is how far `look`
 * replaces the seated pose's own.
 */
export function perchAt(t: number, watch: number, out: { look: number; nod: number; roll: number; lean: number; watching: number; control: number }) {
  const down = ease((t - SETTLE) / REACH) * (1 - ease((t - TAKEN) / LIFT));
  // Down to the glasses on its left, leaning over to them; up again with them in its beak, the face
  // lifted a little as they slide on, then a small shake as they sit.
  const don = clamp01((t - LIFTED) / DON);
  out.look = 1.15 * down;
  out.nod = -0.55 * down + 0.22 * Math.sin(Math.PI * don) * (t > LIFTED ? 1 : 0);
  out.roll = 0.22 * down;
  out.lean = 0.18 * down;
  const shake = t > GLASSES_ON && t < GLASSES_ON + 0.5 ? 0.09 * Math.sin((t - GLASSES_ON) * 26) * (1 - (t - GLASSES_ON) / 0.5) : 0;
  out.look += shake;
  // Watching: how far the ball sets the head (0 to 1), eased in once the glasses are on.
  out.watching = Number.isFinite(watch) ? ease((t - GLASSES_ON) / 0.6) : 0;
  if (out.watching > 0) out.look += (Math.max(-1.3, Math.min(1.3, watch)) - out.look) * out.watching;
  // How far this look stands in for the seated pose's own slow looking about: wholly through the
  // glasses and while watching; without a ball to watch it looks about again.
  out.control = Math.max(ease((t - SETTLE) / 0.25) * (1 - ease((t - GLASSES_ON - 0.5) / 0.4)), out.watching);
  return out;
}

/** The angle from a bench-sitter's facing `yaw` (lift convention) to a point, as `look`: positive to its left. */
export function lookTo(yaw: number, fromX: number, fromZ: number, toX: number, toZ: number) {
  const a = Math.atan2(toX - fromX, toZ - fromZ) - yaw;
  return Math.atan2(Math.sin(a), Math.cos(a));
}

