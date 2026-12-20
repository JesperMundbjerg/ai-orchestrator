// A herd of cervids drawn by instanced skinning: one InstancedMesh per level of detail for the whole
// herd, skinned in the vertex shader from a float texture of baked poses (cervidRig.bake: one row
// per frame of every clip, four texels per bone). Each frame writes only the instances' matrices and
// two vec4s each (two frames of the clip and the fading-out clip, their blends, antlers or none):
// no skeleton per animal, no per-frame geometry, and a draw call per level of detail.
import { DataTexture, FloatType, InstancedBufferAttribute, InstancedMesh, MeshStandardMaterial, NearestFilter, Object3D, RGBAFormat, SkinnedMesh, type BufferGeometry, type Group } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { ANTLERS, type Clip, type Kind } from "./cervidGait.ts";
import { bake, cervidRig, frameRows, rows } from "./cervidRig.ts";

export interface HerdModel {
  kind: Kind;
  /** Near and far geometry (models' `<kind>_lod0`, `<kind>_lod1`), bound to the same skin. */
  lods: BufferGeometry[];
  material: MeshStandardMaterial;
  poses: DataTexture;
  start: Record<Clip, number>;
}

/** Loads a cervid GLB and bakes its clips. Rejects if the model lacks what the runtime drives. */
export async function loadHerd(kind: Kind, url: string): Promise<HerdModel> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const meshes: SkinnedMesh[] = [];
  gltf.scene.traverse((o) => { if (o instanceof SkinnedMesh) meshes.push(o); });
  const lod = (n: number) => meshes.find((m) => m.name.endsWith(`lod${n}`) || m.geometry.name.endsWith(`lod${n}`));
  const near = lod(0), far = lod(1);
  if (!near || !far) throw new Error(`${kind} model lacks its two levels of detail`);
  const rig = cervidRig(gltf.scene);
  const skeleton = near.skeleton;
  const data = bake(kind, rig, { bones: skeleton.bones, inverses: skeleton.boneInverses, bind: near.bindMatrix });
  const { start, total } = rows();
  const poses = new DataTexture(data, skeleton.bones.length * 4, total, RGBAFormat, FloatType);
  poses.minFilter = poses.magFilter = NearestFilter;
  poses.needsUpdate = true;
  const antlers = ANTLERS.map((n) => skeleton.bones.findIndex((b) => b.name === n));
  const material = herdMaterial(near.material as MeshStandardMaterial, poses, antlers as [number, number]);
  return { kind, lods: [near.geometry, far.geometry], material, poses, start };
}

/** Frees a loaded model's GPU resources: its geometry, material, textures and baked poses. */
export function disposeHerdModel(model: HerdModel): void {
  model.lods.forEach((g) => g.dispose());
  const m = model.material;
  for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap]) t?.dispose();
  m.dispose();
  model.poses.dispose();
}

/** The model's own material, skinning each instance from the pose texture. */
export function herdMaterial(base: MeshStandardMaterial, poses: DataTexture, antlers: [number, number]): MeshStandardMaterial {
  const material = base.clone();
  material.userData.herdPoses = poses;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.herdPoses = { value: poses };
    shader.uniforms.herdAntlers = { value: antlers };
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute vec4 skinIndex;
attribute vec4 skinWeight;
attribute vec4 instanceAnimA;
attribute vec4 instanceAnimB;
attribute float _mane;
uniform highp sampler2D herdPoses;
uniform vec2 herdAntlers;
mat4 herdBone(float row, float bone) {
  int x = int(bone) * 4, y = int(row);
  return mat4(texelFetch(herdPoses, ivec2(x, y), 0), texelFetch(herdPoses, ivec2(x + 1, y), 0),
    texelFetch(herdPoses, ivec2(x + 2, y), 0), texelFetch(herdPoses, ivec2(x + 3, y), 0));
}
mat4 herdJoint(float bone) {
  mat4 m = herdBone(instanceAnimA.x, bone) * (1.0 - instanceAnimA.z) + herdBone(instanceAnimA.y, bone) * instanceAnimA.z;
  if (instanceAnimA.w > 0.001) {
    mat4 n = herdBone(instanceAnimB.x, bone) * (1.0 - instanceAnimB.z) + herdBone(instanceAnimB.y, bone) * instanceAnimB.z;
    m = m * (1.0 - instanceAnimA.w) + n * instanceAnimA.w;
  }
  // A hind or a cow: its antlers fold to a point, drawing nothing.
  if (instanceAnimB.w < 0.5 && (abs(bone - herdAntlers.x) < 0.5 || abs(bone - herdAntlers.y) < 0.5)) m = mat4(0.0);
  return m;
}`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
mat4 herdSkin = skinWeight.x * herdJoint(skinIndex.x) + skinWeight.y * herdJoint(skinIndex.y)
  + skinWeight.z * herdJoint(skinIndex.z) + skinWeight.w * herdJoint(skinIndex.w);
objectNormal = mat3(herdSkin) * objectNormal;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
// A hind or a cow: the male's mane drawn shrunk back along the normal to the female's neck.
transformed -= normal * (_mane * (1.0 - instanceAnimB.w));
transformed = (herdSkin * vec4(transformed, 1.0)).xyz;`);
  };
  material.customProgramCacheKey = () => "wilds-herd-skin-v2";
  return material;
}

const o = new Object3D();
/** The herd's instanced meshes (near, far) under `parent`, `capacity` animals each (or one capacity per level of detail). */
export class Herd {
  readonly meshes: InstancedMesh[];
  private readonly a: InstancedBufferAttribute[];
  private readonly b: InstancedBufferAttribute[];
  readonly model: HerdModel;
  constructor(model: HerdModel, capacity: number | readonly number[], parent: Group) {
    this.model = model;
    const room = (i: number) => typeof capacity === "number" ? capacity : capacity[i]!;
    this.meshes = model.lods.map((g, i) => {
      const mesh = new InstancedMesh(g, model.material, room(i));
      mesh.name = `Wilds — ${model.kind} herd, lod ${i}`;
      mesh.count = 0; mesh.frustumCulled = false;
      parent.add(mesh);
      return mesh;
    });
    this.a = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i) * 4), 4); m.geometry.setAttribute("instanceAnimA", at); return at; });
    this.b = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i) * 4), 4); m.geometry.setAttribute("instanceAnimB", at); return at; });
  }
  begin() { for (const m of this.meshes) m.count = 0; }
  /** One animal: where it stands, its heading and slope, its size, its clip (and the one fading out), antlers or not. */
  add(lod: number, x: number, y: number, z: number, yaw: number, pitch: number, scale: number, clip: Clip, t: number, from: Clip, fromT: number, fade: number, antlers: boolean) {
    const mesh = this.meshes[lod]!, i = mesh.count++;
    o.position.set(x, y, z); o.rotation.set(-pitch, yaw, 0, "YXZ"); o.scale.setScalar(scale); o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    const [a0, a1, af] = frameRows(this.model.start, clip, t), [b0, b1, bf] = frameRows(this.model.start, from, fromT);
    this.a[lod]!.setXYZW(i, a0, a1, af, fade);
    this.b[lod]!.setXYZW(i, b0, b1, bf, antlers ? 1 : 0);
  }
  end() {
    this.meshes.forEach((m, i) => { m.visible = m.count > 0; m.instanceMatrix.needsUpdate = true; this.a[i]!.needsUpdate = true; this.b[i]!.needsUpdate = true; });
  }
  dispose() {
    for (const m of this.meshes) { m.removeFromParent(); m.dispose(); }
    disposeHerdModel(this.model);
  }
}
