// How a cervid moves (red deer and moose, models/deer.glb and models/moose.glb, both from
// scripts/blender/cervid.py on one rig). Pure: no React, no loading, no clock. Given the rig's rest
// joints it poses every bone for a clip and a phase; herd.ts bakes those poses once into a texture.
//
// The legs are solved, not keyframed: each fetlock follows a stride (planted and sliding back under
// the body in stance, lifted forward in swing), its cannon bone held at an angle, and the two upper
// bones reach it by two-bone IK in the animal's side plane. So planted hooves stay put on the ground
// for the stride length `stride` gives, and the runtime advances the cycle by distance walked.
//
// Angles in the side plane are in (z, y) with z forward: positive turns the nose up. A bone's pose
// is its rotation from rest in the animal's own axes (X right, Y up, Z forward), whole: cervidRig.ts
// turns that into local transforms.
import { Quaternion, Vector3 } from "three";

export type Clip = "walk" | "run" | "graze" | "stand";
/** The animals on the cervids' rig; the rabbit moves by rabbitGait.ts (cervidRig.ts picks). */
export type Kind = "deer" | "moose" | "rabbit";
export const CLIPS: readonly Clip[] = ["walk", "run", "graze", "stand"];
/** Frames baked per clip (the cycle or the loop), and the loop length of the clips driven by time. */
export const FRAMES: Readonly<Record<Clip, number>> = { walk: 24, run: 20, graze: 48, stand: 48 };
export const LOOP_SECONDS: Readonly<Record<"graze" | "stand", number>> = { graze: 5, stand: 6 };

const SIDES = ["L", "R"] as const;
const LEGS = ["scapula", "humerus", "radius", "cannon_f", "hoof_f", "femur", "tibia", "cannon_h", "hoof_h"] as const;
/** Every bone the runtime drives, by name: what each model must have (test/cervid-model.test.ts). */
export const BONES: readonly string[] = [
  "body", "hips", "chest", "neck1", "neck2", "head", "tail",
  ...SIDES.flatMap((s) => ["ear", "antler", ...LEGS].map((b) => `${b}_${s}`)),
];
export const ANTLERS: readonly string[] = ["antler_L", "antler_R"];

type V2 = [number, number];
/** The rig at rest, in the animal's frame: each bone's head (joint) and the way it points. */
export interface Rest { head: Record<string, Vector3>; dir: Record<string, Vector3> }

export interface Gait {
  /** Ground covered per full cycle (m), and the share of it each hoof is planted. */
  stride: number; stance: number;
  /** When each hoof touches down, as a share of the cycle. */
  lf: number; rf: number; lh: number; rh: number;
  /** Swing: hoof lift (m) and how far the cannon bones fold (rad), front and hind. */
  liftF: number; liftH: number; foldF: number; foldH: number;
  /** Body: bob (m), pitch (rad), spine flex (rad), surge (m), and the neck's nod (rad). */
  bob: number; pitch: number; flex: number; nod: number;
  /** Twice per cycle (walk, trot) or once (gallop). */
  beats: 1 | 2;
}

/** Shoulder height: the top of the shoulder blade. */
export const height = (rest: Rest) => rest.head.scapula_R!.y;

/** The gaits: a four-beat walk for both; deer flee at a bounding gallop, moose at their long trot. */
export function gait(kind: Exclude<Kind, "rabbit">, clip: "walk" | "run", h: number): Gait {
  if (clip === "walk") return { stride: 1.1 * h, stance: 0.65, lh: 0, lf: 0.25, rh: 0.5, rf: 0.75, liftF: 0.1 * h, liftH: 0.07 * h, foldF: 1.0, foldH: 0.55, bob: 0.01 * h, pitch: 0, flex: 0, nod: 0.05, beats: 2 };
  if (kind === "moose") return { stride: 1.8 * h, stance: 0.42, lh: 0, rf: 0.02, rh: 0.5, lf: 0.52, liftF: 0.17 * h, liftH: 0.11 * h, foldF: 1.35, foldH: 0.7, bob: 0.018 * h, pitch: 0.015, flex: 0, nod: 0.03, beats: 2 };
  return { stride: 3.2 * h, stance: 0.3, rh: 0, lh: 0.08, lf: 0.42, rf: 0.52, liftF: 0.26 * h, liftH: 0.2 * h, foldF: 1.7, foldH: 1.0, bob: 0.06 * h, pitch: 0.1, flex: 0.14, nod: 0.12, beats: 1 };
}

/** Distance covered per full cycle of a moving clip (the runtime's phase advances by distance / stride). */
export const stride = (kind: Exclude<Kind, "rabbit">, clip: "walk" | "run", h: number) => gait(kind, clip, h).stride;

export interface Pose {
  /** Each bone's rotation from rest, in the animal's axes. */
  turn: Map<string, Quaternion>;
  /** The body bone's shift from rest, in the animal's frame. */
  shift: Vector3;
}

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const side = (v: Vector3): V2 => [v.z, v.y];
const angle = (v: V2) => Math.atan2(v[1], v[0]);
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const len = (v: V2) => Math.hypot(v[0], v[1]);
const turn2 = (v: V2, t: number): V2 => [v[0] * Math.cos(t) - v[1] * Math.sin(t), v[0] * Math.sin(t) + v[1] * Math.cos(t)];
const about = (p: V2, pivot: V2, t: number) => add(pivot, turn2(sub(p, pivot), t));
const polar = (a: number, l: number): V2 => [Math.cos(a) * l, Math.sin(a) * l];
const ease = (u: number) => u * u * (3 - 2 * u);
const wrap = (x: number) => x - Math.floor(x);

/**
 * Two-bone IK in the side plane: where the middle joint goes for a root, a target and the two
 * lengths, on the side `bend` (+1: left of root→target, -1: right). Out of reach, the limb straightens.
 */
export function reach(root: V2, target: V2, a: number, b: number, bend: number): V2 {
  const d = Math.min(Math.max(len(sub(target, root)), Math.abs(a - b) + 1e-6), a + b - 1e-6);
  const base = angle(sub(target, root));
  const inner = Math.acos(Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d))));
  return add(root, polar(base + bend * inner, a));
}
/** Which side of root→end the middle joint sits on: +1 left, -1 right. */
const sideOf = (root: V2, mid: V2, end: V2) => Math.sign((end[0] - root[0]) * (mid[1] - root[1]) - (end[1] - root[1]) * (mid[0] - root[0])) || 1;

/** Where a hoof's fetlock is, from rest, at a leg's own phase: planted and sliding back, then lifted forward. */
export function hoofPath(g: Gait, phase: number, front: boolean): { dz: number; lift: number; swing: number } {
  const s = g.stride * g.stance;
  if (phase < g.stance) return { dz: s / 2 - s * (phase / g.stance), lift: 0, swing: -1 };
  const u = (phase - g.stance) / (1 - g.stance);
  return { dz: -s / 2 + s * ease(u), lift: (front ? g.liftF : g.liftH) * Math.pow(Math.sin(Math.PI * u), 0.7), swing: u };
}

interface Body { shift: V2; pitch: number; hips: number; chest: number; neck: [number, number, number]; yaw: number; ears: number; tail: number; splay: number }

function legs(rest: Rest, b: Body, feet: Record<string, { dz: number; lift: number; swing: number }>, g: Gait | null, out: Map<string, number>) {
  const pivot = side(rest.head.body!);
  for (const s of SIDES) {
    // Front leg: shoulder blade swings with the leg; the cannon follows the leg's line in stance and
    // folds back in swing; humerus and radius reach the carpus.
    const sc0 = side(rest.head[`scapula_${s}`]!), s0 = side(rest.head[`humerus_${s}`]!), e0 = side(rest.head[`radius_${s}`]!);
    const k0 = side(rest.head[`cannon_f_${s}`]!), f0 = side(rest.head[`hoof_f_${s}`]!);
    const sc = add(about(sc0, pivot, b.chest), b.shift);
    const foot = feet[`f${s}`]!;
    const F: V2 = [f0[0] + foot.dz, f0[1] + foot.lift];
    const lineRest = angle(sub(f0, sc0)), line = angle(sub(F, sc));
    const scapula = b.chest + (line - lineRest) * 0.45;
    const S = add(sc, turn2(sub(s0, sc0), scapula));
    const fold = foot.swing < 0 || !g ? 0 : -g.foldF * Math.pow(Math.sin(Math.PI * foot.swing), 1.2);
    const cannonRest = angle(sub(f0, k0));
    const cannon = cannonRest + (angle(sub(F, S)) - angle(sub(f0, s0))) + fold;
    const K = sub(F, polar(cannon, len(sub(f0, k0))));
    const E = reach(S, K, len(sub(e0, s0)), len(sub(k0, e0)), sideOf(s0, e0, k0));
    out.set(`scapula_${s}`, scapula);
    out.set(`humerus_${s}`, angle(sub(E, S)) - angle(sub(e0, s0)));
    out.set(`radius_${s}`, angle(sub(K, E)) - angle(sub(k0, e0)));
    out.set(`cannon_f_${s}`, cannon - cannonRest);
    // The hoof stays flat while planted and curls back in swing.
    out.set(`hoof_f_${s}`, foot.swing < 0 || !g ? 0 : (cannon - cannonRest) - 0.9 * Math.sin(Math.PI * foot.swing));
    // Hind leg: hip on the pelvis; the cannon keeps to the leg's line, folding a little in swing
    // (the stifle and hock flex together); femur and tibia reach the hock.
    const h0 = side(rest.head[`femur_${s}`]!), st0 = side(rest.head[`tibia_${s}`]!), hk0 = side(rest.head[`cannon_h_${s}`]!), fh0 = side(rest.head[`hoof_h_${s}`]!);
    const hip = add(about(h0, pivot, b.hips), b.shift);
    const hind = feet[`h${s}`]!;
    const Fh: V2 = [fh0[0] + hind.dz, fh0[1] + hind.lift];
    const hcRest = angle(sub(fh0, hk0));
    const hfold = hind.swing < 0 || !g ? 0 : -g.foldH * Math.sin(Math.PI * hind.swing) * (1.15 - hind.swing);
    const hc = hcRest + (angle(sub(Fh, hip)) - angle(sub(fh0, h0))) * 0.8 + hfold;
    const Kh = sub(Fh, polar(hc, len(sub(fh0, hk0))));
    const St = reach(hip, Kh, len(sub(st0, h0)), len(sub(hk0, st0)), sideOf(h0, st0, hk0));
    out.set(`femur_${s}`, angle(sub(St, hip)) - angle(sub(st0, h0)));
    out.set(`tibia_${s}`, angle(sub(Kh, St)) - angle(sub(hk0, st0)));
    out.set(`cannon_h_${s}`, hc - hcRest);
    out.set(`hoof_h_${s}`, hind.swing < 0 || !g ? 0 : (hc - hcRest) - 0.8 * Math.sin(Math.PI * hind.swing));
  }
}

function assemble(b: Body, angles: Map<string, number>, out: Pose): Pose {
  const pitch = (bone: string, a: number) => {
    const q = out.turn.get(bone) ?? new Quaternion();
    out.turn.set(bone, q.setFromAxisAngle(X, -a));
    return q;
  };
  pitch("body", b.pitch);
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
  const roll = new Quaternion();
  for (const s of SIDES) {
    const sign = s === "R" ? 1 : -1;
    // Ears ride the head, turning back and out by `ears`.
    const ear = out.turn.get(`ear_${s}`) ?? new Quaternion();
    out.turn.set(`ear_${s}`, ear.setFromAxisAngle(X, b.ears).premultiply(head));
    out.turn.set(`antler_${s}`, (out.turn.get(`antler_${s}`) ?? new Quaternion()).copy(head));
    roll.setFromAxisAngle(Z, -sign * b.splay);
    for (const leg of LEGS) {
      const name = `${leg}_${s}`;
      pitch(name, angles.get(name)!).premultiply(roll);
    }
  }
  out.shift.set(0, b.shift[1], b.shift[0]);
  return out;
}

const restBody = (): Body => ({ shift: [0, 0], pitch: 0, hips: 0, chest: 0, neck: [0, 0, 0], yaw: 0, ears: 0, tail: 0, splay: 0 });

/** Grazing, the head hangs nose down whatever the neck does (its turn from rest, rad). */
const GRAZE_HEAD = -0.95;
/** The nose's height with the neck lowered by `a`: the lower neck by a, the upper by 1.1a, the head hanging. */
function noseAt(rest: Rest, a: number): number {
  const n1 = side(rest.head.neck1!), n2 = side(rest.head.neck2!), hd = side(rest.head.head!);
  const nose = add(hd, polar(angle(side(rest.dir.head!)), 0.29 * height(rest)));
  const p2 = about(n2, n1, -a), ph = add(p2, turn2(sub(hd, n2), -1.1 * a));
  return add(ph, turn2(sub(nose, hd), GRAZE_HEAD))[1];
}
/** How far to bend the neck (rad) to bring the nose down to `y`. */
export function lowered(rest: Rest, y: number): number {
  let lo = 0, hi = 2.6;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (noseAt(rest, mid) > y) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/**
 * The pose of a clip at `t`: for walk and run the share of the cycle (0..1), for graze and stand
 * the share of the loop. Writes into `out` (allocating only the first time) and returns it.
 */
export function pose(kind: Exclude<Kind, "rabbit">, rest: Rest, clip: Clip, t: number, out: Pose = { turn: new Map(), shift: new Vector3() }): Pose {
  const h = height(rest), b = restBody(), angles = new Map<string, number>();
  const T = 2 * Math.PI * wrap(t);
  const still = { dz: 0, lift: 0, swing: -1 };
  let feet: Record<string, { dz: number; lift: number; swing: number }> = { fL: still, fR: still, hL: still, hR: still };
  let g: Gait | null = null;
  if (clip === "walk" || clip === "run") {
    g = gait(kind, clip, h);
    const p = wrap(t);
    feet = { fL: hoofPath(g, wrap(p - g.lf), true), fR: hoofPath(g, wrap(p - g.rf), true), hL: hoofPath(g, wrap(p - g.lh), false), hR: hoofPath(g, wrap(p - g.rh), false) };
    if (g.beats === 2) {
      b.shift = [0, -g.bob * Math.cos(2 * T)];
      b.neck = [g.nod * Math.sin(2 * T + 0.6), -g.nod * 0.5 * Math.sin(2 * T + 0.6), 0];
      b.pitch = g.pitch * Math.sin(2 * T);
    } else {
      // Bounding: the back flexes and stretches once a stride, the body pitches and rises in flight.
      b.shift = [0.02 * h * Math.sin(T), g.bob * Math.sin(T - 1.2)];
      b.pitch = g.pitch * Math.sin(T + 0.4);
      b.hips = b.pitch + g.flex * Math.sin(T + 1.6);
      b.chest = b.pitch - g.flex * 0.5 * Math.sin(T + 1.6);
      b.neck = [-0.12 + g.nod * Math.sin(T + 2.2), 0.05, 0.08 - 0.05 * Math.sin(T + 2.2)];
      b.tail = 0.35;
    }
    if (g.beats === 2) { b.hips = b.pitch; b.chest = b.pitch; }
    b.ears = clip === "run" ? 0.45 : 0.1;
  } else if (clip === "graze") {
    // Head down to the grass (a moose only to its knees, front legs splayed), cropping.
    const a = lowered(rest, kind === "moose" ? 0.5 * h * 0.55 : 0.08);
    b.neck = [-a + 0.04 * Math.sin(3 * T), -0.1 * a, GRAZE_HEAD + 1.1 * a + 0.06 * Math.sin(3 * T + 1)];
    b.yaw = 0.12 * Math.sin(T);
    b.splay = kind === "moose" ? 0.12 : 0.05;
    b.ears = 0.15 + 0.15 * Math.max(0, Math.sin(2 * T + 1)) ** 8;
    b.tail = 0.1 * Math.max(0, Math.sin(3 * T)) ** 6;
  } else {
    // Standing alert: looking about, an ear flick, a flick of the tail.
    b.yaw = 0.35 * Math.sin(T) + 0.1 * Math.sin(3 * T);
    b.neck = [0.03 * Math.sin(2 * T), 0, 0.04 * Math.sin(T + 0.5)];
    b.ears = 0.05 + 0.3 * Math.max(0, Math.sin(4 * T + 2)) ** 10;
    b.tail = 0.25 * Math.max(0, Math.sin(2 * T)) ** 8;
  }
  legs(rest, b, feet, g, angles);
  return assemble(b, angles, out);
}
