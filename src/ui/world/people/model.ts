// models/people.glb (scripts/blender/people.py): parts of people (heads, hair, bodies, clothes, gear), each at three
// sizes, in one vertex and one index buffer, with one painted atlas and one normal map. Loaded when somebody is about
// to be drawn and let go when nobody is; once the textures are on the GPU their decoded images are let go, and the
// same file, from the browser's cache, gives them back if the browser loses the GPU's memory.
import { BufferAttribute, BufferGeometry, Vector3, type Mesh, type MeshStandardMaterial, type Texture, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { BONES, type Rest } from "./figure.ts";

/** Whose body: one of the builds the model has (`rest`); people.glb has a man's, "m", and a woman's, "w". */
export type Who = string;
/** First vertex, vertices, first index, indices. */
type Range = [number, number, number, number];
interface Part { who: string; mirror: boolean; sizes: Range[]; cut?: Record<string, Range[]> }

export interface PeopleModel {
  geometry: BufferGeometry;
  parts: Record<string, Part>;
  /** Where each body's joints are at rest. */
  rest: Record<string, Rest>;
  /** What 1 stands for in the positions, and the grey that stands for a part's plain colour. */
  reach: number;
  plain: number;
  map: Texture;
  normalMap: Texture;
}

const texturesOf = (m: PeopleModel) => [m.map, m.normalMap];

async function read(url: string): Promise<PeopleModel> {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);
  let mesh: Mesh | null = null;
  gltf.scene.traverse((o) => { if ((o as Mesh).isMesh) mesh = o as Mesh; });
  const found = mesh! as Mesh, material = found.material as MeshStandardMaterial;
  const { parts, rest, bones, reach, turns, plain } = found.userData as { parts: Record<string, Part>; rest: Record<string, [number, number, number][]>; bones: string[]; reach: number; turns: number; plain: number };
  if (bones.join() !== BONES.join()) throw new Error("the people model's bones are not figure.ts's");
  const map = material.map!, normalMap = material.normalMap!;
  map.anisotropy = 4;
  // The file's texture coordinates are so many times too small: they pack better.
  for (const t of [map, normalMap]) t.repeat.setScalar(turns);
  return {
    geometry: found.geometry, parts, reach, plain, map, normalMap,
    rest: Object.fromEntries(Object.entries(rest).map(([who, at]) => [who, Object.fromEntries(at.map((p, i) => [BONES[i]!, new Vector3(...p)])) as Rest])),
  };
}

/** One model file, shared by all who draw from it. */
export class PeopleStore {
  private readonly url: string;
  private users = 0;
  private loading: Promise<PeopleModel> | null = null;
  private forget: (() => void) | null = null;
  constructor(url: string) { this.url = url; }

  /** The model with its textures on this renderer's GPU; `release` once for each `use`. */
  async use(gl: WebGLRenderer): Promise<PeopleModel> {
    this.users++;
    return this.loading ??= read(this.url).then(async (model) => {
      await settle(model, gl);
      const again = () => {
        // Until the images are back there is nothing to upload.
        for (const t of texturesOf(model)) t.version = 0;
        read(this.url).then((fresh) => {
          texturesOf(model).forEach((t, i) => { t.source.data = texturesOf(fresh)[i]!.image; t.needsUpdate = true; });
          return settle(model, gl);
        }).catch((error: unknown) => console.error("the people's textures did not load again", error));
      };
      gl.domElement.addEventListener("webglcontextrestored", again);
      this.forget = () => { gl.domElement.removeEventListener("webglcontextrestored", again); for (const t of texturesOf(model)) t.dispose(); };
      if (!this.users) this.drop();
      return model;
    }, (error: unknown) => { this.loading = null; throw error; });
  }
  release(): void { if (--this.users === 0) this.drop(); }
  private drop(): void {
    if (!this.forget) return; // Still loading: dropped as it arrives.
    this.forget();
    this.forget = this.loading = null;
  }
}
export const PEOPLE = new PeopleStore(new URL("../models/people.glb", import.meta.url).href);

/** Uploads the textures one at a time, and lets their decoded images go. */
async function settle(model: PeopleModel, gl: WebGLRenderer): Promise<void> {
  for (const t of texturesOf(model)) {
    gl.initTexture(t);
    if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
    await new Promise((r) => setTimeout(r, 20));
  }
}

const SWAP = BONES.map((b) => (b.endsWith("_L") ? BONES.indexOf(b.replace("_L", "_R") as (typeof BONES)[number]) : b.endsWith("_R") ? BONES.indexOf(b.replace("_R", "_L") as (typeof BONES)[number]) : BONES.indexOf(b)));

/**
 * Parts as one geometry, at size `size` (0 the largest). A part is its name, or `name:cut` without what the cut's
 * clothes cover; one modelled for the left side only comes with its mirror image. No parts are a triangle of no size.
 */
export function assemble(model: PeopleModel, names: readonly string[], size: number): BufferGeometry {
  const wanted = names.flatMap((name) => {
    const [id, cut] = name.split(":") as [string, string | undefined], part = model.parts[id];
    const range = part && (cut ? part.cut?.[cut] : part.sizes)?.[size];
    if (!range) throw new Error(`the people model has no ${name}`);
    return (part.mirror ? [false, true] : [false]).map((mirror) => ({ range, mirror }));
  });
  const vertices = wanted.reduce((n, w) => n + w.range[1], 0) || 3, indices = wanted.reduce((n, w) => n + w.range[3], 0) || 3;
  const from = model.geometry.attributes, all = model.geometry.index!;
  const position = new Int16Array(vertices * 4), normal = new Int8Array(vertices * 4), uv = new Uint16Array(vertices * 2);
  const bones = new Uint8Array(vertices * 4), shares = new Uint8Array(vertices * 4), look = new Uint8Array(vertices * 4), index = new Uint32Array(indices);
  let v = 0, n = 0;
  for (const { range: [v0, count, i0, size], mirror } of wanted) {
    const s = mirror ? -1 : 1;
    for (let i = 0; i < count; i++) {
      const a = v0 + i, b = v + i;
      for (let c = 0; c < 3; c++) {
        position[b * 4 + c] = Math.round(from.position!.getComponent(a, c) * 32767) * (c ? 1 : s);
        normal[b * 4 + c] = Math.round(from.normal!.getComponent(a, c) * 127) * (c ? 1 : s);
      }
      for (let c = 0; c < 2; c++) uv[b * 2 + c] = Math.round(from.uv!.getComponent(a, c) * 65535);
      for (let c = 0; c < 4; c++) {
        const bone = from.skinIndex!.getComponent(a, c);
        bones[b * 4 + c] = mirror ? SWAP[bone]! : bone;
        shares[b * 4 + c] = Math.round(from.skinWeight!.getComponent(a, c) * 255);
        look[b * 4 + c] = from._look!.getComponent(a, c);
      }
    }
    for (let i = 0; i < size; i += 3) {
      index[n + i] = all.getX(i0 + i) + v;
      index[n + i + 1] = all.getX(i0 + i + (mirror ? 2 : 1)) + v;
      index[n + i + 2] = all.getX(i0 + i + (mirror ? 1 : 2)) + v;
    }
    v += count; n += size;
  }
  const out = new BufferGeometry();
  out.setAttribute("position", new BufferAttribute(position, 4, true));
  out.setAttribute("normal", new BufferAttribute(normal, 4, true));
  out.setAttribute("uv", new BufferAttribute(uv, 2, true));
  out.setAttribute("bones", new BufferAttribute(bones, 4));
  out.setAttribute("shares", new BufferAttribute(shares, 4, true));
  out.setAttribute("look", new BufferAttribute(look, 4));
  out.setIndex(new BufferAttribute(index, 1));
  return out;
}
