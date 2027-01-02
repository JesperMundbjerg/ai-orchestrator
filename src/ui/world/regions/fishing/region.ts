// The fishing spot: the near shore of the lake straight out from the front door, a little left of
// the way to the mountain. Three people fish there (Draw.tsx): one on a worn jetty, one in waders
// in the shallows, one in a rowing boat. The lake itself is the meadow's, untouched: this region
// adds no height. It wears the grass down where people stand, keeps trees out of the jetty and the
// casting, and keeps deer and rabbits off. docs/FISHING.md describes it all. Pure: no three.js.
import { look } from "../place.ts";
import type { Region } from "../types.ts";

export const WATER = -0.8;
/** The region's middle: about where the lines go in. */
export const CENTRE = { x: -14, z: 81 }, REACH = { x: 24, z: 20 };

/** A standing place in plan: x, z and the way it faces (three's rotation.y: 0 faces +z). */
export interface Station { x: number; z: number; yaw: number }
/** The jetty's land end; it runs LENGTH out over the water along its yaw, its deck DECK above it. */
export const JETTY: Station = { x: -23.5, z: 71, yaw: Math.atan2(0.62, 0.785) };
export const DECK = 0.55, LENGTH = 9.6, WIDTH = 1.7;
/** On the jetty, in its frame: where the chair stands, and the bucket's base on its crate. */
export const CHAIR = { x: 0, z: 8.35 }, BUCKET = { x: 0.53, y: DECK + 0.24, z: 8.72 };
/** In the boat, in its frame: the bucket's base. */
export const BOAT_BUCKET = { x: -0.425, y: 0.235, z: -0.3 };
/** In waders, on the lake's bed, knee deep. */
export const WADER: Station = { x: -22.7, z: 81, yaw: Math.atan2(0.42, 0.91) };
/** The boat's middle and the way its bow points; its rower sits facing the stern and casts that way. */
export const BOAT: Station = { x: -10.4, z: 76.2, yaw: Math.atan2(-0.66, -0.75) };

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** Metres from (x, z) to the jetty's middle line, from `back` metres behind its land end to its far end. */
export function offJetty(x: number, z: number, back = 0): number {
  const s = Math.sin(JETTY.yaw), c = Math.cos(JETTY.yaw), dx = x - JETTY.x, dz = z - JETTY.z;
  const along = dx * s + dz * c, t = Math.min(LENGTH, Math.max(-back, along));
  return Math.hypot(dx - s * t, dz - c * t);
}
/** How worn the ground is here (0 to 1): about the jetty's foot and along the bank to the wader's place. */
export function worn(x: number, z: number): number {
  const foot = 1 - smooth((offJetty(x, z, 5) - 1.4) / 3.2);
  const ax = JETTY.x - 2, az = JETTY.z + 1, bx = WADER.x - 1.5, bz = WADER.z - 0.5, dx = bx - ax, dz = bz - az;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
  return Math.max(foot, 0.8 * (1 - smooth((Math.hypot(x - ax - dx * t, z - az - dz * t) - 0.8) / 2.8)));
}

/** Linear-space trodden earth. A constant: nothing allocates per call. */
const EARTH = [0.23, 0.17, 0.095];

export const fishing: Region = {
  id: "fishing",
  name: "The fishing spot",
  bounds: { minX: CENTRE.x - REACH.x, maxX: CENTRE.x + REACH.x, minZ: CENTRE.z - REACH.z, maxZ: CENTRE.z + REACH.z },
  terrain: {
    height: (_x, _z, below) => below,
    color(out, x, z) {
      const w = worn(x, z) * 0.62;
      if (w <= 0) return false;
      for (let k = 0; k < 3; k++) out[k] = out[k]! + (EARTH[k]! - out[k]!) * w;
      return true;
    },
    scenery(c) {
      const jetty = offJetty(c.x, c.z, 4), wader = Math.hypot(c.x - WADER.x, c.z - WADER.z);
      if (c.kind === "pine" || c.kind === "oak") return jetty > 8 && wader > 7;
      if (c.kind === "rock") return jetty > 2.2 && wader > 2;
      return jetty > 1.3 && wader > 1.1 && worn(c.x, c.z) < 0.55 + c.chance * 0.4;
    },
    grazers: (_kind, x, z) => offJetty(x, z, 6) > 9 && Math.hypot(x - WADER.x, z - WADER.z) > 9,
  },
  areas: [
    { id: "fishing", label: "The fishing lake", hint: "Three people fishing: wait for a bite", place: () => ({ ...look([-28.6, 76.2], [-15, 81], -0.10), lift: 0.3 }) },
  ],
  // The people's file holds each of them at three sizes, and all three are counted (cost.ts); what is ever drawn at once is under 120,000 (test/fishing.test.ts).
  budget: { calls: 10, triangles: 156_000, instances: 170 },
  scene: { root: "Fishing spot" },
};
