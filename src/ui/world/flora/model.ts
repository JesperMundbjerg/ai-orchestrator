// models/flora.glb, loaded once for the whole world: the forest and the garden draw the same
// geometry and textures.
import { BufferAttribute, Mesh, type BufferGeometry, type MeshStandardMaterial, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** Each shape's `userData`: its `crown` (reach), `base` (lowest leaves) and `top` in metres, and how many
 *  indices are `seen`, before the `shade` ones that only cast its shadow. */
export interface FloraModel { shapes: ReadonlyMap<string, BufferGeometry>; map: Texture; normalMap: Texture }

let loading: Promise<FloraModel> | null = null;
export function loadFlora(): Promise<FloraModel> {
  loading ??= load().catch((error: unknown) => { loading = null; throw error; });
  return loading;
}

async function load(): Promise<FloraModel> {
  const gltf = await new GLTFLoader().loadAsync(new URL("../models/flora.glb", import.meta.url).href);
  const shapes = new Map<string, BufferGeometry>();
  let map: Texture | null = null, normalMap: Texture | null = null;
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const material = o.material as MeshStandardMaterial;
    map = material.map; normalMap = material.normalMap;
    const geometry = metres(o.geometry as BufferGeometry, o.scale.x), { crown, base, top, shade } = o.userData;
    geometry.userData = { crown, base, top, shade: shade * 3, seen: geometry.index!.count - shade * 3 };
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
