// Sitting by the beach-volley courts (founder): the seats in world metres (the teams' benches beside
// the courts and seats on the spectator stands at their ends), the click on one, where the eagle
// flies to sit there, and the moment on it, all pure. A click on a seat (a bench and its shade, or a
// stand's tier round a seat) flies the eagle there, or jumps it, by the Areas' rule; it sits facing
// the court, reaches out its left wing for the sunglasses waiting beside it on the seat, takes them
// by the arm's hinge with the wing's tip, brings them up round to its face and settles them on, then
// folds the wing (GLASSES_ON, FOLDED after it sits) and watches the rally, its head following the
// ball. Standing up, the wing takes them off and flicks them back onto the seat (DROP). Bench.tsx
// draws and clicks; Player.tsx reads the ride through benchSit.ts; Bird.tsx moves the wing
// (eagleRig.ts reachWing) where Bench.tsx says.
//
// The benches are court.ts's, placed by benchPlace.ts (BENCH: two per court on its outer side, at
// local (outer × out, ±along), turned to face the court), on the outer sides of Draw.tsx's LOOKS (the
// first court's −x, the second's +x). The stands are scenery.ts's, placed by standPlace.ts. Each
// seat's own frame: origin on the sand under it, +z towards the court, the seat along x.
import type { SeatPose } from "../mountain/liftRide.ts";
import { BENCH } from "./benchPlace.ts";
import { CENTRE, COURT_YAW, COURTS, LEVEL } from "./region.ts";
import { STAND, STAND_SEATS, STAND_SEAT_COUNT, tierBack, tierTop } from "./standPlace.ts";

export const BENCH_OUT = BENCH.out, BENCH_ALONG = BENCH.along;
/** A bench's seat top above the sand, its half-length along x and its front edge (local z). */
export const SEAT_Y = BENCH.seatTop, SEAT_HALF = BENCH.seatHalf, SEAT_FRONT_Z = BENCH.seatFront;
/** Each court's outer side (Draw.tsx LOOKS): where its benches stand. */
const OUTER = [-1, 1] as const;
/** A click reaches a seat up to this far (the beach is drawn to about this far). */
export const HIT_FAR = 160;
/** The chair's seat pose convention (liftRide.ts SEAT_TOP, SEAT_FRONT): the pose is this far behind the seat's front edge, its surface this far under the seat. */
const SEAT_FRONT = 0.43, SEAT_TOP = -0.005, SEAT_INSET = 0.06;
/** The glasses lie this far along the seat to the eagle's left (+x: it faces +z) and this far towards its front, on the seat (on a bench, on the towel: court.ts, 2 cm thick from x 0.3). */
export const GLASSES_SIDE = 0.33, GLASSES_Z = 0.02;

/** A click box round a seat, in its frame (metres): x and z ranges, y from the sand. */
export interface Box { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }

export interface Bench {
  /** A team's bench beside a court, or a seat on a stand at its end. */
  kind: "bench" | "stand";
  /** Which court (0 by the water, 1 inland); for a bench, which end of its outer side (−1, 1, along the court's local z), 0 on a stand. */
  court: number;
  end: number;
  /** The seat's frame's origin on the sand, world. */
  x: number;
  y: number;
  z: number;
  /** The way it faces (towards the court), in the lift's convention: atan2(dx, dz). */
  yaw: number;
  /** In its frame: the seat's top above the sand, its front edge, where the eagle's middle sits along it, and the glasses beside it (on the seat's top, a towel's thickness up on a bench). */
  top: number;
  front: number;
  sitX: number;
  glassesX: number;
  glassesY: number;
  /** What a click takes for this seat. */
  hit: Box;
}

/** A local point of a seat (x along it, z towards the court) in world plan metres. */
export function toWorld(b: Bench, lx: number, lz: number, out: { x: number; z: number }) {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  out.x = b.x + lx * c + lz * s;
  out.z = b.z - lx * s + lz * c;
  return out;
}

/** Where the eagle's middle sits along a bench (local x). */
export const SIT_X = 0.05;
/** The four benches, in court order, then end order; the click box round each takes its shade too. */
export const BENCHES: readonly Bench[] = COURTS.flatMap((court, i) => [-1, 1].map((end): Bench => {
  const o = OUTER[i]!, cy = Math.cos(COURT_YAW), sy = Math.sin(COURT_YAW);
  const lx = o * BENCH_OUT, lz = end * BENCH_ALONG;
  return {
    kind: "bench", court: i, end, x: court.x + lx * cy + lz * sy, y: LEVEL, z: court.z - lx * sy + lz * cy, yaw: COURT_YAW + (o > 0 ? -Math.PI / 2 : Math.PI / 2),
    top: SEAT_Y, front: SEAT_FRONT_Z, sitX: SIT_X, glassesX: SIT_X + GLASSES_SIDE, glassesY: SEAT_Y + 0.02,
    hit: { x0: -1.25, x1: 1.25, y0: 0, y1: 2.5, z0: -0.9, z1: 0.9 },
  };
}));

/**
 * The stands' seats (standPlace.ts), stand by stand: each seat's frame under its spot on its tier,
 * facing the court (the stands face the region's +v, the world's −x). A tier's click box is shared
 * out between its seats (split halfway between neighbours); the middle tier's seat takes the bottom
 * tier too, from the sand up, so a click anywhere on a stand's front sits the eagle somewhere; a
 * lower tier's box stops at the next tier's seat, so the seats behind and above it can be clicked.
 */
export const STAND_SEATS_PLACED: readonly Bench[] = STAND.u.flatMap((u, i) => STAND_SEATS.map((s): Bench => {
  const v = STAND.v - tierBack(s.tier), half = STAND.length / 2;
  const row = STAND_SEATS.filter((o) => o.tier === s.tier).map((o) => o.x).sort((a, b) => a - b), k = row.indexOf(s.x);
  const lo = k > 0 ? (row[k - 1]! + s.x) / 2 : -half, hi = k < row.length - 1 ? (row[k + 1]! + s.x) / 2 : half;
  const top = tierTop(s.tier), tiers = STAND_SEATS.map((o) => o.tier), lowest = s.tier === Math.min(...tiers), highest = s.tier === Math.max(...tiers);
  return {
    kind: "stand", court: u < 0 ? 0 : 1, end: 0,
    // The region frame (u, v) in the world (region.ts toWorldX, toWorldZ), the seat's x along u.
    x: CENTRE.x - v, y: LEVEL, z: CENTRE.z + u + s.x, yaw: -Math.PI / 2,
    top, front: STAND.depth / 2, sitX: 0, glassesX: GLASSES_SIDE, glassesY: top,
    hit: { x0: lo - s.x, x1: hi - s.x, y0: lowest ? 0 : top - 0.5, y1: highest ? top + 0.95 : top + STAND.rise, z0: -STAND.step / 2, z1: lowest ? s.tier * STAND.step + STAND.depth / 2 + 0.05 : STAND.step / 2 },
  };
}));
/** Every seat the eagle can take: the benches, then the stands' seats. */
export const SEATS: readonly Bench[] = [...BENCHES, ...STAND_SEATS_PLACED];
export { STAND_SEAT_COUNT };

/**
 * The seat as the lift's SeatPose takes it (seatedAt in owlPose.ts puts the eagle's middle from
 * it): facing the court, its front edge SEAT_FRONT ahead, the eagle's middle at sitX along it.
 */
export function benchSeat(b: Bench, out: SeatPose): SeatPose {
  // seatedAt moves the middle SEAT_INSET along side × (−cos yaw, sin yaw), local −x for side 1.
  toWorld(b, b.sitX + SEAT_INSET, b.front - SEAT_FRONT, out);
  out.y = b.y + b.top - SEAT_TOP;
  out.yaw = b.yaw;
  out.side = 1;
  // It never moves on, and never arrives: Player's ride ends only on a movement control.
  out.along = 0; out.left = Infinity; out.done = false;
  return out;
}

/**
 * The first seat a ray (world: origin, unit direction) meets within HIT_FAR, and how far along it;
 * -1 for none. Each seat's box is tested in its own frame (a slab test), so nothing is drawn for it.
 */
export function benchHit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, benches: readonly Bench[] = SEATS): { bench: number; distance: number } {
  let best = -1, near = HIT_FAR;
  const lo = [0, 0, 0], ld = [0, 0, 0], min = [0, 0, 0], max = [0, 0, 0];
  for (let i = 0; i < benches.length; i++) {
    const b = benches[i]!, c = Math.cos(b.yaw), s = Math.sin(b.yaw), h = b.hit;
    // Into the seat's frame: the inverse of toWorld's turn.
    const rx = ox - b.x, rz = oz - b.z;
    lo[0] = rx * c - rz * s; lo[1] = oy - b.y; lo[2] = rx * s + rz * c;
    ld[0] = dx * c - dz * s; ld[1] = dy; ld[2] = dx * s + dz * c;
    min[0] = h.x0; min[1] = h.y0; min[2] = h.z0; max[0] = h.x1; max[1] = h.y1; max[2] = h.z1;
    let t0 = 0, t1 = near;
    for (let k = 0; k < 3 && t0 <= t1; k++) {
      if (Math.abs(ld[k]!) < 1e-12) { if (lo[k]! < min[k]! || lo[k]! > max[k]!) t0 = Infinity; continue; }
      let a = (min[k]! - lo[k]!) / ld[k]!, z = (max[k]! - lo[k]!) / ld[k]!;
      if (a > z) [a, z] = [z, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, z);
    }
    if (t0 <= t1 && t0 < near) { near = t0; best = i; }
  }
  return { bench: best, distance: best < 0 ? Infinity : near };
}

/** On the seat the view first looks at the eagle from its left, a little in front: its face, the wing reaching for the glasses and the court past it all show. */
export const VIEW_TURN = 2.2;
/** The view's pitch on the seat, low enough to see its face under a bench's shade, and how far back its camera stands then, in plan (birdFraming at 62°: 3.2 m back, 0.55 m drop). */
export const VIEW_PITCH = -0.18;
const VIEW_BACK = 3.2 * Math.cos(VIEW_PITCH) - 0.55 * Math.sin(-VIEW_PITCH);

/** The view's yaw (0 looks to −z) that Player gives a seat facing `yaw` (lift convention), turned `turn` round. */
export const viewYaw = (yaw: number, turn = 0) => Math.atan2(Math.sin(yaw), -Math.cos(yaw)) + turn;

/**
 * Where the view flies to for the eagle to sit on seat `b`: the camera's place, yaw and pitch once
 * it sits there (the eagle drawn ahead of the view lands on the seat). `middle` is where seatedAt puts
 * the eagle's middle (plan, world).
 */
export function approach(b: Bench, middle: { x: number; z: number }) {
  const yaw = viewYaw(b.yaw, VIEW_TURN);
  return { pos: [middle.x - Math.sin(yaw) * VIEW_BACK, middle.z + Math.cos(yaw) * VIEW_BACK] as [number, number], yaw, pitch: VIEW_PITCH };
}

// The moment on the seat, in seconds after it sits (the ride begins as it lands): it settles; its
// left wing comes out and down to the glasses beside it (REACH), its head turned down to them; the
// wing's tip takes them by the left arm's hinge (TAKE); brings them up and round in front of its face,
// turning them to face forward (LIFT), its head turning back to watch them come; slides them onto
// its face (DON); and folds back to its side (FOLD). Then it watches.
export const SETTLE = 0.4;
const REACH = 0.55, TAKE = 0.15, LIFT = 0.6, DON = 0.35, FOLD = 0.45;
export const TAKEN = SETTLE + REACH + TAKE, LIFTED = TAKEN + LIFT;
export const GLASSES_ON = LIFTED + DON, FOLDED = GLASSES_ON + FOLD;
/** Standing up: the wing takes them off and they are back where they lay over DROP; the wing lets go of them at RELEASE. */
export const DROP = 0.5, RELEASE = 0.18;

const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const ease = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

export interface Glasses {
  /** How far the wing is out of its fold (0 folded, 1 reaching): Bird blends the reach in by this. */
  reach: number;
  /** In the wing's tip (0 lying on the seat, 1 held); `lift` from the seat (0) to in front of its face, turned to face forward (1); `on` from there (0) onto its face (1). */
  held: number;
  lift: number;
  on: number;
}
/** Where the wing and the glasses are, `t` seconds after it sat. */
export function glassesAt(t: number, out: Glasses): Glasses {
  out.reach = ease((t - SETTLE) / REACH) * (1 - ease((t - GLASSES_ON) / FOLD));
  out.held = ease((t - SETTLE - REACH) / TAKE);
  out.lift = ease((t - TAKEN) / LIFT);
  out.on = ease((t - LIFTED) / DON);
  return out;
}

export interface Dropping {
  /** How far the wing is out of its fold; `pull` from on its face (0) to pulled off beside it (1), still in the wing's tip; `fly` from let go (0) to lying on the seat again (1). */
  reach: number;
  pull: number;
  fly: number;
}
/** Standing up, `t` seconds after: the wing pulls them off and flicks them back onto the seat. */
export function droppingAt(t: number, out: Dropping): Dropping {
  out.reach = Math.sin(Math.PI * clamp01(t / DROP));
  out.pull = ease(t / RELEASE);
  out.fly = ease((t - RELEASE) / (DROP - RELEASE));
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
  // Down to the glasses on its left, leaning a little towards them as the wing reaches; then the
  // head comes round after them as the wing brings them up, the face lifted a touch as they slide
  // on; a small settle of the head once they sit.
  const down = ease((t - SETTLE) / REACH) * (1 - ease((t - TAKEN) / LIFT));
  const don = clamp01((t - LIFTED) / DON);
  out.look = 0.95 * down;
  out.nod = -0.45 * down + 0.12 * Math.sin(Math.PI * don) * (t > LIFTED ? 1 : 0);
  out.roll = 0.16 * down;
  out.lean = 0.1 * down;
  const shake = t > GLASSES_ON && t < GLASSES_ON + 0.5 ? 0.07 * Math.sin((t - GLASSES_ON) * 26) * (1 - (t - GLASSES_ON) / 0.5) : 0;
  out.look += shake;
  // Watching: how far the ball sets the head (0 to 1), eased in once the wing is folded.
  out.watching = Number.isFinite(watch) ? ease((t - FOLDED + 0.2) / 0.6) : 0;
  if (out.watching > 0) out.look += (Math.max(-1.3, Math.min(1.3, watch)) - out.look) * out.watching;
  // How far this look stands in for the seated pose's own slow looking about: wholly through the
  // glasses and while watching; without a ball to watch it looks about again.
  out.control = Math.max(ease((t - SETTLE) / 0.25) * (1 - ease((t - FOLDED) / 0.4)), out.watching);
  return out;
}

/** The angle from a seated eagle's facing `yaw` (lift convention) to a point, as `look`: positive to its left. */
export function lookTo(yaw: number, fromX: number, fromZ: number, toX: number, toZ: number) {
  const a = Math.atan2(toX - fromX, toZ - fromZ) - yaw;
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * Where the wing's tip goes (Bench.tsx gives it to Bird), as a blend of three places, world: the
 * glasses' hinge lying on the seat (`seat`), in front of its face (`front`), and on its face (`face`),
 * `t` seconds after it sat; on the way up, an arc `ARC` metres high over the straight line.
 */
export const ARC = 0.07;
export function wingTarget(g: Glasses, seat: { x: number; y: number; z: number }, front: { x: number; y: number; z: number }, face: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }) {
  const k = g.lift, j = g.on, arc = ARC * Math.sin(Math.PI * k) * (1 - j);
  out.x = seat.x + (front.x - seat.x) * k + (face.x - front.x) * j;
  out.y = seat.y + (front.y - seat.y) * k + (face.y - front.y) * j + arc;
  out.z = seat.z + (front.z - seat.z) * k + (face.z - front.z) * j;
  return out;
}
