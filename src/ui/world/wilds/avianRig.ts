// A bird's skeleton (models/duck.glb or models/woodbirds.glb, scripts/blender/avian.py), posed from
// avianGait.ts and baked once into skinning matrices: one row per frame of every clip, sixteen
// floats per bone, in the order of the mesh's skin. avianFlock.ts uploads the rows as a float
// texture and the vertex shader skins every instance from it, as herd.ts does for the deer.
// Pure: three's math only, no React, no loading.
import { Matrix4, Vector3, type Bone, type Object3D } from "three";
import { BONES, CLIPS, FRAMES, delta, pose, restPose, type AvianClip, type Model, type Rest } from "./avianGait.ts";

export interface AvianRig { root: Object3D; rest: Rest; bones: Map<string, Object3D> }

/** Binds the bones under `root` (the loaded scene, at rest: the bird's frame). */
export function avianRig(root: Object3D): AvianRig {
  const bones = new Map<string, Object3D>();
  root.traverse((o) => { if (BONES.includes(o.name)) bones.set(o.name, o); });
  const missing = BONES.filter((n) => !bones.has(n));
  if (missing.length) throw new Error(`bird model lacks bones: ${missing.join(", ")}`);
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const rest: Rest = { head: {}, tip: {} };
  for (const [name, bone] of bones) {
    rest.head[name] = bone.getWorldPosition(new Vector3()).applyMatrix4(inverse);
    // A bone's tail is its first child bone's joint, or a short way along its own Y.
    rest.tip[name] = new Vector3(0, 0.02, 0).applyMatrix4(bone.matrixWorld).applyMatrix4(inverse);
  }
  return { root, rest, bones };
}

/** The first row of each of a model's clips, and how many rows in all. */
export function rows(model: Model): { start: Partial<Record<AvianClip, number>>; total: number } {
  const start: Partial<Record<AvianClip, number>> = {};
  let total = 0;
  for (const c of CLIPS[model]) { start[c] = total; total += FRAMES[c]; }
  return { start, total };
}

/** The two baked rows either side of a clip's phase `t` (0..1, looping) and the blend between them. */
export function frameRows(start: Partial<Record<AvianClip, number>>, clip: AvianClip, t: number): [number, number, number] {
  const n = FRAMES[clip], f = (((t % 1) + 1) % 1) * n, i = Math.floor(f) % n;
  const s = start[clip] ?? 0;
  return [s + i, s + ((i + 1) % n), f - Math.floor(f)];
}

/**
 * Every clip's frames as skinning matrices in the bird's frame: for skin joint i, the pose's matrix
 * from rest (avianGait.delta) times the rest skin matrix (rootInverse·boneWorld·boneInverseᵢ·bind),
 * so the mesh's bind positions come out posed where the bird is. Row-major by frame; each bone's
 * matrix column-major (four RGBA texels).
 */
export function bake(model: Model, rig: AvianRig, skin: { bones: Bone[]; inverses: Matrix4[]; bind: Matrix4 }): Float32Array {
  const { total } = rows(model);
  const out = new Float32Array(total * skin.bones.length * 16);
  rig.root.updateMatrixWorld(true);
  const rootInverse = rig.root.matrixWorld.clone().invert();
  const restSkin = skin.bones.map((b, i) => new Matrix4().multiplyMatrices(rootInverse, b.matrixWorld).multiply(skin.inverses[i]!).multiply(skin.bind));
  const d = new Map<string, Matrix4>(), m = new Matrix4(), p = restPose();
  let row = 0;
  for (const clip of CLIPS[model]) for (let f = 0; f < FRAMES[clip]; f++, row++) {
    pose(model, rig.rest, clip, f / FRAMES[clip], p);
    delta(rig.rest, p, d);
    skin.bones.forEach((bone, i) => {
      m.multiplyMatrices(d.get(bone.name)!, restSkin[i]!);
      m.toArray(out, (row * skin.bones.length + i) * 16);
    });
  }
  return out;
}
