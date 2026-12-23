// A region's far mesh (Region.far), for distances beyond the resident chunks: the world's one height
// and every region's ground over the far bounds, at the far cell size, with the slopes read exactly as
// the near chunks read theirs (wilds/terrainMesh.ts), so both are lit and covered alike. Built once,
// off-thread (farWorker.ts); the mountain's is its massif (mountain/massif.ts). Positions are relative to
// the far bounds' corner, (minX, 0, minZ), where the drawing places the mesh (docs/REGIONS.md, rule 2).
import type { Rect } from "../building.ts";
import type { Region } from "./types.ts";
import { groundAt, height } from "../wilds/land.ts";
import { LIE_SPAN, SLOPE_SPAN, gridIndex, newGround, newSurface, putVertex, type Surface } from "../wilds/terrainMesh.ts";

export interface FarMesh extends Surface { index: Uint16Array }

/** The far mesh of a region: the world's one height and every region's ground, over its far bounds. */
export function farMesh(region: Region, office: Rect): FarMesh {
  const far = region.far;
  if (!far) throw new Error(`region ${region.id} has no far mesh`);
  const { bounds: box, cell: step, drop } = far;
  const nx = Math.ceil((box.maxX - box.minX) / step), nz = Math.ceil((box.maxZ - box.minZ) / step), row = nx + 1;
  const lifted = new Uint8Array(row * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) lifted[j * row + i] = Number(far.covers(box.minX + i * step, box.minZ + j * step));
  // Only cells the region covers; the meadow around it is the chunks' (and the fog's).
  const grid = gridIndex(nx, nz, (i, j) => { const at = j * row + i; return !!(lifted[at]! | lifted[at + 1]! | lifted[at + row]! | lifted[at + row + 1]!); });
  // Only the vertices those cells use, numbered as the triangles first meet them.
  const to = new Int32Array(row * (nz + 1)).fill(-1), used: number[] = [];
  const index = grid.map((v) => { if (to[v]! < 0) { to[v] = used.length; used.push(v); } return to[v]!; });
  const surface = newSurface(used.length), ground = newGround();
  used.forEach((v, k) => {
    const i = v % row, j = (v - i) / row, x = box.minX + i * step, z = box.minZ + j * step, y = height(x, z, office);
    const sx = (height(x + SLOPE_SPAN, z, office) - height(x - SLOPE_SPAN, z, office)) / (2 * SLOPE_SPAN), sz = (height(x, z + SLOPE_SPAN, office) - height(x, z - SLOPE_SPAN, office)) / (2 * SLOPE_SPAN);
    const lie = (height(x + LIE_SPAN, z, office) + height(x - LIE_SPAN, z, office) + height(x, z + LIE_SPAN, office) + height(x, z - LIE_SPAN, office)) / 4 - y;
    groundAt(ground, x, z, y, Math.hypot(sx, sz));
    putVertex(surface, k, i * step, y - drop, j * step, sx, sz, lie, ground);
  });
  return { ...surface, index };
}
