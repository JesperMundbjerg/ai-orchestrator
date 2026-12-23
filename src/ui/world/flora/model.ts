// models/flora.glb, loaded once for the whole world: the forest and the garden draw the same
// geometry and textures. Once the textures are on the GPU their decoded images (5 MB) are let go; the
// same file, from the browser's cache, gives them back when the office is opened again in another
// renderer or the browser has lost the GPU's memory.
import { BufferAttribute, Mesh, type BufferGeometry, type MeshStandardMaterial, type Texture, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** Each shape's `userData`: its `crown` (reach), `base` (lowest leaves) and `top` in metres, and how many
 *  indices are `seen`, before the `shade` ones that only cast its shadow. `light`
 *  is the index of what draws it from afar (stand.ts; null: the same), those `shade` ones after it, its leaf cards
 *  `grow` times as large; `reach` scales `_pivot`. */
export interface FloraModel { shapes: ReadonlyMap<string, BufferGeometry>; map: Texture; normalMap: Texture }

const texturesOf = (m: FloraModel): Texture[] => [m.map, m.normalMap];

/** The one model, and which renderer's GPU has its textures: only one at a time, as only one office is open. */
export class FloraStore {
  private readonly read: () => Promise<FloraModel>;
  private model: FloraModel | null = null;
  /** Whether the decoded images are in the textures. */
  private decoded = false;
  /** The renderer that has the textures, their images let go. */
  private holder: WebGLRenderer | null = null;
  private filling: Promise<void> | null = null;
  private readonly waits = new WeakMap<WebGLRenderer, Promise<FloraModel | null>>();
  private readonly failed = new WeakSet<WebGLRenderer>();
  private readonly watched = new WeakSet<WebGLRenderer>();
  constructor(read: () => Promise<FloraModel>) { this.read = read; }

  /** The file alone, before there is a renderer: then the first office opens with its trees in it. */
  async preload(): Promise<void> { await this.fill().catch((error: unknown) => console.error("the flora model did not load", error)); }
  /** The model if it can be drawn here at once, else null. */
  now(gl: WebGLRenderer): FloraModel | null { return this.decoded || this.holder === gl ? this.model : null; }
  /** It could not be had for this renderer. */
  lacks(gl: WebGLRenderer): boolean { return this.failed.has(gl); }
  /** The model with its textures on this renderer's GPU and their images let go; null (and said) if the file cannot be had. */
  load(gl: WebGLRenderer): Promise<FloraModel | null> {
    let wait = this.waits.get(gl);
    if (!wait) this.waits.set(gl, wait = this.up(gl).catch((error: unknown) => {
      console.error("the flora model did not load", error);
      this.failed.add(gl);
      return null;
    }).finally(() => { this.waits.delete(gl); }));
    return wait;
  }
  private async up(gl: WebGLRenderer): Promise<FloraModel> {
    while (this.holder !== gl) {
      if (!this.decoded) await this.fill();
      if (this.decoded) this.upload(gl);
    }
    return this.model!;
  }
  /** The images into the textures: the first time with the model itself, later from the same file, out of the browser's cache. */
  private fill(): Promise<void> {
    return this.filling ??= this.read().then((fresh) => {
      const old = this.model;
      if (old) texturesOf(fresh).forEach((t, i) => { const mine = texturesOf(old)[i]!; mine.source.data = t.image; mine.needsUpdate = true; });
      else this.model = fresh;
      this.decoded = true;
    }).finally(() => { this.filling = null; });
  }
  private upload(gl: WebGLRenderer): void {
    for (const t of texturesOf(this.model!)) {
      gl.initTexture(t);
      if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
    }
    this.decoded = false;
    this.holder = gl;
    if (this.watched.has(gl)) return;
    this.watched.add(gl);
    gl.domElement.addEventListener("webglcontextrestored", () => {
      if (this.holder !== gl) return;
      // Until the images are back, no texture has anything to upload.
      for (const t of texturesOf(this.model!)) t.version = 0;
      this.fill().then(() => { if (this.holder === gl) this.upload(gl); }, (error: unknown) => console.error("the flora's textures did not load again", error));
    });
  }
}

export const FLORA = new FloraStore(load);
/** The model with its textures on this renderer's GPU; null if it cannot be had. */
export const loadFlora = (gl: WebGLRenderer): Promise<FloraModel | null> => FLORA.load(gl);

async function load(): Promise<FloraModel> {
  const gltf = await new GLTFLoader().loadAsync(new URL("../models/flora.glb", import.meta.url).href);
  const shapes = new Map<string, BufferGeometry>();
  let map: Texture | null = null, normalMap: Texture | null = null;
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const material = o.material as MeshStandardMaterial;
    map = material.map; normalMap = material.normalMap;
    const geometry = metres(o.geometry as BufferGeometry, o.scale.x), { crown, base, top, shade, light, grow, reach } = o.userData;
    geometry.userData = { crown, base, top, shade: shade * 3, grow, reach, light: null };
    // In the file the two indices are one: seen, shade, light.
    const index = geometry.index!.array as Uint16Array, seen = geometry.userData.seen = index.length - (shade + light) * 3, end = seen + shade * 3;
    if (light) {
      geometry.setIndex(new BufferAttribute(index.slice(0, end), 1));
      geometry.userData.light = new BufferAttribute(new Uint16Array([...index.subarray(end), ...index.subarray(seen, end)]), 1);
    }
    shapes.set(o.name, geometry);
    material.dispose();
  });
  if (!map || !normalMap || !shapes.size) throw new Error("the flora model lacks its shapes or its atlas");
  return { shapes, map, normalMap };
}

/** The file's whole-number positions as metres, so an instance's matrix needs no scale of the file's own. */
function metres(geometry: BufferGeometry, step: number): BufferGeometry {
  const from = geometry.getAttribute("position"), to = new Float32Array(from.count * 3);
  for (let i = 0; i < from.count; i++) { to[i * 3] = from.getX(i) * step; to[i * 3 + 1] = from.getY(i) * step; to[i * 3 + 2] = from.getZ(i) * step; }
  geometry.setAttribute("position", new BufferAttribute(to, 3));
  geometry.computeBoundingSphere(); geometry.computeBoundingBox();
  return geometry;
}
