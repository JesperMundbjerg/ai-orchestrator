// The beach-volleyball region: two courts side by side on a sand pad cut into the dune on a lake's
// south shore, east of the office, with a pale sand beach running down to the water. Pure: bounds,
// terrain share, Areas entry and budget. The drawing (courts, nets, sand detail, scenery, the two
// rallies) is Draw.tsx; docs/WILDS.md ("The beach") describes it.
import { look } from "../place.ts";
import type { Budget, Region } from "../types.ts";

/** The pad's middle, on the 4 m terrain grid (so the drawn sand lines up with the terrain's cells). */
export const CENTRE = { x: 312, z: -164 };
/** The pad's flat half-extents in plan: along x (the courts' length) and z (side by side). */
export const PAD = { x: 17, z: 17 };
/** Metres over which the pad's flattening and its sand fall away to nothing. */
export const FALL = 20;
/** The pad's height: dry sand a little above the water (WATER is −0.8). */
export const LEVEL = 0.35;
/** Each court's half-length (along its local z) and half-width (local x), and the net's top. */
export const COURT = { half: 8, halfWidth: 4, net: 2.43 };
/** The courts' plan centres: side by side along z, 14 m apart (6 m between their sidelines). */
export const COURTS = [
  { x: CENTRE.x, z: CENTRE.z + 7 },
  { x: CENTRE.x, z: CENTRE.z - 7 },
] as const;
/**
 * The courts' turn about y: their local z (length) runs along world +x, parallel to the shore, and
 * their local x (the net's line) along world −z. three's rotation.y, as Rally's `court.yaw`.
 */
export const COURT_YAW = Math.PI / 2;
/** The beach along the shore: a strip of sand where the ground is low, x within ±STRIP of the pad. */
export const STRIP = 40;
const WATER = -0.8;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** How far a plan point lies outside a box round CENTRE (0 inside it). */
const outside = (x: number, z: number, hx: number, zLow: number, zHigh: number) =>
  Math.hypot(Math.max(Math.abs(x - CENTRE.x) - hx, 0), Math.max(CENTRE.z + zLow - z, 0, z - (CENTRE.z + zHigh)));

/** 1 on the pad, falling smoothly to 0 FALL beyond it. The height is flattened by it. */
export const padWeight = (x: number, z: number) => 1 - smooth(outside(x, z, PAD.x, -PAD.z, PAD.z) / FALL);
/**
 * How much of the ground here is sand (0 to 1), given its height: the pad and a margin round it,
 * and the low ground of the beach strip down to the lake (the strip reaches +z, where the water is).
 */
export function sandWeight(x: number, z: number, y: number): number {
  const pad = 1 - smooth((outside(x, z, PAD.x, -PAD.z, PAD.z) - 3) / 12);
  const strip = 1 - smooth(outside(x, z, STRIP - 12, -6, 26) / 12);
  const low = 1 - smooth((y - 0.9) / 1.4);
  return Math.max(pad, strip * low);
}

/** Linear-space warm pale sand, damp sand at the water's edge. Constants: nothing allocates per call. */
const SAND = [0.71, 0.55, 0.33];
const WET = [0.42, 0.33, 0.2];

/** What the region's own drawing costs at most, apart from the rallies (measured: 22,407 triangles). */
export const SCENERY_BUDGET: Budget = { calls: 3, triangles: 26000, instances: 0 };
/**
 * The share kept for one court's rally (Players.tsx, `RALLY_BUDGET`). region.ts is imported by the
 * workers and must not import the drawing, so the share is declared here; Draw.tsx reports an error
 * if the rally it mounts declares more, and the headless check measures both together.
 */
export const RALLY_SHARE: Budget = { calls: 8, triangles: 16000, instances: 64 };
export const beach: Region = {
  id: "beach",
  name: "Beach volley",
  bounds: { minX: CENTRE.x - STRIP, maxX: CENTRE.x + STRIP, minZ: CENTRE.z - PAD.z - FALL, maxZ: CENTRE.z + 38 },
  terrain: {
    // Flattened towards LEVEL on the pad (cut into the dune behind, filled towards the water).
    height: (x, z, below) => below + (LEVEL - below) * padWeight(x, z),
    color(out, x, z, y) {
      const w = sandWeight(x, z, y);
      if (w <= 0) return false;
      // Damp, darker sand in the last 30 cm above the water.
      const damp = 1 - smooth((y - WATER) / 0.3);
      for (let k = 0; k < 3; k++) {
        const sand = SAND[k]! + (WET[k]! - SAND[k]!) * damp;
        out[k] = out[k]! + (sand - out[k]!) * w;
      }
      return true;
    },
    // Nothing growing on the sand; trees keep a little further off, so the palms (drawn) stand alone.
    scenery(c) {
      const w = sandWeight(c.x, c.z, c.y);
      if (c.kind === "pine" || c.kind === "oak") return w < 0.05 && outside(c.x, c.z, PAD.x, -PAD.z, PAD.z) > 12;
      return w < 0.3;
    },
  },
  areas: [
    {
      id: "beach",
      label: "Beach volley",
      hint: "Two sand courts by the lake, a 2 vs 2 rally on each",
      // Off the courts' east end, a little up, looking along both: the dune and its palms on the
      // left, the lake on the right, the empty gap between the courts behind the eagle.
      place: () => ({ ...look([CENTRE.x + 27, CENTRE.z + 1], [CENTRE.x - 4, CENTRE.z], -0.16), lift: 0.35 }),
    },
  ],
  // Draw.tsx (WILDS.md lists it): the solids (one merged vertex-coloured mesh), the nets (one
  // see-through mesh), the sand (one draped, textured mesh), plus each court's rally.
  budget: {
    calls: SCENERY_BUDGET.calls + 2 * RALLY_SHARE.calls,
    triangles: SCENERY_BUDGET.triangles + 2 * RALLY_SHARE.triangles,
    instances: SCENERY_BUDGET.instances + 2 * RALLY_SHARE.instances,
  },
  scene: { root: "Beach volley" },
};
