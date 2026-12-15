// A region's far mesh (Region.far), for distances beyond the resident chunks: the world's one height
// and every region's colour over the far bounds, at the far cell size. Built once, off-thread
// (farWorker.ts); the mountain's is its massif (mountain/massif.ts). Positions are relative to the far
// bounds' corner, (minX, 0, minZ), where the drawing places the mesh (docs/REGIONS.md, rule 2).
import type { Rect } from "../building.ts";
import { WORLD } from "./index.ts";
import type { Region } from "./types.ts";
import { height } from "../wilds/land.ts";

/** The far mesh of a region: the world's one height and every region's colour, over its far bounds. */
export function farMesh(region: Region, office: Rect): { positions: Float32Array; colors: Float32Array } {
  const far = region.far;
  if (!far) throw new Error(`region ${region.id} has no far mesh`);
  const { bounds: box, cell: step, drop } = far;
  const nx = Math.ceil((box.maxX - box.minX) / step), nz = Math.ceil((box.maxZ - box.minZ) / step);
  const ys = new Float32Array((nx + 1) * (nz + 1)), lifted = new Uint8Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = box.minX + i * step, z = box.minZ + j * step;
    ys[j * (nx + 1) + i] = height(x, z, office) - drop;
    lifted[j * (nx + 1) + i] = Number(far.covers(x, z));
  }
  const positions: number[] = [], colors: number[] = [], c = [0, 0, 0];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const at = (di: number, dj: number) => (j + dj) * (nx + 1) + i + di;
    // Only cells the region covers; the meadow around it is the chunks' (and the fog's).
    if (!lifted[at(0, 0)] && !lifted[at(1, 0)] && !lifted[at(0, 1)] && !lifted[at(1, 1)]) continue;
    // The chunks' own diagonal split, so the coarse surface follows the same facets.
    for (const tri of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]] as const) {
      const p = tri.map(([di, dj]) => [box.minX + (i + di) * step, ys[at(di, dj)]!, box.minZ + (j + dj) * step] as const);
      const [a, b, d] = p as unknown as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
      const n0 = uy * vz - uz * vy, n1 = uz * vx - ux * vz, n2 = ux * vy - uy * vx;
      const cx = (a[0] + b[0] + d[0]) / 3, cy = (a[1] + b[1] + d[1]) / 3 + drop, cz = (a[2] + b[2] + d[2]) / 3;
      c[0] = 0.22; c[1] = 0.34; c[2] = 0.13;
      WORLD.color(c, cx, cz, cy, Math.hypot(n0, n2) / Math.abs(n1));
      for (const v of p) { positions.push(v[0] - box.minX, v[1], v[2] - box.minZ); colors.push(c[0]!, c[1]!, c[2]!); }
    }
  }
  return { positions: new Float32Array(positions), colors: new Float32Array(colors) };
}
