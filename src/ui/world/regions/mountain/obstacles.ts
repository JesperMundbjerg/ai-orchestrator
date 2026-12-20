// Everything standing on the snow that the skiing eagle can run into, wherever it skis (steer.ts):
// the off-piste's own trees, rocks and stumps (offPiste.ts), the lift's towers, the stations'
// columns and huts, and the world's own pines, oaks and rocks on the mountain (land.ts's scenery,
// read from the same pure rules, so a tree the founder sees is a tree the skis meet).
//
// The world's scenery is worked out a 32 m chunk at a time, the first time the eagle comes near
// it, from exactly the candidates land.ts's `generate` offers (the same lattice, hashes and region
// rules) and kept: a pure memo, so the answer never depends on what was asked before. Nothing is
// allocated per step once a chunk is known.
import { CHUNK, WATER, away, ground, hash } from "../../wilds/land.ts";
import type { Rect } from "../../building.ts";
import { WORLD, type Candidate } from "../index.ts";
import { BOTTOM, TOP } from "./mountain.ts";
import { EAGLE_R, OBSTACLES, touching } from "./offPiste.ts";
import { GAUGE, type SkiArea } from "./ski.ts";

/** What of a world tree the eagle meets at its own height, per unit of the tree's size: its trunk and lowest boughs. A rock's flank. */
export const TREE_R = 0.45, ROCK_R = 0.75;
/** A tower's concrete footing; a station's column; a lift operator's hut (plan metres round). */
export const TOWER_R = 0.8, COLUMN_R = 0.95, HUT_R = 1.7;
/** Ids: the off-piste's obstacles are their OBSTACLES index; the lift's structures follow; the world's scenery is FOREST + chunk * 32 + its slot. */
const FOREST = 1_000_000;
const chunkId = (cx: number, cz: number) => (cx + 2048) * 4096 + (cz + 2048);

/** An obstacle as the steering reads it: plan middle and radius (without the eagle's). */
export interface Post { x: number; z: number; r: number }

/** The world's scenery that stands in chunk (cx, cz), as land.ts plants it: x, z, r per tree or rock. */
export function sceneryIn(cx: number, cz: number, office: Rect): Float64Array {
  const among = WORLD.inChunk(cx, cz, CHUNK), out: number[] = [];
  for (let i = 0; i < 24; i++) {
    const x = cx * CHUNK + (i < 16 ? ((i % 4) + 0.2 + hash(cx, cz, i * 5) * 0.6) * 8 : hash(cx, cz, i * 5) * CHUNK);
    const z = cz * CHUNK + (i < 16 ? (Math.floor(i / 4) + 0.2 + hash(cx, cz, i * 5 + 1) * 0.6) * 8 : hash(cx, cz, i * 5 + 1) * CHUNK);
    if (away(office, x, z) < 7) continue;
    const y = ground(x, z, office), s = hash(cx, cz, i * 5 + 2);
    const kind = i < 16 ? (s < 0.55 ? "pine" : "oak") : "rock";
    if (y < WATER + 0.2) continue;
    const spot: Candidate = { kind, x, y, z, size: 0.7 + s * 0.8, yaw: hash(cx, cz, i * 5 + 3) * Math.PI * 2, chance: hash(cx, cz, i * 5 + 4) };
    if (!WORLD.scenery(spot, office, among)) continue;
    out.push(x, z, (spot.kind === "rock" ? ROCK_R : TREE_R) * spot.size);
  }
  return Float64Array.from(out);
}

/** The lift's structures on the snow: every tower but the stations' own, each station's column and hut. */
function structures(area: SkiArea): Float64Array {
  const out: number[] = [], dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  for (const s of area.supports.slice(1, -1)) out.push(s.x, s.z, TOWER_R);
  // As skiShapes.liftStructure draws them: the column 0.6 m behind the bull wheel, the hut 1.5 m
  // in front of it and GAUGE + 4.2 m out on the down line's side.
  for (const [station, side] of [[BOTTOM, -1], [TOP, 1]] as const) {
    out.push(station.x + dx * 0.6 * side, station.z + dz * 0.6 * side, COLUMN_R);
    const px = station.x - dx * 1.5 * side, pz = station.z - dz * 1.5 * side, across = -(GAUGE + 4.2);
    out.push(px + dz * across, pz - dx * across, HUT_R);
  }
  return Float64Array.from(out);
}

/**
 * The obstacles a skiing eagle meets on one mountain (one SkiArea's office). `touching` gives the
 * one the eagle at (x, z) is into (the deepest), or -1; `post` its middle and radius.
 */
export class Obstacles {
  private readonly lift: Float64Array;
  private readonly chunks = new Map<number, Float64Array>();
  private readonly office: Rect;
  private deep = 0;
  constructor(area: SkiArea) { this.office = area.office; this.lift = structures(area); }

  /** The world's scenery in chunk (cx, cz), worked out once. */
  private chunk(cx: number, cz: number): Float64Array {
    const id = chunkId(cx, cz);
    let c = this.chunks.get(id);
    if (!c) { c = sceneryIn(cx, cz, this.office); this.chunks.set(id, c); }
    return c;
  }

  touching(x: number, z: number): number {
    let best = touching(x, z), deepest = 0;
    if (best >= 0) { const o = OBSTACLES[best]!; deepest = o.r + EAGLE_R - Math.hypot(x - o.x, z - o.z); }
    const L = this.lift;
    for (let k = 0; k < L.length; k += 3) {
      const d = L[k + 2]! + EAGLE_R - Math.hypot(x - L[k]!, z - L[k + 1]!);
      if (d > deepest) { deepest = d; best = OBSTACLES.length + k / 3; }
    }
    // The chunks within reach (a rock's radius and the eagle's) of the point.
    const reach = 2.5, x0 = Math.floor((x - reach) / CHUNK), x1 = Math.floor((x + reach) / CHUNK), z0 = Math.floor((z - reach) / CHUNK), z1 = Math.floor((z + reach) / CHUNK);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const c = this.chunk(cx, cz);
      for (let k = 0; k < c.length; k += 3) {
        const d = c[k + 2]! + EAGLE_R - Math.hypot(x - c[k]!, z - c[k + 1]!);
        if (d > deepest) { deepest = d; best = FOREST + chunkId(cx, cz) * 32 + k / 3; }
      }
    }
    this.deep = deepest;
    return best;
  }

  /** How far into the obstacle the last `touching` found the eagle is (metres). */
  get depth() { return this.deep; }

  /** Obstacle `id`'s middle and radius, written into `out`. */
  post(id: number, out: Post): Post {
    if (id < OBSTACLES.length) { const o = OBSTACLES[id]!; out.x = o.x; out.z = o.z; out.r = o.r; return out; }
    if (id < FOREST) { const k = (id - OBSTACLES.length) * 3; out.x = this.lift[k]!; out.z = this.lift[k + 1]!; out.r = this.lift[k + 2]!; return out; }
    const n = id - FOREST, slot = n % 32, key = (n - slot) / 32, cx = Math.floor(key / 4096) - 2048, cz = (key % 4096) - 2048, c = this.chunk(cx, cz);
    out.x = c[slot * 3]!; out.z = c[slot * 3 + 1]!; out.r = c[slot * 3 + 2]!;
    return out;
  }
}

const KEPT = new WeakMap<SkiArea, Obstacles>();
/** The one Obstacles of a mountain, made the first time it is asked for. */
export function obstaclesOf(area: SkiArea): Obstacles {
  let o = KEPT.get(area);
  if (!o) { o = new Obstacles(area); KEPT.set(area, o); }
  return o;
}
