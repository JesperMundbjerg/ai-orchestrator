// TEMPLATE, not registered: a small heather knoll with a ring of standing stones on top.
// To make a region, copy this folder to regions/<slug>/, rename `template`, `Template knoll` and
// the scene root, and follow docs/REGIONS.md ("Adding a region in 6 steps"). Its tests are
// test/region-template.test.ts: copy them too.
import { look } from "../place.ts";
import type { Region } from "../types.ts";

/** The knoll's middle and how far it reaches in plan (metres), and how high it rises there. */
export const CENTRE = { x: 300, z: 120 }, REACH = 90, RISE = 18;
/** The standing stones: how many, and the radius of their ring round the middle. */
export const STONES = 12, RING = 9;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/**
 * 1 at the middle, falling smoothly to 0 at REACH and beyond. Everything the knoll does is scaled by
 * it, so at its bounds' edge (REACH from the middle, or further at the corners) it does nothing: no seam.
 */
export const weight = (x: number, z: number) => 1 - smooth(Math.hypot(x - CENTRE.x, z - CENTRE.z) / REACH);
/** Linear-space heather, mixed over the meadow towards the top. A constant: nothing allocates per call. */
const HEATHER = [0.2, 0.11, 0.15];

export const template: Region = {
  id: "template",
  name: "Template knoll",
  bounds: { minX: CENTRE.x - REACH, maxX: CENTRE.x + REACH, minZ: CENTRE.z - REACH, maxZ: CENTRE.z + REACH },
  terrain: {
    // Laid over whatever is below (the meadow, or an earlier region), so a hill under it still shows.
    height: (x, z, below) => below + RISE * weight(x, z),
    color(out, x, z) {
      const w = weight(x, z) * 0.8;
      if (w <= 0) return false;
      for (let k = 0; k < 3; k++) out[k] = out[k]! + (HEATHER[k]! - out[k]!) * w;
      return true;
    },
    // No trees inside the stone ring; rocks and grass may stay.
    scenery: (c) => !((c.kind === "pine" || c.kind === "oak") && Math.hypot(c.x - CENTRE.x, c.z - CENTRE.z) < RING + 6),
  },
  areas: [
    { id: "template", label: "The knoll", hint: "Standing stones on a heather hill", place: () => look([CENTRE.x + 26, CENTRE.z + 26], [CENTRE.x, CENTRE.z], -0.12) },
  ],
  // Draw.tsx: one instanced mesh of STONES boxes (12 triangles each).
  budget: { calls: 1, triangles: STONES * 12, instances: STONES },
  scene: { root: "Template knoll" },
};
