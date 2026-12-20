// The beach-volleyball region: a sand beach at the north tip of the lake straight behind the office
// (the water opposite the front door, towards −z), two courts side by side on a flat pad filled into
// the lake's tip, the beach sloping south into the water, loungers along the waterline, and out in
// the lake a deepened seabed for the coral reef and open water for the dolphins. Pure: bounds,
// terrain share, places, Areas entry, budget, and a rule keeping deer and rabbits off it. The drawing
// (courts, nets, sand, sea surface, scenery, and the crew's rallies, sunbathers, dolphins and reef)
// is Draw.tsx, loaded lazily (regions/draw.ts); docs/WILDS.md ("The beach") describes it.
//
// The region's frame: (u, v) metres from CENTRE, u towards the land (+z), v towards −x, so the water
// lies to −u; a point of the frame is at world (CENTRE.x − v, CENTRE.z + u), and the drawing's root
// is turned FRAME_YAW about y to match.
import { look } from "../place.ts";
import type { Budget, Region } from "../types.ts";
import { SUNBATHERS_BUDGET } from "./athleteSun.ts";
import { SUNGLASSES_BUDGET } from "./benchPlace.ts";
import { RALLY_BUDGET } from "./rally.ts";
import { TURTLES_BUDGET } from "./turtleShape.ts";

const WATER = -0.8;
/** The pad's middle, on the 4 m terrain grid (so the drawn sand lines up with the terrain's cells): on the −z axis. */
export const CENTRE = { x: 0, z: -108 };
/** The drawing's turn about y (three's rotation.y): the frame's −u (the water) is the world's −z. */
export const FRAME_YAW = -Math.PI / 2;
/** A world point in the region's frame. */
export const frameU = (_x: number, z: number) => z - CENTRE.z;
export const frameV = (x: number, _z: number) => CENTRE.x - x;
/** A frame point (u, v) in the world. */
export const toWorldX = (_u: number, v: number) => CENTRE.x - v;
export const toWorldZ = (u: number, _v: number) => CENTRE.z + u;
/** The pad's flat half-extents in the frame: along u (inland) and v (along the shore). */
export const PAD = { x: 17, z: 17 };
/** Metres over which the pad's flattening falls away to nothing. */
export const FALL = 20;
/** The pad's height: dry sand 1.15 m above the water. */
export const LEVEL = 0.35;
/** Each court's half-length (along its local z) and half-width (local x), and the net's top. */
export const COURT = { half: 8, halfWidth: 4, net: 2.43 };
/** The courts' world plan centres: side by side, 14 m apart (6 m between their sidelines); the first by the water. */
export const COURTS = [
  { x: CENTRE.x, z: CENTRE.z - 7 },
  { x: CENTRE.x, z: CENTRE.z + 7 },
] as const;
/** The courts' world turn about y (Rally's `court.yaw`): their length runs along x, parallel to the shore. */
export const COURT_YAW = FRAME_YAW;
/** The beach: from the pad's lake edge (u = −PAD.x) the sand slopes into the lake, about 1:10, meeting the water ~10 m out. */
export const SHORE = { from: -PAD.x, reach: 32, half: 50 };
/** The reef's disc (reef's `Reef`), world: its seabed 4 m below the water on the shore (north) side, 10 m on the far side. */
export const REEF = { x: 8, z: -184, radius: 20 };
/** Where the dolphins swim (fin's `Dolphins`), world: open water over 3.25 m deep south of the reef, inside its dive site. */
export const DOLPHINS = { x: -4, z: -226, radius: 14 };
/** How far the reef's carving blends out beyond its radius. */
const REEF_BLEND = 16;

/** The loungers along the waterline (world plan; they stand on the sand), head towards the land (+z): yaw 0. */
export const LOUNGERS: ReadonlyArray<{ x: number; z: number; yaw: number; taken: boolean }> = [-14, -7, 0, 7, 14].flatMap((v, i) =>
  [-0.8, 0.8].map((dv, k) => ({ x: CENTRE.x - (v + dv), z: CENTRE.z - 21, yaw: 0, taken: (i * 2 + k) % 5 !== 3 })),
);

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** How far a frame point lies outside a box of the frame (0 inside it). */
const outside = (u: number, v: number, u0: number, u1: number, v0: number, v1: number) => Math.hypot(Math.max(u0 - u, 0, u - u1), Math.max(v0 - v, 0, v - v1));

/** 1 on the pad, falling smoothly to 0 FALL beyond it (world point). The height is flattened by it. */
export const padWeight = (x: number, z: number) => 1 - smooth(outside(frameU(x, z), frameV(x, z), -PAD.x, PAD.x, -PAD.z, PAD.z) / FALL);
/** The beach's profile, d metres out from the pad's lake edge: a gentle slope steepening a little underwater. */
export const shoreProfile = (d: number) => LEVEL - 0.1 * d - 0.002 * d * d;
/** Across the lake's width the beach holds; it fades out 20 m beyond. */
const along = (v: number) => 1 - smooth((Math.abs(v) - SHORE.half) / 20);
/** The reef's seabed target: 4 m below the water on its shore (north) side, 10 m on its far side. */
export const reefFloor = (z: number) => WATER - 4 - 6 * smooth((REEF.z + REEF.radius - z) / (2 * REEF.radius));
const reefWeight = (x: number, z: number) => 1 - smooth((Math.hypot(x - REEF.x, z - REEF.z) - REEF.radius) / REEF_BLEND);

/**
 * How much of the ground here is sand (0 to 1), given its height: the pad and a margin round it,
 * and the low ground along the beach, under the shallows too.
 */
export function sandWeight(x: number, z: number, y: number): number {
  const u = frameU(x, z), v = frameV(x, z);
  const pad = 1 - smooth((outside(u, v, -PAD.x, PAD.x, -PAD.z, PAD.z) - 3) / 12);
  const strip = 1 - smooth(outside(u, v, -60, 22, -SHORE.half - 6, SHORE.half + 6) / 12);
  const low = 1 - smooth((y - 0.9) / 1.4), shallow = smooth((y - WATER + 4) / 2);
  return Math.max(pad, strip * low * shallow);
}

/** Linear-space warm pale sand, damp sand at the water's edge. Constants: nothing allocates per call. */
const SAND = [0.71, 0.55, 0.33];
const WET = [0.42, 0.33, 0.2];

/** What the region's own drawing costs at most, apart from the crew's parts (measured: see WILDS.md). */
export const SCENERY_BUDGET: Budget = { calls: 4, triangles: 36000, instances: 0 };
/**
 * The crew's drawings mounted under the region's root: a rally per court (`RALLY_BUDGET`, from the
 * pure rally.ts), the sunbathers (`SUNBATHERS_BUDGET`, all of them, from the pure athleteSun.ts),
 * the turtles (`TURTLES_BUDGET`, turtleShape.ts) and the benches' sunglasses (`SUNGLASSES_BUDGET`,
 * benchPlace.ts) count their own budgets. The dolphins (Dolphins.tsx) and the reef (Reef.tsx) declare theirs only
 * in their drawing, which region.ts must not import (the workers import it), so their shares are
 * kept here; Draw.tsx reports an error if either declares more, and the headless check measures
 * everything together.
 */
export const DOLPHINS_SHARE: Budget = { calls: 3, triangles: 22280, instances: 177 };
export const REEF_SHARE: Budget = { calls: 24, triangles: 223340, instances: 717 };
/** How many loungers have someone on them. */
export const SUNBATHERS = LOUNGERS.filter((l) => l.taken).length;
const total = (k: keyof Budget) => SCENERY_BUDGET[k] + 2 * RALLY_BUDGET[k] + SUNBATHERS_BUDGET[k] + DOLPHINS_SHARE[k] + REEF_SHARE[k] + TURTLES_BUDGET[k] + SUNGLASSES_BUDGET[k];

export const beach: Region = {
  id: "beach",
  name: "Beach volley",
  // The beach across the lake's tip and its fade on either side; the pad's fall short of the
  // office's bounds (z −64) on the north; the reef's blend on the south.
  bounds: { minX: CENTRE.x - SHORE.half - 22, maxX: CENTRE.x + SHORE.half + 22, minZ: REEF.z - REEF.radius - REEF_BLEND - 2, maxZ: -66 },
  terrain: {
    height(x, z, below) {
      const u = frameU(x, z), v = frameV(x, z), w = along(v);
      let h = below;
      // Behind the beach line, across the lake's tip: filled up to the sand's level (never cut),
      // fading out inland.
      if (u >= SHORE.from) h += (Math.max(h, LEVEL) - h) * w * (1 - smooth((u - PAD.x) / 14));
      // In front of it, the beach sloping into the lake (raised to it, never cut: the lake's own
      // banks stand), fading out far out.
      else h += (Math.max(h, shoreProfile(SHORE.from - u)) - h) * w * (1 - smooth((SHORE.from - u - (SHORE.reach - 14)) / 14));
      // The pad, flattened to LEVEL behind the beach line (in front the beach's slope starts at LEVEL).
      if (u >= SHORE.from) h += (LEVEL - h) * padWeight(x, z);
      // The reef's seabed, carved deeper (never raised).
      const r = reefWeight(x, z);
      if (r > 0) h += (Math.min(reefFloor(z), h) - h) * r;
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
      if (c.kind === "pine" || c.kind === "oak") return w < 0.05 && outside(frameU(c.x, c.z), frameV(c.x, c.z), -PAD.x, PAD.x, -PAD.z, PAD.z) > 14;
      return w < 0.3;
    },
    // No deer or rabbits anywhere on the beach (founder): the whole region keeps them out.
    grazers: () => false,
  },
  areas: [
    {
      id: "beach",
      label: "Beach volley",
      hint: "Sand courts on the lake behind the office, a 2 vs 2 rally on each",
      // Off the courts' east end, a little up, looking along both: the lake and the loungers on
      // the left, the office's side on the right.
      place: () => ({ ...look([CENTRE.x + 28, CENTRE.z], [CENTRE.x - 4, CENTRE.z], -0.16), lift: 0.35 }),
    },
  ],
  budget: { calls: total("calls"), triangles: total("triangles"), instances: total("instances") },
  scene: { root: "Beach volley" },
};
