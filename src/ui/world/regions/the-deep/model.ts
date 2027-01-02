// The deep's models (models/thedeep.glb, scripts/blender/thedeep.py), loaded with the region and let go with it. The
// decoded pictures are dropped once the GPU has them, and the vertices' own copies too.
import { type BufferGeometry, Mesh, type Texture, type MeshStandardMaterial, type Object3D } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Grid } from "./solids.ts";

/** What a uv of 1 stands for, in metres, and how wide the timber's picture is (thedeep_glb.py, thedeep_paint.py). */
const SPAN = 80, TIMBER = 2;

export interface Model {
  /** Every mesh by name, as the file places it (its own scale and middle); share its geometry, do not dispose of it. */
  meshes: Map<string, Mesh>;
  timber: Texture; slope: Texture; sails: Texture;
  /** What the animal cannot swim through, by the part it belongs to. */
  solids: Map<string, Grid>;
  dispose(): void;
}

/** Lets a picture's decoded copy go as soon as the GPU has it. */
function dropped(t: Texture): Texture {
  t.onUpdate = () => { (t.image as ImageBitmap | null)?.close?.(); t.onUpdate = null; };
  return t;
}

export async function loadModel(): Promise<Model> {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../../models/thedeep.glb", import.meta.url).href);
  const meshes = new Map<string, Mesh>(), solids = new Map<string, Grid>(), geometries: BufferGeometry[] = [];
  let material: MeshStandardMaterial | null = null;
  for (const o of [...gltf.scene.children] as (Object3D & { geometry?: BufferGeometry })[]) {
    const field = o.geometry?.getAttribute("_field");
    if (field) { solids.set(o.name.replace(/_solid$/, ""), { ...(o.userData.solid as Omit<Grid, "data">), data: field.array as Uint8Array }); continue; }
    if (!(o instanceof Mesh)) continue;
    material ??= o.material as MeshStandardMaterial;
    const g = o.geometry as BufferGeometry;
    g.computeBoundingSphere();
    geometries.push(g);
    meshes.set(o.name, o);
  }
  const { map, normalMap, emissiveMap } = material!;
  for (const t of [map!, normalMap!]) { t.repeat.setScalar(SPAN / TIMBER); t.anisotropy = 8; }
  emissiveMap!.repeat.setScalar(SPAN);
  const textures = [map!, normalMap!, emissiveMap!].map(dropped);
  return {
    meshes, solids, timber: map!, slope: normalMap!, sails: emissiveMap!,
    dispose() { for (const g of geometries) g.dispose(); for (const t of textures) { (t.image as ImageBitmap | null)?.close?.(); t.dispose(); } material!.dispose(); },
  };
}
