// The wilds' terrain composition exactly as it was before the region registry (76769cc): land.ts
// called the mountain's functions directly. test/regions.test.ts compares the registry's world
// with it, byte for byte, wherever no region but the office and the mountain stands.
import type { Rect } from "../src/ui/world/building.ts";
import { CHUNK, GRID, WATER, away, chunkKey, hash, noise, type Chunk, type Kind, type Place } from "../src/ui/world/wilds/land.ts";
import { MASSIF, clearOfRuns, mountainColor, onMountain, rise, snowWeight, treeAllowed } from "../src/ui/world/regions/mountain/mountain.ts";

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
export function generateBefore(cx: number, cz: number, office: Rect): Chunk {
  const positions: number[] = [], colors: number[] = [], places: Place[] = [];
  let wet = false;
  const step = CHUNK / GRID;
  for (let iz = 0; iz < GRID; iz++) for (let ix = 0; ix < GRID; ix++) {
    const x = cx * CHUNK + ix * step, z = cz * CHUNK + iz * step;
    const points = [[x, z], [x + step, z], [x, z + step], [x + step, z + step]];
    for (const tri of [[0, 2, 1], [1, 2, 3]]) {
      const ys = tri.map((i) => heightBefore(points[i]![0]!, points[i]![1]!, office));
      const avg = ys.reduce((a, b) => a + b, 0) / 3;
      wet ||= Math.min(...ys) < WATER;
      const tint = hash(cx * GRID + ix, cz * GRID + iz, tri[0]) * 0.035;
      const c = avg < WATER + 0.5 ? [0.36, 0.32, 0.19] : [0.22, 0.34, 0.13];
      const p0 = points[tri[0]!]!, p1 = points[tri[1]!]!, p2 = points[tri[2]!]!;
      const ux = p1[0]! - p0[0]!, uz = p1[1]! - p0[1]!, uy = ys[1]! - ys[0]!, vx = p2[0]! - p0[0]!, vz = p2[1]! - p0[1]!, vy = ys[2]! - ys[0]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      mountainColor(c, (p0[0]! + p1[0]! + p2[0]!) / 3, (p0[1]! + p1[1]! + p2[1]!) / 3, avg, Math.hypot(nx, nz) / Math.abs(ny), 0);
      tri.forEach((p, i) => { positions.push(points[p]![0]! - cx * CHUNK, ys[i]!, points[p]![1]! - cz * CHUNK); colors.push(...c.map((v) => v + tint)); });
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
  return { key: chunkKey(cx, cz), x: cx, z: cz, positions: new Float32Array(positions), colors: new Float32Array(colors), places, wet };
}

/** The far massif as it was before the registry (then wilds/massif.ts). */
export function massifBefore(office: Rect): { positions: Float32Array; colors: Float32Array } {
  const step = 8, drop = 0.4, M = MASSIF, nx = Math.ceil((M.maxX - M.minX) / step), nz = Math.ceil((M.maxZ - M.minZ) / step);
  const ys = new Float32Array((nx + 1) * (nz + 1)), lifted = new Uint8Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = M.minX + i * step, z = M.minZ + j * step;
    ys[j * (nx + 1) + i] = heightBefore(x, z, office) - drop;
    lifted[j * (nx + 1) + i] = Number(rise(x, z) > 0);
  }
  const positions: number[] = [], colors: number[] = [], c = [0, 0, 0];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const at = (di: number, dj: number) => (j + dj) * (nx + 1) + i + di;
    if (!lifted[at(0, 0)] && !lifted[at(1, 0)] && !lifted[at(0, 1)] && !lifted[at(1, 1)]) continue;
    for (const tri of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]] as const) {
      const p = tri.map(([di, dj]) => [M.minX + (i + di) * step, ys[at(di, dj)]!, M.minZ + (j + dj) * step] as const);
      const [a, b, d] = p as unknown as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
      const n0 = uy * vz - uz * vy, n1 = uz * vx - ux * vz, n2 = ux * vy - uy * vx;
      const cx = (a[0] + b[0] + d[0]) / 3, cy = (a[1] + b[1] + d[1]) / 3 + drop, cz = (a[2] + b[2] + d[2]) / 3;
      c[0] = 0.22; c[1] = 0.34; c[2] = 0.13;
      mountainColor(c, cx, cz, cy, Math.hypot(n0, n2) / Math.abs(n1), 0);
      for (const v of p) { positions.push(v[0], v[1], v[2]); colors.push(c[0]!, c[1]!, c[2]!); }
    }
  }
  return { positions: new Float32Array(positions), colors: new Float32Array(colors) };
}
