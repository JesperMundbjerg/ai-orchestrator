// A committed herd model (src/ui/world/models/deer.glb, moose.glb or rabbit.glb) read in Node without a
// browser: its glTF JSON, its skeleton as three bones, and its meshes' vertices skinned on the CPU
// from cervidRig's baked rows, as herd.ts's vertex shader skins them.
import { readFileSync } from "node:fs";
import { Bone, Matrix4, Object3D, Vector3 } from "three";
import type { Kind } from "../src/ui/world/wilds/cervidGait.ts";
import { accessor, readGlb, type Glb } from "./eagle.fixture.ts";

export const glbPath = (kind: Kind) => new URL(`../src/ui/world/models/${kind}.glb`, import.meta.url);
export const readCervid = (kind: Kind) => readGlb(readFileSync(glbPath(kind)));

/** `mane`: per vertex, how far the male's mane stands out (m); the shader pulls it in for females.
 * `shell` and `fur`, a rabbit's near model only: which fur shell a vertex is on (0 the skin, k/4 the
 * k-th of four) and how long the fur is there (m); empty where a model has none. */
export interface Lod { name: string; positions: number[]; joints: number[]; weights: number[]; indices: number[]; skin: number; mane: number[]; shell: number[]; fur: number[] }
export interface Cervid { root: Object3D; bones: Bone[]; inverses: Matrix4[]; lods: Lod[]; glb: Glb }

export function loadCervid(glb: Glb): Cervid {
  const { json } = glb;
  const skin = json.skins[0]!;
  const objects = json.nodes.map((n, i) => {
    const o = skin.joints.includes(i) ? new Bone() : new Object3D();
    o.name = n.name ?? "";
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  json.nodes.forEach((n, i) => { for (const c of n.children ?? []) objects[i]!.add(objects[c]!); });
  const root = new Object3D();
  for (const i of json.scenes[0]!.nodes) root.add(objects[i]!);
  root.updateMatrixWorld(true);
  const ibm = accessor(glb, skin.inverseBindMatrices).values;
  const inverses = skin.joints.map((_, j) => new Matrix4().fromArray(ibm, j * 16));
  const lods: Lod[] = [];
  json.nodes.forEach((n) => {
    if (n.mesh === undefined) return;
    const p = json.meshes[n.mesh]!.primitives[0]!;
    lods.push({
      name: n.name ?? "", skin: n.skin ?? -1,
      positions: accessor(glb, p.attributes.POSITION!).values,
      joints: accessor(glb, p.attributes.JOINTS_0!).values,
      weights: accessor(glb, p.attributes.WEIGHTS_0!).values,
      indices: accessor(glb, p.indices).values,
      mane: p.attributes._MANE === undefined ? [] : accessor(glb, p.attributes._MANE).values,
      shell: p.attributes._SHELL === undefined ? [] : accessor(glb, p.attributes._SHELL).values,
      fur: p.attributes._FUR === undefined ? [] : accessor(glb, p.attributes._FUR).values,
    });
  });
  lods.sort((a, b) => a.name.localeCompare(b.name));
  return { root, bones: skin.joints.map((j) => objects[j] as Bone), inverses, lods, glb };
}

const v = new Vector3(), sum = new Vector3(), m = new Matrix4();
/**
 * A level of detail's vertices posed by one baked row (cervidRig.bake's layout), as the shader skins
 * them; `antlers` false folds the antler bones to a point, as for a hind. Returns flat x, y, z.
 */
export function skinRow(lod: Lod, baked: Float32Array, bones: number, row: number, antlerBones: number[] = [], antlers = true): Float32Array {
  const out = new Float32Array(lod.positions.length);
  for (let i = 0; i < lod.positions.length / 3; i++) {
    sum.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = lod.weights[i * 4 + k]!, j = lod.joints[i * 4 + k]!;
      if (w <= 0) continue;
      if (!antlers && antlerBones.includes(j)) continue;
      m.fromArray(baked, (row * bones + j) * 16);
      sum.addScaledVector(v.fromArray(lod.positions, i * 3).applyMatrix4(m), w);
    }
    sum.toArray(out, i * 3);
  }
  return out;
}

/** Which joint moves a vertex most. */
export function strongest(lod: Lod, i: number): number {
  let best = 0;
  for (let k = 1; k < 4; k++) if (lod.weights[i * 4 + k]! > lod.weights[i * 4 + best]!) best = k;
  return lod.joints[i * 4 + best]!;
}
