// The wilds' birds drawn by instanced skinning, as the deer are (herd.ts): one InstancedMesh per
// level of detail for every bird of a model, skinned in the vertex shader from a float texture of
// baked poses (avianRig.bake). Each frame writes only the instances' matrices and two vec4s each
// (two frames of the clip and of the clip fading out, their blends, and which bird it is): no
// skeleton per bird, no per-frame geometry, a draw call per level of detail.
//
// One model holds several variants (woodbirds.glb: chaffinch, great tit, blackbird), each its own
// mesh marked by the `_variant` attribute; the shader draws an instance's variant and collapses
// the others to a point. A female's plumage is the atlas's right half: her texture coordinates
// shift by half the atlas. A hen mallard's curl (the drake's curled tail coverts) folds away.
import { DataTexture, FloatType, InstancedBufferAttribute, InstancedMesh, MeshStandardMaterial, NearestFilter, Object3D, RGBAFormat, SkinnedMesh, type BufferGeometry, type Group } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { CURL, type AvianClip, type Model } from "./avianGait.ts";
import { avianRig, bake, frameRows, rows } from "./avianRig.ts";

export interface FlockModel {
  model: Model;
  /** Near and far geometry (`<name>_lod0`, `<name>_lod1`), bound to the same skin. */
  lods: BufferGeometry[];
  material: MeshStandardMaterial;
  poses: DataTexture;
  start: Partial<Record<AvianClip, number>>;
}

/** Loads a bird GLB and bakes its clips. Rejects if the model lacks what the runtime drives. */
export async function loadFlock(model: Model, url: string): Promise<FlockModel> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const meshes: SkinnedMesh[] = [];
  gltf.scene.traverse((o) => { if (o instanceof SkinnedMesh) meshes.push(o); });
  const lod = (n: number) => meshes.find((m) => m.name.endsWith(`lod${n}`) || m.geometry.name.endsWith(`lod${n}`));
  const near = lod(0), far = lod(1);
  if (!near || !far) throw new Error(`${model} model lacks its two levels of detail`);
  const rig = avianRig(gltf.scene);
  const skeleton = near.skeleton;
  const data = bake(model, rig, { bones: skeleton.bones, inverses: skeleton.boneInverses, bind: near.bindMatrix });
  const { start, total } = rows(model);
  const poses = new DataTexture(data, skeleton.bones.length * 4, total, RGBAFormat, FloatType);
  poses.minFilter = poses.magFilter = NearestFilter;
  poses.needsUpdate = true;
  const curl = skeleton.bones.findIndex((b) => b.name === CURL);
  const material = flockMaterial(near.material as MeshStandardMaterial, poses, curl);
  return { model, lods: [near.geometry, far.geometry], material, poses, start };
}

/** Frees a loaded model's GPU resources: geometry, material, textures and baked poses. */
export function disposeFlockModel(f: FlockModel): void {
  f.lods.forEach((g) => g.dispose());
  const m = f.material;
  for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap]) t?.dispose();
  m.dispose();
  f.poses.dispose();
}

/** The model's own material, skinning each instance from the pose texture. */
export function flockMaterial(base: MeshStandardMaterial, poses: DataTexture, curl: number): MeshStandardMaterial {
  const material = base.clone();
  material.userData.flockPoses = poses;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.flockPoses = { value: poses };
    shader.uniforms.flockCurl = { value: curl };
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute vec4 skinIndex;
attribute vec4 skinWeight;
attribute vec4 instanceAnimA;
attribute vec4 instanceAnimB;
attribute float _variant;
uniform highp sampler2D flockPoses;
uniform float flockCurl;
mat4 flockBone(float row, float bone) {
  int x = int(bone) * 4, y = int(row);
  return mat4(texelFetch(flockPoses, ivec2(x, y), 0), texelFetch(flockPoses, ivec2(x + 1, y), 0),
    texelFetch(flockPoses, ivec2(x + 2, y), 0), texelFetch(flockPoses, ivec2(x + 3, y), 0));
}
// instanceAnimB.w: the variant + 4 for a female.
float flockFemale() { return step(3.5, instanceAnimB.w); }
mat4 flockJoint(float bone) {
  mat4 m = flockBone(instanceAnimA.x, bone) * (1.0 - instanceAnimA.z) + flockBone(instanceAnimA.y, bone) * instanceAnimA.z;
  if (instanceAnimA.w > 0.001) {
    mat4 n = flockBone(instanceAnimB.x, bone) * (1.0 - instanceAnimB.z) + flockBone(instanceAnimB.y, bone) * instanceAnimB.z;
    m = m * (1.0 - instanceAnimA.w) + n * instanceAnimA.w;
  }
  // A hen: the drake's curl folds to a point, drawing nothing.
  if (flockFemale() > 0.5 && abs(bone - flockCurl) < 0.5) m = mat4(0.0);
  return m;
}`)
      .replace("#include <uv_vertex>", `#include <uv_vertex>
{
  float shift = 0.5 * flockFemale();
  #ifdef USE_MAP
  vMapUv.x += shift;
  #endif
  #ifdef USE_NORMALMAP
  vNormalMapUv.x += shift;
  #endif
  #ifdef USE_ROUGHNESSMAP
  vRoughnessMapUv.x += shift;
  #endif
  #ifdef USE_METALNESSMAP
  vMetalnessMapUv.x += shift;
  #endif
  #ifdef USE_AOMAP
  vAoMapUv.x += shift;
  #endif
}`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
mat4 flockSkin = skinWeight.x * flockJoint(skinIndex.x) + skinWeight.y * flockJoint(skinIndex.y)
  + skinWeight.z * flockJoint(skinIndex.z) + skinWeight.w * flockJoint(skinIndex.w);
// Another variant's mesh: collapsed to a point, so its triangles draw nothing.
if (abs(_variant - mod(instanceAnimB.w, 4.0)) > 0.5) flockSkin = mat4(0.0);
objectNormal = mat3(flockSkin) * objectNormal;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
transformed = (flockSkin * vec4(transformed, 1.0)).xyz;`);
  };
  material.customProgramCacheKey = () => "wilds-flock-skin-v1";
  return material;
}

const o = new Object3D();
/** A model's instanced meshes (near, far) under `parent`, room for `capacity` birds each (or one per level of detail). */
export class Flock {
  readonly meshes: InstancedMesh[];
  private readonly a: InstancedBufferAttribute[];
  private readonly b: InstancedBufferAttribute[];
  readonly model: FlockModel;
  constructor(model: FlockModel, capacity: number | readonly number[], parent: Group) {
    this.model = model;
    const room = (i: number) => typeof capacity === "number" ? capacity : capacity[i]!;
    this.meshes = model.lods.map((g, i) => {
      const mesh = new InstancedMesh(g, model.material, room(i));
      mesh.name = `Wilds — ${model.model} flock, lod ${i}`;
      mesh.count = 0; mesh.visible = false; mesh.frustumCulled = false; // shown by end(), once it has any to draw
      parent.add(mesh);
      return mesh;
    });
    this.a = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i) * 4), 4); m.geometry.setAttribute("instanceAnimA", at); return at; });
    this.b = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i) * 4), 4); m.geometry.setAttribute("instanceAnimB", at); return at; });
  }
  begin() { for (const m of this.meshes) m.count = 0; }
  /** Room left at a level of detail. */
  room(lod: number) { const m = this.meshes[lod]!; return m.instanceMatrix.count - m.count; }
  /**
   * One bird: where it is, its heading, pitch (nose up) and roll (bank, the right wing down when
   * positive), its size, its clip (and the one fading out), which variant and whether female.
   */
  add(lod: number, x: number, y: number, z: number, yaw: number, pitch: number, roll: number, scale: number, clip: AvianClip, t: number, from: AvianClip, fromT: number, fade: number, variant: number, female: boolean) {
    const mesh = this.meshes[lod]!;
    if (mesh.count >= mesh.instanceMatrix.count) return;
    const i = mesh.count++;
    o.position.set(x, y, z); o.rotation.set(-pitch, yaw, roll, "YXZ"); o.scale.setScalar(scale); o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    const [a0, a1, af] = frameRows(this.model.start, clip, t), [b0, b1, bf] = frameRows(this.model.start, from, fromT);
    this.a[lod]!.setXYZW(i, a0, a1, af, fade);
    this.b[lod]!.setXYZW(i, b0, b1, bf, variant + (female ? 4 : 0));
  }
  end() {
    this.meshes.forEach((m, i) => { m.visible = m.count > 0; m.instanceMatrix.needsUpdate = true; this.a[i]!.needsUpdate = true; this.b[i]!.needsUpdate = true; });
  }
  dispose() {
    for (const m of this.meshes) { m.removeFromParent(); m.dispose(); }
    disposeFlockModel(this.model);
  }
}
