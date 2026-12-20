// A registry of regions: the spatial lookup and the composition of their terrain. Pure; no three.js.
// The world's registry is regions/index.ts (WORLD). Tests (and later, instances such as
// interiors, which live in a space of their own) build registries of their own.
import type { Area, Bounds, Candidate, Region } from "./types.ts";
import type { Rect } from "../building.ts";

/** The lookup's cell, in metres: 8 chunks (land.ts CHUNK is 32 m), so a chunk is in one cell. */
export const CELL = 256;
const SLUG = /^[a-z][a-z0-9-]*$/;
const NONE: readonly Region[] = [];
const key = (ix: number, iz: number) => (ix + 0x8000) * 0x10000 + (iz + 0x8000);

export const inside = (b: Bounds, x: number, z: number) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
export const overlaps = (a: Bounds, b: Bounds) => a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ;

export interface Registry {
  /** In blending order: each region is laid over every one before it. */
  readonly regions: readonly Region[];
  /** Every region's Areas entries, in the same order: the Areas menu. */
  readonly areas: readonly Area[];
  byId(id: string): Region | undefined;
  area(id: string): Area | undefined;
  /**
   * The regions whose bounds may hold this point, in blending order (no allocation). A superset:
   * the composition below checks each region's bounds itself.
   */
  near(x: number, z: number): readonly Region[];
  /** The regions whose bounds overlap a box, in blending order. */
  overlapping(b: Bounds): Region[];
  /** The regions whose bounds overlap a chunk's square (`size` metres, land.ts CHUNK). */
  inChunk(cx: number, cz: number, size: number): Region[];
  /** The height here over `below` (the ground's), every region holding the point laid on in order. */
  height(x: number, z: number, below: number, office: Rect, among?: readonly Region[]): number;
  /** Mix every region's colour here into `out`, in order; true if any changed it. */
  color(out: number[], x: number, z: number, y: number, steep: number, among?: readonly Region[]): boolean;
  /** The most snow any region holding the point says, 0 if none does. */
  snow(x: number, z: number, y: number, among?: readonly Region[]): number;
  /** Every region holding the spot keeps or reshapes the candidate, in order; false as soon as one keeps it out. */
  scenery(c: Candidate, office: Rect, among?: readonly Region[]): boolean;
  /** Whether deer or rabbits may stand here: false as soon as a region holding the point keeps them out. */
  grazers(kind: "deer" | "rabbit", x: number, z: number, among?: readonly Region[]): boolean;
}

/** Throws on a region that breaks the contract's static rules (docs/REGIONS.md, "Rules"). */
export function checkRegion(r: Region): void {
  const where = `region ${JSON.stringify(r.id)}`;
  if (!SLUG.test(r.id)) throw new Error(`${where}: the id must be a slug (a-z, 0-9, -)`);
  const b = r.bounds;
  if (![b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite) || b.minX >= b.maxX || b.minZ >= b.maxZ) throw new Error(`${where}: bounds must be a finite box with min < max`);
  const { calls, triangles, instances } = r.budget ?? {};
  if (![calls, triangles, instances].every((v) => Number.isInteger(v) && v! >= 0)) throw new Error(`${where}: the budget needs whole, non-negative calls, triangles and instances`);
  if (r.far && !(r.far.cell > 0 && r.far.drop >= 0 && overlaps(r.far.bounds, b))) throw new Error(`${where}: a far mesh needs a cell size, a drop and bounds within the region's`);
  if (r.scene && !r.scene.root) throw new Error(`${where}: a drawing needs the name of its scene root`);
}

export function createRegistry(list: readonly Region[]): Registry {
  const regions = Object.freeze([...list]);
  const ids = new Set<string>(), areaIds = new Set<string>();
  for (const r of regions) {
    checkRegion(r);
    if (ids.has(r.id)) throw new Error(`region ${JSON.stringify(r.id)} is registered twice`);
    ids.add(r.id);
    for (const a of r.areas) {
      if (areaIds.has(a.id)) throw new Error(`area ${JSON.stringify(a.id)} (region ${r.id}) is already another region's`);
      areaIds.add(a.id);
    }
  }
  const areas = Object.freeze(regions.flatMap((r) => r.areas));
  const rank = new Map(regions.map((r, i) => [r, i]));
  // Each cell lists the regions whose bounds overlap it, in blending order.
  const cells = new Map<number, Region[]>();
  for (const r of regions) {
    const b = r.bounds;
    for (let ix = Math.floor(b.minX / CELL); ix <= Math.floor(b.maxX / CELL); ix++) {
      for (let iz = Math.floor(b.minZ / CELL); iz <= Math.floor(b.maxZ / CELL); iz++) {
        const k = key(ix, iz), cell = cells.get(k);
        if (cell) cell.push(r);
        else cells.set(k, [r]);
      }
    }
  }
  const near = (x: number, z: number): readonly Region[] => cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? NONE;
  const overlapping = (b: Bounds): Region[] => {
    const found = new Set<Region>();
    for (let ix = Math.floor(b.minX / CELL); ix <= Math.floor(b.maxX / CELL); ix++) {
      for (let iz = Math.floor(b.minZ / CELL); iz <= Math.floor(b.maxZ / CELL); iz++) {
        for (const r of cells.get(key(ix, iz)) ?? NONE) if (overlaps(r.bounds, b)) found.add(r);
      }
    }
    return [...found].sort((a, b) => rank.get(a)! - rank.get(b)!);
  };
  return {
    regions,
    areas,
    byId: (id) => regions.find((r) => r.id === id),
    area: (id) => areas.find((a) => a.id === id),
    near,
    overlapping,
    inChunk: (cx, cz, size) => overlapping({ minX: cx * size, maxX: (cx + 1) * size, minZ: cz * size, maxZ: (cz + 1) * size }),
    height(x, z, below, office, among = near(x, z)) {
      let h = below;
      for (let i = 0; i < among.length; i++) {
        const r = among[i]!, f = r.terrain?.height;
        if (f && inside(r.bounds, x, z)) h = f(x, z, h, office);
      }
      return h;
    },
    color(out, x, z, y, steep, among = near(x, z)) {
      let changed = false;
      for (let i = 0; i < among.length; i++) {
        const r = among[i]!, f = r.terrain?.color;
        if (f && inside(r.bounds, x, z) && f(out, x, z, y, steep)) changed = true;
      }
      return changed;
    },
    snow(x, z, y, among = near(x, z)) {
      let most = 0;
      for (let i = 0; i < among.length; i++) {
        const r = among[i]!, f = r.terrain?.snow;
        if (f && inside(r.bounds, x, z)) most = Math.max(most, f(x, z, y));
      }
      return most;
    },
    scenery(c, office, among = near(c.x, c.z)) {
      for (let i = 0; i < among.length; i++) {
        const r = among[i]!, f = r.terrain?.scenery;
        if (f && inside(r.bounds, c.x, c.z) && !f(c, office)) return false;
      }
      return true;
    },
    grazers(kind, x, z, among = near(x, z)) {
      for (let i = 0; i < among.length; i++) {
        const r = among[i]!, f = r.terrain?.grazers;
        if (f && inside(r.bounds, x, z) && !f(kind, x, z)) return false;
      }
      return true;
    },
  };
}
