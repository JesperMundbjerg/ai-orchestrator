// The way through the underwater world: how far it is to swim, along the tunnels, from a point to
// each world, to each mouth and to daylight. The regions load by it (regions/draw.ts `along`), never
// by distance on the map: walking on the grass above a cave is infinitely far from it. Pure.
import { distance, LINES, MOUTHS, onLine, spaceAt, WORLD_IDS, type SpaceId, type WorldId } from "./network.ts";

const WATER = -0.8;
/** In a lake, mouths further than this (straight, in metres) lead nowhere yet. */
export const SEES_MOUTH = 60;
/** The eye counts as in the water up to this far over the surface. */
const WET = 0.3;

const NODES = [...new Set(LINES.flatMap((l) => [l.from, l.to]))];
const index = new Map(NODES.map((n, i) => [n, i]));
/** Metres between every two nodes (mouths, forks, rooms and worlds), along the tunnels. */
const between: number[][] = NODES.map((_, i) => NODES.map((_, j) => (i === j ? 0 : Infinity)));
for (const l of LINES) {
  const a = index.get(l.from)!, b = index.get(l.to)!;
  between[a]![b] = between[b]![a] = Math.min(between[a]![b]!, l.length);
}
for (let k = 0; k < NODES.length; k++) for (let i = 0; i < NODES.length; i++) for (let j = 0; j < NODES.length; j++) between[i]![j] = Math.min(between[i]![j]!, between[i]![k]! + between[k]![j]!);

/** Metres to swim between two nodes of the network, by name. */
export const nodesApart = (a: string, b: string): number => between[index.get(a) ?? -1]?.[index.get(b) ?? -1] ?? Infinity;

/** Where an eye is, for the route: refilled by `locate`, nothing allocated. */
export interface Where {
  /** In the network, in a lake near a mouth, or neither ("out": in the air, or nowhere near). */
  in: "network" | "lake" | "out";
  /** In the network: the space it is in. */
  space: SpaceId | null;
  /** Metres to each node, along the way (Infinity where there is none). */
  to: Float64Array;
}
export const where = (): Where => ({ in: "out", space: null, to: new Float64Array(NODES.length).fill(Infinity) });

/** Works out where a point is and how far every node is from it, into `w`. */
export function locate(w: Where, x: number, y: number, z: number): Where {
  w.in = "out"; w.space = null;
  w.to.fill(Infinity);
  if (y > WATER + WET) return w;
  const from = (node: string, metres: number) => {
    const row = between[index.get(node)!]!;
    for (let i = 0; i < row.length; i++) w.to[i] = Math.min(w.to[i]!, row[i]! + metres);
  };
  // Below the lakes' beds the only water is the network's. Just outside a wall still counts (the camera's own margin).
  if (y < -6 && distance(x, y, z) > -1) {
    w.in = "network"; w.space = spaceAt(x, y, z);
    if (w.space !== "tunnels") { from(w.space, 0); return w; }
    let best = -Infinity, at = 0, line = LINES[0]!;
    for (const l of LINES) {
      if (x < l.box[0] - 6 || x > l.box[3] + 6 || y < l.box[1] - 6 || y > l.box[4] + 6 || z < l.box[2] - 6 || z > l.box[5] + 6) continue;
      const n = onLine(l, x, y, z);
      if (n.inside > best) { best = n.inside; at = n.along; line = l; }
    }
    if (best > -Infinity) { from(line.from, at); from(line.to, line.length - at); return w; }
  }
  for (const m of MOUTHS) {
    const d = Math.hypot(x - m.x, y - m.bed, z - m.z);
    if (d < SEES_MOUTH) { w.in = "lake"; from(m.id, d); }
  }
  return w;
}

/** Metres to a region of the underwater world: a world's hall, or the tunnels (the nearest mouth, or 0 in the network). */
export function toRegion(w: Where, id: SpaceId): number {
  if (id !== "tunnels") return w.to[index.get(id)!]!;
  return w.in === "network" ? 0 : toDay(w);
}
/** Metres to the nearest mouth. */
export function toDay(w: Where): number {
  let d = Infinity;
  for (const m of MOUTHS) d = Math.min(d, w.to[index.get(m.id)!]!);
  return d;
}
const scratch = where();
/** Metres to swim from a point to the nearest mouth, 0 in the open air. */
export function toDaylight(x: number, y: number, z: number): number {
  return y > WATER ? 0 : toDay(locate(scratch, x, y, z));
}
/** Every world's metres from a point, by id. */
export const toWorlds = (x: number, y: number, z: number): Record<WorldId, number> => {
  const w = locate(where(), x, y, z);
  return Object.fromEntries(WORLD_IDS.map((id) => [id, toRegion(w, id)])) as Record<WorldId, number>;
};

/** Further than this into the network nothing of the land can be seen up a shaft, so none of it is drawn. */
export const BURIED = 34;
/** Where the eye is now, once a frame (draw.ts writes it), and whether it is buried: under the land, out of its sight. */
export const eye = { at: where(), buried: false };
export function look(x: number, y: number, z: number): typeof eye {
  locate(eye.at, x, y, z);
  eye.buried = eye.at.in === "network" && y < -14 && toDay(eye.at) > BURIED;
  return eye;
}
