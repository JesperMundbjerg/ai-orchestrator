// The furniture's model (scripts/blender/furniture.py makes it, docs/FURNITURE.md): every piece in one mesh, and the stuffs they
// are made of. Loaded with this module, as the garden is, so the office opens furnished and nothing changes shape later.
import { BufferAttribute, BufferGeometry, DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial, RepeatWrapping, RGBAFormat, RGFormat, SRGBColorSpace, UnsignedByteType, type InterleavedBufferAttribute, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** A piece's part of the file's buffers: first vertex, vertices, first index, indices; then the same for what casts its shadow. */
export type Range = [number, number, number, number, number, number, number, number];
interface Layer { name: string; metres: [number, number]; roughness: number; metalness: number; relief: number }
interface Extras { models: Record<string, Range>; reach: number; uv: number; layers: Layer[]; columns: number }

/** One side of a stuff's square, in pixels. */
const SIDE = 512;

const read = async () => {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../models/furniture.glb", import.meta.url).href);
  let found: Mesh | null = null;
  gltf.scene.traverse((o) => { if (o instanceof Mesh) found = o; });
  const mesh = found! as Mesh, { map, normalMap } = mesh.material as MeshStandardMaterial;
  return { mesh, sheets: [map!.image, normalMap!.image] as ImageBitmap[] };
};

/** The sheets as the texture arrays' bytes: colour with the height in its alpha, and the slopes. Lets the decoded sheets go. */
function squares([colours, slopes]: ImageBitmap[], layers: number, columns: number) {
  const colour = new Uint8Array(SIDE * SIDE * 4 * layers), slope = new Uint8Array(SIDE * SIDE * 2 * layers);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const square = (sheet: ImageBitmap, i: number) => {
    g.drawImage(sheet, -(i % columns) * SIDE, -Math.floor(i / columns) * SIDE);
    return g.getImageData(0, 0, SIDE, SIDE).data;
  };
  for (let i = 0; i < layers; i++) {
    const from = i * SIDE * SIDE, c = square(colours!, i);
    colour.set(c, from * 4);
    const s = square(slopes!, i);
    for (let k = 0; k < SIDE * SIDE; k++) {
      slope[(from + k) * 2] = s[k * 4]!;
      slope[(from + k) * 2 + 1] = s[k * 4 + 1]!;
      colour[(from + k) * 4 + 3] = s[k * 4 + 2]!;
    }
  }
  colours!.close();
  slopes!.close();
  return [colour, slope] as const;
}

function array(data: Uint8Array<ArrayBuffer>, layers: number, slopes: boolean): DataArrayTexture {
  const t = new DataArrayTexture(data, SIDE, SIDE, layers);
  t.format = slopes ? RGFormat : RGBAFormat;
  t.type = UnsignedByteType;
  if (!slopes) t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  // Floors and table tops are seen at a slant.
  t.anisotropy = slopes ? 4 : 8;
  t.needsUpdate = true;
  return t;
}

export interface FurnitureModel extends Extras { geometry: BufferGeometry; colour: DataArrayTexture; slope: DataArrayTexture }

/** The model, or null if it cannot load: the office then opens without its furniture. */
export const furnitureModel: FurnitureModel | null = await read().then(({ mesh, sheets }) => {
  const extras = mesh.userData as Extras, n = extras.layers.length;
  const [colour, slope] = squares(sheets, n, extras.columns);
  return { ...extras, geometry: mesh.geometry, colour: array(colour, n, false), slope: array(slope, n, true) };
}).catch((error: unknown) => {
  console.error("the furniture did not load", error);
  return null;
});

/** Uploads the stuffs and lets their bytes go: only the GPU has them then. Reads them again first if they have gone (the office was left, or the browser lost the GPU's memory). */
export async function settleFurniture(gl: WebGLRenderer): Promise<void> {
  if (!furnitureModel) return;
  const textures = [furnitureModel.colour, furnitureModel.slope];
  if (textures.some((t) => !t.image.data)) {
    try {
      const again = squares((await read()).sheets, furnitureModel.layers.length, furnitureModel.columns);
      textures.forEach((t, i) => { t.image.data = again[i]!; t.needsUpdate = true; });
    } catch (error) {
      console.error("the furniture's stuffs did not load again", error);
      return;
    }
  }
  for (const t of textures) {
    gl.initTexture(t);
    (t.image as { data: unknown }).data = null;
  }
}

/** The office is left: the GPU lets go of the stuffs; the next time they are read from the browser's cache. */
export function releaseFurniture() {
  furnitureModel?.colour.dispose();
  furnitureModel?.slope.dispose();
}

/** One piece (or what casts its shadow) as a geometry of its own; positions back in metres. */
export function piece({ geometry, reach, uv }: FurnitureModel, [firstVertex, vertices, firstIndex, indices]: number[]): BufferGeometry {
  const out = new BufferGeometry(), n = vertices!;
  const copy = (name: string, from: BufferAttribute | InterleavedBufferAttribute, array: Float32Array | Int8Array | Uint8Array, size: number, scale: number, normalized: boolean) => {
    const own = Math.min(from.itemSize, size);
    for (let i = 0; i < n; i++) for (let c = 0; c < own; c++) array[i * size + c] = from.getComponent(firstVertex! + i, c) * scale;
    out.setAttribute(name, new BufferAttribute(array, size, normalized));
  };
  const a = geometry.attributes;
  copy("position", a.position!, new Float32Array(n * 3), 3, reach, false);
  copy("normal", a.normal!, new Int8Array(n * 4), 4, 127, true);
  copy("uv", a.uv!, new Float32Array(n * 2), 2, uv, false);
  copy("color", a.color!, new Uint8Array(n * 4), 4, 255, true);
  copy("stuff", a._stuff!, new Uint8Array(n * 4), 4, 255, true);
  const index = geometry.index!.array.subarray(firstIndex!, firstIndex! + indices!);
  out.setIndex(new BufferAttribute(Uint16Array.from(index, (i) => i - firstVertex!), 1));
  return out;
}
