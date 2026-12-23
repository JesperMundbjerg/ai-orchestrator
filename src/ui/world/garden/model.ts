// The garden's model (scripts/blender/garden.py makes it): one atlas, a colour map and a normal map,
// that everything in the garden is painted from, and its shapes. Loaded with this module, as the
// eagle is (Bird.tsx), so the office opens with its garden in it.
import { Mesh, MeshStandardMaterial, type BufferGeometry, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { gardenMaterials } from "./materials.ts";

export interface GardenModel {
  colour: Texture;
  normal: Texture;
  shapes: Map<string, BufferGeometry>;
}

/** The model, or null if it cannot load: the office then opens without the garden's ground and stones. */
export const gardenModel: GardenModel | null = await new GLTFLoader().loadAsync(new URL("../models/garden.glb", import.meta.url).href).then((gltf) => {
  const shapes = new Map<string, BufferGeometry>();
  let paint: MeshStandardMaterial | null = null;
  gltf.scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    shapes.set(o.name, o.geometry as BufferGeometry);
    if (o.material instanceof MeshStandardMaterial) paint = o.material;
  });
  const { map, normalMap } = paint! as MeshStandardMaterial;
  if (!map || !normalMap) throw new Error("the garden model lacks its atlas");
  // Ground is seen at a slant: without this it blurs a few metres off.
  map.anisotropy = 4;
  return { colour: map, normal: normalMap, shapes };
}).catch((error: unknown) => {
  console.error("the garden model did not load", error);
  return null;
});

/** The surfaces painted from it. */
export const MATERIALS = gardenModel && gardenMaterials(gardenModel);
