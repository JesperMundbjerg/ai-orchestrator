// The committed eagle model (src/ui/world/models/eagle.glb) read in Node without a browser: its glTF
// JSON, its skeleton as three bones (for eagleRig), and its vertices skinned on the CPU as the GPU
// would draw them. For the pose tests (owl-pose.test.ts) and the model's own (eagle-model.test.ts).
import { readFileSync } from "node:fs";
import { Bone, Matrix4, Object3D, Quaternion, Vector3 } from "three";

export const GLB_PATH = new URL("../src/ui/world/models/eagle.glb", import.meta.url);

interface Accessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }
interface GltfNode { name?: string; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; mesh?: number; skin?: number }
export interface Gltf {
  asset: { version: string };
  scenes: { nodes: number[] }[];
  nodes: GltfNode[];
  meshes: { primitives: { attributes: Record<string, number>; indices: number; material: number }[] }[];
  materials: { name: string; alphaMode?: string; doubleSided?: boolean; extensions?: Record<string, unknown> }[];
  skins: { joints: number[]; inverseBindMatrices: number }[];
  accessors: Accessor[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  images: { bufferView: number; mimeType: string; name?: string }[];
}

export interface Glb { bytes: Buffer; json: Gltf; bin: Buffer }

export function readGlb(bytes: Buffer = readFileSync(GLB_PATH)): Glb {
  if (bytes.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB");
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Gltf;
  const at = 20 + jsonLength, binLength = bytes.readUInt32LE(at);
  return { bytes, json, bin: bytes.subarray(at + 8, at + 8 + binLength) };
}

const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const READ: Record<number, [number, (b: Buffer, o: number) => number, number]> = {
  5121: [1, (b, o) => b.readUInt8(o), 255], 5123: [2, (b, o) => b.readUInt16LE(o), 65535],
  5125: [4, (b, o) => b.readUInt32LE(o), 1], 5126: [4, (b, o) => b.readFloatLE(o), 1],
};
/** An accessor's values, flat, as numbers (normalized integers scaled to 0..1). */
export function accessor(glb: Glb, index: number): { values: number[]; width: number; count: number } {
  const a = glb.json.accessors[index]!, view = glb.json.bufferViews[a.bufferView]!;
  const [size, read, max] = READ[a.componentType]!, width = WIDTH[a.type]!;
  const stride = view.byteStride ?? size * width, base = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const values: number[] = [];
  for (let i = 0; i < a.count; i++) for (let k = 0; k < width; k++) {
    const v = read(glb.bin, base + i * stride + k * size);
    values.push(a.normalized ? v / max : v);
  }
  return { values, width, count: a.count };
}

export interface Part { material: string; positions: number[]; joints: number[]; weights: number[]; indices: number[] }
export interface Eagle {
  /** The eagle's frame: the scene's root, at rest, unturned, as Bird's clone of it. */
  root: Object3D;
  /** The skin's joints, in the skin's order, and their inverse bind matrices. */
  bones: Bone[];
  inverses: Matrix4[];
  parts: Part[];
}

/** The model's scene as three objects (bones for the skin's joints) and its mesh's skinned parts. */
export function loadEagle(glb: Glb = readGlb()): Eagle {
  const { json } = glb, skin = json.skins[0]!;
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
  const parts = json.meshes[0]!.primitives.map((p) => ({
    material: json.materials[p.material]!.name,
    positions: accessor(glb, p.attributes.POSITION!).values,
    joints: accessor(glb, p.attributes.JOINTS_0!).values,
    weights: accessor(glb, p.attributes.WEIGHTS_0!).values,
    indices: accessor(glb, p.indices).values,
  }));
  return { root, bones: skin.joints.map((j) => objects[j] as Bone), inverses, parts };
}

/** Which bone moves a vertex most: its strongest joint's name. */
export function strongest(eagle: Eagle, part: Part, i: number): string {
  let best = 0;
  for (let k = 1; k < 4; k++) if (part.weights[i * 4 + k]! > part.weights[i * 4 + best]!) best = k;
  return eagle.bones[part.joints[i * 4 + best]!]!.name;
}

const skinning: Matrix4[] = [];
const v = new Vector3(), sum = new Vector3(), q = new Quaternion();
/**
 * Every vertex of the posed eagle (bones as they are now) in its frame, bird units, as the GPU skins
 * them; `keep` picks vertices by the name of the bone that moves them most.
 */
export function skinned(eagle: Eagle, keep: (bone: string) => boolean = () => true): Vector3[] {
  eagle.root.updateMatrixWorld(true);
  eagle.bones.forEach((b, j) => { (skinning[j] ??= new Matrix4()).multiplyMatrices(b.matrixWorld, eagle.inverses[j]!); });
  const out: Vector3[] = [];
  for (const part of eagle.parts) {
    for (let i = 0; i < part.positions.length / 3; i++) {
      if (!keep(strongest(eagle, part, i))) continue;
      sum.set(0, 0, 0);
      for (let k = 0; k < 4; k++) {
        const w = part.weights[i * 4 + k]!;
        if (w > 0) sum.addScaledVector(v.fromArray(part.positions, i * 3).applyMatrix4(skinning[part.joints[i * 4 + k]!]!), w);
      }
      out.push(sum.clone());
    }
  }
  return out;
}

/** A bone's orientation now relative to rest, in the eagle's frame. */
export function turned(bone: Object3D, rest: Quaternion): Quaternion {
  return bone.getWorldQuaternion(q).multiply(rest.clone().invert()).clone();
}
