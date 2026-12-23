// Fixed-seed, metre-space landscape: the meadow everywhere, and the regions (regions/index.ts) laid
// over it. No renderer, clock, global cache or random state.
import type { Rect } from "../building.ts";
import { WORLD } from "../regions/index.ts";
import type { Candidate, Region } from "../regions/types.ts";
import { LIE_SPAN, SLOPE_SPAN, newGround, newSurface, putVertex, type Ground, type Surface } from "./terrainMesh.ts";

export const SEED = 0x51a7d;
export const CHUNK = 32;
export const GRID = 8;
export const RADIUS = 4;
export const MAX_CHUNKS = (RADIUS * 2 + 1) ** 2;
export const WATER = -0.8;
export type Lod = 0 | 1 | 2;
export type Kind = "pine" | "oak" | "rock" | "grass" | "shore";
export interface Place { kind: Kind; x: number; y: number; z: number; size: number; yaw: number }
/** A chunk's surface is (GRID + 1)² shared vertices; every chunk is drawn with the one index (terrain.ts). */
export interface Chunk extends Surface { key: string; x: number; z: number; places: Place[]; wet: boolean }
export interface Wanted { key: string; x: number; z: number; lod: Lod }
export const chunkKey = (x: number, z: number) => `${x},${z}`;
export const chunkAt = (x: number, z: number): [number, number] => [Math.floor(x / CHUNK), Math.floor(z / CHUNK)];
export const lodAt = (dx: number, dz: number): Lod => Math.max(Math.abs(dx), Math.abs(dz)) <= 1 ? 0 : Math.max(Math.abs(dx), Math.abs(dz)) <= 2 ? 1 : 2;
export const away = (r: Rect, x: number, z: number) => Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ));
export function hash(x: number, z: number, salt = 0): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ SEED ^ Math.imul(salt, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export function noise(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z), u = smooth(x - ix), v = smooth(z - iz);
  return mix(mix(hash(ix, iz), hash(ix + 1, iz), u), mix(hash(ix, iz + 1), hash(ix + 1, iz + 1), u), v);
}
/** The ground every region stands on: meadow hills, flat under the office's floor/lawn, a broad soft transition beyond its edge. */
export function meadow(x: number, z: number, office: Rect): number {
  const blend = smooth(Math.min(1, Math.max(0, (away(office, x, z) - 4) / 24)));
  const hills = (noise(x / 105, z / 105) - 0.46) * 15 + (noise(x / 33 + 18, z / 33 - 9) - 0.5) * 2.2;
  return mix(-0.025, hills, blend);
}
/**
 * The one height of the world: the meadow, with every region whose bounds hold the point laid on
 * in the registry's order (regions/index.ts). Chunks, walking, planting and far meshes all read it.
 * `among` narrows the lookup to regions already found (a chunk's, `WORLD.inChunk`).
 */
export function height(x: number, z: number, office: Rect, among?: readonly Region[]): number {
  return WORLD.height(x, z, meadow(x, z, office), office, among);
}
/** Same triangle interpolation as the drawn mesh: feet and planting never float over a facet. */
export function ground(x: number, z: number, office: Rect): number {
  const step = CHUNK / GRID, gx = Math.floor(x / step) * step, gz = Math.floor(z / step) * step;
  const u = (x - gx) / step, v = (z - gz) / step;
  const a = height(gx, gz, office), b = height(gx + step, gz, office), c = height(gx, gz + step, office), d = height(gx + step, gz + step, office);
  return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d);
}
export const walkingHeight = (x: number, z: number, office: Rect) => Math.max(WATER, ground(x, z, office));

export function wanted(x: number, z: number): Wanted[] {
  const [cx, cz] = chunkAt(x, z);
  const out: Wanted[] = [];
  for (let dz = -RADIUS; dz <= RADIUS; dz++) for (let dx = -RADIUS; dx <= RADIUS; dx++) out.push({ key: chunkKey(cx + dx, cz + dz), x: cx + dx, z: cz + dz, lod: lodAt(dx, dz) });
  return out.sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
}

const MOSS = [0.22, 0.34, 0.13], SAND = [0.36, 0.32, 0.19];
/** What lies at (x, z), height y, `steep` its rise over run: moss, sand where the land meets the water, then each region's own. */
export function groundAt(out: Ground, x: number, z: number, y: number, steep: number, among?: readonly Region[]): void {
  const dry = smooth(Math.min(1, Math.max(0, (y - WATER - 0.2) / 0.6)));
  for (let k = 0; k < 3; k++) out[k] = mix(SAND[k]!, MOSS[k]!, dry);
  for (let k = 3; k < 8; k++) out[k] = 0;
  WORLD.color(out, x, z, y, steep, among);
}

// The chunk's heights with a margin wide enough to read every vertex's slope and lie; reused, as a chunk is built at a time.
const STEP = CHUNK / GRID, MARGIN = LIE_SPAN / STEP, SIDE = GRID + 1 + 2 * MARGIN, NEXT = SLOPE_SPAN / STEP;
const heights = new Float64Array(SIDE * SIDE), lies = newGround();

export function generate(cx: number, cz: number, office: Rect): Chunk {
  const places: Place[] = [], surface = newSurface((GRID + 1) ** 2);
  let wet = false;
  // Only the regions that overlap this chunk are asked, for every vertex and spot in it; the margin
  // round it may touch others, so it looks them up (a neighbour's edge must read the same slopes).
  const among = WORLD.inChunk(cx, cz, CHUNK);
  for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) {
    const within = i >= MARGIN && j >= MARGIN && i <= MARGIN + GRID && j <= MARGIN + GRID;
    // The margin's corners are never read.
    if (!within && (i < MARGIN || i > MARGIN + GRID) && (j < MARGIN || j > MARGIN + GRID)) continue;
    heights[j * SIDE + i] = height(cx * CHUNK + (i - MARGIN) * STEP, cz * CHUNK + (j - MARGIN) * STEP, office, within ? among : undefined);
  }
  for (let iz = 0; iz <= GRID; iz++) for (let ix = 0; ix <= GRID; ix++) {
    const at = (iz + MARGIN) * SIDE + ix + MARGIN, y = heights[at]!;
    const sx = (heights[at + NEXT]! - heights[at - NEXT]!) / (2 * SLOPE_SPAN), sz = (heights[at + NEXT * SIDE]! - heights[at - NEXT * SIDE]!) / (2 * SLOPE_SPAN);
    const lie = (heights[at + MARGIN]! + heights[at - MARGIN]! + heights[at + MARGIN * SIDE]! + heights[at - MARGIN * SIDE]!) / 4 - y;
    wet ||= y < WATER;
    groundAt(lies, cx * CHUNK + ix * STEP, cz * CHUNK + iz * STEP, y, Math.hypot(sx, sz), among);
    putVertex(surface, iz * (GRID + 1) + ix, ix * STEP, y, iz * STEP, sx, sz, lie, lies);
  }
  // A jittered lattice keeps trees apart across chunk seams; other kinds use separate salts.
  for (let i = 0; i < 80; i++) {
    const x = cx * CHUNK + (i < 16 ? ((i % 4) + 0.2 + hash(cx, cz, i * 5) * 0.6) * 8 : hash(cx, cz, i * 5) * CHUNK);
    const z = cz * CHUNK + (i < 16 ? (Math.floor(i / 4) + 0.2 + hash(cx, cz, i * 5 + 1) * 0.6) * 8 : hash(cx, cz, i * 5 + 1) * CHUNK);
    if (away(office, x, z) < 7) continue;
    const y = ground(x, z, office), s = hash(cx, cz, i * 5 + 2);
    const kind: Kind = i < 16 ? (s < 0.55 ? "pine" : "oak") : i < 24 ? "rock" : y < WATER + 0.55 ? "shore" : "grass";
    if (y < WATER + (kind === "shore" ? -0.15 : 0.2)) continue;
    // No meadow grass or reeds on snow; then each region's own rules (the mountain: pines only and
    // bigger rocks high up, trees thinning with height, nothing on the runs, a trail from the door).
    if ((kind === "grass" || kind === "shore") && WORLD.snow(x, z, y, among) > 0.5) continue;
    const spot: Candidate = { kind, x, y, z, size: 0.7 + s * 0.8, yaw: hash(cx, cz, i * 5 + 3) * Math.PI * 2, chance: hash(cx, cz, i * 5 + 4) };
    if (!WORLD.scenery(spot, office, among)) continue;
    places.push({ kind: spot.kind, x, y, z, size: spot.size, yaw: spot.yaw });
  }
  return { key: chunkKey(cx, cz), x: cx, z: cz, ...surface, places, wet };
}

/** The entire resident set and work list. Replacement, not an ever-growing visited cache. */
export class Stream {
  chunks = new Map<string, Chunk>();
  desired: Wanted[] = [];
  private center = "";
  move(x: number, z: number): boolean {
    const key = chunkKey(...chunkAt(x, z));
    if (key === this.center) return false;
    this.center = key;
    this.desired = wanted(x, z);
    const keep = new Set(this.desired.map((w) => w.key));
    for (const k of this.chunks.keys()) if (!keep.has(k)) this.chunks.delete(k);
    return true;
  }
  next(): Wanted | undefined { return this.desired.find((w) => !this.chunks.has(w.key)); }
  accept(chunk: Chunk): boolean {
    if (!this.desired.some((w) => w.key === chunk.key)) return false;
    this.chunks.set(chunk.key, chunk);
    return true;
  }
}
