// The tunnels' pieces as they come from Blender (models/tunnels.glb, scripts/blender/tunnels.py): one
// packed mesh, its pieces by name, and the painted stuffs as one texture array (colour, with the
// height in alpha). Loaded with the region and let go with it; the decoded pictures are dropped once
// the GPU has them.
import { BufferAttribute, BufferGeometry, DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, RepeatWrapping, SRGBColorSpace, type MeshStandardMaterial, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export interface Kit {
  /** Every piece by name, its positions in `reach` metres to 1. */
  pieces: Map<string, BufferGeometry>;
  reach: number; uv: number; tint: number; sway: number;
  stuffs: DataArrayTexture;
  dispose(): void;
}
const ATTRIBUTES = { position: "position", normal: "normal", uv: "uv", color: "aTint", _stuff: "aStuff" } as const;

export async function loadKit(): Promise<Kit> {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../../models/tunnels.glb", import.meta.url).href);
  let found: Mesh | null = null;
  gltf.scene.traverse((o) => { if (o instanceof Mesh) found = o; });
  const mesh = found! as Mesh, { map, emissiveMap } = mesh.material as MeshStandardMaterial;
  const { models, reach, uv, tint, sway, size } = mesh.userData as { models: Record<string, [number, number, number, number]>; reach: number; uv: number; tint: number; sway: number; size: number };
  const all = mesh.geometry, pieces: Kit["pieces"] = new Map();
  for (const [piece, [first, many, from, count]] of Object.entries(models)) {
    const g = new BufferGeometry();
    for (const [name, to] of Object.entries(ATTRIBUTES)) {
      // (The loader may give a packed attribute an array of its own, padded to four.)
      const a = all.getAttribute(name), stride = "data" in a ? (a.data as { stride: number }).stride : a.itemSize, offset = "offset" in a ? (a.offset as number) : 0;
      const own = new (a.array.constructor as Uint8ArrayConstructor)(many * a.itemSize);
      for (let i = 0; i < many; i++) for (let c = 0; c < a.itemSize; c++) own[i * a.itemSize + c] = a.array[(first + i) * stride + offset + c]!;
      g.setAttribute(to, new BufferAttribute(own, a.itemSize, a.normalized));
    }
    g.setIndex(new BufferAttribute((all.index!.array as Uint16Array).slice(from, from + count), 1));
    pieces.set(piece, g);
  }
  all.dispose();
  const stuffs = layers(map!, emissiveMap!, size);
  return { pieces, reach, uv, tint, sway, stuffs, dispose: () => { stuffs.dispose(); for (const g of pieces.values()) g.dispose(); } };
}

/** The two tall pictures, colour and height, as the layers of one array. */
function layers(colour: Texture, height: Texture, size: number): DataArrayTexture {
  const tall = (colour.image as ImageBitmap).height;
  const read = (t: Texture) => {
    const image = t.image as ImageBitmap, c = new OffscreenCanvas(size, tall).getContext("2d", { willReadFrequently: true })!;
    c.drawImage(image, 0, 0);
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
    return c.getImageData(0, 0, size, tall).data;
  };
  const data = new Uint8Array(read(colour)), h = read(height);
  for (let i = 0; i < h.length; i += 4) data[i + 3] = h[i]!;
  const t = new DataArrayTexture(data, size, size, tall / size);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  t.onUpdate = () => { t.source.data.data = null; };
  return t;
}
