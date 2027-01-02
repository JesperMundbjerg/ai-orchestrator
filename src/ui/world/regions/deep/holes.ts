// The mouths' holes in the drawn land: the ground is a height function and cannot hold a cave, so
// where a tunnel meets a lake's bed the land is left out per pixel, a little wider than the mouth's
// own circle (network.ts MOUTHS). The land's edge lies under the broken rock round it (`rim`), which
// is drawn with the walls. Pure: GLSL for wilds/terrain.ts, and the same rule for tests.
import type { Opening } from "./look/daylight.ts";
import { LINES, MOUTHS, WORLDS, type WorldId } from "./network.ts";
import { OPENINGS as atlantis } from "../atlantis/cracks.ts";
import { daylight as theDeep } from "../the-deep/plan.ts";

const LOWEST = Math.max(...MOUTHS.map((m) => m.bed)) + 0.5;

/** The land ends this far outside the shaft, under the rim's rocks. */
export const UNDER = 1;

/** Whether the land is left out at a point of its surface. */
export const inHole = (x: number, y: number, z: number): boolean => y < LOWEST && MOUTHS.some((m) => Math.hypot(x - m.x, z - m.z) < m.r + UNDER);

const f = (v: number) => v.toFixed(3);
/** Discards the land's pixel at world point `at` (a vec3's name) inside a hole. Only ground this deep is ever asked. */
export const holeGlsl = (at: string): string => `if (${at}.y < ${f(LOWEST)}) {
  if (${MOUTHS.map((m) => `distance(${at}.xz, vec2(${f(m.x)}, ${f(m.z)})) < ${f(m.r + UNDER)}`).join("\n    || ")}) discard;
}`;

/**
 * Where daylight gets in under the land: every mouth, and a crack at the top of every blind shaft in
 * the long tunnels (network.ts `pockets`), its window of light. A world that has openings of its own
 * (a broken ceiling) adds them here, as the walls' own light is worked out from this list too.
 */
export const LIGHTS: readonly Opening[] = [
  ...MOUTHS.map((m) => ({ at: { x: m.x, y: m.bed, z: m.z }, dir: { x: 0, y: -1, z: 0 }, radius: m.r })),
  ...LINES.flatMap((l) => l.pockets.filter((c) => c[4] - c[1] > 3).map((c) => ({ at: { x: c[3], y: c[4] + c[6] * 0.6, z: c[5] }, dir: { x: 0, y: -1, z: 0 }, radius: 2.1, strength: 0.7 }))),
  ...atlantis,
  ...theDeep(),
];

/**
 * A breath of blue from above in each hall, so its size can be felt before anything lights it: one
 * wide faint opening under its ceiling. A builder may change their own (`strength` 0 puts it out).
 * It fades out with the way to swim there (Draw.tsx), so no tunnel near by is lit by it.
 */
export const HALL_LIGHT: Record<WorldId, Opening> = {
  "glow-cavern": above("glow-cavern", 0.28),
  atlantis: above("atlantis", 0),
  "the-deep": above("the-deep", 0.3),
};
function above(id: WorldId, strength: number): Opening {
  const h = WORLDS[id];
  return { at: { x: h.x, y: h.ceiling + 1, z: h.z }, dir: { x: 0, y: -1, z: 0 }, radius: h.reach * 0.55, strength };
}
