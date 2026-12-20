// A cervid's skeleton (models/deer.glb, moose.glb or the rabbit's rabbit.glb, scripts/blender/cervid.py),
// posed from cervidGait.ts (the rabbit from rabbitGait.ts) and baked once into skinning matrices: one row per frame of every clip, sixteen
// floats per bone, in the order of the mesh's skin. herd.ts uploads the rows as a float texture and
// the vertex shader skins every instance from it. Pure: three's math only, no React, no loading.
//
// Each bone turns about its own joint by its pose's rotation, given whole in the animal's axes:
// local = P⁻¹·Aₚ⁻¹·A·P·rest, P being the parent's rest orientation and Aₚ the parent's turn.
import { Matrix4, Quaternion, Vector3, type Bone, type Object3D } from "three";
import { BONES, CLIPS, FRAMES, LOOP_SECONDS, pose, stride, type Clip, type Kind, type Pose, type Rest } from "./cervidGait.ts";
import { RABBIT_FRAMES, RABBIT_LOOP, rabbitPose, rabbitStride } from "./rabbitGait.ts";

/** Per animal: frames baked per clip, the loop (s) of the clips driven by time, ground per cycle of
 * the moving ones, and the pose of a clip at a phase. */
export const framesOf = (kind: Kind): Readonly<Record<Clip, number>> => kind === "rabbit" ? RABBIT_FRAMES : FRAMES;
export const loopOf = (kind: Kind, clip: "graze" | "stand") => kind === "rabbit" ? RABBIT_LOOP[clip] : LOOP_SECONDS[clip];
export const strideOf = (kind: Kind, clip: "walk" | "run", h: number) => kind === "rabbit" ? rabbitStride(clip, h) : stride(kind, clip, h);
export const poseOf = (kind: Kind, rest: Rest, clip: Clip, t: number, out?: Pose) => kind === "rabbit" ? rabbitPose(rest, clip, t, out) : pose(kind, rest, clip, t, out);

interface Joint { bone: Object3D; rest: Quaternion; at: Vector3; parent: Quaternion; parentInv: Quaternion; parentName: string | null }
export interface CervidRig { root: Object3D; joints: Map<string, Joint>; rest: Rest }

const Y = new Vector3(0, 1, 0);

/** Binds the bones under `root` (the loaded scene, at rest: the animal's frame). */
export function cervidRig(root: Object3D): CervidRig {
  const found = new Map<string, Object3D>();
  root.traverse((o) => { if (BONES.includes(o.name)) found.set(o.name, o); });
  const missing = BONES.filter((n) => !found.has(n));
  if (missing.length) throw new Error(`cervid model lacks bones: ${missing.join(", ")}`);
  root.updateMatrixWorld(true);
  const inverseRoot = root.getWorldQuaternion(new Quaternion()).invert();
  const rootInverse = root.matrixWorld.clone().invert();
  const joints = new Map<string, Joint>();
  const rest: Rest = { head: {}, dir: {} };
  for (const [name, bone] of found) {
    const world = bone.getWorldQuaternion(new Quaternion()).premultiply(inverseRoot);
    const parent = bone.parent ? bone.parent.getWorldQuaternion(new Quaternion()).premultiply(inverseRoot) : new Quaternion();
    const parentName = bone.parent && found.has(bone.parent.name) ? bone.parent.name : null;
    joints.set(name, { bone, rest: bone.quaternion.clone(), at: bone.position.clone(), parent, parentInv: parent.clone().invert(), parentName });
    rest.head[name] = bone.getWorldPosition(new Vector3()).applyMatrix4(rootInverse);
    rest.dir[name] = Y.clone().applyQuaternion(world);
  }
  return { root, joints, rest };
}

const q = new Quaternion(), shift = new Vector3();
/** Writes a pose's local transforms into the bones. */
export function apply(rig: CervidRig, p: Pose): void {
  for (const [name, j] of rig.joints) {
    const a = p.turn.get(name);
    if (!a) { j.bone.quaternion.copy(j.rest); continue; }
    const parentTurn = j.parentName ? p.turn.get(j.parentName) : undefined;
    q.copy(parentTurn ?? IDENTITY).invert().multiply(a);
    j.bone.quaternion.copy(j.parentInv).multiply(q).multiply(j.parent).multiply(j.rest);
    if (name === "body") j.bone.position.copy(j.at).add(shift.copy(p.shift).applyQuaternion(j.parentInv));
  }
}
const IDENTITY = new Quaternion();

/** The first row of each clip, and how many rows in all. */
export function rows(kind: Kind = "deer"): { start: Record<Clip, number>; total: number } {
  const start = {} as Record<Clip, number>, frames = framesOf(kind);
  let total = 0;
  for (const c of CLIPS) { start[c] = total; total += frames[c]; }
  return { start, total };
}

/** The two baked rows either side of a clip's phase `t` (0..1, looping) and the blend between them. */
export function frameRows(start: Record<Clip, number>, clip: Clip, t: number, frames: Readonly<Record<Clip, number>> = FRAMES): [number, number, number] {
  const n = frames[clip], f = (((t % 1) + 1) % 1) * n, i = Math.floor(f) % n;
  return [start[clip] + i, start[clip] + ((i + 1) % n), f - Math.floor(f)];
}

/**
 * Every clip's frames as skinning matrices, in the animal's frame: for skin joint i,
 * boneWorld·boneInverseᵢ·bindMatrix, so the mesh's bind positions come out posed where the animal
 * stands. Row-major by frame; each bone's matrix column-major (four RGBA texels).
 */
export function bake(kind: Kind, rig: CervidRig, skin: { bones: Bone[]; inverses: Matrix4[]; bind: Matrix4 }): Float32Array {
  const { total } = rows(kind), frames = framesOf(kind);
  const out = new Float32Array(total * skin.bones.length * 16);
  const m = new Matrix4(), rootInverse = rig.root.matrixWorld.clone().invert();
  const p: Pose = { turn: new Map(), shift: new Vector3() };
  let row = 0;
  for (const clip of CLIPS) for (let f = 0; f < frames[clip]; f++, row++) {
    poseOf(kind, rig.rest, clip, f / frames[clip], p);
    apply(rig, p);
    rig.root.updateMatrixWorld(true);
    skin.bones.forEach((bone, i) => {
      m.multiplyMatrices(rootInverse, bone.matrixWorld).multiply(skin.inverses[i]!).multiply(skin.bind);
      m.toArray(out, (row * skin.bones.length + i) * 16);
    });
  }
  // Leave the skeleton at rest.
  for (const j of rig.joints.values()) { j.bone.quaternion.copy(j.rest); j.bone.position.copy(j.at); }
  rig.root.updateMatrixWorld(true);
  return out;
}
