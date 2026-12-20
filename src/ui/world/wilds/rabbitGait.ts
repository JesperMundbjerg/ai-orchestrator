// How the European rabbit moves (models/rabbit.glb, from scripts/blender/cervid.py on the cervids'
// rig: its paws carry the hoof bones' names, its long hind feet the hind cannons'). Pure, like
// cervidGait.ts: given the rig's rest joints it poses every bone for a clip and a phase, and herd.ts
// bakes those poses once into the same texture.
//
// The clips keep the cervids' names, played the rabbit's way:
// - walk: the slow hop. The hind feet land together and stay while the forepaws reach ahead one after
//   the other; then the hind feet push off, heels rising, and hop up behind the forepaws.
// - run: the bound when fleeing. The forepaws land one after the other, the back gathers and the hind
//   feet land together ahead of them, then drive the body out at full stretch; ears back, scut up.
// - graze: nibbling, crouched, the mouth to the grass, lifting the head now and then to chew and look.
// - stand: sitting up on the haunches to look about, then washing the face with both forepaws.
// The rest pose is the crouch. Planted paws stay put while the cycle advances by distance walked.
//
// Angles in the side plane are in (z, y) with z forward: positive turns the nose up.
import { Quaternion, Vector3 } from "three";
import { reach, type Clip, type Pose, type Rest } from "./cervidGait.ts";

/** Frames baked per clip, and the loop lengths (s) of the clips driven by time. */
export const RABBIT_FRAMES: Readonly<Record<Clip, number>> = { walk: 24, run: 20, graze: 96, stand: 96 };
export const RABBIT_LOOP: Readonly<Record<"graze" | "stand", number>> = { graze: 6, stand: 8 };
/** The nose's reach from the head joint, as a share of the shoulder height (the model's head). */
const NOSE = 0.45;

type V2 = [number, number];
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0);
const side = (v: Vector3): V2 => [v.z, v.y];
const angle = (v: V2) => Math.atan2(v[1], v[0]);
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const len = (v: V2) => Math.hypot(v[0], v[1]);
const turn2 = (v: V2, t: number): V2 => [v[0] * Math.cos(t) - v[1] * Math.sin(t), v[0] * Math.sin(t) + v[1] * Math.cos(t)];
const about = (p: V2, pivot: V2, t: number) => add(pivot, turn2(sub(p, pivot), t));
const polar = (a: number, l: number): V2 => [Math.cos(a) * l, Math.sin(a) * l];
const lerp2 = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const ease = (u: number) => { const c = Math.min(1, Math.max(0, u)); return c * c * (3 - 2 * c); };
const wrap = (x: number) => x - Math.floor(x);
/** 0 outside a..b, rising and falling smoothly inside. */
const bump = (u: number, a: number, b: number) => (u <= a || u >= b ? 0 : Math.sin(Math.PI * (u - a) / (b - a)) ** 2);
const sideOf = (root: V2, mid: V2, end: V2) => Math.sign((end[0] - root[0]) * (mid[1] - root[1]) - (end[1] - root[1]) * (mid[0] - root[0])) || 1;

/** Shoulder height: the top of the shoulder blade. */
const height = (rest: Rest) => rest.head.scapula_R!.y;

/** A hop or a bound: ground per cycle (m), and for each pair of feet when they land and how long they stay. */
export interface Hop {
  stride: number;
  /** Touchdowns (share of the cycle) and the share planted, forepaws and hind feet. */
  lf: number; rf: number; lh: number; rh: number; standF: number; standH: number;
  /** Where each pair plants, forward of rest at mid-stance (m), and how high it lifts in the air. */
  aheadF: number; aheadH: number; liftF: number; liftH: number;
  /** How far the heels rise pushing off (rad), and the hind feet's trail behind after it (share of stride). */
  heel: number; trail: number;
}

/** The slow hop and the bound, scaled by the shoulder height. */
export function hop(clip: "walk" | "run", h: number): Hop {
  if (clip === "walk") return { stride: 1.6 * h, lf: 0.5, rf: 0.58, lh: 0, rh: 0.02, standF: 0.46, standH: 0.66, aheadF: -0.08 * h, aheadH: 0.06 * h, liftF: 0.26 * h, liftH: 0.22 * h, heel: 0.75, trail: 0 };
  return { stride: 6.5 * h, lf: 0, rf: 0.07, lh: 0.42, rh: 0.45, standF: 0.22, standH: 0.24, aheadF: 0.05 * h, aheadH: 1.1 * h, liftF: 0.32 * h, liftH: 0.4 * h, heel: 1.05, trail: 0.06 };
}
/** Ground covered per cycle of a moving clip. */
export const rabbitStride = (clip: "walk" | "run", h: number) => hop(clip, h).stride;

interface Foot { dz: number; lift: number; swing: number }
/** A foot's place at its own phase: planted and sliding back under the body, then lifted forward. */
function footPath(g: Hop, phase: number, front: boolean): Foot {
  const stand = front ? g.standF : g.standH, s = g.stride * stand, ahead = front ? g.aheadF : g.aheadH;
  if (phase < stand) return { dz: ahead + s / 2 - s * (phase / stand), lift: 0, swing: -1 };
  const u = (phase - stand) / (1 - stand);
  const trail = front ? 0 : g.trail * g.stride * Math.sin(Math.PI * Math.min(1, u * 1.6));
  return { dz: ahead - s / 2 + s * ease(u) - trail, lift: (front ? g.liftF : g.liftH) * Math.pow(Math.sin(Math.PI * u), 0.7), swing: u };
}

interface Body {
  shift: V2; hips: number; chest: number; neck: [number, number, number]; yaw: number; tail: number;
  /** Ears: how far each lies back from upright, beyond keeping upright as the head bows or lifts (rad),
   * and how far each turns its opening out, right and left. */
  ears: [number, number]; earTurn: [number, number];
}
/** A forepaw either planted (`foot`) or held: the carpus at `wrist` with the paw hanging at `hang` (rad). */
interface Paw { foot?: Foot; wrist?: V2; hang?: number; held?: number }
/** A hind foot: the ball of the foot's place and how far the heel is raised about it (rad). */
interface Hind { foot: Foot; heel: number }

const restBody = (): Body => ({ shift: [0, 0], hips: 0, chest: 0, neck: [0, 0, 0], yaw: 0, tail: 0, ears: [0, 0], earTurn: [0, 0] });

/** The side-plane joints that the body's turn and shift put where they are. */
function frame(rest: Rest, b: Body) {
  const pivot = side(rest.head.body!);
  const at = (name: string, t: number) => add(about(side(rest.head[name]!), pivot, t), b.shift);
  return { pivot, at };
}

/** Where the nose is, for a body and neck: the neck joints follow the chest, then each bends. */
export function noseOf(rest: Rest, b: Body): V2 {
  const { at } = frame(rest, b);
  const n1 = at("neck1", b.chest), n10 = side(rest.head.neck1!), n20 = side(rest.head.neck2!), hd0 = side(rest.head.head!);
  const a1 = b.chest + b.neck[0], a2 = a1 + b.neck[1], a3 = a2 + b.neck[2];
  const n2 = add(n1, turn2(sub(n20, n10), a1));
  const hd = add(n2, turn2(sub(hd0, n20), a2));
  return add(hd, turn2(polar(angle(side(rest.dir.head!)), NOSE * height(rest)), a3));
}

function legs(rest: Rest, b: Body, paws: Record<"L" | "R", Paw>, hinds: Record<"L" | "R", Hind>, out: Map<string, number>) {
  const { at } = frame(rest, b);
  for (const s of ["L", "R"] as const) {
    // Foreleg: the shoulder blade rides the chest; humerus and radius reach the carpus.
    const sc0 = side(rest.head[`scapula_${s}`]!), s0 = side(rest.head[`humerus_${s}`]!), e0 = side(rest.head[`radius_${s}`]!);
    const k0 = side(rest.head[`cannon_f_${s}`]!), f0 = side(rest.head[`hoof_f_${s}`]!);
    const cannonRest = angle(sub(f0, k0)), cannonLen = len(sub(f0, k0));
    const sc = at(`scapula_${s}`, b.chest);
    const paw = paws[s];
    let K: V2, cannon: number, toes: number, scapula: number;
    if (paw.foot) {
      const foot = paw.foot;
      const F: V2 = [f0[0] + foot.dz, f0[1] + foot.lift];
      const lineRest = angle(sub(f0, sc0)), line = angle(sub(F, sc));
      scapula = b.chest + (line - lineRest) * 0.5;
      const S = add(sc, turn2(sub(s0, sc0), scapula));
      const fold = foot.swing < 0 ? 0 : -0.9 * Math.sin(Math.PI * foot.swing);
      cannon = cannonRest + (angle(sub(F, S)) - angle(sub(f0, s0))) * 0.6 + fold;
      K = sub(F, polar(cannon, cannonLen));
      // The toes flat while planted, coming into line with the paw as it leaves the ground.
      toes = foot.swing < 0 ? 0 : (cannon - cannonRest) * ease(foot.swing / 0.25) - 0.6 * Math.sin(Math.PI * foot.swing);
    } else {
      scapula = b.chest + (paw.held ?? 0);
      K = paw.wrist!;
      cannon = paw.hang!;
      toes = cannon - cannonRest + 0.35;
    }
    const S = add(sc, turn2(sub(s0, sc0), scapula));
    const E = reach(S, K, len(sub(e0, s0)), len(sub(k0, e0)), sideOf(s0, e0, k0));
    out.set(`scapula_${s}`, scapula);
    out.set(`humerus_${s}`, angle(sub(E, S)) - angle(sub(e0, s0)));
    out.set(`radius_${s}`, angle(sub(K, E)) - angle(sub(k0, e0)));
    out.set(`cannon_f_${s}`, cannon - cannonRest);
    out.set(`hoof_f_${s}`, toes);
    // Hind leg: the long foot turns about its ball, raising the heel; femur and tibia reach the heel.
    const h0 = side(rest.head[`femur_${s}`]!), st0 = side(rest.head[`tibia_${s}`]!), hk0 = side(rest.head[`cannon_h_${s}`]!), fh0 = side(rest.head[`hoof_h_${s}`]!);
    const hind = hinds[s];
    const hip = at(`femur_${s}`, b.hips);
    const B: V2 = [fh0[0] + hind.foot.dz, fh0[1] + hind.foot.lift];
    const footRest = angle(sub(fh0, hk0)), footLen = len(sub(fh0, hk0));
    const foot = footRest - hind.heel;
    const Hk = sub(B, polar(foot, footLen));
    const St = reach(hip, Hk, len(sub(st0, h0)), len(sub(hk0, st0)), sideOf(h0, st0, hk0));
    out.set(`femur_${s}`, angle(sub(St, hip)) - angle(sub(st0, h0)));
    out.set(`tibia_${s}`, angle(sub(Hk, St)) - angle(sub(hk0, st0)));
    out.set(`cannon_h_${s}`, foot - footRest);
    // The toes lie flat while planted; leaving the ground they come into line with the foot (at once
    // they would dig in), trail so through the air, then reach to land.
    const swing = hind.foot.swing;
    out.set(`hoof_h_${s}`, swing < 0 ? 0 : (foot - footRest) * ease(swing / 0.25) * (1 - ease(swing * 1.4 - 0.4)));
  }
}

function assemble(b: Body, angles: Map<string, number>, out: Pose): Pose {
  const pitch = (bone: string, a: number) => {
    const q = out.turn.get(bone) ?? new Quaternion();
    out.turn.set(bone, q.setFromAxisAngle(X, -a));
    return q;
  };
  pitch("body", 0);
  pitch("hips", b.hips);
  pitch("chest", b.chest);
  const yaw = new Quaternion();
  const n1 = pitch("neck1", b.chest + b.neck[0]);
  yaw.setFromAxisAngle(Y, b.yaw * 0.35); n1.premultiply(yaw);
  const n2 = pitch("neck2", b.chest + b.neck[0] + b.neck[1]);
  yaw.setFromAxisAngle(Y, b.yaw * 0.7); n2.premultiply(yaw);
  const head = pitch("head", b.chest + b.neck[0] + b.neck[1] + b.neck[2]);
  yaw.setFromAxisAngle(Y, b.yaw); head.premultiply(yaw);
  pitch("tail", b.hips + b.tail);
  const turn = new Quaternion();
  (["R", "L"] as const).forEach((s, i) => {
    const sign = s === "R" ? 1 : -1;
    // An ear pitches forward or back, and turns its opening outward about its own upright.
    const ear = out.turn.get(`ear_${s}`) ?? new Quaternion();
    ear.setFromAxisAngle(X, -b.ears[i]!);
    turn.setFromAxisAngle(Y, -sign * b.earTurn[i]!);
    out.turn.set(`ear_${s}`, ear.premultiply(turn).premultiply(head));
    out.turn.set(`antler_${s}`, (out.turn.get(`antler_${s}`) ?? new Quaternion()).copy(head));
    for (const leg of ["scapula", "humerus", "radius", "cannon_f", "hoof_f", "femur", "tibia", "cannon_h", "hoof_h"]) {
      const name = `${leg}_${s}`;
      pitch(name, angles.get(name)!);
    }
  });
  out.shift.set(0, b.shift[1], b.shift[0]);
  return out;
}

/** How far to lower the neck (rad) to bring the nose to `y`, crouched with the chest at `chest`. */
export function nibble(rest: Rest, chest: number, y: number): number {
  // The head carried high, the bend comes nearly all from the base of the neck: bent further than
  // 1.5 rad the nose would curl in under the chin rather than go lower.
  let lo = 0, hi = 1.5;
  const b = restBody();
  b.chest = chest;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    b.neck = [-0.9 * mid, -0.1 * mid, 0];
    if (noseOf(rest, b)[1] > y) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The pose of a clip at `t` (share of the cycle or loop). Writes into `out` and returns it. */
export function rabbitPose(rest: Rest, clip: Clip, t: number, out: Pose = { turn: new Map(), shift: new Vector3() }): Pose {
  const h = height(rest), b = restBody(), angles = new Map<string, number>(), u = wrap(t), T = 2 * Math.PI * u;
  const still: Foot = { dz: 0, lift: 0, swing: -1 };
  const paws: Record<"L" | "R", Paw> = { L: { foot: still }, R: { foot: still } };
  const hinds: Record<"L" | "R", Hind> = { L: { foot: still, heel: 0 }, R: { foot: still, heel: 0 } };
  b.ears = [0.1, 0.1];
  if (clip === "walk" || clip === "run") {
    const g = hop(clip, h), run = clip === "run";
    paws.L.foot = footPath(g, wrap(u - g.lf), true);
    paws.R.foot = footPath(g, wrap(u - g.rf), true);
    for (const [s, at] of [["L", g.lh], ["R", g.rh]] as const) {
      const p = wrap(u - at), foot = footPath(g, p, false);
      // The heel rises through the push-off at the end of stance, and lowers again through the air.
      const heel = p < g.standH ? g.heel * ease((p / g.standH - 0.45) / 0.55) : g.heel * (1 - ease((p - g.standH) / (1 - g.standH) * 1.25));
      hinds[s] = { foot, heel };
    }
    // The back gathers as the hind feet come forward and stretches as they drive back.
    const hindP = wrap(u - g.lh), gather = hindP < g.standH ? 1 - ease(hindP / g.standH) : ease((hindP - g.standH) / (1 - g.standH));
    const stretch = 1 - gather;
    if (run) {
      b.hips = 0.42 * gather - 0.3 * stretch;
      b.chest = -0.12 * gather + 0.16 * stretch;
      b.shift = [0.04 * h * Math.sin(T - 0.6), 0.16 * h * (bump(u, 0.08, 0.42) * 0.8 + bump(u, 0.62, 1.0))];
      b.ears = [0.8, 0.8];
      b.earTurn = [0.15, 0.15];
      b.tail = 0.75;
    } else {
      b.hips = 0.14 * gather - 0.1 * stretch;
      b.chest = -0.04 * gather + 0.08 * stretch;
      b.shift = [0.02 * h * Math.sin(T - 1.2), 0.04 * h * bump(u, 0.62, 1.0)];
      b.ears = [0.1 + 0.06 * Math.sin(T + 1), 0.1 + 0.06 * Math.sin(T + 1.3)];
      b.tail = 0.15;
    }
    // The head stays steady over the moving back.
    b.neck = [-0.6 * b.chest - (run ? 0.12 : 0), -0.25 * b.chest + (run ? 0.05 : 0), -0.1 * b.chest + 0.03 * Math.sin(2 * T)];
  } else if (clip === "graze") {
    // Nibbling: forelegs bent a little so the chest dips, mouth to the grass, chewing; between
    // 40 and 62 per cent of the loop the head comes up to chew and look round.
    const up = bump(u, 0.38, 0.64) ** 0.5;
    b.chest = -0.25 * (1 - up);
    b.shift = [0, -0.02 * h * (1 - up)];
    const a = nibble(rest, b.chest, 0.022 * h / 0.175);
    const chew = 0.035 * Math.sin(2 * Math.PI * 12 * u);
    const down = a * (1 - up);
    b.neck = [-0.9 * down, -0.1 * down, chew];
    b.yaw = 0.15 * Math.sin(T) + 0.35 * up * Math.sin(2 * T);
    b.ears = [0.1 + 0.5 * bump(u, 0.15, 0.3), 0.1 + 0.4 * bump(u, 0.72, 0.86)];
    b.earTurn = [0.4 * bump(u, 0.45, 0.6), 0.5 * bump(u, 0.5, 0.62)];
    b.tail = 0.05;
  } else {
    // Sitting up, then grooming. `up` is how far the body has risen onto the haunches.
    // Up by 12 per cent of the loop, a little lower to wash from 40, back down from 86.
    const sit = ease(u / 0.12) * (1 - 0.3 * ease((u - 0.4) / 0.08)) * (1 - ease((u - 0.86) / 0.14));
    // Tall: the back nearly upright over the haunches, not hunched.
    b.chest = 1.15 * sit;
    b.hips = 0.62 * sit;
    // The haunches stay where they sat, a little higher as the body comes up.
    const { at } = frame(rest, { ...restBody(), hips: b.hips });
    const hip0 = side(rest.head.femur_R!), hipNow = at("femur_R", b.hips);
    b.shift = [hip0[0] - hipNow[0] - 0.01 * sit, hip0[1] - hipNow[1] + 0.045 * h * sit];
    const groom = ease((u - 0.48) / 0.04) * (1 - ease((u - 0.82) / 0.04));
    const strokes = 0.5 - 0.5 * Math.cos(2 * Math.PI * 5 * ease((u - 0.48) / 0.36));
    const scan = (1 - groom) * ease((u - 0.1) / 0.06) * (1 - ease((u - 0.4) / 0.06));
    b.yaw = scan * (0.55 * Math.sin(2 * Math.PI * 2 * u) + 0.15 * Math.sin(2 * Math.PI * 5 * u));
    // The head kept level as the body rises; bowed into the paws while washing.
    b.neck = [-0.5 * b.chest, -0.32 * b.chest, -0.1 * b.chest + 0.12 * sit * (1 - groom) - groom * (0.35 + 0.15 * strokes)];
    b.ears = [0.05 - 0.2 * scan + 0.35 * groom, 0.05 - 0.2 * scan + 0.45 * groom];
    b.earTurn = [scan * 0.35 * Math.max(0, Math.sin(2 * Math.PI * 3 * u)), scan * 0.35 * Math.max(0, Math.sin(2 * Math.PI * 3 * u + 2))];
    b.tail = 0.1 * sit;
    // Forepaws: lifted off the ground as the body rises, held under the chest; washing, both come up
    // to the muzzle and stroke up over the face.
    if (sit > 0.02) {
      const nose = noseOf(rest, b);
      const sc = frame(rest, b).at("scapula_R", b.chest);
      const k0 = side(rest.head.cannon_f_R!), f0 = side(rest.head.hoof_f_R!), cannonRest = angle(sub(f0, k0));
      const heldAt: V2 = add(sc, turn2([0.055 * h / 0.155, -0.09 * h / 0.155], b.chest * 0.55));
      const face: V2 = add(nose, [-0.012 * h / 0.155, -0.008 * h / 0.155 + 0.03 * h / 0.155 * strokes]);
      const wrist = lerp2(lerp2(k0, heldAt, ease(sit / 0.6)), face, groom);
      const hang = cannonRest + (-Math.PI / 2 - 0.25 - cannonRest) * ease(sit / 0.5) + groom * (0.9 + 0.3 * strokes);
      for (const s of ["L", "R"] as const) paws[s] = { wrist, hang, held: 0.2 * sit };
    }
  }
  // The ears stay up whichever way the head turns: they take back most of its bow or lift.
  const bow = b.chest + b.neck[0] + b.neck[1] + b.neck[2];
  b.ears = [b.ears[0] - 0.85 * bow, b.ears[1] - 0.85 * bow];
  legs(rest, b, paws, hinds, angles);
  return assemble(b, angles, out);
}
