// The founder's eagle's skeleton (models/eagle.glb, built by scripts/blender/eagle.py), posed from an
// OwlPose. Pure: no React, no loading; given the model's bones it records their rest frames once, and
// `poseEagle` then writes every bone's local transform for a pose, allocating nothing.
//
// Each bone turns about its own joint by a rotation given in the eagle's rest axes (X to its right,
// Y up, Z back), on top of its parent's turn: local = P⁻¹·A·P·rest, P being the parent's rest
// orientation. The legs are free bones placed straight from the pose's hip, knee and ankle.
import { Quaternion, Vector3, type Object3D } from "three";
import { BODY_PITCH, type OwlPose, type P3 } from "./owlPose.ts";

const SIDES = ["L", "R"] as const;
export const PRIMARIES = 10, SECONDARIES = 13, TERTIALS = 4, RECTRICES = 6;
const two = (n: number) => String(n).padStart(2, "0");
/** Every bone the runtime drives, by name: what the model must have (test/eagle-model.test.ts). */
export const BONES: readonly string[] = [
  "body", "neck", "head", "tail",
  ...SIDES.flatMap((s) => [
    `upperarm_${s}`, `forearm_${s}`, `hand_${s}`, `thigh_${s}`, `shin_${s}`, `foot_${s}`,
    ...Array.from({ length: PRIMARIES }, (_, i) => `primary_${s}_${two(i + 1)}`),
    ...Array.from({ length: SECONDARIES }, (_, i) => `secondary_${s}_${two(i + 1)}`),
    ...Array.from({ length: TERTIALS }, (_, i) => `tertial_${s}_${i + 1}`),
    ...Array.from({ length: RECTRICES }, (_, i) => `rectrix_${s}_${i + 1}`),
  ]),
];

interface Joint {
  bone: Object3D;
  /** Rest local rotation and position. */
  rest: Quaternion;
  at: Vector3;
  /** The parent's rest orientation in the eagle's frame, and its inverse. */
  parent: Quaternion;
  parentInv: Quaternion;
  /** This bone's rest orientation in the eagle's frame. */
  world: Quaternion;
  /** At rest, where the bone points (its local +Y) in the eagle's frame, and how long it is (legs only). */
  dir: Vector3;
  /** For a feather, its rest angle in the wing's or tail's plane: from straight back (+Z) towards its own side. */
  angle: number;
}
interface Side {
  upperarm: Joint; forearm: Joint; hand: Joint;
  primaries: Joint[]; secondaries: Joint[]; tertials: Joint[]; rectrices: Joint[];
  thigh: Joint; shin: Joint; foot: Joint;
}
export interface EagleRig { body: Joint; neck: Joint; head: Joint; tail: Joint; sides: [Side, Side]; root: Object3D }

const Y = new Vector3(0, 1, 0);
/**
 * Binds a rig to the model's bones under `root` (the loaded scene, at rest). `root` is the eagle's
 * frame: the armature sits at its origin unturned, as the model is exported.
 */
export function eagleRig(root: Object3D): EagleRig {
  const found = new Map<string, Object3D>();
  root.traverse((o) => { if (BONES.includes(o.name)) found.set(o.name, o); });
  const missing = BONES.filter((n) => !found.has(n));
  if (missing.length) throw new Error(`eagle model lacks bones: ${missing.join(", ")}`);
  root.updateMatrixWorld(true);
  const inverseRoot = new Quaternion();
  root.getWorldQuaternion(inverseRoot).invert();
  const joint = (name: string): Joint => {
    const bone = found.get(name)!;
    const world = bone.getWorldQuaternion(new Quaternion()).premultiply(inverseRoot);
    const parent = bone.parent ? bone.parent.getWorldQuaternion(new Quaternion()).premultiply(inverseRoot) : new Quaternion();
    const dir = Y.clone().applyQuaternion(world);
    return { bone, rest: bone.quaternion.clone(), at: bone.position.clone(), parent, parentInv: parent.clone().invert(), world, dir, angle: Math.atan2(Math.abs(dir.x), dir.z) };
  };
  const side = (s: "L" | "R"): Side => ({
    upperarm: joint(`upperarm_${s}`), forearm: joint(`forearm_${s}`), hand: joint(`hand_${s}`),
    primaries: Array.from({ length: PRIMARIES }, (_, i) => joint(`primary_${s}_${two(i + 1)}`)),
    secondaries: Array.from({ length: SECONDARIES }, (_, i) => joint(`secondary_${s}_${two(i + 1)}`)),
    tertials: Array.from({ length: TERTIALS }, (_, i) => joint(`tertial_${s}_${i + 1}`)),
    rectrices: Array.from({ length: RECTRICES }, (_, i) => joint(`rectrix_${s}_${i + 1}`)),
    thigh: joint(`thigh_${s}`), shin: joint(`shin_${s}`), foot: joint(`foot_${s}`),
  });
  return { body: joint("body"), neck: joint("neck"), head: joint("head"), tail: joint("tail"), sides: [side("L"), side("R")], root };
}

// The folded wing, for the right side (the left mirrors it): the upper arm back along the flank,
// a little out and down, its upper surface turned outwards; the forearm folded forward under it at
// the elbow, the hand back again at the wrist; every flight feather then lies back along the upper
// arm, the primaries over the tail.
const ELBOW_FOLD = 2.72, WRIST_FOLD = 2.86;
/** Folded, the wings rise this share of the tail's lift: the primaries lie over it. */
const WITH_TAIL = 0.5;
/** Folded, the flight feathers lie this much further in than the upper arm, their tips over the rump and tail. */
const HUG = 0.4;
const FOLD = (() => {
  const a = new Vector3(0.32, -0.22, 0.92).normalize();
  const b = new Vector3(0.5, 0.86, 0).normalize();
  b.addScaledVector(a, -b.dot(a)).normalize();
  const c = new Vector3().crossVectors(a, b);
  // The rotation taking X to a, Y to b and Z to c.
  const m = [a.x, b.x, c.x, a.y, b.y, c.y, a.z, b.z, c.z];
  const q = new Quaternion();
  const trace = m[0]! + m[4]! + m[8]!;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q.set((m[7]! - m[5]!) * s, (m[2]! - m[6]!) * s, (m[3]! - m[1]!) * s, 0.25 / s);
  } else {
    const s = 2 * Math.sqrt(1 + m[0]! - m[4]! - m[8]!);
    q.set(0.25 * s, (m[1]! + m[3]!) / s, (m[2]! + m[6]!) / s, (m[7]! - m[5]!) / s);
  }
  return q.normalize();
})();

const qa = new Quaternion(), qb = new Quaternion(), qc = new Quaternion(), qd = new Quaternion();
const X = new Vector3(1, 0, 0), Z = new Vector3(0, 0, 1);
const dir = new Vector3(), aim = new Quaternion();

/** A right-side rotation turned into the left side's: mirrored across the eagle's middle (x → -x). */
function mirror(q: Quaternion, side: number): Quaternion {
  if (side < 0) { q.y = -q.y; q.z = -q.z; }
  return q;
}
/** Sets a bone's local rotation from A, its turn in rest axes on top of its parent's. */
function turn(j: Joint, a: Quaternion): void {
  j.bone.quaternion.copy(j.parentInv).multiply(a).multiply(j.parent).multiply(j.rest);
}
const about = (out: Quaternion, axis: Vector3, angle: number) => out.setFromAxisAngle(axis, angle);
/** Places a free leg bone from `from` to `to` (bird units, the eagle's frame), stretched to reach. */
function place(j: Joint, from: P3, to: P3, length: number): void {
  dir.set(to.x - from.x, to.y - from.y, to.z - from.z);
  const d = dir.length();
  dir.divideScalar(d || 1);
  aim.setFromUnitVectors(j.dir, dir);
  j.bone.position.set(from.x, from.y, from.z);
  j.bone.quaternion.copy(aim).multiply(j.world);
  j.bone.scale.set(1, d / length, 1);
}

/** Poses the eagle's bones as `p` says. Leg lengths are the model's (owlPose THIGH, SHIN). */
export function poseEagle(rig: EagleRig, p: OwlPose, thigh: number, shin: number): void {
  const pitch = BODY_PITCH + p.lean;
  // Body: pitched and swayed about its middle, bobbing.
  const body = rig.body;
  qa.setFromAxisAngle(X, pitch).multiply(about(qb, Z, p.roll));
  body.bone.quaternion.copy(qa).multiply(body.rest);
  body.bone.position.set(body.at.x, body.at.y + p.bob, body.at.z);
  // Neck and head: the neck takes part of the counter-pitch and a little of the look; the head
  // holds itself level in the bird's frame, whatever the body does, and turns to look.
  about(qb, X, p.nod * 0.45).premultiply(about(qc, Y, p.look * 0.3));
  turn(rig.neck, qb);
  // Head's own turn = (body · neck)⁻¹ · (look · residual pitch).
  qc.copy(qa).multiply(qb).invert();
  qd.setFromAxisAngle(Y, p.look).multiply(about(qb, X, pitch + p.nod));
  turn(rig.head, qc.multiply(qd));
  // Tail: lifted, its feathers fanned from closed (stacked) to fully spread.
  turn(rig.tail, about(qa, X, -p.tail));
  const tuck = Math.max(0, Math.min(1, p.tuck)), flown = 1 - tuck;
  for (let i = 0; i < 2; i++) {
    const s = i ? 1 : -1, side = rig.sides[i]!;
    for (const r of side.rectrices) turn(r, mirror(about(qa, Y, r.angle * (-0.9 + 2.1 * p.fan)), s));
    // Upper arm: as flown (swept, twisted, raised; the tilt lowers the right wing), folded away by
    // tuck; folded, the same raise holds the folded wing out from the flank, and the primaries,
    // which lie over the tail, rise with it.
    const raise = about(qc, Z, p.flap - s * p.tilt);
    qd.copy(raise).multiply(about(qb, X, -WITH_TAIL * Math.max(0, p.tail))).multiply(FOLD);
    qa.setFromAxisAngle(Y, -p.sweep).multiply(about(qb, X, -p.twist)).multiply(raise);
    turn(side.upperarm, mirror(qa.slerp(qd, tuck), s));
    // Elbow and wrist: a little sweep as flown (the wrist back on the upstroke), folded flat tucked.
    const elbow = flown * 0.15 * p.fold + tuck * ELBOW_FOLD, wrist = flown * p.fold + tuck * WRIST_FOLD;
    turn(side.forearm, mirror(about(qa, Y, elbow), s));
    turn(side.hand, mirror(about(qa, Y, -wrist), s));
    // Flight feathers: as flown, the primaries close up as the wrist sweeps and spread their fingers
    // on the downstroke; folded, every one turns to lie back along the upper arm.
    const splay = Math.max(0, Math.min(1, (0.15 - p.flap) / 0.5)) * 0.1;
    const first = side.primaries[0]!.angle;
    for (let k = 0; k < side.primaries.length; k++) {
      const f = side.primaries[k]!, spread = (f.angle - first) * (splay - 0.45 * p.fold);
      const folded = Math.PI / 2 - f.angle - (elbow - wrist) + 0.012 * k - HUG;
      turn(f, mirror(about(qa, Y, flown * spread + tuck * folded), s));
    }
    for (let k = 0; k < side.secondaries.length; k++) {
      const f = side.secondaries[k]!;
      turn(f, mirror(about(qa, Y, tuck * (Math.PI / 2 - f.angle - elbow + 0.006 * k - HUG)), s));
    }
    for (const f of side.tertials) turn(f, mirror(about(qa, Y, tuck * (Math.PI / 2 - f.angle - 0.08 - HUG * 0.6)), s));
    // Legs: free bones from the pose's joints; the foot turned as the pose says (toes -Z at zero),
    // drawn into its boot (shrunk away inside it) as the boot closes.
    const leg = p.legs[i]!;
    place(side.thigh, leg.hip, leg.knee, thigh);
    place(side.shin, leg.knee, leg.ankle, shin);
    const foot = side.foot.bone;
    foot.position.set(leg.ankle.x, leg.ankle.y, leg.ankle.z);
    qa.setFromAxisAngle(Z, leg.roll).multiply(about(qb, X, leg.pitch)).multiply(about(qc, Z, leg.edge)).multiply(about(qb, Y, leg.yaw));
    foot.quaternion.copy(qa).multiply(side.foot.world);
    foot.scale.setScalar(Math.max(0.001, 1 - p.boot));
  }
}
