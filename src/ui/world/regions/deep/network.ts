// The underwater world's one shape: tunnels, halls and mouths as a signed distance in world metres,
// pure (no three.js, React, clock or random state). `distance(x, y, z)` is positive in the water
// inside the network and negative in the rock. Swimming, the camera, the wall meshes, the route and
// whatever stands in the worlds all read it, so they always agree. The network lies under the land
// (wilds/land.ts) and meets it only at the mouths, each a shaft through a lake's bed.
// docs/UNDERWATER.md describes it for a world's builder.

export interface Point { x: number; y: number; z: number }
export type WorldId = "glow-cavern" | "atlantis" | "the-deep";
/** A space of the network: a world's hall, or the tunnels (every passage, the grotto among them). */
export type SpaceId = WorldId | "tunnels";

/** A hall: an ellipsoid `reach` metres from its middle in plan and up to `ceiling`, cut flat at `floor`. */
export interface Hall {
  id: string;
  x: number; z: number;
  /** Radius in plan at its widest, which is `WIDEST` of the way up. At the floor it is about 0.84 of it. */
  reach: number;
  floor: number;
  ceiling: number;
  /** How rough its walls are, metres; its floor is rough by a quarter of it. */
  rough: number;
}
/** A passage: a curve through `points` ([x, y, z, radius]), from one node to another. */
export interface Passage { id: string; from: string; to: string; points: readonly (readonly [number, number, number, number])[] }
/** A mouth: a round hole of radius `r` in a lake's bed, in a basin carved flat to `bed`. */
export interface Mouth { id: string; lake: string; x: number; z: number; r: number; bed: number }

const WIDEST = 0.35;

/** The three worlds: where each lies and how large it is. Build on `floor`, within `reach`. */
export const WORLDS: Record<WorldId, Hall> = {
  "glow-cavern": { id: "glow-cavern", x: 122, z: -85, reach: 36, floor: -38, ceiling: -14, rough: 1.6 },
  atlantis: { id: "atlantis", x: 128, z: 118, reach: 80, floor: -60, ceiling: -17, rough: 2.2 },
  "the-deep": { id: "the-deep", x: -76, z: 92, reach: 45, floor: -104, ceiling: -58, rough: 2.4 },
};
export const WORLD_IDS = Object.keys(WORLDS) as WorldId[];
/** Smaller rooms on the way; part of the tunnels. */
export const ROOMS: readonly Hall[] = [
  { id: "grotto", x: -108, z: -82, reach: 14, floor: -37, ceiling: -19, rough: 0.9 },
];
/** The trench in the deep's floor: a passage without ends of its own, `r` metres round its line. */
export const TRENCH = { a: [-100, -106, 74] as const, b: [-52, -106, 110] as const, r: 9 };

export const MOUTHS: readonly Mouth[] = [
  { id: "pond", lake: "the pond", x: 2, z: 100, r: 4.4, bed: -8 },
  { id: "east", lake: "the east lake", x: 104, z: 2, r: 4.4, bed: -8 },
  { id: "south", lake: "the south lake", x: 204, z: 228, r: 4.6, bed: -8.5 },
  { id: "beach-east", lake: "the beach sea", x: 48, z: -208, r: 4.4, bed: -8.5 },
  { id: "beach-west", lake: "the beach sea", x: -24, z: -214, r: 4.4, bed: -8.5 },
  { id: "west-north", lake: "the west lake", x: -206, z: -62, r: 4.4, bed: -8 },
  { id: "west", lake: "the west lake", x: -202, z: 36, r: 4.6, bed: -8.5 },
];
/** The basin's floor falls gently towards the hole this far round it (`DISH` metres in all); beyond, it rises to the lake's own bed over `RIM`. */
export const BASIN = 6;
export const RIM = 11;
const DISH = 1.3;

export const PASSAGES: readonly Passage[] = [
  // The pond's shaft forks: east, arriving high in Atlantis's west wall, and down into the deep.
  { id: "pond-shaft", from: "pond", to: "pond-fork", points: [[2, -8, 100, 4.4], [2, -14, 100, 4.2], [7, -21, 102, 4.6]] },
  { id: "balcony", from: "pond-fork", to: "atlantis", points: [[7, -21, 102, 4.6], [24, -25, 107, 3.9], [42, -24, 105, 4], [58, -26, 110, 4.4], [72, -28, 112, 5]] },
  { id: "descent", from: "pond-fork", to: "the-deep", points: [[7, -21, 102, 4.6], [2, -33, 92, 3.8], [-8, -46, 84, 3.9], [-16, -60, 90, 3.7], [-26, -73, 94, 4.2], [-42, -80, 92, 5]] },
  { id: "undercroft", from: "the-deep", to: "atlantis", points: [[-44, -93, 106, 5], [-28, -92, 114, 4.2], [-8, -82, 122, 3.8], [12, -71, 118, 4], [32, -60, 123, 3.8], [50, -53, 121, 4.4], [64, -53, 119, 5]] },
  // East: the east lake's shaft joins the way from the glowing cavern to Atlantis.
  { id: "east-shaft", from: "east", to: "east-fork", points: [[104, -8, 2, 4.4], [104, -15, 2, 4.2], [110, -25, -5, 4.2], [118, -31, -4, 4.6]] },
  { id: "glow-south", from: "glow-cavern", to: "east-fork", points: [[122, -30, -56, 5], [126, -31, -44, 4], [117, -33, -24, 3.8], [118, -31, -4, 4.6]] },
  { id: "north-gate", from: "east-fork", to: "atlantis", points: [[118, -31, -4, 4.6], [128, -36, 12, 3.9], [130, -42, 28, 4.2], [128, -46, 46, 5]] },
  { id: "south-gate", from: "south", to: "atlantis", points: [[204, -8.5, 228, 4.6], [204, -15, 228, 4.3], [196, -27, 218, 4], [190, -37, 202, 4], [178, -44, 190, 4.4], [168, -47, 176, 5]] },
  // North and west.
  { id: "glow-north", from: "beach-east", to: "glow-cavern", points: [[48, -8.5, -208, 4.4], [48, -15, -208, 4.2], [55, -24, -196, 4], [66, -27, -174, 3.8], [62, -28, -152, 4], [76, -27, -130, 3.8], [90, -29, -112, 4.4], [100, -30, -102, 5]] },
  { id: "gallery", from: "beach-west", to: "grotto", points: [[-24, -8.5, -214, 4.4], [-24, -15, -214, 4.2], [-34, -24, -204, 4], [-56, -28, -192, 3.8], [-66, -27, -168, 4.2], [-58, -29, -144, 3.8], [-76, -30, -122, 4], [-90, -29, -102, 4], [-100, -29, -90, 4.6]] },
  { id: "west-arm", from: "west-north", to: "grotto", points: [[-206, -8, -62, 4.4], [-206, -15, -62, 4.2], [-196, -24, -70, 4], [-174, -28, -64, 3.8], [-152, -27, -78, 4], [-132, -29, -74, 4], [-116, -29, -80, 4.6]] },
  { id: "plunge", from: "grotto", to: "the-deep", points: [[-108, -30, -74, 4.6], [-112, -33, -58, 4], [-102, -42, -38, 3.8], [-114, -52, -16, 4], [-104, -60, 8, 3.8], [-88, -70, 28, 4.2], [-80, -77, 42, 4.6], [-76, -80, 56, 5]] },
  { id: "west-gate", from: "west", to: "the-deep", points: [[-202, -8.5, 36, 4.6], [-202, -15, 36, 4.3], [-192, -27, 44, 4], [-176, -41, 58, 3.8], [-162, -56, 62, 4], [-150, -71, 76, 4], [-130, -82, 84, 4.4], [-110, -87, 88, 5]] },
];

// --- The field, from flat arrays: nothing allocates per call.

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2246822519) ^ 0x3d5ea;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth noise in space, -1 to 1. */
export function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z), u = smooth(x - ix), v = smooth(y - iy), w = smooth(z - iz);
  const a = hash(ix, iy, iz), b = hash(ix + 1, iy, iz), c = hash(ix, iy + 1, iz), d = hash(ix + 1, iy + 1, iz);
  const e = hash(ix, iy, iz + 1), f = hash(ix + 1, iy, iz + 1), g = hash(ix, iy + 1, iz + 1), h = hash(ix + 1, iy + 1, iz + 1);
  const near = a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v, far = e + (f - e) * u + (g - e) * v + (e - f - g + h) * u * v;
  return (near + (far - near) * w) * 2 - 1;
}
/** A smooth maximum: the two joined with a rounded edge `k` metres wide. */
const join = (a: number, b: number, k: number) => {
  const h = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};

export type Pocket = readonly [number, number, number, number, number, number, number];
/** A passage longer than this widens and narrows on its way, and has pockets about every `EVERY` metres. */
const LONG = 80, EVERY = 26;
/** A passage's centreline, a Catmull-Rom curve sampled about every `STEP` metres: x, y, z, radius each. */
const STEP = 2;
export interface Line {
  id: string; from: string; to: string;
  /** x, y, z, radius per sample. */
  at: Float64Array;
  /** Metres along it at each sample. */
  along: Float64Array;
  length: number;
  /** Its largest radius, and the longest way between two samples. */
  widest: number;
  stride: number;
  /** Side niches and blind shafts off it: two ends and a radius each (ax, ay, az, bx, by, bz, r). Somewhere for a find, a glow, a window of light. */
  pockets: readonly Pocket[];
  /** Its box, the radius included, its pockets too. */
  box: [number, number, number, number, number, number];
}
function sample(p: Passage): Line {
  const [top, ...rest] = p.points, mouth = MOUTHS.find((m) => m.id === p.from);
  // A mouth's shaft starts straight down, so it is exactly round where it meets the bed.
  const points = mouth ? [top!, [top![0], top![1] - 3, top![2], top![3]] as const, ...rest] : p.points;
  const out: number[] = [], q = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))]!;
  for (let i = 0; i < points.length - 1; i++) {
    const a = q(i - 1), b = q(i), c = q(i + 1), d = q(i + 2), n = Math.max(1, Math.round(Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]) / STEP));
    for (let s = 0; s < n; s++) {
      const t = s / n;
      for (let k = 0; k < 4; k++) out.push(0.5 * (2 * b[k]! + (c[k]! - a[k]!) * t + (2 * a[k]! - 5 * b[k]! + 4 * c[k]! - d[k]!) * t * t + (3 * b[k]! - a[k]! - 3 * c[k]! + d[k]!) * t * t * t));
    }
  }
  out.push(...p.points.at(-1)!);
  const at = new Float64Array(out), along = new Float64Array(at.length / 4);
  const box: Line["box"] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 1; i < along.length; i++) along[i] = along[i - 1]! + Math.hypot(at[i * 4]! - at[i * 4 - 4]!, at[i * 4 + 1]! - at[i * 4 - 3]!, at[i * 4 + 2]! - at[i * 4 - 2]!);
  const length = along.at(-1)!, pockets: Pocket[] = [];
  const turn = p.id.length * 7.3;
  if (length > LONG) {
    for (let i = 0; i < along.length; i++) {
      // Chambers and narrows, none within 14 m of an end.
      const s = along[i]!, calm = smooth((Math.min(s, length - s) - 14) / 12);
      at[i * 4 + 3]! += calm * (0.7 + 1.3 * Math.sin(s / 7.5 + turn));
    }
    for (let k = 0, s = 30; s < length - 26; k++, s += EVERY) {
      const i = along.findIndex((v) => v >= s), x = at[i * 4]!, y = at[i * 4 + 1]!, z = at[i * 4 + 2]!, r = at[i * 4 + 3]!;
      const dx = at[i * 4 + 4]! - x, dz = at[i * 4 + 6]! - z, flat = Math.hypot(dx, dz) || 1, side = k % 2 ? 1 : -1;
      if (k % 3 === 2) pockets.push([x, y + r, z, x + 1.5 * side, y + r + 5.5, z + 1, 2.2]);
      else pockets.push([x - (dz / flat) * side * r, y - 0.6, z + (dx / flat) * side * r, x - (dz / flat) * side * (r + 3.5), y - 0.2, z + (dx / flat) * side * (r + 3.5), 2.5]);
    }
  }
  for (const c of pockets) for (let k = 0; k < 3; k++) { box[k] = Math.min(box[k]!, c[k]! - c[6], c[k + 3]! - c[6]); box[k + 3] = Math.max(box[k + 3]!, c[k]! + c[6], c[k + 3]! + c[6]); }
  for (let i = 0; i < along.length; i++) {
    const r = at[i * 4 + 3]!;
    for (let k = 0; k < 3; k++) { box[k] = Math.min(box[k]!, at[i * 4 + k]! - r); box[k + 3] = Math.max(box[k + 3]!, at[i * 4 + k]! + r); }
  }
  return { id: p.id, from: p.from, to: p.to, at, along, length, pockets, box, widest: Math.max(...Array.from(along, (_, i) => at[i * 4 + 3]!)), stride: Math.max(...Array.from(along, (v, i) => (i ? v - along[i - 1]! : 0))) };
}
export const LINES: readonly Line[] = PASSAGES.map(sample);
const HALLS: readonly Hall[] = [...Object.values(WORLDS), ...ROOMS];

/** How far outside a box a point is (0 inside). (Math.sqrt: Math.hypot is many times slower, and this runs for every point of every wall.) */
const outside = (b: Line["box"], x: number, y: number, z: number) => {
  const dx = Math.max(b[0] - x, 0, x - b[3]), dy = Math.max(b[1] - y, 0, y - b[4]), dz = Math.max(b[2] - z, 0, z - b[5]);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};

/** The nearest place on a passage's line: its distance inside (radius less the way to the line), and metres along it. */
export const nearest = { inside: 0, along: 0 };
export function onLine(line: Line, x: number, y: number, z: number): typeof nearest {
  const a = line.at, widest = line.widest;
  nearest.inside = -Infinity;
  for (let i = 0; i < a.length - 4;) {
    const ax = a[i]!, ay = a[i + 1]!, az = a[i + 2]!, bx = a[i + 4]! - ax, by = a[i + 5]! - ay, bz = a[i + 6]! - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by + (z - az) * bz) / (bx * bx + by * by + bz * bz)));
    const ex = x - ax - bx * t, ey = y - ay - by * t, ez = z - az - bz * t;
    const far = Math.sqrt(ex * ex + ey * ey + ez * ez), d = a[i + 3]! + (a[i + 7]! - a[i + 3]!) * t - far, at = i;
    // Samples lie at most `stride` apart, so the ones skipped cannot come nearer than the best so far.
    i += 4 * Math.max(1, Math.floor((far - widest + Math.max(d, nearest.inside)) / line.stride));
    if (d > nearest.inside) { nearest.inside = d; nearest.along = line.along[at / 4]! + (line.along[at / 4 + 1]! - line.along[at / 4]!) * t; }
  }
  return nearest;
}

/** A hall's own distance, positive inside, its walls rough. */
export function inHall(h: Hall, x: number, y: number, z: number): number {
  const tall = h.ceiling - h.floor, cy = h.floor + tall * WIDEST, ry = tall * (1 - WIDEST);
  const px = (x - h.x) / h.reach, py = (y - cy) / ry, pz = (z - h.z) / h.reach;
  const k0 = Math.hypot(px, py, pz), k1 = Math.hypot(px / h.reach, py / ry, pz / h.reach);
  let d = k1 < 1e-9 ? ry : (k0 * (1 - k0)) / k1;
  if (d < -12 || d > 12) return Math.min(d, y - h.floor);
  const rough = noise3(x / 11, y / 11, z / 11) * 0.7 + noise3(x / 4.3, y / 4.3, z / 4.3) * 0.3;
  d += rough * h.rough;
  // The floor: nearly flat, met by the walls in a rounded corner.
  const f = y - h.floor + noise3(x / 9, 3, z / 9) * h.rough * 0.25;
  return -join(-d, -f, 3);
}
/** Metres from a point to the line between a pocket's two ends. */
function apart(c: readonly number[], x: number, y: number, z: number): number {
  const ax = c[0]!, ay = c[1]!, az = c[2]!, bx = c[3]! - ax, by = c[4]! - ay, bz = c[5]! - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by + (z - az) * bz) / (bx * bx + by * by + bz * bz)));
  return Math.hypot(x - ax - bx * t, y - ay - by * t, z - az - bz * t);
}
const TRENCH_LINE = [...TRENCH.a, ...TRENCH.b];
function inTrench(x: number, y: number, z: number): number {
  return TRENCH.r - apart(TRENCH_LINE, x, y, z) + noise3(x / 6, y / 6, z / 6) * 1.2;
}

/** At a mouth the shaft is exactly round, so the hole in the lake's bed (holes.ts) and the walls below it meet. */
function nearHole(x: number, y: number, z: number): boolean {
  for (const m of MOUTHS) if (y > m.bed - 2.5 && Math.abs(x - m.x) < m.r + 4 && Math.abs(z - m.z) < m.r + 4) return true;
  return false;
}

/** Further into the rock than this, the distance is only a bound: at most this, and never nearer than the truth. */
export const DEEP_ROCK = -12;

/**
 * The signed distance at a point: metres to the nearest wall, positive in the water inside the
 * network, negative in the rock. Near the walls it is within about a tenth of the true distance.
 */
export function distance(x: number, y: number, z: number): number {
  let d = -Infinity;
  for (const h of HALLS) {
    const out = Math.hypot(Math.max(0, Math.abs(x - h.x) - h.reach), Math.max(h.floor - y, 0, y - h.ceiling), Math.max(0, Math.abs(z - h.z) - h.reach));
    if (out < 14) d = Math.max(d, inHall(h, x, y, z));
  }
  if (Math.abs(x + 76) < 50 && Math.abs(z - 92) < 50 && y < -80) d = join(d, inTrench(x, y, z), 3);
  const rough = y > -60 && nearHole(x, y, z) ? 0 : noise3(x / 7, y / 7, z / 7) * 0.45 + noise3(x / 2.6, y / 2.6, z / 2.6) * 0.15;
  for (const l of LINES) {
    const out = outside(l.box, x, y, z);
    // Too far to matter, even to the rounding where two join.
    if (out > 14 || 3.6 - out < d) continue;
    let own = onLine(l, x, y, z).inside + rough;
    for (const c of l.pockets) {
      if (Math.abs(x - c[0]) > 16 || Math.abs(z - c[2]) > 16 || Math.abs(y - c[1]) > 20) continue;
      own = join(own, c[6] - apart(c, x, y, z) + rough * 1.6, 2);
    }
    d = d === -Infinity ? own : join(d, own, 3);
  }
  return d === -Infinity ? DEEP_ROCK : Math.max(d, DEEP_ROCK);
}

/** The distance's gradient (towards open water, unit length), by central differences, into `out`. Returns `out`. */
export function gradient(x: number, y: number, z: number, out: Point, e = 0.35): Point {
  const gx = distance(x + e, y, z) - distance(x - e, y, z), gy = distance(x, y + e, z) - distance(x, y - e, z), gz = distance(x, y, z + e) - distance(x, y, z - e);
  const len = Math.hypot(gx, gy, gz);
  if (len < 1e-9) { out.x = 0; out.y = 1; out.z = 0; return out; }
  out.x = gx / len; out.y = gy / len; out.z = gz / len;
  return out;
}

/** Which space a point of the network belongs to: a world once inside its hall (or its trench), else the tunnels. */
export function spaceAt(x: number, y: number, z: number): SpaceId {
  for (const id of WORLD_IDS) {
    const h = WORLDS[id];
    if (Math.abs(x - h.x) < h.reach + 3 && Math.abs(z - h.z) < h.reach + 3 && inHall(h, x, y, z) > -1.5) return id;
  }
  if (y < -100) return "the-deep";
  return "tunnels";
}

/** The nearest mouth whose basin holds (x, z), `beyond` metres wider, or null. */
export function mouthNear(x: number, z: number, beyond = 0): Mouth | null {
  let best: Mouth | null = null, near = Infinity;
  for (const m of MOUTHS) {
    const d = Math.hypot(x - m.x, z - m.z);
    if (d < near && d < m.r + BASIN + RIM + beyond) { near = d; best = m; }
  }
  return best;
}
/** The ground with the mouths' basins carved into it, given the height `below`. */
export function carved(m: Mouth, x: number, z: number, below: number): number {
  const off = Math.hypot(x - m.x, z - m.z) - m.r, w = 1 - smooth((off - BASIN) / RIM);
  return w > 0 ? below + (Math.min(m.bed + DISH * smooth((off - 2.5) / (BASIN - 2.5)), below) - below) * w : below;
}
/** The broken rock round a mouth lies within this many metres of the hole's edge. */
export const EDGE = 7;
/** Each boulder: middle, half its length, height and breadth, its turn (cosine and sine), how far its corners are rounded; then the flat faces broken off it, each a direction and its metres from the middle. */
type Boulder = readonly number[];
const FACES = 7;
const BOULDERS: ReadonlyMap<Mouth, readonly Boulder[]> = new Map(MOUTHS.map((m, k) => {
  const any = (i: number, j: number) => hash(i, j, 700 + k), out: Boulder[] = [], n = 17;
  for (let i = 0; i < n; i++) {
    // A few great ones at the edge, smaller ones between and further out, never evenly.
    const great = i < 6, size = great ? 1.05 + any(i, 1) * 0.75 : 0.5 + any(i, 1) * 0.5;
    const turn = ((great ? i / 6 : i / (n - 6)) + (any(i, 2) - 0.5) * (great ? 0.11 : 0.09)) * Math.PI * 2 + k;
    const off = m.r + (great ? 0.75 * size + any(i, 3) * 0.7 : 1.3 + any(i, 3) ** 1.5 * 4.2), yaw = any(i, 4) * Math.PI;
    const high = size * (0.62 + any(i, 5) * 0.4);
    const faces: number[] = [], long = size * (0.85 + any(i, 7) * 0.5), broad = size * (0.7 + any(i, 8) * 0.3);
    for (let f = 0; f < FACES; f++) {
      const a = (f + any(i, 20 + f)) / FACES * Math.PI * 2, up = f < 2 ? 0.75 + any(i, 30 + f) * 0.2 : any(i, 30 + f) * 1.1 - 0.35, flat = Math.sqrt(1 - up * up), nx = Math.cos(a) * flat, nz = Math.sin(a) * flat;
      // Each takes off a corner: nearer than the block's own reach that way, never as near as its sides.
      faces.push(nx, up, nz, (Math.abs(nx) * long + Math.abs(up) * high + Math.abs(nz) * broad) * (0.68 + any(i, 40 + f) * 0.16));
    }
    // The bed rises outwards (`carved`), and each has sunk into it by a third or so.
    const bed = m.bed + DISH * smooth((off - m.r - 2.5) / (BASIN - 2.5));
    out.push([m.x + Math.cos(turn) * off, bed + high * (0.15 + any(i, 6) * 0.35), m.z + Math.sin(turn) * off, long, high, broad, Math.cos(yaw), Math.sin(yaw), size * 0.16, ...faces]);
  }
  return [m, out];
}));
/** Metres to the broken rock lying round a mouth, positive in the water: a low torn lip over the land's edge, and boulders on and round it. The hole itself is open. */
export function rim(m: Mouth, x: number, y: number, z: number): number {
  const dx = x - m.x, dz = z - m.z, r = Math.sqrt(dx * dx + dz * dz), off = r - m.r;
  const broad = noise3(x / 1.7 + 40, m.bed, z / 1.7), up = y - m.bed;
  const top = (0.78 + broad * 0.25) * (1 - smooth((off - 1.4 - broad * 0.5) / 1.5)) - 1 * smooth((off - 2 - broad * 0.5) / 1.4);
  const rag = (noise3(x / 1.9, y / 1.9, z / 1.9) + 0.3) * 0.3 * Math.min(1, Math.max(0, up + 1));
  let d = Math.max(rag - off, (up - top) * 0.7, -1 - up);
  for (const b of BOULDERS.get(m)!) {
    const bx = x - b[0]!, by = y - b[1]!, bz = z - b[2]!, far = Math.sqrt(bx * bx + by * by + bz * bz) - b[3]! - b[5]! - 0.3;
    if (far > d || far > 4) { if (far < d) d = far; continue; }
    // A rounded block, leaning a little, its faces broken.
    const p = bx * b[6]! + bz * b[7]! + by * 0.22, q = bz * b[6]! - bx * b[7]!, c = b[8]!, u = Math.abs(p) - b[3]! + c, w = Math.abs(q) - b[5]! + c, v = Math.abs(by) - b[4]! + c;
    const ou = Math.max(u, 0), ov = Math.max(v, 0), ow = Math.max(w, 0);
    let box = Math.sqrt(ou * ou + ov * ov + ow * ow) + Math.min(0, Math.max(u, v, w)) - c;
    for (let f = 9; f < b.length; f += 4) box = Math.max(box, p * b[f]! + by * b[f + 1]! + q * b[f + 2]! - b[f + 3]!);
    if (box < d + 0.3) d = Math.min(d, (box + noise3(x / 1.1, y / 0.7, z / 1.1) * 0.1) * 0.9);
  }
  return d;
}

/** Where a tunnel comes into a world: a point just inside the hall, the unit way in, the tunnel's radius there and its name. */
export interface Arrival { passage: string; at: Point; into: Point; r: number }
/** A world's arrivals, in PASSAGES' order. Keep what you build clear of them: `r` + 2 m round, and 8 m on along `into`. */
export function arrivals(world: WorldId): Arrival[] {
  const out: Arrival[] = [];
  for (const l of LINES) for (const end of [l.from, l.to]) {
    if (end !== world) continue;
    const n = l.at.length / 4, i = end === l.from ? 0 : n - 1, j = end === l.from ? 1 : n - 2, a = l.at;
    const dx = a[i * 4]! - a[j * 4]!, dy = a[i * 4 + 1]! - a[j * 4 + 1]!, dz = a[i * 4 + 2]! - a[j * 4 + 2]!, len = Math.hypot(dx, dy, dz);
    out.push({ passage: l.id, at: { x: a[i * 4]!, y: a[i * 4 + 1]!, z: a[i * 4 + 2]! }, into: { x: dx / len, y: dy / len, z: dz / len }, r: a[i * 4 + 3]! });
  }
  return out;
}
