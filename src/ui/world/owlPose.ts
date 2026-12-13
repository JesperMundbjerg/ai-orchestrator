// The founder's owl sitting on a chair of the lift and skiing, as pure functions: a blend of the
// flight pose (flight.ts), a seated pose and a skier's stance, written into a caller-owned pose so
// a frame allocates nothing. All lengths are in the owl's own units (Bird at scale 1, about 1.0
// tall to the ear tufts, facing -Z, origin at its middle); radians throughout. Bird.tsx draws what
// this says, through owlShapes.poseRig.
import { birdFraming, type FlightPose } from "./flight.ts";
import { SEAT_FRONT, SEAT_TOP, type SeatPose, type SkiPose } from "./wilds/liftRide.ts";

/** The owl's drawn scale at the usual zoom. On a chair or on skis it keeps this size, whatever the zoom. */
export const OWL_SCALE = birdFraming(62).scale;

/**
 * The body is an upright egg tilted forward this far (radians) in its own frame: a perched, half-upright
 * owl at zero lean, near level in flight (leaning forward) and upright seated (leaning back as far).
 */
export const BODY_TILT = 0.45;
/** In the body's frame: the head's pivot at the neck; the wings' roots (X is OwlPose.shoulder); the wrist along the wing. */
export const HEAD_PIVOT: [number, number, number] = [0, 0.22, -0.14];
export const SHOULDER_Y = 0.16, TIP_AT = 0.43;
/** In the body's frame: the hips, inside the feathered trousers at the front of the body's foot. */
const HIP_X = 0.1, HIP_Y = -0.255, HIP_Z = 0.045;
/** The head keeps this share of the body's lean level, so the face looks ahead whether flying, seated or skiing. */
export const HEAD_LEVEL = 0.85;
/** On the chair the owl's middle is this far above the seat surface: the round foot of its body rests on it. */
export const SIT_HEIGHT = 0.345;
/** Seated, the body tilts back this far: upright (BODY_TILT undone), its tail down behind it. */
export const SIT_LEAN = BODY_TILT;
/** Seated, how far in front of its middle the knees come: over the seat's front edge. */
export const SIT_KNEE = 0.24;
/**
 * On the chair, metres: the owl sits this far in from the chair's outer side (clear of the armrest),
 * and its knees this far past the seat's front edge, which keeps its tail clear of the seat's back.
 */
export const SEAT_INSET = 0.06, PAST_EDGE = 0.075;
/** On skis the owl's middle stands this far above the skis' soles (before leaning into a turn). */
export const SKI_STANCE = 0.9;
/** On skis: crouched this much, leaning this far forward (negative dips the beak), thigh and shin lengths. */
const SKI_CROUCH = -0.04, SKI_LEAN = -0.28, THIGH = 0.24, SHIN = 0.3;
/** Half the gap between the skis, centre to centre: the feet stand this far either side. */
export const SKI_GAUGE = 0.137;
/** The ski's thickness, and its half-width; the binding plate under the boot; the ankle above the ski's top. */
export const SKI_THICK = 0.039, SKI_HALF_WIDTH = 0.0725, PLATE = 0.02, BOOT_HEIGHT = 0.17;
/** Ski ends from the binding: the tip forward (-Z), the tail behind. */
export const SKI_FRONT = 0.745, SKI_BACK = 0.645;
/** The skis tilt onto their edges this share of the owl's lean into a turn; the rest stays flat on the snow. */
export const EDGE = 0.3;
/** Seconds for the sitting or skiing pose to settle three-quarters of the way in (or out). */
const EASE = 4;

export interface P3 { x: number; y: number; z: number }
/** One leg in the owl's root frame (not its body's), hip to ankle, and the foot's turn at the ankle. */
export interface Leg {
  hip: P3;
  knee: P3;
  ankle: P3;
  /** The foot (and boot) turns by roll about Z, then pitch about X, then edge about Z (Rz·Rx·Rz). Toes point -Z at zero; positive pitch lifts them. */
  pitch: number;
  roll: number;
  edge: number;
  /** The ski under this foot: the binding's point on the ski's top surface, and its turn (same order). */
  ski: P3;
  skiPitch: number;
  skiRoll: number;
  skiEdge: number;
}
export interface OwlPose extends FlightPose {
  /** Body sway about its middle (Z), seated. */
  roll: number;
  /** The head on its neck: nodded about X (positive lifts the face) and turned about Y (positive looks to its left). */
  nod: number;
  look: number;
  /** Wings: swept back towards the tail (0 spread), turned about their length (upper side outwards), how far out from the middle their roots sit, and a balance tilt (raises the left wing, lowers the right). */
  sweep: number;
  twist: number;
  shoulder: number;
  tilt: number;
  /** Left (-X) and right (+X). */
  legs: [Leg, Leg];
  /** 0 bare feet, 1 in ski boots. */
  boot: number;
  /** Whether the skis are on (drawn under the feet' ski frames). */
  skis: boolean;
  /** Share of the soft ground shadow to draw: none on the chair, high above the snow like the chair itself. */
  shadow: number;
  /** Flying only: the legs are tucked inside the body's feathers, so nothing of them is drawn. */
  tucked: boolean;
}

const p3 = (): P3 => ({ x: 0, y: 0, z: 0 });
const leg = (): Leg => ({ hip: p3(), knee: p3(), ankle: p3(), pitch: 0, roll: 0, edge: 0, ski: p3(), skiPitch: 0, skiRoll: 0, skiEdge: 0 });
export const owlPose = (): OwlPose => ({ bob: 0, flap: 0, fold: 0, lean: 0, roll: 0, nod: 0, look: 0, sweep: 0, twist: 0, shoulder: 0.19, tilt: 0, legs: [leg(), leg()], boot: 0, skis: false, shadow: 1, tucked: true });

const unit = (v: number) => Math.max(0, Math.min(1, v));
/** Frame-rate-independent easing of a pose weight towards on (1) or off (0); never a snap. */
export function settle(current: number, on: boolean, seconds: number): number {
  const c = unit(current);
  return c + (Number(on) - c) * (1 - Math.exp(-EASE * Math.max(0, seconds)));
}

/** Rotates v about Z, then X, then Z again (v' = Rz(a)·Rx(b)·Rz(c)·v), in place. */
function turn(v: P3, a: number, b: number, c: number): P3 {
  let x = v.x * Math.cos(c) - v.y * Math.sin(c), y = v.x * Math.sin(c) + v.y * Math.cos(c), z = v.z;
  const y2 = y * Math.cos(b) - z * Math.sin(b); z = y * Math.sin(b) + z * Math.cos(b); y = y2;
  v.x = x * Math.cos(a) - y * Math.sin(a); v.y = x * Math.sin(a) + y * Math.cos(a); v.z = z;
  return v;
}
/** A point in the body's frame (bob up, then lean about X) into the root frame. */
function body(out: P3, x: number, y: number, z: number, bob: number, lean: number): P3 {
  out.x = x; out.y = bob + y * Math.cos(lean) - z * Math.sin(lean); out.z = y * Math.sin(lean) + z * Math.cos(lean);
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

/** Where the owl's middle is, seated on the chair at this seat (metres, world): facing the way the chair goes, see SEAT_INSET. */
export function seatedAt(seat: SeatPose, out: P3): P3 {
  const ahead = SEAT_FRONT + PAST_EDGE - SIT_KNEE * OWL_SCALE, fx = Math.sin(seat.yaw), fz = Math.cos(seat.yaw);
  out.x = seat.x + fx * ahead - fz * seat.side * SEAT_INSET;
  out.y = seat.y + SEAT_TOP + SIT_HEIGHT * OWL_SCALE;
  out.z = seat.z + fz * ahead + fx * seat.side * SEAT_INSET;
  return out;
}
/** The owl's lean and the snow's slope across the skis, as far as the pose follows them (radians). */
const leanOf = (roll: number) => Math.max(-0.85, Math.min(0.85, roll));
const crossOf = (bank: number) => Math.max(-1, Math.min(1, bank));
/** A standing leg reaches at most this share of its length, so the knee always shows a bend. */
const REACH = 0.92;
const hip = p3();
/**
 * How high the owl's middle stands above the snow under it, along its own up (owl units): SKI_STANCE,
 * or lower when the angle between its body and the snow is steep enough (a hard carve, or across a
 * slope) that the lower foot would not reach its ski.
 */
export function stance(roll: number, bank: number): number {
  const lean = leanOf(roll), across = lean + crossOf(bank), deep = Math.abs(lean);
  const c = Math.cos(across), s = Math.sin(across), up = SKI_THICK + BOOT_HEIGHT, r = REACH * (THIGH + SHIN);
  let h = SKI_STANCE;
  for (const side of [-1, 1]) {
    body(hip, side * HIP_X, HIP_Y, HIP_Z, SKI_CROUCH - 0.06 * deep, SKI_LEAN - 0.08 * deep);
    // The ankle sits `up` along the snow's normal over a point SKI_GAUGE out along the snow (see poseOwl).
    const dx = side * SKI_GAUGE * c - up * s - hip.x, dz = hip.z;
    const dy = Math.sqrt(Math.max(0, r * r - dx * dx - dz * dz));
    h = Math.min(h, dy - hip.y + side * SKI_GAUGE * s + up * c);
  }
  return h;
}
/**
 * Where the owl's middle is, standing on its skis (metres, world): `stance` above the snow under
 * their soles, leaning with them into the turn (towards its right for a positive roll). The owl is
 * turned Ry(yaw + π)·Rz(-roll): it faces -Z, the skis' heading is in the lift's convention.
 */
export function standingAt(ski: SkiPose, out: P3): P3 {
  const h = stance(ski.roll, ski.bank) * OWL_SCALE, side = h * Math.sin(ski.roll);
  out.x = ski.x - side * Math.cos(ski.yaw);
  out.y = ski.y + ski.rise + h * Math.cos(ski.roll);
  out.z = ski.z + side * Math.sin(ski.yaw);
  return out;
}

// Scratch for the three poses' joints: [flight, sit, ski] × [hip, knee, ankle], per leg.
const J = Array.from({ length: 2 }, () => Array.from({ length: 9 }, p3));
const v = p3();

/** How the skis lie: the lean into a turn, the nose-down slope and the snow's slope across them (SkiPose). */
export interface Lie { roll: number; pitch: number; bank: number }

/**
 * The owl's pose: flight (as flown), seated on a chair (`sit`) or on skis (`ski`), blended by those
 * weights (0 to 1 each, eased with `settle`). `lie` is how the skis lie, in the lift's convention
 * (descent.ts: positive roll leans right); the root frame is turned by the owl's lean already
 * (Player: Ry(yaw + π)·Rz(-roll)), so the skis are turned back here to lie on the snow, each on its
 * own side of a cross slope. `seconds` drives the seated sway and dangling feet.
 */
export function poseOwl(out: OwlPose, flight: FlightPose, sit: number, ski: number, lie: Lie, seconds: number, skis: boolean): OwlPose {
  const { roll, pitch, bank } = lie;
  let ws = unit(sit), wk = unit(ski);
  if (ws + wk > 1) { const s = ws + wk; ws /= s; wk /= s; }
  const wf = 1 - ws - wk;
  // The seated owl sways a little with the chair; on skis it sinks deeper into each turn.
  const sway = Math.sin(seconds * 2.1) * 0.022 + Math.sin(seconds * 0.83 + 1) * 0.012;
  const lean = leanOf(roll), deep = Math.abs(lean);
  const skiBob = SKI_CROUCH - 0.06 * deep, skiLean = SKI_LEAN - 0.08 * deep;
  out.bob = wf * flight.bob + wk * skiBob;
  out.lean = wf * flight.lean + ws * SIT_LEAN + wk * skiLean;
  out.roll = ws * sway;
  // The head stays near level; seated, the owl looks slowly about, as owls do; on skis, into the
  // turn (a positive roll turns right, and a positive look is to its left).
  out.nod = -out.lean * HEAD_LEVEL;
  out.look = ws * (0.5 * Math.sin(seconds * 0.37) + 0.22 * Math.sin(seconds * 0.13 + 2)) - wk * lean * 0.4;
  // Wings: seated, each hangs down its flank, wrist forward, the primaries folded back along it; on
  // skis folded the same way but held a little out from the flanks for balance.
  out.flap = wf * flight.flap + ws * -1.5 + wk * -1.0;
  out.fold = wf * flight.fold + ws * 2.3 + wk * 1.9;
  out.sweep = wk * 0.25;
  out.twist = 0 - ws * 0.25 - wk * 0.15;
  out.shoulder = wf * 0.19 + ws * 0.17 + wk * 0.2;
  out.tilt = wk * lean * 0.35;
  out.boot = wk;
  out.skis = skis;
  out.shadow = 1 - ws;
  out.tucked = ws + wk < 0.001;
  // The owl's own lean (Rz), the skis' slope (Rx about the owl's X: positive lifts the tips).
  // The root frame is the heading frame rolled by the owl's lean, so in it the snow under the owl
  // rises to the right at the lean plus the cross slope. Each ski undoes the lean about the heading,
  // pitches down the slope, then turns about its own length onto the cross slope (that way round its
  // tip and tail follow the fall line exactly), and onto its edge.
  const cross = crossOf(bank), across = lean + cross, stand = stance(roll, bank);
  const rollOwl = -lean, slope = -pitch, onto = Math.atan(Math.tan(cross) * Math.cos(pitch));
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1, j = J[i]!, L = out.legs[i]!;
    // Flight: tucked up inside the body's feathers, toes back (and not drawn while fully flying).
    body(j[0]!, side * 0.09, -0.16, 0.05, flight.bob, flight.lean);
    body(j[1]!, side * 0.1, -0.22, 0, flight.bob, flight.lean);
    body(j[2]!, side * 0.1, -0.2, 0.08, flight.bob, flight.lean);
    // Seated: thighs along the seat to its edge, shins hanging over it, feet dangling and swinging.
    const swing = Math.sin(seconds * 1.7 + side * 1.3) * 0.035;
    body(j[3]!, side * HIP_X, HIP_Y, HIP_Z, 0, SIT_LEAN);
    j[4]!.x = side * 0.11; j[4]!.y = -SIT_HEIGHT + 0.055; j[4]!.z = -SIT_KNEE;
    j[5]!.x = side * 0.12; j[5]!.y = -SIT_HEIGHT - 0.12; j[5]!.z = -SIT_KNEE - 0.05 + swing;
    // Skiing: each foot in its binding on the snow (the inside foot higher), knees bent forward.
    body(j[6]!, side * HIP_X, HIP_Y, HIP_Z, skiBob, skiLean);
    const sx = side * SKI_GAUGE, edge = rollOwl * EDGE;
    // The ski's sole under the binding sits on the snow, SKI_GAUGE out from the middle along it,
    // lifted by the edge so its lower edge just touches.
    L.ski.x = sx * Math.cos(across); L.ski.y = -stand + sx * Math.sin(across) + SKI_HALF_WIDTH * Math.abs(Math.sin(edge)); L.ski.z = 0;
    L.skiRoll = lean; L.skiPitch = slope; L.skiEdge = onto + edge;
    v.x = 0; v.y = SKI_THICK; v.z = 0;
    turn(v, L.skiRoll, L.skiPitch, L.skiEdge);
    L.ski.x += v.x; L.ski.y += v.y; L.ski.z += v.z;
    v.x = 0; v.y = BOOT_HEIGHT; v.z = 0;
    turn(v, L.skiRoll, L.skiPitch, L.skiEdge);
    j[8]!.x = L.ski.x + v.x; j[8]!.y = L.ski.y + v.y; j[8]!.z = L.ski.z + v.z;
    knee(j[7]!, j[6]!, j[8]!, THIGH, SHIN);
    for (let k = 0; k < 3; k++) {
      const o = k === 0 ? L.hip : k === 1 ? L.knee : L.ankle, f = j[k]!, s = j[3 + k]!, w = j[6 + k]!;
      o.x = wf * f.x + ws * s.x + wk * w.x; o.y = wf * f.y + ws * s.y + wk * w.y; o.z = wf * f.z + ws * s.z + wk * w.z;
    }
    // Toes back and down in flight, dangling down and forward seated, along the ski on skis.
    L.pitch = wf * -2.85 + ws * (-1.05 + swing * 3) + wk * slope;
    L.roll = wk * L.skiRoll;
    L.edge = wk * L.skiEdge;
  }
  return out;
}
