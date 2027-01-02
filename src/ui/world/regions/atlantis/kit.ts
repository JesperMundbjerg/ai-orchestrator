// The city's pieces as they come from Blender (models/atlantis.glb, scripts/blender/atlantis.py): one packed mesh, its
// pieces by name, and sixteen painted stuffs as one texture array (colour, with the height in alpha). Loaded with the
// region and let go with it; the decoded pictures are dropped once the GPU has them.
import { BufferAttribute, BufferGeometry, DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, type MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** First vertex, vertices, first index, indices; then the same for the piece's simple form, where it has one. */
type Range = number[];
export interface Kit {
  /** Every piece, its positions in `reach` metres to 1. */
  pieces: Map<string, { near: BufferGeometry; far: BufferGeometry | null }>;
  reach: number; uv: number; tint: number;
  stuffs: DataArrayTexture;
  vertices: number; indices: number;
  dispose(): void;
}

const ATTRIBUTES = { position: "position", normal: "normal", uv: "uv", color: "aTint", _stuff: "aStuff" } as const;

export async function loadKit(): Promise<Kit> {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../../models/atlantis.glb", import.meta.url).href);
  let found: Mesh | null = null;
  gltf.scene.traverse((o) => { if (o instanceof Mesh) found = o; });
  const mesh = found! as Mesh, { map, emissiveMap } = mesh.material as MeshStandardMaterial;
  const { models, reach, uv, tint, size } = mesh.userData as { models: Record<string, Range>; reach: number; uv: number; tint: number; size: number };
  const all = mesh.geometry, pieces: Kit["pieces"] = new Map();
  let vertices = 0, indices = 0;
  const part = (r: Range): BufferGeometry => {
    const [first, many, from, count] = r as [number, number, number, number], g = new BufferGeometry();
    for (const [name, to] of Object.entries(ATTRIBUTES)) {
      // (The loader gives each packed attribute its own array, padded to four.)
      const a = all.getAttribute(name), array = a.array, stride = "data" in a ? (a.data as { stride: number }).stride : a.itemSize, offset = "offset" in a ? (a.offset as number) : 0;
      const own = new (array.constructor as Uint8ArrayConstructor)(many * a.itemSize);
      for (let i = 0; i < many; i++) for (let c = 0; c < a.itemSize; c++) own[i * a.itemSize + c] = array[(first + i) * stride + offset + c]!;
      g.setAttribute(to, new BufferAttribute(own, a.itemSize, a.normalized));
    }
    g.setIndex(new BufferAttribute((all.index!.array as Uint16Array).slice(from, from + count), 1));
    vertices += many; indices += count;
    return g;
  };
  for (const [name, r] of Object.entries(models)) pieces.set(name, { near: part(r), far: r.length > 4 ? part(r.slice(4)) : null });
  all.dispose();
  const stuffs = layers(map!, emissiveMap!, size);
  return { pieces, reach, uv, tint, stuffs, vertices, indices, dispose: () => stuffs.dispose() };
}

/** The two tall pictures, colour and height, as the layers of one array. */
function layers(colour: Texture, height: Texture, size: number): DataArrayTexture {
  const tall = (colour.image as ImageBitmap).height, data = new Uint8Array(size * tall * 4);
  const read = (t: Texture) => {
    const image = t.image as ImageBitmap, c = new OffscreenCanvas(size, tall).getContext("2d", { willReadFrequently: true })!;
    c.drawImage(image, 0, 0);
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
    return c.getImageData(0, 0, size, tall).data;
  };
  data.set(read(colour));
  const h = read(height);
  for (let i = 0; i < h.length; i += 4) data[i + 3] = h[i]!;
  const t = new DataArrayTexture(data, size, size, tall / size);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  // Only the GPU keeps them.
  t.onUpdate = () => { t.source.data.data = null; };
  return t;
}
