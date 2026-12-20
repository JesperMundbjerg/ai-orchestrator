// The founder's bird, a bald eagle, sitting on a chair of the lift and skiing, as pure functions: a
// blend of the flight pose (flight.ts), a seated pose and a skier's stance, written into a
// caller-owned pose so a frame allocates nothing. All lengths are in the bird's own units (Bird at
// scale 1; the eagle is about 1.1 from beak to tail and 2.3 across its spread wings, facing -Z,
// origin at its middle); radians throughout. Bird.tsx draws what this says, through eagleRig.ts. The
// module keeps its old name: the wilds import the ski measures from here.
import { birdFraming, type FlightPose } from "./flight.ts";
import { SEAT_FRONT, SEAT_TOP, type SeatPose, type SkiPose } from "./regions/mountain/liftRide.ts";

/** The bird's drawn scale at the usual zoom. On a chair or on skis it keeps this size, whatever the zoom. */
export const OWL_SCALE = birdFraming(62).scale;

export type V3 = readonly [number, number, number];
/**
 * The eagle's joints at rest (the spread-winged glide, legs hanging), in its own units: the model
 * (scripts/blender/eagle.py) is built on these, and test/eagle-model.test.ts holds the two together.
 * The right side; the left mirrors it.
 */
export const NECK: V3 = [0, 0.05, -0.25], HEAD_PIVOT: V3 = [0, 0.13, -0.37], TAIL_BASE: V3 = [0, 0.03, 0.25];
export const SHOULDER: V3 = [0.12, 0.075, -0.115], ELBOW: V3 = [0.35, 0.075, -0.11], WRIST: V3 = [0.61, 0.075, -0.12];
export const HIP: V3 = [0.07, -0.085, 0.03], KNEE: V3 = [0.075, -0.25, -0.01], ANKLE: V3 = [0.075, -0.4, 0.02];
const span = (a: V3, b: V3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
/** The feathered thigh (hip to the trousers' end) and the bare yellow shank (to the ankle over the toes). */
export const THIGH = span(HIP, KNEE), SHIN = span(KNEE, ANKLE);
/**
 * The body's pitch (about X, positive lifts the beak) at zero lean: a little nose-up, so a cruising
 * lean (flight.ts, about -0.28) flies it level, hovering holds it half up, and seated it sits upright.
 */
export const BODY_PITCH = 0.3;
/** The head keeps this share of the body's pitch level, so the face looks ahead whether flying, seated or skiing. */
export const HEAD_LEVEL = 1;
/** Seated, the body leans back this far (its pitch BODY_PITCH + SIT_LEAN): upright, the tail lifted to lie back along the seat. */
export const SIT_LEAN = 0.5;
/** On the chair the eagle's middle is this far above the seat surface: its rump rests on it. */
export const SIT_HEIGHT = 0.216;
/** Seated, the trousers' middle sits this far above the seat, so the thighs lie along it. */
const SIT_THIGH = 0.05;
/**
 * On the chair, metres: the eagle sits this far in from the chair's outer side (clear of the armrest),
 * and its knees this far past the seat's front edge, which keeps its tail clear of the seat's back.
 */
export const SEAT_INSET = 0.06, PAST_EDGE = 0.075;
/** On skis the eagle's middle stands this far above the skis' soles (before leaning into a turn). */
export const SKI_STANCE = 0.62;
/** On skis: crouched this much, its body leaning this far (positive lifts the beak: half up, a skier's crouch). */
export const SKI_CROUCH = -0.03, SKI_LEAN = 0.22;
/** Half the gap between the skis, centre to centre: the feet stand this far either side. */
export const SKI_GAUGE = 0.137;
/** The ski's thickness, and its half-width; the binding plate under the boot; the ankle above the ski's top. */
export const SKI_THICK = 0.039, SKI_HALF_WIDTH = 0.0725, PLATE = 0.02, BOOT_HEIGHT = 0.17;
/** Ski ends from the binding: the tip forward (-Z), the tail behind. */
export const SKI_FRONT = 0.745, SKI_BACK = 0.645;
/** The skis tilt onto their edges this share of the bird's lean into a turn; the rest stays flat on the snow. */
export const EDGE = 0.3;
/** On skis the folded wings are held this far out from the flanks (radians), for balance. */
const SKI_WINGS = 0.3;
/**
 * Skidding (steer.ts: the skis turned across the way it goes), by the sine of the skid: the skis
 * set harder on their edges (SKID_EDGE more of the lean), the eagle sinks SKID_SINK deeper and sits
 * back SKID_BACK, its head turned to look the way it goes (up to SKID_LOOK of the skid), its wings
 * held out (SKID_WINGS) and its tail fanned (SKID_FAN) as air brakes, as an eagle brakes to land.
 */
export const SKID_EDGE = 0.5, SKID_SINK = 0.04, SKID_BACK = 0.08, SKID_LOOK = 0.7, SKID_WINGS = 0.45, SKID_FAN = 0.55;
/** Seconds for the sitting or skiing pose to settle three-quarters of the way in (or out). */
const EASE = 4;
/**
 * Pushing on (steer.ts's minimum push and skating on the flat, the lift line's skate): each stride
 * the pushing ski slides out PUSH_OUT and back PUSH_BACK, splayed toe-out by up to SPLAY (turned
 * about a point PIVOT of the way back to its tail, so the tails close but never cross), then lifts
 * PUSH_LIFT off the snow and comes back in; the legs alternate. Never further than PUSH_REACH of
 * the leg's length: the body sinks as the leg pushes out, as a skater's does.
 */
export const PUSH_OUT = 0.105, PUSH_BACK = 0.12, PUSH_LIFT = 0.075, SPLAY = 0.28;
/**
 * Digging in (steer.ts's `dig`, slow or stuck while pushing): the stroke reaches up to DIG_STROKE
 * further out and back, lifts DIG_LIFT higher and splays DIG_SPLAY wider, and the body leans
 * DIG_LEAN further forward into it: a skater driving off hard to get going.
 */
export const DIG_STROKE = 0.35, DIG_LIFT = 0.5, DIG_SPLAY = 0.3, DIG_LEAN = 0.06;
const PUSH_REACH = 0.96, PIVOT = 0.5;
/** Pushing on, the body sinks at most this far (bird units) for a leg to reach its stroke. */
export const SINK_MOST = 0.1;
/** Standing still on purpose (an edge's stop, against an obstacle, pointed uphill): every IDLE seconds each foot in turn lifts its ski TAP high for TAP_FOR seconds and sets it down. */
export const IDLE = 3.4, TAP = 0.035, TAP_FOR = 0.45;
/** Seated with the skis on: the feet hang toes a little down (HANG), the skis' weight steadying their swing. */
export const HANG = -0.06;

export interface P3 { x: number; y: number; z: number }
/** One leg in the bird's root frame (not its body's), hip to ankle, and the foot's turn at the ankle. */
export interface Leg {
  hip: P3;
  knee: P3;
  ankle: P3;
  /**
   * The foot (and boot) turns by roll about Z, then pitch about X, then edge about Z, then yaw
   * about its own Y (the ski's normal: toe-out when pushing on) (Rz·Rx·Rz·Ry). Toes point -Z at zero;
   * positive pitch lifts them, positive yaw turns them to the bird's left.
   */
  pitch: number;
  roll: number;
  yaw: number;
  edge: number;
  /** The ski under this foot: the binding's point on the ski's top surface, and its turn (same order). */
  ski: P3;
  skiPitch: number;
  skiRoll: number;
  skiYaw: number;
  skiEdge: number;
}
export interface OwlPose extends FlightPose {
  /** Body sway about its middle (Z), seated. */
  roll: number;
  /** The head and neck against the body's pitch, about X (positive lifts the face), and the head turned about the vertical (positive looks to its left). */
  nod: number;
  look: number;
  /** Wings as flown: swept back towards the tail (0 spread), turned about their length (leading edge up), and a balance tilt (raises the left wing, lowers the right). */
  sweep: number;
  twist: number;
  tilt: number;
  /** How far the wings are folded away at the flanks, primaries over the tail: 0 as flown, 1 folded. */
  tuck: number;
  /** The tail: lifted against the body (radians, positive up) and fanned (0 closed, 1 fully spread). */
  tail: number;
  fan: number;
  /** Left (-X) and right (+X). */
  legs: [Leg, Leg];
  /** 0 bare feet, 1 in ski boots. */
  boot: number;
  /** Whether the skis are on (drawn under the feet' ski frames). */
  skis: boolean;
  /** Share of the soft ground shadow to draw: none on the chair, high above the snow like the chair itself. */
  shadow: number;
  /** Flying only: the feet are drawn up under the tail, as an eagle carries them. */
  tucked: boolean;
}

const p3 = (): P3 => ({ x: 0, y: 0, z: 0 });
const leg = (): Leg => ({ hip: p3(), knee: p3(), ankle: p3(), pitch: 0, roll: 0, yaw: 0, edge: 0, ski: p3(), skiPitch: 0, skiRoll: 0, skiYaw: 0, skiEdge: 0 });
export const owlPose = (): OwlPose => ({ bob: 0, flap: 0, fold: 0, lean: 0, roll: 0, nod: 0, look: 0, sweep: 0, twist: 0, tilt: 0, tuck: 0, tail: 0, fan: 0.4, legs: [leg(), leg()], boot: 0, skis: false, shadow: 1, tucked: true });

const unit = (v: number) => Math.max(0, Math.min(1, v));
/** Frame-rate-independent easing of a pose weight towards on (1) or off (0); never a snap. */
export function settle(current: number, on: boolean, seconds: number): number {
  const c = unit(current);
  return c + (Number(on) - c) * (1 - Math.exp(-EASE * Math.max(0, seconds)));
}

/** Rotates v by Rz(a)·Rx(b)·Rz(c)·Ry(yaw), in place: yaw about the turned thing's own normal, last. */
function turn(v: P3, a: number, b: number, c: number, yaw = 0): P3 {
  let x = v.x, y = v.y, z = v.z;
  if (yaw !== 0) { const x2 = x * Math.cos(yaw) + z * Math.sin(yaw); z = -x * Math.sin(yaw) + z * Math.cos(yaw); x = x2; }
  const x3 = x * Math.cos(c) - y * Math.sin(c); y = x * Math.sin(c) + y * Math.cos(c); x = x3;
  const y2 = y * Math.cos(b) - z * Math.sin(b); z = y * Math.sin(b) + z * Math.cos(b); y = y2;
  v.x = x * Math.cos(a) - y * Math.sin(a); v.y = x * Math.sin(a) + y * Math.cos(a); v.z = z;
  return v;
}
/** A point in the body's frame (pitched BODY_PITCH + lean about X, then bobbed up) into the root frame. */
function body(out: P3, x: number, y: number, z: number, bob: number, lean: number): P3 {
  const a = BODY_PITCH + lean;
  out.x = x; out.y = bob + y * Math.cos(a) - z * Math.sin(a); out.z = y * Math.sin(a) + z * Math.cos(a);
  return out;
}
/** The knee between hip and ankle with these thigh and shin lengths, bent forward (-Z); straight if out of reach. */
export function knee(out: P3, hip: P3, ankle: P3, thigh: number, shin: number): P3 {
  const dx = ankle.x - hip.x, dy = ankle.y - hip.y, dz = ankle.z - hip.z, d = Math.hypot(dx, dy, dz) || 1e-9;
  const ux = dx / d, uy = dy / d, uz = dz / d;
  const reach = Math.min(d, thigh + shin - 1e-9), a = (thigh * thigh - shin * shin + reach * reach) / (2 * reach);
  const h = Math.sqrt(Math.max(0, thigh * thigh - a * a));
  // Forward, made perpendicular to the hip-to-ankle line.
  const f = -uz, vx = -f * ux, vy = -f * uy, vz = -1 - f * uz, vl = Math.hypot(vx, vy, vz) || 1;
  out.x = hip.x + ux * a + (vx / vl) * h; out.y = hip.y + uy * a + (vy / vl) * h; out.z = hip.z + uz * a + (vz / vl) * h;
  return out;
}

/** Seated, the hips (from the body's pitch) and the knees, the thighs along the seat to past its edge. */
const SEAT_HIP = body(p3(), HIP[0], HIP[1], HIP[2], 0, SIT_LEAN);
const SEAT_KNEE_Y = -SIT_HEIGHT + SIT_THIGH;
/** Seated, how far in front of its middle the knees come: over the seat's front edge. */
export const SIT_KNEE = -(SEAT_HIP.z - Math.sqrt(Math.max(0, THIGH * THIGH - (SEAT_HIP.y - SEAT_KNEE_Y) ** 2)));
/** Where the eagle's middle is, seated on the chair at this seat (metres, world): facing the way the chair goes, see SEAT_INSET. */
export function seatedAt(seat: SeatPose, out: P3): P3 {
  const ahead = SEAT_FRONT + PAST_EDGE - SIT_KNEE * OWL_SCALE, fx = Math.sin(seat.yaw), fz = Math.cos(seat.yaw);
  out.x = seat.x + fx * ahead - fz * seat.side * SEAT_INSET;
  out.y = seat.y + SEAT_TOP + SIT_HEIGHT * OWL_SCALE;
  out.z = seat.z + fz * ahead + fx * seat.side * SEAT_INSET;
  return out;
}
/** The bird's lean and the snow's slope across the skis, as far as the pose follows them (radians). */
const leanOf = (roll: number) => Math.max(-0.85, Math.min(0.85, roll));
const crossOf = (bank: number) => Math.max(-1, Math.min(1, bank));
/** A standing leg reaches at most this share of its length, so the knee always shows a bend. */
const REACH = 0.92;
const hip = p3();
/**
 * How high the bird's middle stands above the snow under it, along its own up (its units): SKI_STANCE,
 * or lower when the angle between its body and the snow is steep enough (a hard carve, or across a
 * slope) that the lower foot would not reach its ski.
 */
export function stance(roll: number, bank: number): number {
  const lean = leanOf(roll), across = lean + crossOf(bank), deep = Math.abs(lean);
  const c = Math.cos(across), s = Math.sin(across), up = SKI_THICK + BOOT_HEIGHT, r = REACH * (THIGH + SHIN);
  let h = SKI_STANCE;
  for (const side of [-1, 1]) {
    body(hip, side * HIP[0], HIP[1], HIP[2], SKI_CROUCH - 0.03 * deep, SKI_LEAN - 0.08 * deep);
    // The ankle sits `up` along the snow's normal over a point SKI_GAUGE out along the snow (see poseOwl).
    const dx = side * SKI_GAUGE * c - up * s - hip.x, dz = hip.z;
    const dy = Math.sqrt(Math.max(0, r * r - dx * dx - dz * dz));
    h = Math.min(h, dy - hip.y + side * SKI_GAUGE * s + up * c);
  }
  return h;
}
/**
 * Where the bird's middle is, standing on its skis (metres, world): `stance` above the snow under
 * their soles, leaning with them into the turn (towards its right for a positive roll). The bird is
 * turned Ry(yaw + π)·Rz(-roll): it faces -Z, the skis' heading is in the lift's convention.
 */
export function standingAt(ski: SkiPose, out: P3): P3 {
  const h = stance(ski.roll, ski.bank) * OWL_SCALE, side = h * Math.sin(ski.roll);
  out.x = ski.x - side * Math.cos(ski.yaw);
  out.y = ski.y + ski.rise + h * Math.cos(ski.roll);
  out.z = ski.z + side * Math.sin(ski.yaw);
  return out;
}

/** Flying, the thigh runs back and down from the hip, and the shank back under the tail (unit directions in the body's y, z). */
const TUCK_THIGH = [0.45 / Math.hypot(0.45, 0.89), 0.89 / Math.hypot(0.45, 0.89)] as const;
const TUCK_SHIN = [0.2 / Math.hypot(0.2, 1), 1 / Math.hypot(0.2, 1)] as const;

// Scratch for the three poses' joints: [flight, sit, ski] × [hip, knee, ankle], per leg.
const J = Array.from({ length: 2 }, () => Array.from({ length: 9 }, p3));
const v = p3();

/**
 * How the skis lie: the lean into a turn, the nose-down slope and the snow's slope across them
 * (SkiPose); and how the legs work (each 0 when left out): `push` the effort of pushing on (0 to 1)
 * and `stride` where in its stride (radians; the right leg pushes over the first half, the left
 * over the second), `still` how far it stands still on purpose (0 to 1: an idle shuffle), and
 * `worn` how far the skis are on its feet (0 to 1, eased; seated, they hang from its feet).
 */
export interface Lie { roll: number; pitch: number; bank: number; push?: number; dig?: number; stride?: number; still?: number; worn?: number; skid?: number }

const base = p3();
/**
 * A pushing leg's ski `out` of the way through its stroke (0 to 1) and lifted `lift`, from where it
 * stands at `from`: out and back along the snow under it (its plane before the edge), and splayed
 * about a point towards its tail, as a skater's V opens at the tips, so the tails never cross. Writes
 * the ski and the ankle above its binding; returns how far the hips must sink for the leg to reach.
 */
function stroke(L: Leg, hip: P3, ankle: P3, from: P3, side: number, out: number, lift: number, onto: number): number {
  v.x = side * (PUSH_OUT * out + PIVOT * SKI_BACK * Math.sin(Math.abs(L.skiYaw))); v.y = lift; v.z = PUSH_BACK * out;
  turn(v, L.skiRoll, L.skiPitch, onto);
  L.ski.x = from.x + v.x; L.ski.y = from.y + v.y; L.ski.z = from.z + v.z;
  v.x = 0; v.y = SKI_THICK; v.z = 0;
  turn(v, L.skiRoll, L.skiPitch, L.skiEdge, L.skiYaw);
  L.ski.x += v.x; L.ski.y += v.y; L.ski.z += v.z;
  v.x = 0; v.y = BOOT_HEIGHT; v.z = 0;
  turn(v, L.skiRoll, L.skiPitch, L.skiEdge, L.skiYaw);
  ankle.x = L.ski.x + v.x; ankle.y = L.ski.y + v.y; ankle.z = L.ski.z + v.z;
  const dx = ankle.x - hip.x, dz = ankle.z - hip.z, r = PUSH_REACH * (THIGH + SHIN);
  return hip.y - ankle.y - Math.sqrt(Math.max(0, r * r - dx * dx - dz * dz));
}

/**
 * The bird's pose: flight (as flown), seated on a chair (`sit`) or on skis (`ski`), blended by those
 * weights (0 to 1 each, eased with `settle`). `lie` is how the skis lie, in the lift's convention
 * (descent.ts: positive roll leans right); the root frame is turned by the bird's lean already
 * (Player: Ry(yaw + π)·Rz(-roll)), so the skis are turned back here to lie on the snow, each on its
 * own side of a cross slope. `seconds` drives the seated sway and dangling feet.
 */
export function poseOwl(out: OwlPose, flight: FlightPose, sit: number, ski: number, lie: Lie, seconds: number, skis: boolean): OwlPose {
  const { roll, pitch, bank } = lie;
  let ws = unit(sit), wk = unit(ski);
  if (ws + wk > 1) { const s = ws + wk; ws /= s; wk /= s; }
  const wf = 1 - ws - wk;
  // Pushing on, or shuffling while it stands; seated with the skis on, they hang from its feet.
  const pw = wk * unit(lie.push ?? 0), stride = lie.stride ?? 0, idle = wk * unit(lie.still ?? 0) * (1 - pw), dig = pw * unit(lie.dig ?? 0);
  const worn = unit(lie.worn ?? 0), hung = ws * worn;
  // The seated eagle sways a little with the chair; on skis it sinks deeper into each turn.
  const sway = Math.sin(seconds * 2.1) * 0.022 + Math.sin(seconds * 0.83 + 1) * 0.012;
  const lean = leanOf(roll), deep = Math.abs(lean), skid = Math.max(-1.2, Math.min(1.2, lie.skid ?? 0)), sk = wk * Math.abs(Math.sin(skid));
  // Pushing on, it leans a little further forward and rocks its weight over the gliding ski;
  // skidding, it sinks deeper and sits back against the skis' brake.
  const skiBob = SKI_CROUCH - 0.03 * deep - SKID_SINK * sk, skiLean = SKI_LEAN - 0.08 * deep - 0.07 * unit(lie.push ?? 0) - DIG_LEAN * dig + SKID_BACK * sk;
  out.bob = wf * flight.bob + wk * skiBob;
  out.lean = wf * flight.lean + ws * SIT_LEAN + wk * skiLean;
  out.roll = ws * sway + pw * 0.06 * Math.sin(stride);
  // The head stays level, as a raptor's does; seated, it looks slowly about; on skis, into the turn
  // (a positive roll turns right, and a positive look is to its left).
  out.nod = -(BODY_PITCH + out.lean) * HEAD_LEVEL;
  out.look = ws * (0.5 * Math.sin(seconds * 0.37) + 0.22 * Math.sin(seconds * 0.13 + 2)) - wk * lean * 0.4 + wk * SKID_LOOK * skid;
  // Wings: as flown, folded at the flanks seated, and on skis held a little out for balance.
  // Pushing on, the wings swing out a little with each stride, as a skater's arms do.
  out.flap = wf * flight.flap + wk * SKI_WINGS + pw * 0.14 * (0.5 - 0.5 * Math.cos(2 * stride)) + SKID_WINGS * sk;
  out.fold = wf * flight.fold;
  out.sweep = 0;
  out.twist = 0;
  out.tilt = wk * lean * 0.35 - pw * 0.12 * Math.sin(stride);
  out.tuck = ws + wk;
  // The tail: fanned to brake and hover, closed cruising; seated lifted back along the seat; on
  // skis held out level behind for balance.
  const hover = 1 - unit(-flight.lean / 0.28);
  out.tail = wf * 0.12 * hover + ws * (BODY_PITCH + SIT_LEAN + 0.06) + wk * (BODY_PITCH + skiLean - 0.1);
  out.fan = wf * (0.25 + 0.6 * hover) + wk * 0.35 + SKID_FAN * sk;
  out.boot = Math.min(1, wk + hung);
  out.skis = skis;
  out.shadow = 1 - ws;
  out.tucked = ws + wk < 0.001;
  // The bird's own lean (Rz), the skis' slope (Rx about its X: positive lifts the tips).
  // The root frame is the heading frame rolled by the bird's lean, so in it the snow under it
  // rises to the right at the lean plus the cross slope. Each ski undoes the lean about the heading,
  // pitches down the slope, then turns about its own length onto the cross slope (that way round its
  // tip and tail follow the fall line exactly), and onto its edge.
  const cross = crossOf(bank), across = lean + cross, stand = stance(roll, bank);
  const rollOwl = -lean, slope = -pitch, onto = Math.atan(Math.tan(cross) * Math.cos(pitch));
  // First the skiing stance's feet, each in its binding on the snow; then, where a pushing leg
  // reaches out, the body sinks until it reaches (both hips alike); then the knees and the blend.
  let sink = 0;
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1, j = J[i]!, L = out.legs[i]!;
    // Skiing: each foot in its binding on the snow (the inside foot higher), knees bent forward.
    body(j[6]!, side * HIP[0], HIP[1], HIP[2], skiBob, skiLean);
    const sx = side * SKI_GAUGE, edge = rollOwl * (EDGE + SKID_EDGE * sk);
    // The ski's sole under the binding sits on the snow, SKI_GAUGE out from the middle along it,
    // lifted by the edge so its lower edge just touches.
    L.ski.x = sx * Math.cos(across); L.ski.y = -stand + sx * Math.sin(across) + SKI_HALF_WIDTH * Math.abs(Math.sin(edge)); L.ski.z = 0;
    // Pushing on: this leg's ski slides out and back, splayed toe-out, then lifts and comes back
    // in; the right leg over the stride's first half, the left over its second. Standing still on
    // purpose, now and then a foot lifts its ski a little and sets it down again.
    const c = stride + (side > 0 ? 0 : Math.PI), reach = 0.5 - 0.5 * Math.cos(c);
    const tap = (((seconds + (side > 0 ? IDLE / 2 : 0)) % IDLE) + IDLE) % IDLE;
    const lift = pw * PUSH_LIFT * (1 + DIG_LIFT * dig) * Math.max(0, -Math.sin(c)) + idle * TAP * (tap < TAP_FOR ? Math.sin((Math.PI * tap) / TAP_FOR) : 0);
    L.skiRoll = lean; L.skiPitch = slope; L.skiEdge = onto + edge; L.skiYaw = -side * SPLAY * (1 + DIG_SPLAY * dig) * pw * (0.55 + 0.45 * reach);
    // Out, back and up, along the snow under it; where the whole stroke would sink the body more
    // than SINK_MOST (reaching down a cross slope), a shorter one, just short enough.
    base.x = L.ski.x; base.y = L.ski.y; base.z = L.ski.z;
    const far = pw * reach * (1 + DIG_STROKE * dig);
    let need = stroke(L, j[6]!, j[8]!, base, side, far, lift, onto);
    if (need > SINK_MOST && pw > 0) {
      let lo = 0, hi = 1;
      for (let k = 0; k < 12; k++) { const mid = (lo + hi) / 2; if (stroke(L, j[6]!, j[8]!, base, side, far * mid, lift, onto) > SINK_MOST) hi = mid; else lo = mid; }
      need = stroke(L, j[6]!, j[8]!, base, side, far * lo, lift, onto);
    }
    if (pw > 0) sink = Math.max(sink, need);
  }
  out.bob -= wk * sink;
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1, j = J[i]!, L = out.legs[i]!;
    // Flight: drawn up back under the tail, feet closed, as an eagle carries them.
    body(j[0]!, side * HIP[0], HIP[1], HIP[2], flight.bob, flight.lean);
    body(j[1]!, side * HIP[0], HIP[1] - THIGH * TUCK_THIGH[0], HIP[2] + THIGH * TUCK_THIGH[1], flight.bob, flight.lean);
    body(j[2]!, side * (HIP[0] - 0.005), HIP[1] - THIGH * TUCK_THIGH[0] + SHIN * TUCK_SHIN[0], HIP[2] + THIGH * TUCK_THIGH[1] + SHIN * TUCK_SHIN[1], flight.bob, flight.lean);
    // Seated: thighs along the seat to its edge, shanks hanging over it, feet dangling and swinging
    // (less with the skis on: their weight steadies them).
    const swing = Math.sin(seconds * 1.7 + side * 1.3) * 0.035 * (1 - 0.6 * worn);
    j[3]!.x = side * HIP[0]; j[3]!.y = SEAT_HIP.y; j[3]!.z = SEAT_HIP.z;
    j[4]!.x = side * (HIP[0] + 0.01); j[4]!.y = SEAT_KNEE_Y; j[4]!.z = -SIT_KNEE;
    const hang = Math.hypot(1, 0.28 - swing * 4);
    j[5]!.x = side * (HIP[0] + 0.015); j[5]!.y = SEAT_KNEE_Y - SHIN / hang; j[5]!.z = -SIT_KNEE - SHIN * (0.28 - swing * 4) / hang;
    j[6]!.y -= sink;
    knee(j[7]!, j[6]!, j[8]!, THIGH, SHIN);
    for (let k = 0; k < 3; k++) {
      const o = k === 0 ? L.hip : k === 1 ? L.knee : L.ankle, f = j[k]!, s = j[3 + k]!, w = j[6 + k]!;
      o.x = wf * f.x + ws * s.x + wk * w.x; o.y = wf * f.y + ws * s.y + wk * w.y; o.z = wf * f.z + ws * s.z + wk * w.z;
    }
    // Toes closed back under the tail in flight, dangling down and forward seated (only a little
    // down under the skis' weight with them on), along the ski on skis.
    const seatPitch = (-1.05 + swing * 3) * (1 - worn) + (HANG + swing * 3) * worn;
    L.pitch = wf * -2.6 + ws * seatPitch + wk * slope;
    L.roll = wk * L.skiRoll;
    L.yaw = wk * L.skiYaw;
    L.edge = wk * L.skiEdge;
    // Seated with the skis on, each hangs from its boot: the binding a boot's height under the
    // dangling ankle, along the foot. Between the chair and the snow the ski goes from the one
    // place to the other, as the feet do.
    if (hung > 0) {
      const t = hung / (hung + wk), a = j[5]!;
      v.x = 0; v.y = BOOT_HEIGHT; v.z = 0;
      turn(v, 0, seatPitch, 0);
      L.ski.x += (a.x - v.x - L.ski.x) * t; L.ski.y += (a.y - v.y - L.ski.y) * t; L.ski.z += (a.z - v.z - L.ski.z) * t;
      L.skiRoll *= 1 - t; L.skiYaw *= 1 - t; L.skiEdge *= 1 - t; L.skiPitch += (seatPitch - L.skiPitch) * t;
    }
  }
  return out;
}
