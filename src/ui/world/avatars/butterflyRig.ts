// The founder's butterfly's skeleton (models/butterfly.glb, built by scripts/blender/butterfly.py),
// posed from a ButterflyPose. Pure: no React, no loading; given the model's bones it records their
// rest frames once, and `poseButterflyRig` then writes every bone's local transform, allocating nothing.
//
// The body bone carries everything: it is placed and turned in the avatar's root frame, and every
// other bone turns about its own joint by a rotation given in the body's rest axes (X to its right,
// Y up, Z back), on top of its parent's: local = P⁻¹·A·P·rest, P being the parent's rest
// orientation. The legs aim from their root at the pose's feet, stretched to reach.
import { Quaternion, Vector3, type Object3D } from "three";
import { LEG_FOOT, type ButterflyPose } from "./butterflyPose.ts";

const SIDES = ["L", "R"] as const;
/** Every bone the runtime drives, by name: what the model must have (test/butterfly-model.test.ts). */
export const BUTTERFLY_BONES: readonly string[] = [
  "body", "head", "abdomen",
  ...SIDES.flatMap((s) => [`antenna_${s}`, `forewing_${s}`, `hindwing_${s}`, `leg_${s}_2`, `leg_${s}_3`]),
];

interface Joint {
  bone: Object3D;
  rest: Quaternion;
  at: Vector3;
  parent: Quaternion;
  parentInv: Quaternion;
  world: Quaternion;
  /** At rest: where the bone points in the model's frame, and its joint's position there (legs: from root to foot). */
  dir: Vector3;
  origin: Vector3;
  length: number;
}
interface Side { fore: Joint; hind: Joint; antenna: Joint; legs: [Joint, Joint] }
export interface ButterflyRig { body: Joint; head: Joint; abdomen: Joint; sides: [Side, Side]; root: Object3D }

const Y = new Vector3(0, 1, 0);
/** Binds a rig to the model's bones under `root` (the loaded scene, at rest, unturned, as exported). */
export function butterflyRig(root: Object3D): ButterflyRig {
  const found = new Map<string, Object3D>();
  root.traverse((o) => { if (BUTTERFLY_BONES.includes(o.name)) found.set(o.name, o); });
  const missing = BUTTERFLY_BONES.filter((n) => !found.has(n));
  if (missing.length) throw new Error(`butterfly model lacks bones: ${missing.join(", ")}`);
  root.updateMatrixWorld(true);
  const inverseRoot = new Quaternion();
  root.getWorldQuaternion(inverseRoot).invert();
  const rootInv = root.matrixWorld.clone().invert();
  const joint = (name: string): Joint => {
    const bone = found.get(name)!;
    const world = bone.getWorldQuaternion(new Quaternion()).premultiply(inverseRoot);
    const parent = bone.parent ? bone.parent.getWorldQuaternion(new Quaternion()).premultiply(inverseRoot) : new Quaternion();
    const origin = bone.getWorldPosition(new Vector3()).applyMatrix4(rootInv);
    return { bone, rest: bone.quaternion.clone(), at: bone.position.clone(), parent, parentInv: parent.clone().invert(), world, dir: Y.clone().applyQuaternion(world), origin, length: 1 };
  };
  // A leg's length, root to foot: the GLB keeps no bone tails, so the pose's rest feet give it (the model test holds the two together).
  const leg = (s: "L" | "R", k: 0 | 1): Joint => {
    const j = joint(`leg_${s}_${k + 2}`), f = LEG_FOOT[k]!;
    j.length = Math.hypot((s === "L" ? -1 : 1) * f[0] - j.origin.x, f[1] - j.origin.y, f[2] - j.origin.z);
    return j;
  };
  const side = (s: "L" | "R"): Side => ({
    fore: joint(`forewing_${s}`), hind: joint(`hindwing_${s}`), antenna: joint(`antenna_${s}`),
    legs: [leg(s, 0), leg(s, 1)],
  });
  return { body: joint("body"), head: joint("head"), abdomen: joint("abdomen"), sides: [side("L"), side("R")], root };
}

const qa = new Quaternion(), qb = new Quaternion(), qc = new Quaternion();
const X = new Vector3(1, 0, 0), Z = new Vector3(0, 0, 1), dir = new Vector3();

/** A right-side rotation turned into the left side's: mirrored across the middle (x → -x). */
function mirror(q: Quaternion, side: number): Quaternion {
  if (side < 0) { q.y = -q.y; q.z = -q.z; }
  return q;
}
function turn(j: Joint, a: Quaternion): void {
  j.bone.quaternion.copy(j.parentInv).multiply(a).multiply(j.parent).multiply(j.rest);
}
const about = (out: Quaternion, axis: Vector3, angle: number) => out.setFromAxisAngle(axis, angle);

/** Poses the butterfly's bones as `p` says. */
export function poseButterflyRig(rig: ButterflyRig, p: ButterflyPose): void {
  const body = rig.body;
  // Body: placed and turned (roll about Z after pitch about X) in the root frame.
  qa.setFromAxisAngle(Z, p.roll).multiply(about(qb, X, p.pitch));
  body.bone.quaternion.copy(qa).multiply(body.rest);
  body.bone.position.set(body.at.x + p.at.x, body.at.y + p.at.y, body.at.z + p.at.z);
  turn(rig.head, about(qa, Y, p.look).multiply(about(qb, X, p.nod)));
  turn(rig.abdomen, about(qa, X, -p.abdomen));
  for (let i = 0; i < 2; i++) {
    const s = i ? 1 : -1, side = rig.sides[i]!;
    // Each wing: twisted about its span, swept forward, then raised about the body's long axis.
    qa.setFromAxisAngle(Z, p.fore[i]!).multiply(about(qb, Y, p.sweep[i]!)).multiply(about(qc, X, p.twist[i]!));
    turn(side.fore, mirror(qa, s));
    qa.setFromAxisAngle(Z, p.hind[i]!).multiply(about(qb, Y, p.sweep[i]! * 0.35)).multiply(about(qc, X, p.twist[i]! * 0.6));
    turn(side.hind, mirror(qa, s));
    // Antennae: spread apart (out, about the vertical) and swept back (about X, tips down and back).
    qa.setFromAxisAngle(Y, -p.spread).multiply(about(qb, X, p.swept));
    turn(side.antenna, mirror(qa, s));
    // Legs: aimed from their root at the pose's foot (in the body's rest frame), stretched to reach.
    for (let k = 0; k < 2; k++) {
      const leg = side.legs[k]!, f = p.feet[i * 2 + k]!;
      dir.set(f.x - leg.origin.x, f.y - leg.origin.y, f.z - leg.origin.z);
      const d = dir.length();
      dir.divideScalar(d || 1);
      // The bone's rest direction is root to foot; turn it onto root to target, in body axes.
      qa.setFromUnitVectors(leg.dir, dir);
      turn(leg, qa);
      leg.bone.scale.set(1, Math.max(0.2, d / leg.length), 1);
    }
  }
}
