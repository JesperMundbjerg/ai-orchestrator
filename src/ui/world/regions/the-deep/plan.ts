// Where everything in the deep lies, pure: in metres along the trench (`u`), across it (`v`, positive
// on the ship's side) and above the hall's floor (`h`). The drawing, the solids and the tests read it.
import type { Opening } from "../deep/look/daylight.ts";
import type { Water } from "../deep/look/uniforms.ts";
import { arrivals, distance, WORLDS, type Point } from "../deep/network.ts";

const HALL = WORLDS["the-deep"];
/** The trench's own direction in the map's x and z (network.ts TRENCH). */
export const ALONG = { x: 0.8, z: 0.6 } as const;
/** From the trench's frame to the world. */
export const at = (u: number, v: number, h: number): Point => ({ x: HALL.x + ALONG.x * u - ALONG.z * v, y: HALL.floor + h, z: HALL.z + ALONG.z * u + ALONG.x * v });
/** And back: [u, v, h]. */
export const from = (x: number, y: number, z: number): [number, number, number] => {
  const dx = x - HALL.x, dz = z - HALL.z;
  return [ALONG.x * dx + ALONG.z * dz, -ALONG.z * dx + ALONG.x * dz, y - HALL.floor];
};
/** The height (`h`) of the rock under a place, going down from `start`. */
export function bedAt(u: number, v: number, start = 3): number {
  const free = (h: number) => { const p = at(u, v, h); return distance(p.x, p.y, p.z); };
  let over = start, under = start;
  while (under > -20 && free(under) > 0) { over = under; under -= 0.4; }
  for (let i = 0; i < 8; i++) { const h = (over + under) / 2; if (free(h) > 0) over = h; else under = h; }
  return (over + under) / 2;
}

/** A thing's place: its middle on the ground, which way its front looks (radians from +u towards +v), its nose's pitch and its list. */
export interface Place { u: number; v: number; h: number; turn: number; pitch: number; list: number }

/**
 * The ship, 54 m from stem to stern, broken before its main mast (thedeep_ship.py). The stern part lies along the ledge
 * and leans over the trench, its windows to the way in from the west lake; the bow part thrusts out across the trench's
 * edge, towards whoever comes in from the pond.
 */
export const STERN: Place = { u: -2.3, v: 23, h: -1.2, turn: -0.2, pitch: 0.04, list: -0.27 };
export const BOW: Place = { u: 21.6, v: 16.5, h: -1.1, turn: -1.13, pitch: 0.09, list: 0.2 };
/** The chimneys on the trench's floor: place, which model (thedeep_life.py, tallest first), turn, and how hard each smokes. */
export const VENTS: readonly { u: number; v: number; model: number; turn: number; smoke: number }[] = [
  { u: -12.5, v: -1.8, model: 0, turn: 0.4, smoke: 1 }, { u: -9.2, v: 2.2, model: 1, turn: 2, smoke: 0.85 }, { u: -16.4, v: 1.6, model: 2, turn: 4, smoke: 0.6 },
  { u: -6.4, v: -2.8, model: 3, turn: 1, smoke: 0 }, { u: 9.5, v: -0.6, model: 1, turn: 5.2, smoke: 0.8 }, { u: 12.6, v: 2.4, model: 2, turn: 0.3, smoke: 0.5 }, { u: 6.6, v: 1.9, model: 3, turn: 3, smoke: 0 },
];
/** Model heights, metres. */
export const TALL = [7.2, 5, 4.2, 2.8] as const;
/** The whale's bones on the sand across the trench, its skull to the east. */
export const BONES: Place = { u: -1, v: -20.5, h: 0, turn: 0.16, pitch: 0, list: 0 };
/** The squid's crag at the trench's west end, and the squid in its gap. */
export const CRAG: Place = { u: -25.5, v: -0.5, h: -7.9, turn: 0.06, pitch: 0, list: 0 };
export const SQUID: Place = { u: -26.9, v: -0.6, h: -7.7, turn: 0.02, pitch: 0, list: 0 };
/** Clumps of tube worms: round the chimneys' feet, where it is warm. */
export const WORMS: readonly (readonly [u: number, v: number, size: number])[] = [
  [-10.6, -3.9, 1.1], [-14.6, -0.2, 0.9], [-11.0, 0.6, 1.25], [-7.4, 0.4, 0.95], [-17.8, 0.2, 1], [8.1, 1.0, 1.15], [11.2, 0.9, 1], [10.9, -2.3, 0.85],
];
/** Where crabs keep to. */
export const CRABS: readonly (readonly [u: number, v: number, round: number])[] = [[-10.5, -1, 2.6], [-14, 3, 1.8], [-8, 1, 2.2], [9.5, 1.6, 2.4], [12, -1.5, 1.6], [-4, -17, 2], [4, -23, 2.2]];
/** Fallen from the ship or lost by others: what, where, how it lies. */
export const LOST: readonly { what: "anchor" | "gun" | "planks"; u: number; v: number; turn: number; pitch: number; list: number; lift: number }[] = [
  { what: "planks", u: 9.4, v: 15.6, turn: 0.5, pitch: 0, list: 0, lift: 0 }, { what: "planks", u: 7.8, v: 24.5, turn: 2.2, pitch: 0, list: 0, lift: 0 }, { what: "planks", u: -14.5, v: 13.2, turn: -0.4, pitch: 0, list: 0, lift: 0 },
  { what: "gun", u: 5.2, v: 12.4, turn: -0.8, pitch: -0.06, list: 0, lift: 0 }, { what: "gun", u: -7.8, v: 12.6, turn: 2.4, pitch: 0.1, list: 0, lift: 0 }, { what: "gun", u: 2.2, v: 3.4, turn: 1.2, pitch: 0.3, list: 0, lift: 0.1 },
  { what: "anchor", u: 20.5, v: -15.5, turn: 2.3, pitch: 0, list: 1.25, lift: 1.1 }, { what: "anchor", u: 19.5, v: 0.5, turn: 0.4, pitch: 0.5, list: 1.1, lift: 1.3 },
];
/** Chains: points they hang or lie through; a height of null lies on the ground. The first hangs from the bow's cathead. */
export const CHAINS: readonly (readonly (readonly [u: number, v: number, h: number | null])[])[] = [
  [[30, 9.8, 12.6], [29, 8.6, 6], [26.5, 6.6, -2], [23.4, 4.2, null], [21, 2.2, null], [19.5, 0.9, null]],
  [[20.4, -15.2, null], [18, -13.4, null], [16.4, -11, null], [14.8, -9.2, null], [14.2, -7.4, -4], [14, -5.2, null], [12, -4, null], [8, -4.6, null], [3, -4, null]],
];
/** Boulders: place, size, which of the three. */
export const ROCKS: readonly (readonly [u: number, v: number, size: number, model: number])[] = [
  [-22, 11.5, 1.5, 0], [-24, 14, 0.9, 1], [-10, 10.6, 0.8, 2], [1.5, 10.9, 1.1, 0], [14, 24, 1.2, 2], [26, 20, 1.6, 1], [28, 13, 1.1, 0], [-27, -12, 1.7, 2], [-22, -17, 1.2, 1], [-14, -12, 0.8, 0], [-16, -27, 1.5, 0],
  [6, -11.5, 1.1, 2], [13, -24, 1.5, 1], [17, -21, 0.8, 0], [25, -12, 1.3, 2], [-20, -4.5, 1.2, 1], [-21.5, 4, 1.3, 0], [0, 4.6, 0.9, 2], [1.5, -5, 1.2, 1], [17, -4.6, 1.3, 0], [23, 3.4, 1.0, 2], [-3.5, 5.6, 0.7, 1], [-30, 3, 1.5, 2], [-1, -28, 1.4, 1],
];
/** Where the anglerfish waits, its lure lit: each far from the others, and in plain sight across the hall. */
export const HAUNTS: readonly (readonly [u: number, v: number, h: number])[] = [[-15, -13, 8.5], [14, -17, 7], [-27, 7, 9], [-5, -24, 11], [24, 2, 4], [1, 0, -4.5]];
/** The whale's round, high under the roof: its middle, its two reaches and its height. */
export const ROUND = { u: 1, v: -5, along: 17, across: 11.5, h: 30.5, seconds: 105 } as const;

/** Light: the crack in the roof the ship once came down through, and a little blue down every way out. */
export const CRACK = { u: 5, v: 12, h: 44, radius: 8, strength: 2.2 } as const;
export const waysOut = () => arrivals("the-deep");
/** The openings the look lights the hall by (look/daylight.ts). */
export const daylight = (): Opening[] => [
  { at: at(CRACK.u, CRACK.v, CRACK.h), dir: { x: 0.08, y: -0.9955, z: -0.05 }, radius: CRACK.radius, strength: CRACK.strength },
  ...waysOut().map((a) => ({ at: a.at, dir: a.into, radius: a.r, strength: 0.55 })),
];
/** The hall's own water: clear and nearly black, so light is seen from far and nothing else is. */
export const WATER_HERE: Readonly<Water> = { lit: [0.004, 0.07, 0.13], dark: [0.0003, 0.0016, 0.0034], takes: [0.04, 0.017, 0.0135], milky: 0.55 };
