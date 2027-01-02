// What a region is: the one contract every area of the world implements (docs/REGIONS.md).
// Types only. A region's own file (regions/<slug>/region.ts) builds one `Region`, and the
// registry (regions/index.ts) lists it. Nothing here may import three.js or React: the land
// worker, the far-mesh worker and the office's chunk all read regions.
import type { Rect } from "../building.ts";
import type { Place as Planting } from "../wilds/land.ts";

/**
 * A plan box in world metres: x across, z out of the front door (the mountain stands at -x, +z),
 * y up. Closed: a point on its edge is inside.
 */
export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * A spot the ground offers a piece of the shared scenery (trees, rocks, grass, reeds; land.ts
 * draws them in fixed batches). A region's `scenery` rule may keep it out, or change its kind or
 * size. `chance` is a seeded random in [0, 1) of this spot, for thinning.
 */
export interface Candidate extends Planting {
  chance: number;
}

/**
 * A region's share of the terrain. Pure, seeded functions of world position: called per vertex and
 * per scenery spot, in the land worker, the far-mesh worker and on the main thread. They never
 * allocate, read a clock or Math.random, or keep state between calls. Each is optional.
 */
export interface Terrain {
  /**
   * The height here, given `below`: the ground's height plus every earlier region's. Return
   * `below` where the region adds nothing, and exactly `below` on its bounds' edge, so no seam.
   */
  height?(x: number, z: number, below: number, office: Rect): number;
  /**
   * Mix the region's bare ground into `out[0..2]` (linear RGB, already the colour below) for a vertex
   * here, at height `y`, `steep` its rise over run. Optionally write what lies over it, 0 to 1 each,
   * drawn per pixel: snow `out[3]`, rock `[4]`, groomed snow `[5]`, forest floor `[6]`, and the metres
   * across a groomed run `[7]` (wilds/terrainMesh.ts, `Ground`; docs/MOUNTAIN.md). Return false and leave `out` as it
   * was where the region adds nothing, and on its bounds' edge.
   */
  color?(out: number[], x: number, z: number, y: number, steep: number): boolean;
  /** Snow cover, 0 bare to 1 deep. The world takes the most any region says; no grass or reeds over 0.5. */
  snow?(x: number, z: number, y: number): number;
  /** Rules for the shared scenery: false keeps `c` out; changing `c.kind` or `c.size` reshapes it. */
  scenery?(c: Candidate, office: Rect): boolean;
  /** Where deer and rabbits may stand or walk (wilds/animals.ts): false keeps them off this point. Absent: anywhere. */
  grazers?(kind: "deer" | "rabbit", x: number, z: number): boolean;
}

/**
 * A coarse mesh of the region for beyond the resident chunks (haze.ts HAND_OVER, 124 m), built
 * once off-thread from the same `height()` and colours (regions/far.ts `farMesh`). Its positions
 * are relative to its bounds' corner, (minX, 0, minZ): the drawing places the mesh there.
 */
export interface Far {
  /** The box the mesh spans; its (minX, minZ) corner is the mesh's own origin. */
  bounds: Bounds;
  /** Cell size in metres. */
  cell: number;
  /** Lowered by this, so it always meets the finer chunks from below at the hand-over. */
  drop: number;
  /** Whether a cell with a corner here is drawn: where the region stands out of the ground. */
  covers(x: number, z: number): boolean;
}

/**
 * The most the region's own drawing may cost, everything of it in view at once. The headless check
 * (test/wilds.browser.mjs, `__wilds.regions()`) counts its scene root's meshes against it.
 */
export interface Budget {
  /** Draw calls. */
  calls: number;
  /** Triangles, each instance counted (at full capacity). */
  triangles: number;
  /** Instances across its instanced meshes (their capacity). */
  instances: number;
}

/** Where the view stands and which way it looks: yaw 0 looks to -z; pitch and lift as in Player's FlyTarget. */
export interface Place {
  pos: [number, number];
  yaw: number;
  pitch?: number;
  lift?: number;
  /** Under the water: the height of the animal itself, world metres, in free water of a lake or a cave (regions/deep). It always jumps there. */
  under?: number;
}

/** What a place may depend on in the office as drawn. */
export interface OfficeShape {
  frontDoor: { z: number };
}

/** An entry of the Areas menu: a named place to take the founder's eagle to. */
export interface Area {
  /** Unique across the whole world. */
  id: string;
  label: string;
  /** One short line under the label: what you can do there. */
  hint: string;
  place: (office: OfficeShape) => Place;
}

export interface Region {
  /** A slug, unique, also its folder: regions/<id>/. */
  id: string;
  /** For people: docs, logs, errors. */
  name: string;
  /** Where the region may change anything. Outside it, nothing of the region is asked. */
  bounds: Bounds;
  /** Its share of the terrain; omitted, it adds none (the office hub). */
  terrain?: Terrain;
  /** Its far mesh, if it should be seen from beyond the resident chunks. */
  far?: Far;
  /** Its entries in the Areas menu, in order (may be empty). */
  areas: readonly Area[];
  /** The most its own drawing may cost. */
  budget: Budget;
  /**
   * Scene object names of its drawing (regions/draw.ts): `root` holds all of it and is what the
   * budget is measured on. `ready` must be drawn before a jump anywhere outdoors fades back in
   * (Player.tsx `landReady`; a mesh once it has geometry), such as a far mesh seen from everywhere:
   * name only what the region builds as soon as the founder is outside.
   */
  scene?: { root: string; ready?: readonly string[] };
}
