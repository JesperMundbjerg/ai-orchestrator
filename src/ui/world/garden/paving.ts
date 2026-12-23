// Where the garden's stones lie: flagstones of mixed sizes fitted together on the clearing and round
// the walk, a flush edging where the garden meets the hall's floor, the planting's stepping stones,
// and the cobbles round the pond. Pure and seeded, so they lie the same every time.
import { type Garden, type Rect } from "../building.ts";
import { pondEdge, random, type Stone } from "../planting.ts";

/** A stone lying flat: its middle, size, how high its top is, how round (0 square, 1 round) and its own number. */
export interface Flag {
  x: number;
  z: number;
  w: number;
  d: number;
  top: number;
  round: number;
  seed: number;
}

/** The walk's paving reaches this far either side of its line; grass grows between it and the beds. */
export const PAVED_HALF = 0.62;
/** Stones are cut to whole multiples of about this. */
const CELL = 0.4;
/** Stones across and down, in cells, and how often each is tried. */
const CUTS: Array<[number, number, number]> = [[3, 2, 3], [2, 3, 2], [2, 2, 5], [2, 1, 3], [1, 2, 3]];
const KERB = 0.1;

/** Everything paved with flagstones: the clearing, then the walk's four sides, not overlapping. */
export function pavedRects(garden: Garden): Rect[] {
  const { walk: w } = garden;
  const h = PAVED_HALF;
  return [
    garden.clearing,
    { minX: w.minX - h, maxX: w.maxX + h, minZ: w.minZ - h, maxZ: w.minZ + h },
    { minX: w.minX - h, maxX: w.maxX + h, minZ: w.maxZ - h, maxZ: w.maxZ + h },
    { minX: w.minX - h, maxX: w.minX + h, minZ: w.minZ + h, maxZ: w.maxZ - h },
    { minX: w.maxX - h, maxX: w.maxX + h, minZ: w.minZ + h, maxZ: w.maxZ - h },
  ];
}

/** Fits stones of mixed sizes into a rectangle, filling it but for a small stone missing here and there. */
function fit(r: Rect, rand: () => number, out: Flag[]) {
  const nx = Math.max(1, Math.round((r.maxX - r.minX) / CELL));
  const nz = Math.max(1, Math.round((r.maxZ - r.minZ) / CELL));
  const [cw, cd] = [(r.maxX - r.minX) / nx, (r.maxZ - r.minZ) / nz];
  const laid = new Uint8Array(nx * nz);
  const free = (i: number, j: number, a: number, b: number) => {
    if (i + a > nx || j + b > nz) return false;
    for (let q = j; q < j + b; q++) for (let p = i; p < i + a; p++) if (laid[q * nx + p]) return false;
    return true;
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    if (laid[j * nx + i]) continue;
    const fits = CUTS.filter(([a, b]) => free(i, j, a, b));
    let at = rand() * fits.reduce((n, c) => n + c[2], 0);
    const [a, b] = fits.find((c) => (at -= c[2]) < 0) ?? [1, 1];
    for (let q = j; q < j + b; q++) laid.fill(1, q * nx + i, q * nx + i + a);
    const seed = rand();
    if (a * b === 1 && seed > 0.8) continue;
    out.push({ x: r.minX + (i + a / 2) * cw, z: r.minZ + (j + b / 2) * cd, w: a * cw, d: b * cd, top: 0.018 + rand() * 0.012, round: 0, seed });
  }
}

/** Every flat stone in the garden, drawn together. */
export function layFlags(garden: Garden, steps: Stone[]): Flag[] {
  const rand = random(40713);
  const out: Flag[] = [];
  for (const r of pavedRects(garden)) fit(r, rand, out);
  // The edging: a row of narrow stones just inside the garden's edge.
  const { minX, maxX, minZ, maxZ } = garden.area;
  const row = (from: number, to: number, lay: (mid: number, length: number) => Pick<Flag, "x" | "z" | "w" | "d">) => {
    const n = Math.max(1, Math.round((to - from) / 0.62));
    for (let k = 0; k < n; k++) out.push({ ...lay(from + ((k + 0.5) / n) * (to - from), (to - from) / n), top: 0.014 + rand() * 0.006, round: 0, seed: rand() });
  };
  for (const z of [minZ + KERB / 2, maxZ - KERB / 2]) row(minX, maxX, (x, w) => ({ x, z, w, d: KERB }));
  for (const x of [minX + KERB / 2, maxX - KERB / 2]) row(minZ + KERB, maxZ - KERB, (z, d) => ({ x, z, w: KERB, d }));
  for (const s of steps) out.push({ x: s.pos[0], z: s.pos[1], w: 2 * s.radius, d: 1.8 * s.radius, top: s.height, round: 1, seed: s.seed });
  return out;
}

/** The cobbles on the pond's bank: x, y, z, size, turn and seed of each, thickest at the water's edge. */
export function layCobbles(garden: Garden): Array<{ x: number; y: number; z: number; size: number; turn: number; seed: number }> {
  const rand = random(9127);
  const { center, radius } = garden.pond;
  return Array.from({ length: 100 }, (_, k) => {
    const a = ((k + rand() * 0.9) / 100) * Math.PI * 2;
    const out = -0.05 + 0.26 * rand() ** 1.4;
    const size = (0.07 + 0.12 * rand() ** 2) * (1 - out);
    const r = radius * pondEdge(a) + out;
    return { x: center[0] + Math.sin(a) * r, y: bankHeight(out) + size * 0.1, z: center[1] + Math.cos(a) * r, size, turn: rand() * 6.28, seed: rand() };
  });
}

/** How high the pond's bank stands, by how far out from the water's edge (inside the water below 0). */
export function bankHeight(out: number): number {
  const at: Array<[number, number]> = [[-0.2, 0.0], [0, 0.052], [0.1, 0.066], [0.22, 0.045], [0.36, 0.008]];
  if (out <= at[0]![0]) return at[0]![1];
  for (let i = 1; i < at.length; i++) {
    const [a, b] = [at[i - 1]!, at[i]!];
    if (out <= b[0]) return a[1] + ((out - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
  }
  return at.at(-1)![1];
}
