// Swimming in three dimensions: in the lakes, through their mouths and in the network (network.ts).
// The animal is a small sphere that slides along whatever it meets, rock or lake bed, and never
// ends up in it; the camera comes closer rather than stand in a wall. Pure: Player.tsx asks it each
// frame, with the land's ground passed in. In the beach sea, diving from above stays the reef's own
// (regions/beach/dive.ts) until the animal nears a mouth or leaves the reef's waters.
import { distance, mouthNear, type Point } from "./network.ts";
import { solidsAt } from "./swimSolids.ts";

const WATER = -0.8;
/** The water kept between the animal's middle and any wall, metres. */
export const BODY = 0.9;
/** The same for the camera. */
export const LENS = 0.45;
/** Cruising on a lake's surface, or over the land, the animal's middle is this far above it (as Player's own flight has it at a level nose). */
export const CRUISE = 1.9;
/** In water this deep the animal may go down to the bed; in less than `SHALLOW` it stays on the surface. Between, the floor eases from one to the other, so a shore lifts it out. */
const DEEP = 3, SHALLOW = 1;

export type Ground = (x: number, z: number) => number;
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** The lowest the animal's middle may go in the open, over ground this high: near the bed in deep water, the cruising height over shallows and land. */
export function swimFloor(ground: number): number {
  const top = Math.max(WATER, ground) + CRUISE, w = smooth((WATER - ground - SHALLOW) / (DEEP - SHALLOW));
  return w <= 0 ? top : top + (ground + BODY - top) * w;
}
/** Whether a lake is deep enough here to go under. */
export const divable = (ground: number): boolean => swimFloor(ground) < WATER;

/** Below this no lake reaches, so only the network is asked. */
const LAKES = -10;
/** Metres of free water round a point, lake or cave, to the rock or a world's own solids (swimSolids.ts): negative inside either. `body`: with the animal's floor in the open; else the bare bed. */
export function free(x: number, y: number, z: number, ground: Ground, body: boolean): number {
  return Math.min(solidsAt(x, y, z), water(x, y, z, ground, body));
}
function water(x: number, y: number, z: number, ground: Ground, body: boolean): number {
  const open = y > LAKES ? ground(x, z) : Infinity;
  const lake = y > LAKES ? (body ? (y - swimFloor(open)) * 0.9 + BODY : (y - open) * 0.95) : -Infinity;
  // High over a bed no cave comes near: only a mouth does.
  if (lake > 3 || (y > LAKES && y > open && !mouthNear(x, z))) return lake;
  return Math.max(lake, distance(x, y, z));
}

const slope: Point = { x: 0, y: 0, z: 0 };
/** Pushes a point out of whatever is nearer than `clear`, along the steepest way out. True once it is clear. */
function pushOut(p: Point, clear: number, ground: Ground): boolean {
  for (let i = 0; i < 8; i++) {
    const d = free(p.x, p.y, p.z, ground, true);
    if (d >= clear - 0.01) return true;
    const e = 0.3;
    slope.x = free(p.x + e, p.y, p.z, ground, true) - free(p.x - e, p.y, p.z, ground, true);
    slope.y = free(p.x, p.y + e, p.z, ground, true) - free(p.x, p.y - e, p.z, ground, true);
    slope.z = free(p.x, p.y, p.z + e, ground, true) - free(p.x, p.y, p.z - e, ground, true);
    const len = Math.hypot(slope.x, slope.y, slope.z);
    if (len < 1e-6) return false;
    const by = Math.min(1, clear - d + 0.005) / len;
    p.x += slope.x * by; p.y += slope.y * by; p.z += slope.z * by;
  }
  return free(p.x, p.y, p.z, ground, true) >= clear - 0.1;
}

const was: Point = { x: 0, y: 0, z: 0 };
/**
 * Moves the animal by (dx, dy, dz) through the water, sliding along the walls, the floor and the
 * ceiling. It goes in short steps, so no speed carries it through a wall, and a step that finds no
 * way out is not taken: wherever it is, it was free there a moment ago. Should something solid come in
 * round it, every step that gains room is taken, so it always gets out.
 */
export function swim(at: Point, dx: number, dy: number, dz: number, ground: Ground): Point {
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.4));
  for (let i = 0; i < n; i++) {
    was.x = at.x; was.y = at.y; was.z = at.z;
    at.x += dx / n; at.y += dy / n; at.z += dz / n;
    if (!pushOut(at, BODY, ground) && free(at.x, at.y, at.z, ground, true) <= free(was.x, was.y, was.z, ground, true) + 0.01) { at.x = was.x; at.y = was.y; at.z = was.z; break; }
  }
  return at;
}
/** Puts the animal in free water at or near a point (an arrival, a pose). */
export function settleIn(at: Point, ground: Ground): boolean { return pushOut(at, BODY, ground); }

/** How much of the way from the animal (`from`) out to the camera (`to`) is free, 0 to 1: the camera stands there. */
export function reachOf(from: Point, to: Point, ground: Ground): number {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return 1;
  let t = 0, clear = 0;
  for (let i = 0; i < 160 && t < len; i++) {
    const d = free(from.x + (dx * t) / len, from.y + (dy * t) / len, from.z + (dz * t) / len, ground, false);
    if (d < LENS) return clear / len;
    clear = t;
    t += Math.max(0.06, (d - LENS) * 0.8);
  }
  return free(to.x, to.y, to.z, ground, false) >= LENS ? 1 : clear / len;
}
/** The camera's height with the animal at `animal`: once the animal is under the surface the camera goes under with it, rather than look at the water's top. */
export function lensUnder(camera: number, animal: number): number {
  return camera - Math.max(0, camera - (WATER - 0.3)) * smooth((WATER - 0.2 - animal) / 0.8);
}
/** The camera's share of its way this frame: in at once, out gently. */
export const easeReach = (now: number, free: number, seconds: number): number => (free <= now ? free : free - now < 1e-3 ? free : now + (free - now) * (1 - Math.exp(-Math.max(0, seconds) * 3)));
