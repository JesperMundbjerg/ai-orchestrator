// The founder's peacock butterfly (models/butterfly.glb, scripts/blender/butterfly.py), flying,
// hopping, basking, perched on a chair and standing on the skis, as pure functions written into a
// caller-owned pose, so a frame allocates nothing. Butterfly.tsx draws what this says through
// butterflyRig.ts. Lengths are in the butterfly's own units (drawn at the eagle's scale: OWL_SCALE
// on the chair and the skis), facing -Z, origin at the middle of its thorax; radians throughout.
//
// It is placed where the eagle would be (Player.tsx: the eagle's middle, seated or on skis) and
// stands from there onto what the eagle stands on: the seat's surface SIT_HEIGHT below the eagle's
// middle, the skis where owlPose.ts puts them (one pair of skis for every animal).
import { OWL_SCALE, PAST_EDGE, PLATE, SIT_HEIGHT, SIT_KNEE, SKI_GAUGE, SKI_THICK, type OwlPose, type P3 } from "../owlPose.ts";
import { SEAT_FRONT, SEAT_TOP } from "../regions/mountain/liftRide.ts";
import type { AvatarMotion } from "./registry.ts";

export type V3 = readonly [number, number, number];
/** The model's joints at rest (wings spread flat, standing), the right side; the left mirrors it. test/butterfly-model.test.ts holds them to the GLB. */
export const FORE_HINGE: V3 = [0.045, 0.03, -0.06], HIND_HINGE: V3 = [0.04, 0.026, 0];
export const HEAD_PIVOT: V3 = [0, 0.006, -0.112], ABDOMEN_BASE: V3 = [0, -0.002, 0.07], ANTENNA_BASE: V3 = [0.016, 0.042, -0.168];
/** The walking legs (mid and hind; a nymphalid's forelegs are reduced): where each joins the thorax and, standing at rest, its foot. */
export const LEG_ROOT: readonly [V3, V3] = [[0.03, -0.03, -0.04], [0.028, -0.03, 0.015]];
export const LEG_FOOT: readonly [V3, V3] = [[0.172, -0.115, -0.13], [0.168, -0.115, 0.135]];
/** Standing at rest, its middle is this far above what it stands on. */
export const STAND = 0.115;

/** Wings: closed upright over its back, the upper sides together (a little past vertical, so the tips meet). */
export const CLOSED = 1.6;
/** The beat's top and bottom (raise about the body's long axis), and the gliding wings' slight V. */
export const BEAT_UP = 1.2, BEAT_DOWN = -0.6, GLIDE_RAISE = 0.24;
/** Beats a second flying, and with Shift; hopping low over the ground. */
export const BEAT_HZ = 3.4, BEAT_FAST_HZ = 4.2;
/** Closed, the forewing is drawn back between the hindwings (negative sweep), as a resting nymphalid holds it. */
const TUCK_SWEEP = -0.4;
/** The hindwing follows the forewing this far behind in the beat (radians of phase), a little smaller. */
const HIND_LAG = 0.45, HIND_SHARE = 0.92;
/** Basking when still: one slow open and close every BASK_S seconds. */
export const BASK_S = 2.4;
/** On the chair: hold closed, open, hold open, close (seconds). */
const PERCH: readonly [number, number, number, number] = [1.6, 1.2, 3.4, 1.2];
/** On a bench it perches on the seat, this far back from where the eagle's middle sits. */
export const SEAT_BACK = 0.1;
/**
 * On the chairlift it perches on the top rail of the chair's back (regions/mountain/skiShapes.chair:
 * a 0.035 m round bar 0.42 m above the seat pose, 0.12 m behind its middle), in plain view of the
 * camera behind: the rail's top this far above and behind the eagle's seated middle (its units).
 */
export const RAIL_UP = (0.42 + 0.035 - SEAT_TOP) / OWL_SCALE - SIT_HEIGHT;
export const RAIL_BACK = (SEAT_FRONT + PAST_EDGE - SIT_KNEE * OWL_SCALE + 0.12) / OWL_SCALE;
/** Its middle stands this far above the rail, its legs splayed along it. */
const ON_RAIL = STAND * 0.8;
/** Riding with the skis on, they lie on the seat below it, tails short of the chair's back, tips over the front edge. */
const SEAT_SKI_BACK = 0.15;
/** Standing on the skis: its feet on each binding's plate, the mid leg ahead of the hind (along the ski, -Z ahead). */
const ON_SKI: readonly [number, number] = [-0.13, 0.1];
/** In a carve its body leans with the skis only so far (radians); past that it angulates back over its feet, so the low wing stays well clear of the snow. */
export const SKI_LEAN_MOST = 0.5;
/** On the skis neither wing dips below this, measured from level in the world (radians, the lean included): spread as an air brake in a skid, the low one still clears the snow. */
const SKI_WING_LOWEST = 0.45;
/** Flying, the body is pitched nose-up this far (and less as it speeds up), and hops this high over the ground. */
const FLY_PITCH = 0.34, HOP = 0.06;

export interface Ski { x: number; y: number; z: number; roll: number; pitch: number; edge: number; yaw: number }
export interface ButterflyPose {
  /** The thorax's middle in the avatar's root frame (the eagle's middle, its units), and its turn: pitch about X (+ nose up), then roll about Z. */
  at: P3;
  pitch: number;
  roll: number;
  /** Per side, [left, right]: each wing raised about the body's long axis (+ up, 0 flat, CLOSED upright), the forewing swept (+ forward) and both twisted about their span (+ leading edge up). */
  fore: [number, number];
  hind: [number, number];
  sweep: [number, number];
  twist: [number, number];
  /** The abdomen lifted (+) or hanging (-) at its base; the head turned (+ to its left) and nodded (+ up); the antennae spread (+ apart) and swept (+ back). */
  abdomen: number;
  look: number;
  nod: number;
  spread: number;
  swept: number;
  /** Where each leg's foot reaches, in the body's rest frame (its units): left mid, left hind, right mid, right hind. */
  feet: [P3, P3, P3, P3];
  /** The skis, when worn (Ski in owlPose's turn order: roll, pitch, edge, then yaw about the ski's normal), left then right. */
  skis: [Ski, Ski];
  worn: boolean;
  shadow: number;
}

const p3 = (): P3 => ({ x: 0, y: 0, z: 0 });
const ski = (): Ski => ({ x: 0, y: 0, z: 0, roll: 0, pitch: 0, edge: 0, yaw: 0 });
export const butterflyPose = (): ButterflyPose => ({
  at: p3(), pitch: 0, roll: 0, fore: [0, 0], hind: [0, 0], sweep: [0, 0], twist: [0, 0], abdomen: 0, look: 0, nod: 0, spread: 0, swept: 0,
  feet: [p3(), p3(), p3(), p3()], skis: [ski(), ski()], worn: false, shadow: 1,
});

/** The flutter's clock: the beat's phase, bursts of beats and short glides (`seg`, `t`), and how far into a glide it is. */
export interface Flutter { phase: number; seg: number; t: number; glide: number; hop: number }
export const flutter = (): Flutter => ({ phase: 0, seg: 0, t: 0, glide: 0, hop: 0 });

const TAU = Math.PI * 2;
const unit = (v: number) => Math.max(0, Math.min(1, v));
/** A fixed pseudo-random 0..1 for an integer: the bursts' lengths vary, but the same every run. */
const rnd = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const ease = (t: number) => { const u = unit(t); return u * u * (3 - 2 * u); };
/** Even segments are bursts of beats, odd ones glides (flying) or the pause between hops (on the ground). */
function segment(seg: number, grounded: boolean, hz: number): number {
  if (seg % 2 === 0) return (grounded ? 2 : 3 + Math.floor(rnd(seg) * 3)) / hz;
  return grounded ? 0.16 + 0.08 * rnd(seg) : 0.32 + 0.36 * rnd(seg);
}

/**
 * Moves the flutter on by `seconds`: the beat always turns at its rate (so nothing jumps), and the
 * glide weight eases towards each segment's (bursts beat, glides hold the wings in a V), so the
 * same time in any number of frames ends in the same place, give or take the easing's rounding.
 */
export function stepFlutter(f: Flutter, m: AvatarMotion, seconds: number): Flutter {
  const dt = Math.max(0, Math.min(0.1, seconds)), hz = m.fast ? BEAT_FAST_HZ : BEAT_HZ;
  f.phase = (f.phase + dt * TAU * hz) % TAU;
  f.t += dt;
  for (let guard = 0; guard < 8 && f.t >= segment(f.seg, m.grounded, hz); guard++) { f.t -= segment(f.seg, m.grounded, hz); f.seg++; }
  const gliding = f.seg % 2 === 1;
  f.glide += (Number(gliding) - f.glide) * (1 - Math.exp(-dt / 0.09));
  // One hop per burst over the ground: up through the burst, down in the pause.
  f.hop = !gliding && m.grounded ? Math.sin(Math.PI * unit(f.t / segment(f.seg, true, hz))) : f.hop * Math.exp(-dt / 0.08);
  return f;
}

/** The beat's raise at this phase: a quick downstroke (45% of the beat) and a slower upstroke. */
export function beat(phase: number): number {
  const u = ((phase / TAU) % 1 + 1) % 1, w = u < 0.45 ? 0.5 * u / 0.45 : 0.5 + 0.5 * (u - 0.45) / 0.55;
  return (BEAT_UP + BEAT_DOWN) / 2 + (BEAT_UP - BEAT_DOWN) / 2 * Math.cos(TAU * w);
}
/** How open the wings are on the chair over its cycle (0 closed, 1 open). */
export function perchOpen(seconds: number): number {
  const [a, b, c, d] = PERCH, t = ((seconds % (a + b + c + d)) + (a + b + c + d)) % (a + b + c + d);
  return t < a ? 0 : t < a + b ? ease((t - a) / b) : t < a + b + c ? 1 : 1 - ease((t - a - b - c) / d);
}

/** Rotates v by Rz(a)·Rx(b)·Rz(c)·Ry(yaw) in place: owlPose's turn for a foot and its ski. */
function turn(v: P3, a: number, b: number, c: number, yaw: number): P3 {
  let x = v.x, y = v.y, z = v.z;
  const x1 = x * Math.cos(yaw) + z * Math.sin(yaw); z = -x * Math.sin(yaw) + z * Math.cos(yaw); x = x1;
  const x2 = x * Math.cos(c) - y * Math.sin(c); y = x * Math.sin(c) + y * Math.cos(c); x = x2;
  const y2 = y * Math.cos(b) - z * Math.sin(b); z = y * Math.sin(b) + z * Math.cos(b); y = y2;
  v.x = x * Math.cos(a) - y * Math.sin(a); v.y = x * Math.sin(a) + y * Math.cos(a); v.z = z;
  return v;
}
/** A point of the root frame into the body's rest frame, the body at `at` turned Rz(roll)·Rx(pitch). */
function toBody(out: P3, x: number, y: number, z: number, at: P3, pitch: number, roll: number): P3 {
  let px = x - at.x, py = y - at.y;
  const pz = z - at.z;
  const cr = Math.cos(-roll), sr = Math.sin(-roll);
  const rx = px * cr - py * sr; py = px * sr + py * cr; px = rx;
  const cp = Math.cos(-pitch), sp = Math.sin(-pitch);
  out.x = px; out.y = py * cp - pz * sp; out.z = py * sp + pz * cp;
  return out;
}

const v = p3(), seatSki: readonly [Ski, Ski] = [ski(), ski()], foot = p3();
const FLY_FOOT: readonly [P3, P3] = [p3(), p3()];
// Flying, each leg is drawn up and back under the body, as a butterfly carries them.
for (let k = 0; k < 2; k++) {
  const r = LEG_ROOT[k]!, f = LEG_FOOT[k]!, F = FLY_FOOT[k]!;
  F.x = r[0] + 0.5 * (f[0] - r[0]); F.y = r[1] - 0.06; F.z = r[2] + 0.05 + 0.4 * (f[2] - r[2]) + 0.05 * k;
}

/**
 * The butterfly's pose: flight (fluttering in bursts with glides, hopping low over the ground,
 * basking with slow beats when still), perched on the chair (`m.sit`) or standing on the skis
 * (`m.ski`), blended by those weights as owlPose blends the eagle's. `owl` is the eagle's pose this
 * frame (Player always works it out): its skis, its seated look and sway (the bench's too), its shadow.
 */
export function poseButterfly(out: ButterflyPose, f: Flutter, m: AvatarMotion, owl: OwlPose): ButterflyPose {
  let ws = unit(m.sit), wk = unit(m.ski);
  if (ws + wk > 1) { const s = ws + wk; ws /= s; wk /= s; }
  const wf = 1 - ws - wk, t = m.seconds, still = unit(m.still), moving = unit(m.moving);
  // Flying: the beat, eased into the glide's V and, still, into a slow bask (open and close).
  const g = unit(f.glide), active = 1 - still;
  const bask = 0.76 + 0.7 * Math.cos(TAU * t / BASK_S);
  const air = (phase: number) => beat(phase) * (1 - g) + GLIDE_RAISE * g;
  const flyFore = air(f.phase) * active + bask * still, flyHind = (air(f.phase - HIND_LAG) * HIND_SHARE + 0.02) * active + (bask - 0.02) * still;
  // The outer wing beats a little wider in a turn (a positive bank rolls the right wing down: the left is outer).
  const lean = Math.max(-0.6, Math.min(0.6, m.bank)) * active * (1 - g);
  // On the chair: basking, slowly open and closed; on the skis held up in a V for balance, beating
  // once with each push of the legs, tipped against the lean, spread wide as an air brake in a skid.
  const open = perchOpen(t);
  const perched = CLOSED + (0.06 - CLOSED) * open;
  const pushing = unit(m.push), row = pushing * (0.5 - 0.5 * Math.cos(2 * m.stride));
  const skid = unit(Math.abs(Math.sin(m.skid)) * 1.4), standStill = unit(m.standStill);
  const skiRaise = (0.9 - 0.95 * row) * (1 - skid) + 0.12 * skid;
  const skiWing = skiRaise * (1 - standStill) + (0.76 + 0.7 * Math.cos(TAU * t / BASK_S)) * standStill;
  const skiLean = Math.max(-0.85, Math.min(0.85, m.skiRoll));
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const outer = 1 - side * lean * 0.45;
    const fw = flyFore * (flyFore > GLIDE_RAISE ? 1 : outer), hw = flyHind * (flyHind > GLIDE_RAISE ? 1 : outer);
    // The body leans by -min(lean, SKI_LEAN_MOST) in the world, which lowers the wing on the inside of
    // the turn by as much: it is raised against it, and never further down than SKI_WING_LOWEST.
    const tilt = side * skiLean * 0.35, floor = SKI_WING_LOWEST + side * Math.max(-SKI_LEAN_MOST, Math.min(SKI_LEAN_MOST, m.skiRoll));
    out.fore[i] = wf * fw + ws * perched + wk * Math.max(floor, skiWing + tilt);
    out.hind[i] = wf * hw + ws * (perched - 0.02) + wk * Math.max(floor, skiWing - 0.02 + tilt);
    // Closed, the forewing slides back between the hindwings; beating, it sweeps forward on the
    // downstroke; skidding, both reach forward to brake.
    const closed = unit((out.fore[i]! - 1.1) / (CLOSED - 1.1));
    out.sweep[i] = TUCK_SWEEP * closed + wf * active * (1 - g) * 0.1 * Math.cos(f.phase) + wk * 0.25 * skid;
    out.twist[i] = wf * active * (1 - g) * 0.28 * Math.sin(f.phase) + wk * 0.12 * skid;
  }
  // The body: pitched nose-up in flight, rising on each downstroke, hopping over the ground; level
  // and swaying a little on the chair; on the skis a touch nose-up.
  const rise = (BEAT_UP + BEAT_DOWN) / 2 - beat(f.phase);
  const flyBob = active * ((1 - g) * 0.022 * rise + (m.grounded ? HOP * f.hop - HOP * 0.4 : 0)) + still * 0.018 * Math.sin(TAU * t / BASK_S + 1.2);
  const flyPitch = (FLY_PITCH - 0.12 * moving) * active + 0.14 * still + active * (1 - g) * 0.08 * rise;
  // The skis: as the eagle wears them on the snow; riding, lying on the seat below it.
  const hung = ws * Number(m.worn > 0.01), tk = hung + wk > 0 ? hung / (hung + wk) : 0;
  for (let i = 0; i < 2; i++) {
    const L = owl.legs[i]!, s = out.skis[i]!, h = seatSki[i]!, side = i ? 1 : -1;
    h.x = side * SKI_GAUGE * 0.8; h.y = -SIT_HEIGHT + SKI_THICK; h.z = SEAT_SKI_BACK; h.roll = 0; h.pitch = 0; h.edge = 0; h.yaw = 0;
    s.x = L.ski.x + (h.x - L.ski.x) * tk; s.y = L.ski.y + (h.y - L.ski.y) * tk; s.z = L.ski.z + (h.z - L.ski.z) * tk;
    s.roll = L.skiRoll * (1 - tk); s.pitch = L.skiPitch * (1 - tk); s.edge = L.skiEdge * (1 - tk); s.yaw = L.skiYaw * (1 - tk);
  }
  out.worn = owl.skis;
  const skisTop = (out.skis[0].y + out.skis[1].y) / 2 + PLATE;
  // Seated: on the chair's rail (`m.rail`), or on a bench's seat.
  const rail = unit(m.rail);
  const seatY = (-SIT_HEIGHT + STAND * 0.96) * (1 - rail) + (RAIL_UP + ON_RAIL) * rail, seatZ = SEAT_BACK * (1 - rail) + RAIL_BACK * rail;
  out.at.x = 0;
  out.at.y = wf * flyBob + ws * seatY + wk * (skisTop + STAND * 0.92);
  out.at.z = ws * seatZ + wk * 0.01;
  out.pitch = wf * flyPitch + ws * 0.06 + wk * (0.08 + 0.1 * row);
  out.roll = ws * owl.roll * 0.6 + wk * (m.skiRoll - Math.max(-SKI_LEAN_MOST, Math.min(SKI_LEAN_MOST, m.skiRoll)));
  out.abdomen = wf * (-0.1 + 0.05 * rise * active * (1 - g)) + ws * 0.04 + wk * 0.02;
  out.look = owl.look * 0.6 * (ws + wk);
  out.nod = -out.pitch * 0.4 + 0.08 * Math.sin(t * 0.7) * ws;
  out.spread = 0.04 * Math.sin(t * 1.3) + 0.06 * still;
  out.swept = 0.18 * moving * active * wf + 0.1 * skid * wk;
  // The feet: tucked up flying; on the seat or on the skis' plates, reached from wherever the body is.
  for (let k = 0; k < 4; k++) {
    const i = k < 2 ? 0 : 1, leg = k % 2, side = i ? 1 : -1, F = out.feet[k]!, rest = LEG_FOOT[leg]!;
    const fly = FLY_FOOT[leg]!;
    // On a bench: where it stands at rest, on the seat. On the chair's rail: splayed along its top, just either side of it.
    const fx = side * (rest[0] * (1 - rail) + (leg ? 0.13 : 0.15) * rail);
    const fy = -SIT_HEIGHT * (1 - rail) + RAIL_UP * rail, fz = (rest[2] + SEAT_BACK) * (1 - rail) + (RAIL_BACK + (leg ? 0.02 : -0.02)) * rail;
    toBody(foot, fx, fy, fz, out.at, out.pitch, out.roll);
    const sx = foot.x, sy = foot.y, sz = foot.z;
    // On its skis: on the binding's plate, ahead of or behind the binding's middle.
    const S = out.skis[i]!;
    v.x = 0; v.y = PLATE; v.z = ON_SKI[leg]!;
    turn(v, S.roll, S.pitch, S.edge, S.yaw);
    toBody(foot, S.x + v.x, S.y + v.y, S.z + v.z, out.at, out.pitch, out.roll);
    F.x = wf * side * fly.x + ws * sx + wk * foot.x;
    F.y = wf * fly.y + ws * sy + wk * foot.y;
    F.z = wf * fly.z + ws * sz + wk * foot.z;
  }
  out.shadow = owl.shadow;
  return out;
}
