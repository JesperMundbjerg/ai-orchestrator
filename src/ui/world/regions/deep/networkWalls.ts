// The network's walls as triangles, chunk by chunk, from the one distance (network.ts). Pure: a
// worker runs it (networkWorker.ts, asked through networkMesh.ts) and tests read it. Surface nets:
// one vertex in every cell the wall passes, with the field's own slope as its normal, so neighbouring
// chunks meet without a seam to light. The stone's ledges (look/relief.ts) are added here only: nobody
// swims by them, and they never come further into the water than the camera keeps off.
import { bakeDeep } from "./look/bake.ts";
import { IN, rockRelief } from "./look/relief.ts";
import { arrivals, distance, EDGE, gradient, inHall, LINES, MOUTHS, rim, ROOMS, spaceAt, TRENCH, WORLD_IDS, WORLDS, type Mouth, type SpaceId } from "./network.ts";
import { HALL_LIGHT, LIGHTS } from "./holes.ts";

/** Cells along a chunk's edge. */
export const CELLS = 24;
/** How a space's stone is drawn by default: its cell in metres, and how large its ledges are (relief.ts `size`; they need cells of about half a metre times it). */
export const GRAIN: Record<SpaceId, { cell: number; ledges: number }> = {
  tunnels: { cell: 0.5, ledges: 1 }, "glow-cavern": { cell: 0.75, ledges: 1.6 }, "the-deep": { cell: 1.1, ledges: 2.3 }, atlantis: { cell: 1.35, ledges: 2.8 },
};

export interface WallChunk {
  /** Its corner, world metres; positions are relative to it. Place the mesh there. */
  at: [number, number, number];
  positions: Float32Array;
  /** Towards the water. */
  normals: Float32Array;
  /** For the shared look (look/bake.ts): daylight and openness, two a vertex. */
  deep: Float32Array;
  index: Uint32Array;
}

/** The corners of every chunk a space's walls may touch. */
export function chunksOf(space: SpaceId, cell = GRAIN[space].cell): [number, number, number][] {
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

/** At a mouth the walls stop this far under the lake's bed, out of sight under the land. The rocks over its edge are a mesh of their own (`rimChunk`). */
const SUNK = 0.4, ROUND = 4;
/** The distance the walls are drawn from: the network's own, and at every mouth open water over the sunken rock. */
function wall(x: number, y: number, z: number): number {
  for (const m of MOUTHS) if (y > m.bed - 4 && Math.abs(x - m.x) < m.r + ROUND && Math.abs(z - m.z) < m.r + ROUND) {
    const top = m.bed - SUNK;
    return Math.max(distance(x, Math.min(y, top), z), y - top);
  }
  return distance(x, y, z);
}
/** The same with the rocks in it: what daylight and openness are worked out from. */
const solid = (x: number, y: number, z: number): number => {
  let d = wall(x, y, z);
  for (const m of MOUTHS) if (y > m.bed - 4 && Math.abs(x - m.x) < m.r + EDGE + 3 && Math.abs(z - m.z) < m.r + EDGE + 3) d = Math.min(d, rim(m, x, y, z));
  return d;
};
/** Whether a point is of the sunken floor round a mouth, which nobody sees. */
const beyond = (x: number, y: number, z: number): boolean => MOUTHS.some((m) => y > m.bed - 1.5 && Math.hypot(x - m.x, z - m.z) > m.r + 1.2 && Math.hypot(x - m.x, z - m.z) < m.r + 20);

// Where a tunnel breaks through into a hall: the ledges die down there, as two sizes of them meet.
const THROUGH = WORLD_IDS.flatMap((id) => arrivals(id).map((a) => {
  let { x, y, z } = a.at;
  for (let i = 0; i < 60 && inHall(WORLDS[id], x, y, z) > -1.5; i++) { x -= a.into.x * 0.5; y -= a.into.y * 0.5; z -= a.into.z * 0.5; }
  return { x, y, z, r: a.r + 3 };
}));
const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** The ledges at a point near the wall. Small ones on a mouth's rim, and next to none on a hall's floor, where things stand. */
function ledge(space: SpaceId, x: number, y: number, z: number, size: number): number {
  let w = 1;
  for (const m of MOUTHS) if (y > m.bed - 5 && Math.abs(x - m.x) < 12 && Math.abs(z - m.z) < 12) w = 0.3 + 0.7 * ease((m.bed - 1 - y) / 2.5);
  for (const t of THROUGH) { const dx = x - t.x, dy = y - t.y, dz = z - t.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz); if (d < t.r + 5) w *= ease((d - t.r) / 5); }
  if (space !== "tunnels") { const up = y - WORLDS[space].floor; if (up > -2.5) w *= 0.1 + 0.9 * ease((up - 1.5) / 4); }
  return w > 0 ? w * Math.max(-IN, rockRelief(x, y, z, size)) : 0;
}

const out3 = { x: 0, y: 0, z: 0 };
/** Whose wall a point is: that of the water in front of it, for a ledge may lie metres into the rock. */
function owner(x: number, y: number, z: number): SpaceId {
  const d = distance(x, y, z);
  if (d > -0.5) return spaceAt(x, y, z);
  const g = gradient(x, y, z, out3);
  return spaceAt(x - g.x * d, y - g.y * d, z - g.z * d);
}

export interface Grain { cell?: number; ledges?: number }
/** Grid points a side: the chunk's own, and two beyond at either end for the slopes. */
const PAD = 2, N = CELLS + 1 + 2 * PAD, COARSE = 4, M = Math.ceil((N - 1) / COARSE) + 1;
const field = new Float32Array(N * N * N), coarse = new Float32Array(M * M * M), slot = new Int32Array((CELLS + 2) ** 3);
/** A chunk's walls, or null where none pass through it. `at` is one of `chunksOf`. `ledges` 0 draws the smooth wall. */
export function wallChunk(space: SpaceId, at: readonly [number, number, number], { cell = GRAIN[space].cell, ledges = GRAIN[space].ledges }: Grain = {}, mouth?: Mouth): WallChunk | null {
  const shape = mouth ? (x: number, y: number, z: number) => rim(mouth, x, y, z) : wall;
  // Grid point (i, j, k) is at `at` + (i - PAD) cells. A coarse look first: most of a chunk is all
  // rock or all water, and only near the wall is the distance worked out point by point.
  const step = cell * COARSE, x0 = at[0] - PAD * cell, y0 = at[1] - PAD * cell, z0 = at[2] - PAD * cell, reach = step * 0.9 + 1.5 * ledges;
  let low = Infinity, high = -Infinity;
  for (let k = 0, n = 0; k < M; k++) for (let j = 0; j < M; j++) for (let i = 0; i < M; i++, n++) { const d = coarse[n] = shape(x0 + i * step, y0 + j * step, z0 + k * step); if (d < low) low = d; if (d > high) high = d; }
  if (low > reach || high < -reach) return null;
  for (let k = 0, n = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, n++) {
    const a = Math.min(M - 2, (i / COARSE) | 0), b = Math.min(M - 2, (j / COARSE) | 0), c = Math.min(M - 2, (k / COARSE) | 0), u = i / COARSE - a, v = j / COARSE - b, w = k / COARSE - c, q = c * M * M + b * M + a;
    const f = (o: number) => { const p = coarse[q + o]!, r = coarse[q + o + M]!; return (p + (coarse[q + o + 1]! - p) * u) * (1 - v) + (r + (coarse[q + o + M + 1]! - r) * u) * v; };
    const near = f(0) * (1 - w) + f(M * M) * w;
    if (near > reach || near < -reach) { field[n] = near; continue; }
    const x = x0 + i * cell, y = y0 + j * cell, z = z0 + k * cell, d = shape(x, y, z);
    field[n] = ledges && d < IN + 0.1 && d > -1.6 * ledges ? d + ledge(space, x, y, z, ledges) : d;
  }
  const C = CELLS + 2, positions: number[] = [], normals: number[] = [], spaces: boolean[] = [], lost: boolean[] = [];
  const grad = (o: number, to: number) => field[o + to]! - field[o - to]!;
  slot.fill(-1);
  // Cell (i, j, k) has grid point (i + 1, j + 1, k + 1) as its low corner: one cell before the chunk to one after.
  for (let k = 0; k < C; k++) for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) {
    const o = (k + 1) * N * N + (j + 1) * N + i + 1;
    let signs = 0;
    for (let c = 0; c < 8; c++) if (field[o + (c & 1) + ((c >> 1) & 1) * N + (c >> 2) * N * N]! > 0) signs |= 1 << c;
    if (signs === 0 || signs === 255) continue;
    let sx = 0, sy = 0, sz = 0, crossed = 0;
    for (let c = 0; c < 8; c++) for (let axis = 0; axis < 3; axis++) {
      const bit = 1 << axis;
      if (c & bit || ((signs >> c) & 1) === ((signs >> (c | bit)) & 1)) continue;
      const p = field[o + (c & 1) + ((c >> 1) & 1) * N + (c >> 2) * N * N]!, e = c | bit, q = field[o + (e & 1) + ((e >> 1) & 1) * N + (e >> 2) * N * N]!, t = p / (p - q);
      sx += (c & 1) + (axis === 0 ? t : 0); sy += ((c >> 1) & 1) + (axis === 1 ? t : 0); sz += (c >> 2) + (axis === 2 ? t : 0);
      crossed++;
    }
    sx /= crossed; sy /= crossed; sz /= crossed;
    // The slope: central differences at the cell's corners, blended to where the vertex lies.
    let nx = 0, ny = 0, nz = 0;
    for (let c = 0; c < 8; c++) {
      const w = (c & 1 ? sx : 1 - sx) * ((c >> 1) & 1 ? sy : 1 - sy) * (c >> 2 ? sz : 1 - sz), g = o + (c & 1) + ((c >> 1) & 1) * N + (c >> 2) * N * N;
      nx += w * grad(g, 1); ny += w * grad(g, N); nz += w * grad(g, N * N);
    }
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const x = (i - 1 + sx) * cell, y = (j - 1 + sy) * cell, z = (k - 1 + sz) * cell;
    slot[k * C * C + j * C + i] = positions.length / 3;
    spaces.push(mouth !== undefined || owner(at[0] + x, at[1] + y, at[2] + z) === space);
    positions.push(x, y, z);
    lost.push(mouth ? at[1] + y < mouth.bed - 0.9 : beyond(at[0] + x, at[1] + y, at[2] + z));
    normals.push(nx / len, ny / len, nz / len);
  }
  // A quad round every grid edge the wall crosses; this chunk has the edges starting in its own cells.
  const index: number[] = [];
  for (let k = 1; k <= CELLS; k++) for (let j = 1; j <= CELLS; j++) for (let i = 1; i <= CELLS; i++) {
    const o = (k + 1) * N * N + (j + 1) * N + i + 1, here = field[o]! > 0;
    for (let axis = 0; axis < 3; axis++) {
      if (here === field[o + (axis === 0 ? 1 : axis === 1 ? N : N * N)]! > 0) continue;
      const s = (b: number, c: number) => {
        const di = axis === 0 ? 0 : axis === 1 ? c : b, dj = axis === 1 ? 0 : axis === 2 ? c : b, dk = axis === 2 ? 0 : axis === 0 ? c : b;
        return slot[(k - dk) * C * C + (j - dj) * C + i - di]!;
      };
      const a = s(1, 1), b = s(0, 1), c = s(0, 0), e = s(1, 0);
      // A space draws its own walls and the quads on its border, which its neighbour draws too.
      if (!spaces[a] && !spaces[b] && !spaces[c] && !spaces[e]) continue;
      if (lost[a] || lost[b] || lost[c] || lost[e]) continue;
      if (here) index.push(a, c, b, a, e, c); else index.push(a, b, c, a, c, e);
    }
  }
  if (!index.length) return null;
  // Only the vertices used.
  const to = new Int32Array(positions.length / 3).fill(-1), px: number[] = [], nx: number[] = [], world: number[] = [];
  const out = new Uint32Array(index.length);
  index.forEach((v, q) => {
    if (to[v]! < 0) { to[v] = px.length / 3; for (let a = 0; a < 3; a++) { px.push(positions[v * 3 + a]!); world.push(positions[v * 3 + a]! + at[a]!); nx.push(normals[v * 3 + a]!); } }
    out[q] = to[v]!;
  });
  // A hall's own faint light, in it and in the tunnels where they come in.
  const size = cell * CELLS, lights = [...LIGHTS, ...WORLD_IDS.filter((id) => {
    const h = WORLDS[id];
    return space === id || (space === "tunnels" && at[1] + size / 2 < h.ceiling && Math.hypot(at[0] + size / 2 - h.x, at[2] + size / 2 - h.z) < h.reach + 20);
  }).map((id) => HALL_LIGHT[id])];
  return { at: [...at], positions: new Float32Array(px), normals: new Float32Array(nx), index: out, deep: bakeDeep(solid, lights, world, nx) };
}

/** The rocks' cells: finer than the walls', as they are seen from all sides and close by. */
const ROCKS = 0.27;
/** The broken rock round a mouth, all of it in one mesh. */
export function rimChunk(m: Mouth): WallChunk {
  const size = ROCKS * CELLS, reach = m.r + EDGE + 0.5, at: [number, number, number] = [m.x - reach, m.bed - 1.2, m.z - reach], parts: WallChunk[] = [];
  for (let i = 0; i * size < reach * 2; i++) for (let k = 0; k * size < reach * 2; k++) {
    const c = wallChunk("tunnels", [at[0] + i * size, at[1], at[2] + k * size], { cell: ROCKS, ledges: 0 }, m);
    if (c) parts.push(c);
  }
  const verts = parts.reduce((n, p) => n + p.positions.length / 3, 0), faces = parts.reduce((n, p) => n + p.index.length, 0);
  const out: WallChunk = { at, positions: new Float32Array(verts * 3), normals: new Float32Array(verts * 3), deep: new Float32Array(verts * 2), index: new Uint32Array(faces) };
  let v = 0, f = 0;
  for (const p of parts) {
    for (let i = 0; i < p.positions.length; i++) out.positions[v * 3 + i] = p.positions[i]! + p.at[i % 3]! - at[i % 3]!;
    out.normals.set(p.normals, v * 3); out.deep.set(p.deep, v * 2);
    for (let i = 0; i < p.index.length; i++) out.index[f + i] = p.index[i]! + v;
    v += p.positions.length / 3; f += p.index.length;
  }
  return out;
}
