// The wilds' terrain composition exactly as it was before the region registry (76769cc): land.ts
// called the mountain's functions directly. test/regions.test.ts compares the registry's world
// with its ground and scenery, byte for byte (colours are drawn per pixel since: wilds/terrain.ts), wherever no region but the office and the mountain stands.
import type { Rect } from "../src/ui/world/building.ts";
import { CHUNK, GRID, WATER, away, chunkKey, hash, noise, type Kind, type Place } from "../src/ui/world/wilds/land.ts";
import { MASSIF, clearOfRuns, onMountain, rise, snowWeight, treeAllowed } from "../src/ui/world/regions/mountain/mountain.ts";

export interface ChunkBefore { key: string; positions: Float32Array; places: Place[]; wet: boolean }
const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export function heightBefore(x: number, z: number, office: Rect): number {
  const blend = smooth(Math.min(1, Math.max(0, (away(office, x, z) - 4) / 24)));
  const hills = (noise(x / 105, z / 105) - 0.46) * 15 + (noise(x / 33 + 18, z / 33 - 9) - 0.5) * 2.2;
  return onMountain(x, z, mix(-0.025, hills, blend));
}
function groundBefore(x: number, z: number, office: Rect): number {
  const step = CHUNK / GRID, gx = Math.floor(x / step) * step, gz = Math.floor(z / step) * step;
  const u = (x - gx) / step, v = (z - gz) / step;
  const a = heightBefore(gx, gz, office), b = heightBefore(gx + step, gz, office), c = heightBefore(gx, gz + step, office), d = heightBefore(gx + step, gz + step, office);
  return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d);
}
export function generateBefore(cx: number, cz: number, office: Rect): ChunkBefore {
  const positions: number[] = [], places: Place[] = [];
  let wet = false;
  const step = CHUNK / GRID;
  for (let iz = 0; iz < GRID; iz++) for (let ix = 0; ix < GRID; ix++) {
    const x = cx * CHUNK + ix * step, z = cz * CHUNK + iz * step;
    const points = [[x, z], [x + step, z], [x, z + step], [x + step, z + step]];
    for (const tri of [[0, 2, 1], [1, 2, 3]]) {
      const ys = tri.map((i) => heightBefore(points[i]![0]!, points[i]![1]!, office));
      wet ||= Math.min(...ys) < WATER;
      tri.forEach((p, i) => { positions.push(points[p]![0]! - cx * CHUNK, ys[i]!, points[p]![1]! - cz * CHUNK); });
    }
  }
  for (let i = 0; i < 80; i++) {
    const x = cx * CHUNK + (i < 16 ? ((i % 4) + 0.2 + hash(cx, cz, i * 5) * 0.6) * 8 : hash(cx, cz, i * 5) * CHUNK);
    const z = cz * CHUNK + (i < 16 ? (Math.floor(i / 4) + 0.2 + hash(cx, cz, i * 5 + 1) * 0.6) * 8 : hash(cx, cz, i * 5 + 1) * CHUNK);
    if (away(office, x, z) < 7) continue;
    const y = groundBefore(x, z, office), s = hash(cx, cz, i * 5 + 2);
    const snowy = snowWeight(x, z, y) > 0.5, high = rise(x, z) > 12;
    const kind: Kind = i < 16 ? (s < 0.55 || high ? "pine" : "oak") : i < 24 ? "rock" : y < WATER + 0.55 ? "shore" : "grass";
    if (y < WATER + (kind === "shore" ? -0.15 : 0.2)) continue;
    if (i < 16 && !treeAllowed(x, z, y, hash(cx, cz, i * 5 + 4), office.maxZ)) continue;
    if ((kind === "grass" || kind === "shore") && snowy) continue;
    if (kind === "rock" && !clearOfRuns(x, z)) continue;
    places.push({ kind, x, y, z, size: (0.7 + s * 0.8) * (kind === "rock" && high ? 2.2 : 1), yaw: hash(cx, cz, i * 5 + 3) * Math.PI * 2 });
  }
  return { key: chunkKey(cx, cz), positions: new Float32Array(positions), places, wet };
}

/** The far massif as it was before the registry (then wilds/massif.ts). */
export function massifBefore(office: Rect): { positions: Float32Array } {
  const step = 8, drop = 0.4, M = MASSIF, nx = Math.ceil((M.maxX - M.minX) / step), nz = Math.ceil((M.maxZ - M.minZ) / step);
  const ys = new Float32Array((nx + 1) * (nz + 1)), lifted = new Uint8Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = M.minX + i * step, z = M.minZ + j * step;
    ys[j * (nx + 1) + i] = heightBefore(x, z, office) - drop;
    lifted[j * (nx + 1) + i] = Number(rise(x, z) > 0);
  }
  const positions: number[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const at = (di: number, dj: number) => (j + dj) * (nx + 1) + i + di;
    if (!lifted[at(0, 0)] && !lifted[at(1, 0)] && !lifted[at(0, 1)] && !lifted[at(1, 1)]) continue;
    for (const tri of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]] as const) {
      const p = tri.map(([di, dj]) => [M.minX + (i + di) * step, ys[at(di, dj)]!, M.minZ + (j + dj) * step] as const);
      for (const v of p) positions.push(v[0], v[1], v[2]);
    }
  }
  return { positions: new Float32Array(positions) };
}
