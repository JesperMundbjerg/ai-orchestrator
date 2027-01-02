// The network's walls as triangles, chunk by chunk, from the one distance (network.ts). Pure: a
// worker runs it (networkWorker.ts, asked through networkMesh.ts) and tests read it. Surface nets:
// one vertex in every cell the wall passes, moved onto the wall, with the distance's own slope as
// its normal, so neighbouring chunks and neighbouring spaces meet without a seam to light.
import { distance, gradient, LINES, MOUTHS, ROOMS, spaceAt, TRENCH, WORLDS, type Point, type SpaceId } from "./network.ts";

/** Cells along a chunk's edge. */
export const CELLS = 16;
/** A space's usual cell, metres: fine in the tunnels, coarser in the large halls. */
export const CELL_OF: Record<SpaceId, number> = { tunnels: 1, "glow-cavern": 1.25, "the-deep": 2, atlantis: 2 };

export interface WallChunk {
  /** Its corner, world metres; positions are relative to it. Place the mesh there. */
  at: [number, number, number];
  positions: Float32Array;
  /** Towards the water. */
  normals: Float32Array;
  index: Uint32Array;
}

/** The corners of every chunk a space's walls may touch. */
export function chunksOf(space: SpaceId, cell = CELL_OF[space]): [number, number, number][] {
  const size = cell * CELLS, found = new Map<string, [number, number, number]>();
  const cover = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, keep: (x: number, y: number, z: number) => boolean) => {
    for (let i = Math.floor(x0 / size); i * size < x1; i++) for (let j = Math.floor(y0 / size); j * size < y1; j++) for (let k = Math.floor(z0 / size); k * size < z1; k++) {
      const key = `${i},${j},${k}`;
      if (!found.has(key) && keep((i + 0.5) * size, (j + 0.5) * size, (k + 0.5) * size)) found.set(key, [i * size, j * size, k * size]);
    }
  };
  const all = () => true, pad = 3;
  if (space === "tunnels") {
    const half = (size * Math.sqrt(3)) / 2;
    for (const l of LINES) cover(...l.box, (x, y, z) => {
      for (let i = 0; i < l.at.length; i += 4) if (Math.hypot(x - l.at[i]!, y - l.at[i + 1]!, z - l.at[i + 2]!) < half + l.at[i + 3]! + 1.5) return true;
      for (const c of l.pockets) if (Math.hypot(x - c[3], y - c[4], z - c[5]) < half + c[6] + 2.5) return true;
      return false;
    });
    for (const h of ROOMS) cover(h.x - h.reach - pad, h.floor - pad, h.z - h.reach - pad, h.x + h.reach + pad, h.ceiling + pad, h.z + h.reach + pad, all);
  } else {
    const h = WORLDS[space];
    cover(h.x - h.reach - pad, (space === "the-deep" ? TRENCH.a[1] - TRENCH.r : h.floor) - pad, h.z - h.reach - pad, h.x + h.reach + pad, h.ceiling + pad, h.z + h.reach + pad, all);
  }
  return [...found.values()];
}

/** The distance the walls are drawn from: over a mouth's bed the shaft goes on straight up, and is cut level there. */
function wall(x: number, y: number, z: number): number {
  for (const m of MOUTHS) if (y > m.bed && Math.abs(x - m.x) < m.r + 4 && Math.abs(z - m.z) < m.r + 4) return distance(x, m.bed, z);
  return distance(x, y, z);
}
const cut = (x: number, y: number, z: number): number => {
  for (const m of MOUTHS) if (y > m.bed && Math.abs(x - m.x) < m.r + 4 && Math.abs(z - m.z) < m.r + 4) return m.bed;
  return y;
};

const N = CELLS + 3;
const field = new Float64Array(N * N * N), slot = new Int32Array((CELLS + 2) ** 3);
/** A chunk's walls, or null where none pass through it. `at` is one of `chunksOf`. */
export function wallChunk(space: SpaceId, at: readonly [number, number, number], cell = CELL_OF[space]): WallChunk | null {
  // A coarse look first: most chunks are all rock or all water.
  const step = (cell * CELLS) / 4;
  let low = Infinity, high = -Infinity;
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) for (let k = 0; k <= 4; k++) { const d = wall(at[0] + i * step, at[1] + j * step, at[2] + k * step); low = Math.min(low, d); high = Math.max(high, d); }
  if (low > step || high < -step) return null;
  // Grid point (i, j, k) is at `at` + (i - 1) cells; cell (i, j, k) has it as its low corner.
  for (let k = 0, n = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, n++) field[n] = wall(at[0] + (i - 1) * cell, at[1] + (j - 1) * cell, at[2] + (k - 1) * cell);
  const C = CELLS + 2, positions: number[] = [], normals: number[] = [], spaces: boolean[] = [], n: Point = { x: 0, y: 0, z: 0 };
  slot.fill(-1);
  for (let k = 0; k < C; k++) for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) {
    let sx = 0, sy = 0, sz = 0, crossed = 0;
    const d = (a: number, b: number, c: number) => field[(k + c) * N * N + (j + b) * N + i + a]!;
    const edge = (a: number, b: number, c: number, axis: number) => {
      const p = d(a, b, c), q = d(a + Number(axis === 0), b + Number(axis === 1), c + Number(axis === 2));
      if (p > 0 === q > 0) return;
      const t = p / (p - q);
      sx += a + (axis === 0 ? t : 0); sy += b + (axis === 1 ? t : 0); sz += c + (axis === 2 ? t : 0);
      crossed++;
    };
    for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) { edge(0, u, v, 0); edge(u, 0, v, 1); edge(u, v, 0, 2); }
    if (!crossed) continue;
    let x = at[0] + (i - 1 + sx / crossed) * cell, y = at[1] + (j - 1 + sy / crossed) * cell, z = at[2] + (k - 1 + sz / crossed) * cell;
    gradient(x, cut(x, y, z), z, n, cell * 0.3);
    // Onto the wall itself, at most half a cell.
    const off = Math.max(-0.5 * cell, Math.min(0.5 * cell, wall(x, y, z)));
    x -= n.x * off; z -= n.z * off; if (cut(x, y, z) === y) y -= n.y * off;
    slot[k * C * C + j * C + i] = positions.length / 3;
    spaces.push(spaceAt(x, y, z) === space);
    positions.push(x - at[0], cut(x, y, z) - at[1], z - at[2]);
    normals.push(n.x, n.y, n.z);
  }
  // A quad round every grid edge the wall crosses; this chunk has the edges starting in its own cells.
  const index: number[] = [];
  for (let k = 1; k <= CELLS; k++) for (let j = 1; j <= CELLS; j++) for (let i = 1; i <= CELLS; i++) {
    const here = field[k * N * N + j * N + i]! > 0;
    for (let axis = 0; axis < 3; axis++) {
      const there = field[(k + Number(axis === 2)) * N * N + (j + Number(axis === 1)) * N + i + Number(axis === 0)]! > 0;
      if (here === there) continue;
      const s = (b: number, c: number) => {
        const di = axis === 0 ? 0 : axis === 1 ? c : b, dj = axis === 1 ? 0 : axis === 2 ? c : b, dk = axis === 2 ? 0 : axis === 0 ? c : b;
        return slot[(k - dk) * C * C + (j - dj) * C + i - di]!;
      };
      const a = s(1, 1), b = s(0, 1), c = s(0, 0), e = s(1, 0);
      // A space draws its own walls and the quads on its border, which its neighbour draws too.
      if (!spaces[a] && !spaces[b] && !spaces[c] && !spaces[e]) continue;
      if (here) index.push(a, c, b, a, e, c); else index.push(a, b, c, a, c, e);
    }
  }
  if (!index.length) return null;
  // Only the vertices used.
  const to = new Int32Array(positions.length / 3).fill(-1), px: number[] = [], nx: number[] = [];
  const out = new Uint32Array(index.length);
  index.forEach((v, q) => {
    if (to[v]! < 0) { to[v] = px.length / 3; for (let a = 0; a < 3; a++) { px.push(positions[v * 3 + a]!); nx.push(normals[v * 3 + a]!); } }
    out[q] = to[v]!;
  });
  return { at: [...at], positions: new Float32Array(px), normals: new Float32Array(nx), index: out };
}
