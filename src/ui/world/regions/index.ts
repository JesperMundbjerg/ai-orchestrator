// The world's regions, in blending order: each is laid over every one before it, and the Areas
// menu lists their entries in the same order. Adding a region is one more line here
// (docs/REGIONS.md, "Adding a region in 6 steps"). Pure: the land worker, the far-mesh worker
// and the office's chunk import it, so a region's drawing is listed apart, in regions/draw.ts.
import { createRegistry } from "./registry.ts";
import { mountain } from "./mountain/region.ts";
import { office } from "./office/region.ts";
import { beach } from "./beach/region.ts";
import { fishing } from "./fishing/region.ts";
import { atlantis, glowCavern, mouths, theDeep, tunnels } from "./deep/region.ts";

export const WORLD = createRegistry([
  office,
  mountain,
  beach,
  fishing,
  ...mouths,
  tunnels,
  glowCavern,
  atlantis,
  theDeep,
]);

export type { Area, Bounds, Budget, Candidate, Far, OfficeShape, Place, Region, Terrain } from "./types.ts";
export { CELL, checkRegion, createRegistry, inside, overlaps, type Registry } from "./registry.ts";
