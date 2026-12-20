// The beach-volleyball region: a sand beach on the east shore of the lake behind the office (the
// water the front door turns its back on, towards −z), two courts side by side on a flat pad above
// it, loungers along the waterline, and offshore a deepened seabed for the coral reef and open water
// for the dolphins. Pure: bounds, terrain share, places, Areas entry and budget. The drawing
// (courts, nets, sand, sea surface, scenery, and the crew's rallies, sunbathers, dolphins and reef)
// is Draw.tsx, loaded lazily (regions/draw.ts); docs/WILDS.md ("The beach") describes it.
import { look } from "../place.ts";
import type { Budget, Region } from "../types.ts";

const WATER = -0.8;
/** The pad's middle, on the 4 m terrain grid (so the drawn sand lines up with the terrain's cells). */
export const CENTRE = { x: 112, z: -208 };
/** The pad's flat half-extents in plan: along x (the courts side by side) and z (their length). */
export const PAD = { x: 17, z: 17 };
/** Metres over which the pad's flattening falls away to nothing. */
export const FALL = 20;
/** The pad's height: dry sand 1.15 m above the water. */
export const LEVEL = 0.35;
/** Each court's half-length (along its local z) and half-width (local x), and the net's top. */
export const COURT = { half: 8, halfWidth: 4, net: 2.43 };
/** The courts' plan centres: side by side along x, 14 m apart (6 m between their sidelines); the first by the water. */
export const COURTS = [
  { x: CENTRE.x - 7, z: CENTRE.z },
  { x: CENTRE.x + 7, z: CENTRE.z },
] as const;
/** The courts' turn about y (three's rotation.y, Rally's `court.yaw`): their length runs along z, parallel to the shore. */
export const COURT_YAW = 0;
/** The beach: from the pad's west edge the sand slopes into the lake, about 1:10, meeting the water ~10 m out. */
export const SHORE = { from: CENTRE.x - PAD.x, reach: 32 };
/** The reef's disc (reef's `Reef`): its seabed 4 m below the water on the shore side, 10 m on the far side. */
export const REEF = { x: 10, z: -212, radius: 20 };
/** Where the dolphins swim (fin's `Dolphins`): open water ~55 m off the beach, north of the reef. */
export const DOLPHINS = { x: 30, z: -178, radius: 16 };
/** How far the reef's carving blends out beyond its radius. */
const REEF_BLEND = 16;

/** The loungers along the waterline (world plan; they stand on the sand), head towards the land (+x): yaw π/2. */
export const LOUNGERS: ReadonlyArray<{ x: number; z: number; yaw: number; taken: boolean }> = [-14, -7, 0, 7, 14].flatMap((z, i) =>
  [-0.8, 0.8].map((dz, k) => ({ x: CENTRE.x - 21, z: CENTRE.z + z + dz, yaw: Math.PI / 2, taken: (i * 2 + k) % 5 !== 3 })),
);

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** How far a plan point lies outside a box given relative to CENTRE (0 inside it). */
const outside = (x: number, z: number, x0: number, x1: number, z0: number, z1: number) =>
  Math.hypot(Math.max(CENTRE.x + x0 - x, 0, x - (CENTRE.x + x1)), Math.max(CENTRE.z + z0 - z, 0, z - (CENTRE.z + z1)));

/** 1 on the pad, falling smoothly to 0 FALL beyond it. The height is flattened by it. */
export const padWeight = (x: number, z: number) => 1 - smooth(outside(x, z, -PAD.x, PAD.x, -PAD.z, PAD.z) / FALL);
/** The beach's profile, d metres out from the pad's west edge: a gentle slope steepening a little underwater. */
export const shoreProfile = (d: number) => LEVEL - 0.1 * d - 0.002 * d * d;
/** How much the beach's profile holds here: 1 beside the pad, fading along the shore and far out. */
function shoreWeight(x: number, z: number) {
  const d = SHORE.from - x;
  if (d <= 0) return 0;
  return smooth(d / 3) * (1 - smooth((Math.abs(z - CENTRE.z) - PAD.z) / FALL)) * (1 - smooth((d - (SHORE.reach - 14)) / 14));
}
/** The reef's seabed target: 4 m below the water on its shore (east) side, 10 m on its far side. */
export const reefFloor = (x: number) => WATER - 4 - 6 * smooth((REEF.x + REEF.radius - x) / (2 * REEF.radius));
const reefWeight = (x: number, z: number) => 1 - smooth((Math.hypot(x - REEF.x, z - REEF.z) - REEF.radius) / REEF_BLEND);

/**
 * How much of the ground here is sand (0 to 1), given its height: the pad and a margin round it,
 * and the low ground along the shores near it, under the shallows too.
 */
export function sandWeight(x: number, z: number, y: number): number {
  const pad = 1 - smooth((outside(x, z, -PAD.x, PAD.x, -PAD.z, PAD.z) - 3) / 12);
  const strip = 1 - smooth(outside(x, z, -60, 28, -40, 28) / 12);
  const low = 1 - smooth((y - 0.9) / 1.4), shallow = smooth((y - WATER + 4) / 2);
  return Math.max(pad, strip * low * shallow);
}

/** Linear-space warm pale sand, damp sand at the water's edge. Constants: nothing allocates per call. */
const SAND = [0.71, 0.55, 0.33];
const WET = [0.42, 0.33, 0.2];

/** What the region's own drawing costs at most, apart from the crew's parts (measured: see WILDS.md). */
export const SCENERY_BUDGET: Budget = { calls: 4, triangles: 36000, instances: 0 };
/**
 * The shares kept for the crew's drawings mounted under the region's root: one court's rally
 * (Players.tsx `RALLY_BUDGET`), one sunbather (`SUNBATHERS_BUDGET`, per figure), the dolphins
 * (Dolphins.tsx) and the reef (Reef.tsx). region.ts is imported by the workers and must not import
 * the drawing, so the shares are declared here; Draw.tsx reports an error if a part declares more,
 * and the headless check measures everything together.
 */
export const RALLY_SHARE: Budget = { calls: 8, triangles: 16000, instances: 64 };
export const SUNBATHER_SHARE: Budget = { calls: 2, triangles: 3000, instances: 8 };
export const DOLPHINS_SHARE: Budget = { calls: 4, triangles: 20000, instances: 16 };
export const REEF_SHARE: Budget = { calls: 12, triangles: 80000, instances: 2500 };
/** How many loungers have someone on them. */
export const SUNBATHERS = LOUNGERS.filter((l) => l.taken).length;
const total = (k: keyof Budget) => SCENERY_BUDGET[k] + 2 * RALLY_SHARE[k] + SUNBATHERS * SUNBATHER_SHARE[k] + DOLPHINS_SHARE[k] + REEF_SHARE[k];

export const beach: Region = {
  id: "beach",
  name: "Beach volley",
  // The reef's blend on the west, the beach's sand on the east; the lake's south channel and the
  // rising ground to the north.
  bounds: { minX: REEF.x - REEF.radius - REEF_BLEND, maxX: CENTRE.x + 40, minZ: CENTRE.z - 52, maxZ: CENTRE.z + 40 },
  terrain: {
    height(x, z, below) {
      // Flattened towards LEVEL on the pad, the beach sloping from it into the lake, the reef's
      // seabed carved deeper (never raised).
      let h = below + (LEVEL - below) * padWeight(x, z);
      const s = shoreWeight(x, z);
      if (s > 0) h += (shoreProfile(SHORE.from - x) - h) * s;
      const r = reefWeight(x, z);
      if (r > 0) h += (Math.min(reefFloor(x), h) - h) * r;
      return h;
    },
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
    // Nothing growing on the sand; trees keep off the pad, so the palms (drawn) stand alone.
    scenery(c) {
      const w = sandWeight(c.x, c.z, c.y);
      if (c.kind === "pine" || c.kind === "oak") return w < 0.05 && outside(c.x, c.z, -PAD.x, PAD.x, -PAD.z, PAD.z) > 14;
      return w < 0.3;
    },
  },
  areas: [
    {
      id: "beach",
      label: "Beach volley",
      hint: "Sand courts on the lake behind the office, a 2 vs 2 rally on each",
      // Off the courts' north end, a little up, looking along both: the lake on the left, the
      // loungers along its shore, the gap between the courts behind the eagle.
      place: () => ({ ...look([CENTRE.x, CENTRE.z + 28], [CENTRE.x, CENTRE.z - 4], -0.16), lift: 0.35 }),
    },
  ],
  budget: { calls: total("calls"), triangles: total("triangles"), instances: total("instances") },
  scene: { root: "Beach volley" },
};
