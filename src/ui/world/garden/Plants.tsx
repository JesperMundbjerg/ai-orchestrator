import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry, Color } from "three";
import type { Planting } from "../planting.ts";
import { indoors, type Planter, type Pot } from "./indoor.ts";
import { gardenModel, MATERIALS } from "./model.ts";
import { plantMesh, type Shape } from "./plantMesh.ts";
import { growing, type Growing } from "./species.ts";
import { castShadows, type Caster } from "./shade.ts";

// The garden's low plants and water lilies, and the office's potted plants and planters: one draw call
// each, however much grows. The garden's sway in the vertex shader.

const shapes = new Map<string, Shape>([...gardenModel?.shapes ?? []].map(([name, g]) => [name, { position: g.getAttribute("position").array, normal: g.getAttribute("normal").array, uv: g.getAttribute("uv").array, index: g.index!.array }]));

/** Everything here as one mesh; `casters` are drawn into the shadows in its place. */
function meshOf(plants: Growing[], casters: readonly Caster[] = []): BufferGeometry {
  const c = new Color();
  const m = castShadows(plantMesh(plants, shapes, (hex) => c.set(hex).toArray() as [number, number, number]), casters);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(m.position, 3));
  g.setAttribute("normal", new BufferAttribute(m.normal, 4, true));
  g.setAttribute("uv", new BufferAttribute(m.uv, 2, true));
  g.setAttribute("plant", new BufferAttribute(m.plant, 4));
  g.setAttribute("dye", new BufferAttribute(m.dye, 4, true));
  g.setIndex(new BufferAttribute(m.index, 1));
  g.setDrawRange(0, m.seen);
  return g;
}

/** They catch the trees' shadows and cast none. */
export function GardenPlants({ planting }: { planting: Planting }) {
  const geometry = useMemo(() => gardenModel && meshOf(growing(planting.plants, planting.lilies)), [planting]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  return geometry && MATERIALS ? <mesh geometry={geometry} material={MATERIALS.plant} receiveShadow /> : null;
}

/** The potted plants and what grows in the planters. Give them the same arrays while nothing has moved: new ones plant again. */
export function IndoorPlants({ pots, planters }: { pots: readonly Pot[]; planters: readonly Planter[] }) {
  const geometry = useMemo(() => gardenModel && meshOf(indoors(pots, planters), pots.map(({ pos, height }) => ({ pos, foot: 0.2, crown: 0.12 + 0.17 * height, from: 0.4 + height * 0.35, to: 0.4 + height }))), [pots, planters]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry || !MATERIALS) return null;
  const { start, count } = geometry.drawRange, all = geometry.index!.count;
  return (
    <mesh
      geometry={geometry} material={MATERIALS.plant} castShadow receiveShadow
      onBeforeShadow={() => geometry.setDrawRange(count, all - count)}
      onAfterShadow={() => geometry.setDrawRange(start, count)}
    />
  );
}

/** A few plants standing in the frame they are put in, such as the credits' seedling, casting their own shadows. Give the same array while nothing has changed. */
export function SmallPlant({ plants, castShadow = false }: { plants: Growing[]; castShadow?: boolean }) {
  const geometry = useMemo(() => gardenModel && meshOf(plants), [plants]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  return geometry && MATERIALS ? <mesh geometry={geometry} material={MATERIALS.plant} castShadow={castShadow} receiveShadow /> : null;
}
