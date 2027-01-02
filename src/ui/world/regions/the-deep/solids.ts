// What the animal meets in the deep besides the rock: the wreck as a grid of distances made with its model, everything
// else as round-ended posts. Pure; regions/deep asks it by metres to the nearest surface, positive in the water.
import { ALONG, at, type Place } from "./plan.ts";

type V3 = [number, number, number];
/** Distances at the corners of a box of cells: `data` (x fastest), a full byte `far` metres. Hollow things are hollow in it. */
export interface Grid { at: [number, number, number]; n: [number, number, number]; cell: number; far: number; data: Uint8Array }
export interface Solid { box: [number, number, number, number, number, number]; distance(x: number, y: number, z: number): number }

/** Half a plank: the surface lies this far off the faces the grid was measured to. */
const THICK = 0.05;

/** The grid's distance at a point of its own frame. */
export function inGrid(g: Grid, x: number, y: number, z: number): number {
  const [nx, ny, nz] = g.n, px = (x - g.at[0]) / g.cell, py = (y - g.at[1]) / g.cell, pz = (z - g.at[2]) / g.cell;
  const out = Math.hypot(Math.max(0, -px, px - nx + 1), Math.max(0, -py, py - ny + 1), Math.max(0, -pz, pz - nz + 1)) * g.cell;
  const cx = Math.max(0, Math.min(nx - 1.001, px)), cy = Math.max(0, Math.min(ny - 1.001, py)), cz = Math.max(0, Math.min(nz - 1.001, pz));
  const i = Math.floor(cx), j = Math.floor(cy), k = Math.floor(cz), u = cx - i, v = cy - j, w = cz - k, d = g.data, o = (k * ny + j) * nx + i, up = nx, on = nx * ny;
  const row = (a: number) => d[a]! + (d[a + 1]! - d[a]!) * u, sheet = (a: number) => { const p = row(a); return p + (row(a + up) - p) * v; };
  const p = sheet(o);
  return ((p + (sheet(o + on) - p) * w) / 255) * g.far - THICK + out;
}

/** The turn of a place as the drawing has it: the thing's own axes in the world, x ahead, y up, z to its right. */
export function axes(p: Place): [V3, V3, V3] {
  const yaw = Math.atan2(ALONG.z, ALONG.x) + p.turn, cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch), cl = Math.cos(p.list), sl = Math.sin(p.list);
  // Listed about its length, pitched about its breadth, then turned.
  const turned = ([x, y, z]: V3): V3 => [x * cy - z * sy, y, x * sy + z * cy];
  const lean = ([x, y, z]: V3) => turned([x * cp - y * sp, x * sp + y * cp, z]);
  return [lean([1, 0, 0]), lean([0, cl, sl]), lean([0, -sl, cl])];
}
/** A grid set down at a place. */
export function placed(g: Grid, p: Place): Solid {
  const o = at(p.u, p.v, p.h), [X, Y, Z] = axes(p);
  const box: Solid["box"] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const q = [0, 1, 2].map((k) => g.at[k]! + ((c >> k) & 1) * (g.n[k]! - 1) * g.cell), w = [0, 1, 2].map((k) => [o.x, o.y, o.z][k]! + X[k]! * q[0]! + Y[k]! * q[1]! + Z[k]! * q[2]!);
    for (let k = 0; k < 3; k++) { box[k] = Math.min(box[k]!, w[k]!); box[k + 3] = Math.max(box[k + 3]!, w[k]!); }
  }
  return {
    box,
    distance(x, y, z) {
      const dx = x - o.x, dy = y - o.y, dz = z - o.z;
      return inGrid(g, dx * X[0]! + dy * X[1]! + dz * X[2]!, dx * Y[0]! + dy * Y[1]! + dz * Y[2]!, dx * Z[0]! + dy * Z[1]! + dz * Z[2]!);
    },
  };
}
/** A round post from a to b, `ra` and `rb` thick. */
export function post(a: readonly number[], b: readonly number[], ra: number, rb: number): Solid {
  const r = Math.max(ra, rb), d = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], l = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2;
  return {
    box: [0, 1, 2, 3, 4, 5].map((k) => (k < 3 ? Math.min(a[k]!, b[k]!) - r : Math.max(a[k - 3]!, b[k - 3]!) + r)) as Solid["box"],
    distance(x, y, z) {
      const px = x - a[0]!, py = y - a[1]!, pz = z - a[2]!, t = Math.max(0, Math.min(1, (px * d[0]! + py * d[1]! + pz * d[2]!) / l));
      return Math.hypot(px - d[0]! * t, py - d[1]! * t, pz - d[2]! * t) - ra - (rb - ra) * t;
    },
  };
}
