// The whole massif at 8 m cells, for distances beyond the resident chunks. Built once, off-thread.
import type { Rect } from "../building.ts";
import { height } from "./land.ts";
import { MASSIF, mountainColor, rise } from "./mountain.ts";

export const MASSIF_CELL = 8;
/** Lowered a little so it always meets the finer chunks from below at the hand-over, never with a gap. */
export const MASSIF_DROP = 0.4;

export function massifMesh(office: Rect): { positions: Float32Array; colors: Float32Array } {
  const step = MASSIF_CELL, nx = Math.ceil((MASSIF.maxX - MASSIF.minX) / step), nz = Math.ceil((MASSIF.maxZ - MASSIF.minZ) / step);
  const ys = new Float32Array((nx + 1) * (nz + 1)), lifted = new Uint8Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = MASSIF.minX + i * step, z = MASSIF.minZ + j * step;
    ys[j * (nx + 1) + i] = height(x, z, office) - MASSIF_DROP;
    lifted[j * (nx + 1) + i] = Number(rise(x, z) > 0);
  }
  const positions: number[] = [], colors: number[] = [], c = [0, 0, 0];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const at = (di: number, dj: number) => (j + dj) * (nx + 1) + i + di;
    // Only cells the mountain touches; the meadow around it is the chunks' (and the fog's).
    if (!lifted[at(0, 0)] && !lifted[at(1, 0)] && !lifted[at(0, 1)] && !lifted[at(1, 1)]) continue;
    // The chunks' own diagonal split, so the coarse surface follows the same facets.
    for (const tri of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]] as const) {
      const p = tri.map(([di, dj]) => [MASSIF.minX + (i + di) * step, ys[at(di, dj)]!, MASSIF.minZ + (j + dj) * step] as const);
      const [a, b, d] = p as unknown as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
      const n0 = uy * vz - uz * vy, n1 = uz * vx - ux * vz, n2 = ux * vy - uy * vx;
      const cx = (a[0] + b[0] + d[0]) / 3, cy = (a[1] + b[1] + d[1]) / 3 + MASSIF_DROP, cz = (a[2] + b[2] + d[2]) / 3;
      c[0] = 0.22; c[1] = 0.34; c[2] = 0.13;
      mountainColor(c, cx, cz, cy, Math.hypot(n0, n2) / Math.abs(n1), 0);
      for (const v of p) { positions.push(v[0], v[1], v[2]); colors.push(c[0]!, c[1]!, c[2]!); }
    }
  }
  return { positions: new Float32Array(positions), colors: new Float32Array(colors) };
}
