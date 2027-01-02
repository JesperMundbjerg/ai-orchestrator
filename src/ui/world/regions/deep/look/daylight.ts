// Where daylight gets in under the land, and how much of it reaches a point: pure, so the torch, the
// tests and the walls' worker can ask the same thing the shader works out (light.ts, DEEP_LIGHT_GLSL;
// keep the two in step). Openings are registered by whoever builds the caves; the look keeps the few
// that matter to the eye in its uniforms.
import type { P3 } from "./state.ts";

/** A way for light into the dark: its middle, the unit vector from it into the cave, its radius (metres) and how much light it lets in (1 a lake's mouth). */
export interface Opening { at: P3; dir: P3; radius: number; strength?: number }

/** Openings the shader knows at once: the ones that light the eye's surroundings most. */
export const OPENINGS = 4;
/** How light fades with depth below the surface (1/m; red first). */
export const DEPTH_FADE = [0.11, 0.03, 0.024] as const;
/** How many of an opening's radii its light carries into the cave before it has fallen to 1/e. */
export const CARRY = 3.4;
/** Daylight (0 to 1) at which it is as dark as it gets, and at which it is fully light, for `darknessOf`. */
export const DARK = 0.03, LIGHT = 0.34;

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** One opening's light at a point, 0 to 1 (before the water's depth): all of it outside, falling off inward and sideways. Beside a lake's mouth (strength 1) and just under it is still outside: the heap it lies in. */
export function lobe(o: Opening, x: number, y: number, z: number): number {
  const vx = (x - o.at.x) / o.radius, vy = (y - o.at.y) / o.radius, vz = (z - o.at.z) / o.radius;
  const a = vx * o.dir.x + vy * o.dir.y + vz * o.dir.z;
  const d2 = vx * vx + vy * vy + vz * vz, q2 = Math.max(0, d2 - a * a);
  const wide = 1 + 0.75 * Math.max(a, 0), s = q2 / (wide * wide);
  const inner = Math.exp(-Math.max(a, 0) / CARRY) / (1 + s * s * 0.6);
  const outer = 1 - smooth(6, 10, Math.sqrt(d2));
  return (inner + (outer - inner) * smooth(0.25, -0.45, a - beside(o, q2))) * (o.strength ?? 1);
}
const beside = (o: Opening, q2: number) => (o.strength ?? 1) < 1 ? 0 : 1.3 * smooth(1.1, 1.5, Math.sqrt(q2));
/** How surely a point lies out in the lake by this mouth, 0 to 1: nothing stands between it and the day. 0 for an opening that is no lake's. */
export function outside(o: Opening, x: number, y: number, z: number): number {
  if ((o.strength ?? 1) < 1) return 0;
  const vx = (x - o.at.x) / o.radius, vy = (y - o.at.y) / o.radius, vz = (z - o.at.z) / o.radius;
  const a = vx * o.dir.x + vy * o.dir.y + vz * o.dir.z;
  return smooth(0.25, -0.45, a - beside(o, Math.max(0, vx * vx + vy * vy + vz * vz - a * a)));
}

/** Every opening registered, and a count that changes with each `set`. */
export const openings = {
  list: [] as readonly Opening[],
  version: 0,
  set(list: readonly Opening[]): void { openings.list = list; openings.version++; },
};

/** How much daylight (0 to 1) reaches a point under `water` (the surface's level): all of it, less the depth, where no opening is registered (open water). */
export function daylightAt(x: number, y: number, z: number, water: number, list: readonly Opening[] = openings.list): number {
  let day = list.length ? 0 : 1;
  for (const o of list) day += lobe(o, x, y, z);
  return Math.min(1, day) * Math.exp(-Math.max(0, water - y) * DEPTH_FADE[1]);
}

/** How dark it is at this much daylight: 0 in the light, 1 in the dark. */
export const darknessOf = (day: number) => 1 - smooth(DARK, LIGHT, day);

/** The openings that matter most to the eye, brightest there first, into `out` (at most OPENINGS). No allocation past the first call. */
export function nearestOpenings(eye: P3, out: Opening[], list: readonly Opening[] = openings.list): Opening[] {
  out.length = 0;
  const score = (o: Opening) => Math.hypot(eye.x - o.at.x, eye.y - o.at.y, eye.z - o.at.z) / (o.radius * (o.strength ?? 1));
  for (const o of list) {
    let i = out.length;
    while (i > 0 && score(out[i - 1]!) > score(o)) i--;
    if (i >= OPENINGS) continue;
    out.splice(i, 0, o);
    if (out.length > OPENINGS) out.length = OPENINGS;
  }
  return out;
}
