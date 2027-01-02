// The underwater world's regions: the tunnels, the three worlds, and a small one for each mouth's
// basin in a lake's bed. Pure (the workers import it). Their shape is network.ts, their drawing is
// loaded by the way to swim there (route.ts, regions/draw.ts). docs/UNDERWATER.md.
import type { Area, Bounds, Budget, Region } from "../types.ts";
import { BASIN, carved, LINES, MOUTHS, RIM, WORLDS, type Mouth, type WorldId } from "./network.ts";

/** What any cave may cost with everything in view, a world and its tunnels together (PLAN's budget is for the view; this is the world's own). */
const WORLD_BUDGET: Budget = { calls: 220, triangles: 250000, instances: 4000 };

/** The worlds their builders have made. Only these have their place in the Areas menu: a builder adds their own with their drawing (regions/draw.ts). The others can be swum to. */
export const BUILT: readonly WorldId[] = ["atlantis", "the-deep"];

const around = (id: WorldId): Bounds => { const h = WORLDS[id], r = h.reach + 4; return { minX: h.x - r, maxX: h.x + r, minZ: h.z - r, maxZ: h.z + r }; };
const places: Partial<Record<WorldId, Area["place"]>> = {};
/** Where the Areas menu arrives in a world, whether or not it is in the menu yet. */
export const arrivalIn = (id: WorldId) => places[id]!;
const world = (id: WorldId, name: string, area: Omit<Area, "id">): Region => ((places[id] = area.place), { id, name, bounds: around(id), areas: BUILT.includes(id) ? [{ id, ...area }] : [], budget: WORLD_BUDGET, scene: { root: `Deep — ${id}` } });

/** Each arrival is where a tunnel comes in, looking into the hall. */
export const glowCavern = world("glow-cavern", "The glowing cavern", {
  label: "The glowing cavern", hint: "Under the land by the east lake, lit by living things",
  place: () => ({ pos: [101, -102], yaw: 2.25, pitch: -0.12, under: -29 }),
});
export const atlantis = world("atlantis", "Atlantis", {
  label: "Atlantis", hint: "The drowned city, seen from the balcony high in its west wall",
  place: () => ({ pos: [73, 112], yaw: Math.PI / 2 + 0.1, pitch: -0.3, under: -28 }),
});
export const theDeep = world("the-deep", "The deep", {
  label: "The deep", hint: "The lowest and darkest: mind the trench",
  place: () => ({ pos: [-46, 92], yaw: -2.1, pitch: -0.2, under: -80 }),
});

const all = LINES.map((l) => l.box);
export const tunnels: Region = {
  id: "tunnels",
  name: "The tunnels under the lakes",
  bounds: { minX: Math.min(...all.map((b) => b[0])) - 2, maxX: Math.max(...all.map((b) => b[3])) + 2, minZ: Math.min(...all.map((b) => b[2])) - 2, maxZ: Math.max(...all.map((b) => b[5])) + 2 },
  areas: [],
  budget: { calls: 420, triangles: 250000, instances: 4000 },
  scene: { root: "Deep — tunnels" },
};

const mouth = (m: Mouth): Region => {
  const r = m.r + BASIN + RIM + 0.5;
  return {
    id: `mouth-${m.id}`,
    name: `The mouth in ${m.lake} (${m.id})`,
    bounds: { minX: m.x - r, maxX: m.x + r, minZ: m.z - r, maxZ: m.z + r },
    terrain: { height: (x, z, below) => carved(m, x, z, below) },
    areas: [],
    budget: { calls: 0, triangles: 0, instances: 0 },
  };
};
export const mouths: readonly Region[] = MOUTHS.map(mouth);
