// The mouths' holes in the drawn land: the ground is a height function and cannot hold a cave, so
// where a tunnel meets a lake's bed the land is left out per pixel, inside the mouth's own circle
// (network.ts MOUTHS). The basin there is flat and the shaft exactly round at the bed, so the walls
// begin where the land ends. Pure: GLSL for wilds/terrain.ts, and the same rule for tests.
import { MOUTHS } from "./network.ts";

const LOWEST = Math.max(...MOUTHS.map((m) => m.bed)) + 0.5;

/** Whether the land is left out at a point of its surface. */
export const inHole = (x: number, y: number, z: number): boolean => y < LOWEST && MOUTHS.some((m) => Math.hypot(x - m.x, z - m.z) < m.r);

const f = (v: number) => v.toFixed(3);
/** Discards the land's pixel at world point `at` (a vec3's name) inside a hole. Only ground this deep is ever asked. */
export const holeGlsl = (at: string): string => `if (${at}.y < ${f(LOWEST)}) {
  if (${MOUTHS.map((m) => `distance(${at}.xz, vec2(${f(m.x)}, ${f(m.z)})) < ${f(m.r)}`).join("\n    || ")}) discard;
}`;
