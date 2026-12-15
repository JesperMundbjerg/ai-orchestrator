// The off-piste's obstacles: trees, rocks and stumps on the rough snow beside the groomed run
// (mountain.ts: outerAt, offPisteWeight), as fixed data and a pure lookup. Nothing here moves.
//
// They stand on a jittered lattice in the run's own frame (u down the centreline, s right of it),
// each cell holding one or none, so they never overlap and there is always some way between them,
// though rarely a straight one: steering through is a choice, and at speed a careless line hits
// one. The strip along the groomed side is kept clear, so the eagle can always come in and get out
// along the edge. The eagle is EAGLE_R round; an obstacle's `r` is what of it the eagle meets at
// its own height (a pine's low branches, a rock's flank, a stump), so contact is where it looks.
import { BAND, OFF_IN, OFF_OUT, outerAt } from "./mountain.ts";
import { centre } from "./ski.ts";

/** The eagle on its skis, plan metres round: its skis' tips and its folded wings. */
export const EAGLE_R = 0.45;
export const OBSTACLE = { pine: 0, rock: 1, stump: 2 } as const;
export type ObstacleKind = (typeof OBSTACLE)[keyof typeof OBSTACLE];

export interface Obstacle {
  kind: ObstacleKind;
  /** Plan position, and where in the run's frame. */
  x: number;
  z: number;
  u: number;
  s: number;
  /** What of it the eagle meets, plan metres from its middle. */
  r: number;
  /** Its drawn size (1 is the usual one) and turn about the vertical. */
  size: number;
  yaw: number;
}

/** The lattice: cells CELL metres down the run and across it, each holding an obstacle by chance FILL. */
const CELL = 5, FILL = 0.65;
/** Kept clear: CLEAR metres beyond the groomed band, and ROOM inside the outer side; APART between any two. */
const CLEAR = 3.5, ROOM = 1.5, APART = 1.2;
/** Collision radius for a size-1 pine (its lowest branches at the eagle's height), rock and stump. */
export const PINE_R = 1.05, ROCK_R = 1.1, STUMP_R = 0.32;

function hash(i: number, j: number, salt: number): number {
  let h = Math.imul(i + 4099, 374761393) ^ Math.imul(j + 7919, 668265263) ^ Math.imul(salt + 0x0ff, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function place(): Obstacle[] {
  const out: Obstacle[] = [], c = { x: 0, z: 0, tx: 0, tz: 1 };
  for (let i = 0; OFF_IN + (i + 0.5) * CELL < OFF_OUT; i++) {
    for (let j = 0; BAND + CLEAR + j * CELL < BAND + 60; j++) {
      if (hash(i, j, 1) >= FILL) continue;
      const u = OFF_IN + (i + 0.15 + 0.7 * hash(i, j, 2)) * CELL, s = BAND + CLEAR + (j + 0.15 + 0.7 * hash(i, j, 3)) * CELL;
      const pick = hash(i, j, 4), kind: ObstacleKind = pick < 0.5 ? OBSTACLE.pine : pick < 0.8 ? OBSTACLE.rock : OBSTACLE.stump;
      const size = kind === OBSTACLE.pine ? 0.8 + 0.55 * hash(i, j, 5) : kind === OBSTACLE.rock ? 0.7 + 0.6 * hash(i, j, 5) : 0.8 + 0.5 * hash(i, j, 5);
      const r = (kind === OBSTACLE.pine ? PINE_R : kind === OBSTACLE.rock ? ROCK_R : STUMP_R) * size;
      // Inside the off-piste where it stands, its whole width clear of the groomed side and the outer one.
      if (s - r < BAND + CLEAR || s + r > outerAt(u) - ROOM) continue;
      centre(u, c);
      const x = c.x - c.tz * s, z = c.z + c.tx * s;
      // Where the run bends right the frame's cells squeeze together: never into a neighbour.
      if (out.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r + APART)) continue;
      out.push({ kind, x, z, u, s, r, size, yaw: hash(i, j, 6) * Math.PI * 2 });
    }
  }
  return out;
}

/** Every obstacle, fixed: the same for everyone, every visit. */
export const OBSTACLES: readonly Obstacle[] = place();

// A plan grid of GRID-metre cells, each listing the obstacles that reach into it (with the eagle's
// own radius), so a lookup reads one cell.
const GRID = 8;
const cellKey = (ix: number, iz: number) => (ix + 2048) * 4096 + (iz + 2048);
const CELLS = (() => {
  const lists = new Map<number, number[]>();
  OBSTACLES.forEach((o, n) => {
    const reach = o.r + EAGLE_R;
    for (let ix = Math.floor((o.x - reach) / GRID); ix <= Math.floor((o.x + reach) / GRID); ix++) {
      for (let iz = Math.floor((o.z - reach) / GRID); iz <= Math.floor((o.z + reach) / GRID); iz++) {
        const k = cellKey(ix, iz);
        lists.set(k, [...(lists.get(k) ?? []), n]);
      }
    }
  });
  const out = new Map<number, Int32Array>();
  for (const [k, list] of lists) out.set(k, Int32Array.from(list));
  return out;
})();

/**
 * The obstacle the eagle at plan (x, z) touches, the deepest if more than one: its index in
 * OBSTACLES, or -1 when clear. Pure and allocation-free.
 */
export function touching(x: number, z: number): number {
  const list = CELLS.get(cellKey(Math.floor(x / GRID), Math.floor(z / GRID)));
  if (!list) return -1;
  let best = -1, deepest = 0;
  for (let k = 0; k < list.length; k++) {
    const o = OBSTACLES[list[k]!]!, depth = o.r + EAGLE_R - Math.hypot(x - o.x, z - o.z);
    if (depth > deepest) { deepest = depth; best = list[k]!; }
  }
  return best;
}
