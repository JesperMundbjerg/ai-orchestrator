import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry, Color } from "three";
import type { Planting } from "../planting.ts";
import { gardenModel, MATERIALS } from "./model.ts";
import { plantMesh, type Shape } from "./plantMesh.ts";
import { growing } from "./species.ts";

// The garden's low plants and water lilies: one draw call for all of them, swaying in the vertex
// shader. They catch the trees' shadows and cast none.

export function GardenPlants({ planting }: { planting: Planting }) {
  const geometry = useMemo(() => {
    if (!gardenModel) return null;
    const shapes = new Map<string, Shape>([...gardenModel.shapes].map(([name, g]) => [name, { position: g.getAttribute("position").array, normal: g.getAttribute("normal").array, uv: g.getAttribute("uv").array, index: g.index!.array }]));
    const c = new Color();
    const m = plantMesh(growing(planting.plants, planting.lilies), shapes, (hex) => c.set(hex).toArray() as [number, number, number]);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(m.position, 3));
    g.setAttribute("normal", new BufferAttribute(m.normal, 4, true));
    g.setAttribute("uv", new BufferAttribute(m.uv, 2, true));
    g.setAttribute("plant", new BufferAttribute(m.plant, 4));
    g.setAttribute("dye", new BufferAttribute(m.dye, 4, true));
    g.setIndex(new BufferAttribute(m.index, 1));
    return g;
  }, [planting]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  return geometry && MATERIALS ? <mesh geometry={geometry} material={MATERIALS.plant} receiveShadow /> : null;
}
