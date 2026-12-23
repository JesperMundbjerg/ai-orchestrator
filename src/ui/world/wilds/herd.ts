// A herd of cervids drawn by instanced skinning: one InstancedMesh per level of detail for the whole
// herd, skinned in the vertex shader from a float texture of baked poses (cervidRig.bake: one row
// per frame of every clip, four texels per bone). Each frame writes only the instances' matrices and
// two vec4s each (two frames of the clip and the fading-out clip, their blends, antlers or none):
// no skeleton per animal, no per-frame geometry, and a draw call per level of detail.
// The rabbit's near model carries its fur as shells (scripts/blender/cervid.py): the vertex shader
// pushes each shell out along the normal by its share of the fur's length, curving with the comb,
// and the fragment shader keeps only the hairs, thinning to their tips, so the coat is soft and deep.
import { AddEquation, CustomBlending, DataTexture, FloatType, OneFactor, ZeroFactor, InstancedBufferAttribute, InstancedMesh, MeshStandardMaterial, NearestFilter, Object3D, RGBAFormat, SkinnedMesh, Texture, type BufferGeometry, type Camera, type Group, type Scene, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { ANTLERS, type Clip, type Kind } from "./cervidGait.ts";
import { bake, cervidRig, frameRows, framesOf, rows } from "./cervidRig.ts";

/** How long a model nobody could have seen is kept before it is let go (ms). */
export const KEEP_MS = 5 * 60_000;
/**
 * Something drawn from a model that is only here while it may be seen: loaded the first time it is
 * wanted, let go once nobody has wanted it for KEEP_MS (it loads again, from the browser's cache,
 * the next time), and never tried again once it has failed to load. `value` is null until it is in.
 */
export class OnDemand<T extends { dispose(): void }> {
  value: T | null = null;
  private readonly load: () => Promise<T>;
  private readonly ready: () => void;
  private readonly what: string;
  private loading = false;
  private failed = false;
  private stopped = false;
  private wanted = -Infinity;
  private turn = 0;
  constructor(what: string, load: () => Promise<T>, ready: () => void = () => {}) {
    this.what = what; this.load = load; this.ready = ready;
  }
  /** It may be seen now, at `now` (ms). */
  want(now: number): void {
    this.wanted = now;
    if (this.value || this.loading || this.failed || this.stopped) return;
    this.loading = true;
    const turn = this.turn;
    this.load().then((value) => {
      this.loading = false;
      if (this.stopped || turn !== this.turn) { value.dispose(); return; }
      this.value = value;
      this.ready();
    }, (error: unknown) => {
      this.loading = false; this.failed = true;
      console.error(`${this.what} did not load; the stand-in stays`, error);
    });
  }
  /** Lets it go if it has not been wanted for KEEP_MS. */
  rest(now: number): void {
    if (!this.value || now - this.wanted < KEEP_MS) return;
    this.value.dispose();
    this.value = null;
  }
  /** The GPU's memory was lost: what is here, or on its way, is of no use, and it loads again when next wanted. */
  reload(): void {
    this.turn++;
    this.value?.dispose();
    this.value = null;
  }
  dispose(): void {
    this.stopped = true;
    this.value?.dispose();
    this.value = null;
  }
}

/** Lets go of a texture's decoded image. */
function letGo(t: Texture): void {
  if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
}
/**
 * Readies instanced meshes for their first frame without holding one up: their textures go to the GPU
 * one at a time with room for a frame between them, and their shaders compile beside the page. Until
 * this is done they must stay hidden (a drawn mesh does all of it at once, in that frame).
 * Once up, a texture's decoded image (as big as the texture itself) is let go: only the GPU has it then,
 * so when the browser loses the GPU's memory the model must load again (OnDemand.reload).
 */
export async function warm<T extends { meshes: readonly InstancedMesh[] }>(drawn: T, gl: WebGLRenderer, camera: Camera, scene: Scene): Promise<T> {
  const unused = new Set<Texture>(drawn.meshes.map((m) => (m.material as MeshStandardMaterial).userData.herdOrm).filter(Boolean));
  const textures = new Set<Texture>();
  // Fur is drawn without its roughness map (herdMaterial), which then never needs to go up.
  for (const { material } of drawn.meshes) for (const v of [...Object.values(material), ...Object.values((material as MeshStandardMaterial).userData)]) if (v instanceof Texture && !unused.has(v)) textures.add(v);
  for (const t of unused) letGo(t);
  for (const t of textures) {
    gl.initTexture(t);
    letGo(t);
    await new Promise((r) => setTimeout(r, 30));
  }
  for (const mesh of drawn.meshes) await gl.compileAsync(mesh, camera, scene);
  return drawn;
}

export interface HerdModel {
  kind: Kind;
  /** Near and far geometry (models' `<kind>_lod0`, `<kind>_lod1`), bound to the same skin. */
  lods: BufferGeometry[];
  material: MeshStandardMaterial;
  poses: DataTexture;
  start: Record<Clip, number>;
  frames: Readonly<Record<Clip, number>>;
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
  const { start, total } = rows(kind);
  const poses = new DataTexture(data, skeleton.bones.length * 4, total, RGBAFormat, FloatType);
  poses.minFilter = poses.magFilter = NearestFilter;
  poses.needsUpdate = true;
  const antlers = ANTLERS.map((n) => skeleton.bones.findIndex((b) => b.name === n));
  const fur = !!near.geometry.getAttribute("_shell");
  const material = herdMaterial(near.material as MeshStandardMaterial, poses, antlers as [number, number], fur);
  return { kind, lods: [near.geometry, far.geometry], material, poses, start, frames: framesOf(kind) };
}

/** Frees a loaded model's GPU resources: its geometry, material, textures and baked poses. */
export function disposeHerdModel(model: HerdModel): void {
  model.lods.forEach((g) => g.dispose());
  const m = model.material;
  for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap, m.userData.herdOrm]) t?.dispose();
  m.dispose();
  model.poses.dispose();
}

/** Hairs per metre across the fur (the cells the fragment shader cuts the shells into): few enough that each reads as a soft tuft, not a speck. */
export const FUR_HAIRS = 420;
/** The fur is drawn this many times as long as the model's `_FUR`, for a deeper, softer coat and a fluffy edge. */
export const FUR_LENGTH = 1.5;
/** A shell's fur fades out as it stretches from the first to the second of these times its size at rest. */
export const FUR_STRETCH: readonly [number, number] = [1.6, 2.6];
/** How much a furred coat brightens where it turns away from the view (light caught in the hair tips), scaled by the light it gets. */
export const FUR_SHEEN = 0.65;
/** How far a hair leans along its comb at the tip, as a share of its length. */
export const FUR_LEAN = 0.9;

/** The model's own material, skinning each instance from the pose texture; `fur` cuts its shells into hairs. */
export function herdMaterial(base: MeshStandardMaterial, poses: DataTexture, antlers: [number, number], fur = false): MeshStandardMaterial {
  const material = base.clone();
  material.userData.herdPoses = poses;
  if (fur) {
    material.defines = { ...material.defines, HERD_FUR: "" };
    // The hairs' coverage goes to the multisample mask: a soft edge without blending or sorting. The
    // colour is written as is and the alpha already there kept (the scene clears opaque), or the page
    // behind the canvas would show through the fur and pale it.
    material.alphaToCoverage = true;
    material.blending = CustomBlending;
    material.blendEquation = material.blendEquationAlpha = AddEquation;
    material.blendSrc = OneFactor; material.blendDst = ZeroFactor;
    material.blendSrcAlpha = ZeroFactor; material.blendDstAlpha = OneFactor;
    // Fur is matte: fully rough, no metal, and a gentle normal map, so no highlight reads as hard skin.
    // The ORM texture stays referenced for disposal (disposeHerdModel).
    material.userData.herdOrm = material.roughnessMap ?? material.metalnessMap;
    material.roughness = 1; material.metalness = 0; material.roughnessMap = null; material.metalnessMap = null;
    material.normalScale.multiplyScalar(0.5);
  }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.herdPoses = { value: poses };
    shader.uniforms.herdAntlers = { value: antlers };
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute vec4 skinIndex;
attribute vec4 skinWeight;
attribute vec4 instanceAnimA;
attribute vec4 instanceAnimB;
attribute float instanceShow;
varying float vHerdShow;
attribute float _mane;
#ifdef HERD_FUR
attribute float _shell;
attribute float _fur;
attribute vec3 _comb;
varying float vShell;
varying float vFur;
varying vec3 vRoot;
varying vec3 vRootNormal;
varying vec3 vSkinned;
#endif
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
vHerdShow = instanceShow;
mat4 herdSkin = skinWeight.x * herdJoint(skinIndex.x) + skinWeight.y * herdJoint(skinIndex.y)
  + skinWeight.z * herdJoint(skinIndex.z) + skinWeight.w * herdJoint(skinIndex.w);
objectNormal = mat3(herdSkin) * objectNormal;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
// A hind or a cow: the male's mane drawn shrunk back along the normal to the female's neck.
transformed -= normal * (_mane * (1.0 - instanceAnimB.w));
#ifdef HERD_FUR
// A fur shell: out along the normal by its share of the fur, leaning along the comb towards the tip.
vShell = _shell;
vFur = _fur;
vRoot = position;
vRootNormal = normal;
transformed += (normal + _comb * (${FUR_LEAN.toFixed(2)} * _shell)) * (_fur * ${FUR_LENGTH.toFixed(2)} * _shell);
#endif
transformed = (herdSkin * vec4(transformed, 1.0)).xyz;
#ifdef HERD_FUR
vSkinned = transformed;
#endif`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
varying float vHerdShow;
// An animal coming into or leaving the drawn few dissolves in and out (a 4×4 ordered dither of the
// screen): no blending or sorting, and no pop where the population's edge passes through the view.
float herdDither(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  float b = mod(q.x + q.y * 2.0, 4.0) * 4.0 + mod(q.x * 2.0 + q.y, 4.0);
  return (b + 0.5) / 16.0;
}
#ifdef HERD_FUR
varying float vShell;
varying float vFur;
varying vec3 vRoot;
varying vec3 vRootNormal;
varying vec3 vSkinned;
float herdHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
#endif`)
      .replace("#include <map_fragment>", `#include <map_fragment>
if (vHerdShow < 0.999 && herdDither(gl_FragCoord.xy) >= vHerdShow) discard;
#ifdef HERD_FUR
if (vShell > 0.001) {
  // No fur here (round the eyes, at the nose): no shell over the skin.
  if (vFur < 0.0006) discard;
  // Each hair a cell of the skin at rest, the same through every shell, so the shells line up into
  // strands; a hair thins and fades towards its tip, its edge soft. Where a cell is smaller than a
  // pixel, the share the hair covers instead. Coverage is alpha, turned into multisample coverage
  // (alphaToCoverage), so the coat's edge is a smooth fuzz: no dither, no speckle, no sorting.
  vec3 cell = vRoot * ${FUR_HAIRS.toFixed(1)};
  vec3 id = floor(cell);
  vec3 centre = id + 0.5 + (vec3(herdHash(id), herdHash(id + 17.0), herdHash(id + 31.0)) - 0.5) * 0.5;
  vec3 d = cell - centre;
  d -= vRootNormal * dot(d, vRootNormal);
  float thick = 0.62 * (1.0 - vShell * 0.85) * (0.75 + 0.5 * herdHash(id + 5.0));
  float px = length(fwidth(cell));
  float sharp = clamp(1.6 - px * 1.2, 0.0, 1.0);
  float share = clamp(3.14 * thick * thick * 0.9, 0.0, 1.0) * (1.0 - vShell * 0.55);
  float strand = (1.0 - smoothstep(thick - 0.5 * px - 0.08, thick + 0.5 * px, length(d))) * (1.0 - vShell * 0.35);
  float cover = mix(share, strand, sharp);
  // A coarse shell triangle bridging a crease (the belly as the rabbit sits up) stretches far beyond
  // its size at rest: its fur would hang in the air as a sheet, so it fades, the skin showing.
  float stretch = max(length(dFdx(vSkinned)) / max(length(dFdx(vRoot)), 1e-7), length(dFdy(vSkinned)) / max(length(dFdy(vRoot)), 1e-7));
  cover *= 1.0 - smoothstep(${FUR_STRETCH[0].toFixed(2)}, ${FUR_STRETCH[1].toFixed(2)}, stretch);
  if (cover < 0.04) discard;
  diffuseColor.a = cover;
  // Agouti: darker near the skin, a paler band, and dark tips on some hairs.
  // Agouti and depth: the hair shades itself towards the skin and pales towards its tip, so the coat
  // reads deep; each hair a little lighter or darker than the next, never speckled.
  diffuseColor.rgb *= mix(0.6, 1.06, vShell) * (0.9 + 0.16 * herdHash(id + 9.0));
}
#endif`)
      .replace("#include <opaque_fragment>", `#ifdef HERD_FUR
// Sheen: fur turned away from the view shows its lit tips, so the edges glow softly with the light
// the coat gets (dim at night), and the body reads round and soft rather than hard-edged.
{
  float facing = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
  outgoingLight += (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) * pow(1.0 - facing, 2.2) * ${FUR_SHEEN.toFixed(2)};
}
#endif
#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => fur ? "wilds-herd-skin-fur-v5" : "wilds-herd-skin-v3";
  return material;
}

const o = new Object3D();
/** The herd's instanced meshes (near, far) under `parent`, `capacity` animals each (or one capacity per level of detail). */
export class Herd {
  readonly meshes: InstancedMesh[];
  private readonly a: InstancedBufferAttribute[];
  private readonly b: InstancedBufferAttribute[];
  private readonly show: InstancedBufferAttribute[];
  readonly model: HerdModel;
  constructor(model: HerdModel, capacity: number | readonly number[], parent: Group) {
    this.model = model;
    const room = (i: number) => typeof capacity === "number" ? capacity : capacity[i]!;
    this.meshes = model.lods.map((g, i) => {
      const mesh = new InstancedMesh(g, model.material, room(i));
      mesh.name = `Wilds — ${model.kind} herd, lod ${i}`;
      mesh.count = 0; mesh.visible = false; mesh.frustumCulled = false; // shown by end(), once it has any to draw
      parent.add(mesh);
      return mesh;
    });
    this.a = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i) * 4), 4); m.geometry.setAttribute("instanceAnimA", at); return at; });
    this.b = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i) * 4), 4); m.geometry.setAttribute("instanceAnimB", at); return at; });
    this.show = this.meshes.map((m, i) => { const at = new InstancedBufferAttribute(new Float32Array(room(i)).fill(1), 1); m.geometry.setAttribute("instanceShow", at); return at; });
  }
  begin() { for (const m of this.meshes) m.count = 0; }
  /** One animal: where it stands, its heading and slope, its size, its clip (and the one fading out), antlers or not, and how much of it is shown (0..1, dissolving in or out). */
  add(lod: number, x: number, y: number, z: number, yaw: number, pitch: number, scale: number, clip: Clip, t: number, from: Clip, fromT: number, fade: number, antlers: boolean, show = 1) {
    const mesh = this.meshes[lod]!, i = mesh.count++;
    o.position.set(x, y, z); o.rotation.set(-pitch, yaw, 0, "YXZ"); o.scale.setScalar(scale); o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    const { start, frames } = this.model;
    const [a0, a1, af] = frameRows(start, clip, t, frames), [b0, b1, bf] = frameRows(start, from, fromT, frames);
    this.a[lod]!.setXYZW(i, a0, a1, af, fade);
    this.b[lod]!.setXYZW(i, b0, b1, bf, antlers ? 1 : 0);
    this.show[lod]!.setX(i, show);
  }
  end() {
    this.meshes.forEach((m, i) => { m.visible = m.count > 0; m.instanceMatrix.needsUpdate = true; this.a[i]!.needsUpdate = true; this.b[i]!.needsUpdate = true; this.show[i]!.needsUpdate = true; });
  }
  dispose() {
    for (const m of this.meshes) { m.removeFromParent(); m.dispose(); }
    disposeHerdModel(this.model);
  }
}
