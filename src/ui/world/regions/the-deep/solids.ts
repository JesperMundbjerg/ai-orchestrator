// What the animal meets in the deep besides the rock: the wreck as a grid of distances made with its model, everything
// else as round bars. Pure; regions/deep asks it by metres to the nearest surface, positive in the water.
import { capsules, type Capsule, type Solid } from "../deep/swimSolids.ts";
import { whaleAt } from "./beasts.ts";
import { ALONG, at, bedAt, BONES, CRAG, LOST, ROCKS, ROUND, SQUID, TALL, VENTS, type Place } from "./plan.ts";

type V3 = [number, number, number];
/** Distances at the corners of a box of cells: `data` (x fastest), a full byte `far` metres. Hollow things are hollow in it. */
export interface Grid { at: [number, number, number]; n: [number, number, number]; cell: number; far: number; data: Uint8Array }

/** The surface lies this far off the faces the grid was measured to: half a plank, and what reading between the corners may miss. */
const THICK = 0.12;
/** The grid goes this far beyond all it holds, metres (thedeep.py `solid`). */
const MARGIN = 2;

/** The grid's distance at a point of its own frame. */
export function inGrid(g: Grid, x: number, y: number, z: number): number {
  const [nx, ny, nz] = g.n, px = (x - g.at[0]) / g.cell, py = (y - g.at[1]) / g.cell, pz = (z - g.at[2]) / g.cell;
  const out = Math.hypot(Math.max(0, -px, px - nx + 1), Math.max(0, -py, py - ny + 1), Math.max(0, -pz, pz - nz + 1)) * g.cell;
  if (out > 0) return out + MARGIN - THICK;
  const cx = Math.max(0, Math.min(nx - 1.001, px)), cy = Math.max(0, Math.min(ny - 1.001, py)), cz = Math.max(0, Math.min(nz - 1.001, pz));
  const i = Math.floor(cx), j = Math.floor(cy), k = Math.floor(cz), u = cx - i, v = cy - j, w = cz - k, d = g.data, o = (k * ny + j) * nx + i, up = nx, on = nx * ny;
  const row = (a: number) => d[a]! + (d[a + 1]! - d[a]!) * u, sheet = (a: number) => { const p = row(a); return p + (row(a + up) - p) * v; };
  const p = sheet(o);
  return ((p + (sheet(o + on) - p) * w) / 255) * g.far - THICK;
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
  const box: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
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
/** Everything that stands or lies in the deep besides the wreck, as round bars: chimneys, bones, boulders, the crag and the squid, anchors. */
export function standing(): Solid[] {
  const bars: Capsule[] = [], bar = (a: V3, b: V3, r: number) => bars.push({ a, b, r }), xyz = (p: { x: number; y: number; z: number }): V3 => [p.x, p.y, p.z];
  const inside = (p: Place) => { const o = at(p.u, p.v, p.h), [X, Y, Z] = axes(p); return (x: number, y: number, z: number): V3 => [0, 1, 2].map((k) => [o.x, o.y, o.z][k]! + X[k]! * x + Y[k]! * y + Z[k]! * z) as V3; };
  const out: Solid[] = [], close = () => { if (bars.length) out.push(capsules(bars.splice(0))); };
  for (const v of VENTS) { const h = bedAt(v.u, v.v, -3), tall = TALL[v.model]!; bar(xyz(at(v.u, v.v, h)), xyz(at(v.u, v.v, h + tall * 0.45)), 1.25); bar(xyz(at(v.u, v.v, h + tall * 0.45)), xyz(at(v.u, v.v, h + tall)), 0.5); }
  close();
  { const q = inside({ ...BONES, h: bedAt(BONES.u, BONES.v) - 0.12 }); bar(q(4.2, 0.9, 0), q(-1.6, 1, 0), 1.7); bar(q(-1.6, 1, 0), q(-9, 0.6, 0), 0.6); bar(q(5.9, 1.2, 0), q(8.4, 1.6, 0), 0.8); bar(q(8.4, 1.6, 0), q(11.3, 0.8, 0), 0.35); for (const s of [-1, 1]) bar(q(6.4, 0.45, 1.3 * s), q(10.6, 0.25, 1.1 * s), 0.3); }
  close();
  { const q = inside(CRAG); bar(q(-0.5, -2.5, -3.4), q(0.3, 4.2, -2.3), 1.9); bar(q(-0.3, -2.5, 3.5), q(-0.2, 3.4, 2.5), 1.9); bar(q(-1.2, 4.1, -2.6), q(-1, 3.9, 2.8), 1.5); bar(q(1.4, -2.2, -3.9), q(1.5, -2.3, -3.8), 1.4); bar(q(1.6, -2.4, 3.6), q(1.7, -2.4, 3.5), 1.3); const s = inside(SQUID); bar(s(-0.1, 0.2, 0.7), s(-0.7, 0.7, -2.4), 0.75); }
  close();
  ROCKS.forEach(([u, v, size, i]) => { const h = bedAt(u, v, Math.abs(v) < 8 ? -3 : 3), r = size * [1, 0.95, 1][i]!; bar(xyz(at(u, v, h)), xyz(at(u, v, h + 0.35 * size)), r); });
  close();
  for (const l of LOST) if (l.what === "anchor") { const q = inside({ ...l, h: bedAt(l.u, l.v, Math.abs(l.v) < 9 ? -3 : 3) + l.lift }); bar(q(0, 0, 0), q(0, -5, 0), 0.25); bar(q(-2.2, -3.4, 0), q(2.2, -3.4, 0), 0.5); }
  close();
  return out;
}
/** The whale, wherever it is on its round at `clock`'s time. */
export function swimming(clock: { value: number }): Solid {
  const reach = [at(ROUND.u, ROUND.v, ROUND.h)].map((p) => [p.x, p.y, p.z])[0]!, far = Math.max(ROUND.along, ROUND.across) + 8;
  return {
    box: [reach[0]! - far, reach[1]! - 5, reach[2]! - far, reach[0]! + far, reach[1]! + 5, reach[2]! + far],
    distance(x, y, z) {
      const { p, yaw } = whaleAt(clock.value), c = Math.cos(yaw), s = Math.sin(yaw), dx = x - p[0], dz = z - p[2], on = Math.max(-6.5, Math.min(6, dx * c + dz * s));
      return Math.hypot(dx - c * on, y - p[1], dz - s * on) - (on > -2 ? 1.5 : 1.5 + (on + 2) * 0.24);
    },
  };
}
