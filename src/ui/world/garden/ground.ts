// The garden's ground as one mesh: a grid over the garden whose corners know how far they are inside
// the beds, the gravel and the paving, how shaded they are and where the lawn is mown, and the pond's raised bank. The
// shader (materials.ts) turns those distances into soft, ragged edges between the grounds. Pure.
import { type Garden, type Rect } from "../building.ts";
import { meterGround } from "../meters.ts";
import { benchNook, pondEdge, type Planting } from "../planting.ts";
import { bankHeight, pavedRects } from "./paving.ts";

const STEP = 0.45;
/** The ground lies just over the hall's floor. */
const GROUND_Y = 0.005;
/** The pebbles of the pond's bank reach this far from the water. */
const SHORE = 0.24;
const AROUND = 56;

export interface GroundMesh {
  position: Float32Array;
  normal: Int8Array;
  /** Metres inside (above 0) or outside (below 0) the beds, the gravel and the paving, up to 1 m; and shade, 0 to 1, or below 0 where the lawn is mown short. All over 127. */
  kind: Int8Array;
  index: Uint32Array;
}

/** How far inside a rectangle a point is, below 0 outside it. */
const within = (r: Rect, x: number, z: number) => {
  const dx = Math.max(r.minX - x, x - r.maxX);
  const dz = Math.max(r.minZ - z, z - r.maxZ);
  return -(Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0));
};
const most = (rs: Rect[], x: number, z: number) => rs.reduce((m, r) => Math.max(m, within(r, x, z)), -1);

/** Answers what the ground is at a point: metres inside its beds, gravel and paving, and its shade. */
export function groundOf(garden: Garden, planting: Planting): (x: number, z: number) => [bed: number, gravel: number, paved: number, shade: number] {
  const beds = garden.beds.filter((b) => !garden.lawns.includes(b));
  const nooks = garden.benches.map(benchNook);
  const paved = pavedRects(garden);
  const meters = meterGround(garden);
  const shrubs = planting.plants.filter((p) => p.kind === "shrub");
  return (x, z) => {
    let bed = most(beds, x, z);
    let shade = 0;
    // On the lawns the ground is bare only round the trees and under the shrubs.
    for (const t of planting.trees) {
      const d = Math.hypot(t.pos[0] - x, t.pos[1] - z);
      bed = Math.max(bed, (t.base < 1 ? t.crown * 0.8 : t.trunk + 0.3) - d);
      shade = Math.max(shade, 1 - d / (t.crown * 1.2));
    }
    for (const p of shrubs) bed = Math.max(bed, p.radius * 0.95 - Math.hypot(p.pos[0] - x, p.pos[1] - z));
    // Mown short and pale under the usage meters' feeders, so the rings on the ground there stand out.
    const mown = within(meters, x, z) + 0.3;
    if (mown > 0) shade = -Math.min(1, mown / 0.4);
    const { center, radius } = garden.pond;
    const [dx, dz] = [x - center[0], z - center[1]];
    const shore = radius * pondEdge(Math.atan2(dx, dz)) + SHORE - Math.hypot(dx, dz);
    return [bed, Math.max(shore, most(nooks, x, z)), most(paved, x, z), shade];
  };
}

export function groundMesh(garden: Garden, planting: Planting): GroundMesh {
  const { minX, maxX, minZ, maxZ } = garden.area;
  const nx = Math.ceil((maxX - minX) / STEP);
  const nz = Math.ceil((maxZ - minZ) / STEP);
  const at = groundOf(garden, planting);
  const position: number[] = [];
  const normal: number[] = [];
  const kind: number[] = [];
  const index: number[] = [];
  const vertex = (x: number, y: number, z: number, n: [number, number, number]) => {
    position.push(x, y, z);
    normal.push(...n.map((v) => Math.round(v * 127)), 0);
    kind.push(...at(x, z).map((v) => Math.round(Math.max(-1, Math.min(1, v)) * 127)));
  };
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) vertex(minX + ((maxX - minX) * i) / nx, GROUND_Y, minZ + ((maxZ - minZ) * j) / nz, [0, 1, 0]);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i;
    index.push(a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2);
  }
  // The bank: rings round the pond, from under the water up over its lip and down to the grass.
  const rings = [-0.2, 0, 0.1, 0.22, 0.36];
  const first = position.length / 3;
  const { center, radius } = garden.pond;
  for (const out of rings) for (let k = 0; k <= AROUND; k++) {
    const a = (k / AROUND) * Math.PI * 2;
    const r = radius * pondEdge(a) + out;
    const slope = (bankHeight(out + 0.05) - bankHeight(out - 0.05)) / 0.1;
    const flat = Math.hypot(1, slope);
    vertex(center[0] + Math.sin(a) * r, bankHeight(out), center[1] + Math.cos(a) * r, [(-slope * Math.sin(a)) / flat, 1 / flat, (-slope * Math.cos(a)) / flat]);
  }
  for (let q = 0; q < rings.length - 1; q++) for (let k = 0; k < AROUND; k++) {
    const a = first + q * (AROUND + 1) + k;
    index.push(a, a + AROUND + 1, a + 1, a + 1, a + AROUND + 1, a + AROUND + 2);
  }
  return { position: new Float32Array(position), normal: new Int8Array(normal), kind: new Int8Array(kind), index: new Uint32Array(index) };
}
