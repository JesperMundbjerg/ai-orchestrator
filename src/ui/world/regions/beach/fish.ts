// The reef's fish, as pure numbers: seven species with their body forms, the groups they keep, and
// where each fish is, which way it faces and how its body beats at any moment. No three.js, React
// or clock: the drawing (Reef.tsx) builds each species' shape (fishShape.ts) and places every fish
// with `swimAt` while the eye is under the water. Deterministic for a reef; nothing allocated per call.
//
// The groups behave as reef fish do: chromis hover in loose clouds over the coral heads, turning
// together; clownfish keep to their anemones; sergeant majors and tangs school round the reef, the
// whole school turning as one along its path with its speed rising and falling; butterflyfish go in
// pairs and parrotfish cruise alone, low over the corals. Heights clear the corals (`canopy`).
import { mounds, rand, type Kind, type Piece, type Plan } from "./reef.ts";

export type Species = "chromis" | "clownfish" | "blueTang" | "yellowTang" | "butterfly" | "sergeant" | "parrot";
export const SPECIES: readonly Species[] = ["chromis", "clownfish", "blueTang", "yellowTang", "butterfly", "sergeant", "parrot"];

export type Caudal = "fork" | "lunate" | "truncate" | "round";

/**
 * A species' body, in body lengths (nose at x = +0.5, the tail fin's tip at −0.5), modelled nose to
 * +x, back to +y. Along the body `s` runs from the tail's base (0) to the nose (1).
 */
export interface Form {
  /** The body's half-height and half-width at its deepest. */
  depth: number; width: number;
  /** Where along the body it is deepest (s). */
  peak: number;
  /** How the head tapers to the nose: higher is blunter. */
  snout: number;
  /** The tail stalk's height, a fraction of the depth. */
  peduncle: number;
  /** The tail fin: its shape, its length along x, and its half-span at the tips. */
  caudal: Caudal; caudalLen: number; caudalSpan: number;
  /** The dorsal and anal fins: where they run along the body (s), their height, and a notch (0–1) in the dorsal. */
  dorsal: { from: number; to: number; height: number; notch: number };
  anal: { from: number; to: number; height: number };
  /** The pectoral fins behind the gills: where (s) and their length. */
  pectoral: { at: number; size: number };
  /** The eyes: where along the body (s), how high (a fraction of the half-height there), and radius. */
  eye: { at: number; up: number; r: number };
  /** Rings along the body and points round each: its smoothness. */
  rings: number; segments: number;
}

export const FORMS: Record<Species, Form> = {
  // Green-blue chromis: small, deep-bodied, a deeply forked tail.
  chromis: { depth: 0.19, width: 0.075, peak: 0.55, snout: 1.6, peduncle: 0.32, caudal: "fork", caudalLen: 0.24, caudalSpan: 0.17, dorsal: { from: 0.24, to: 0.8, height: 0.09, notch: 0 }, anal: { from: 0.18, to: 0.5, height: 0.08 }, pectoral: { at: 0.7, size: 0.1 }, eye: { at: 0.87, up: 0.25, r: 0.036 }, rings: 12, segments: 10 },
  // Clownfish: stocky and round-headed, a rounded tail, the dorsal notched between its spiny and soft parts.
  clownfish: { depth: 0.17, width: 0.085, peak: 0.55, snout: 2.2, peduncle: 0.45, caudal: "round", caudalLen: 0.2, caudalSpan: 0.13, dorsal: { from: 0.22, to: 0.82, height: 0.1, notch: 0.65 }, anal: { from: 0.16, to: 0.45, height: 0.09 }, pectoral: { at: 0.72, size: 0.11 }, eye: { at: 0.88, up: 0.25, r: 0.04 }, rings: 14, segments: 12 },
  // Blue tang: an oval surgeonfish, long low fins, a near-square tail.
  blueTang: { depth: 0.25, width: 0.072, peak: 0.55, snout: 1.6, peduncle: 0.27, caudal: "lunate", caudalLen: 0.2, caudalSpan: 0.21, dorsal: { from: 0.1, to: 0.82, height: 0.08, notch: 0 }, anal: { from: 0.1, to: 0.6, height: 0.08 }, pectoral: { at: 0.72, size: 0.11 }, eye: { at: 0.86, up: 0.3, r: 0.034 }, rings: 16, segments: 12 },
  // Yellow tang: a tall disc with tall fins and a pointed snout.
  yellowTang: { depth: 0.3, width: 0.076, peak: 0.5, snout: 1.15, peduncle: 0.25, caudal: "truncate", caudalLen: 0.18, caudalSpan: 0.19, dorsal: { from: 0.12, to: 0.84, height: 0.15, notch: 0 }, anal: { from: 0.12, to: 0.62, height: 0.14 }, pectoral: { at: 0.72, size: 0.1 }, eye: { at: 0.83, up: 0.3, r: 0.034 }, rings: 16, segments: 12 },
  // Butterflyfish: a deep, thin disc, a pointed snout, broad soft fins.
  butterfly: { depth: 0.29, width: 0.074, peak: 0.45, snout: 1.1, peduncle: 0.3, caudal: "round", caudalLen: 0.16, caudalSpan: 0.17, dorsal: { from: 0.08, to: 0.76, height: 0.12, notch: 0 }, anal: { from: 0.08, to: 0.5, height: 0.12 }, pectoral: { at: 0.72, size: 0.1 }, eye: { at: 0.84, up: 0.2, r: 0.034 }, rings: 16, segments: 12 },
  // Sergeant major: a damselfish, oval, forked tail.
  sergeant: { depth: 0.23, width: 0.075, peak: 0.55, snout: 1.5, peduncle: 0.3, caudal: "fork", caudalLen: 0.22, caudalSpan: 0.18, dorsal: { from: 0.2, to: 0.82, height: 0.09, notch: 0.3 }, anal: { from: 0.18, to: 0.46, height: 0.09 }, pectoral: { at: 0.72, size: 0.1 }, eye: { at: 0.87, up: 0.26, r: 0.035 }, rings: 14, segments: 12 },
  // Parrotfish: long and heavy, a blunt beaked head, low fins, a lunate tail.
  parrot: { depth: 0.17, width: 0.09, peak: 0.5, snout: 2.0, peduncle: 0.42, caudal: "lunate", caudalLen: 0.17, caudalSpan: 0.16, dorsal: { from: 0.18, to: 0.86, height: 0.05, notch: 0 }, anal: { from: 0.14, to: 0.46, height: 0.05 }, pectoral: { at: 0.74, size: 0.1 }, eye: { at: 0.87, up: 0.34, r: 0.028 }, rings: 20, segments: 14 },
};

/** The most triangles one fish of each species is built with (fishShape.ts; tested). */
export const FISH_TRIANGLES: Record<Species, number> = { chromis: 610, clownfish: 710, blueTang: 760, yellowTang: 760, butterfly: 760, sergeant: 710, parrot: 930 };

/** A school, a hovering cloud, an anemone's few, or one or two cruising. */
export type Mode = "hover" | "school" | "anemone" | "cruise";

/** One group of fish of a species. */
export interface Group {
  species: Species; mode: Mode; count: number;
  /** Body length in metres (each fish a little more or less), and the group's colour multiplier (sRGB hex). */
  size: number; tint: number;
  /** Hover and anemone: the spot the group keeps to (world metres; y the height its middle swims at). */
  home: { x: number; y: number; z: number };
  /** How far the fish spread round the group's middle, metres, and (a hovering cloud) up and down. */
  spread: number; tall: number;
  /** School and cruise: the closed path round the reef (`pathAt`), its length in metres and heights along it. */
  path: Path; length: number; heights: Float64Array;
  /** Path speed: the base (radians of the path per second) and how much it rises and falls (0–0.8). */
  speed: number; vary: number;
  /** Per group: a seed. */
  seed: number;
}

/** A closed path in the reef's plane: two harmonics each way, turned and set off the centre. */
export interface Path { cx: number; cz: number; ax: number; az: number; bx: number; bz: number; p1: number; p2: number; turn: number }

/** How many of each species, all groups together: the capacity of its instanced mesh. */
export const FISH_CAPS: Record<Species, number> = { chromis: 54, clownfish: 8, blueTang: 6, yellowTang: 7, butterfly: 4, sergeant: 14, parrot: 2 };
/** Every fish together. */
export const FISH = Object.values(FISH_CAPS).reduce((n, c) => n + c, 0);

/** Below the water, the shallowest a fish swims (its middle); above the corals, the least clearance. */
export const FISH_TOP = 0.9;
export const FISH_CLEAR = 0.35;
/** Samples of a path's heights. */
export const PATH_SAMPLES = 64;

// --- the corals' canopy: how high the reef stands at each point, so the fish swim over it.

/** Height of each kind's unit shape (Reef.tsx), times a piece's scale; kelp left out (it bends, the fish pass through). */
const TALL: Record<Kind, number> = { staghorn: 0.85, brain: 0.66, table: 0.82, fan: 1.05, anemone: 0.8, tube: 1.25, barrel: 1.4, rock: 0.62, kelp: 0, finger: 0.85 };
/** How far each kind's unit shape spreads from its stem, times a piece's scale. */
const REACH: Record<Kind, number> = { staghorn: 0.55, brain: 1.0, table: 1.05, fan: 0.65, anemone: 0.45, tube: 0.35, barrel: 0.55, rock: 1.0, kelp: 0, finger: 0.4 };

/** The canopy over a square round the reef: the top of the floor and the corals, per CANOPY_CELL. */
export interface Canopy { minX: number; minZ: number; n: number; cell: number; top: Float32Array; floor: (x: number, z: number) => number }
export const CANOPY_CELL = 0.75;

/** The canopy for a reef's pieces on its floor. Run once at build. */
export function canopy(pieces: readonly Piece[], centre: Plan, radius: number, floor: (x: number, z: number) => number): Canopy {
  const span = radius + 6, cell = CANOPY_CELL, n = Math.ceil((span * 2) / cell) + 1;
  const minX = centre.x - span, minZ = centre.z - span, top = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = minX + i * cell, z = minZ + j * cell;
    // The highest floor over the cell, so a slope never pokes above it.
    top[j * n + i] = Math.max(floor(x, z), floor(x + cell, z), floor(x, z + cell), floor(x + cell, z + cell));
  }
  for (const p of pieces) {
    const tall = TALL[p.kind] * p.scale, reach = REACH[p.kind] * p.scale + cell;
    if (tall <= 0) continue;
    const y = floor(p.x, p.z) + tall;
    const i0 = Math.max(0, Math.floor((p.x - reach - minX) / cell)), i1 = Math.min(n - 1, Math.ceil((p.x + reach - minX) / cell));
    const j0 = Math.max(0, Math.floor((p.z - reach - minZ) / cell)), j1 = Math.min(n - 1, Math.ceil((p.z + reach - minZ) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (Math.hypot(minX + i * cell - p.x, minZ + j * cell - p.z) > reach) continue;
      if (top[j * n + i]! < y) top[j * n + i] = y;
    }
  }
  return { minX, minZ, n, cell, top, floor };
}

/** The canopy's top at (x, z): the highest of the cells round it; past the square, the floor. */
export function canopyAt(c: Canopy, x: number, z: number): number {
  const fi = (x - c.minX) / c.cell, fj = (z - c.minZ) / c.cell;
  const i = Math.floor(fi), j = Math.floor(fj);
  if (i < 0 || j < 0 || i + 1 >= c.n || j + 1 >= c.n) return c.floor(x, z);
  const t = c.top, n = c.n;
  return Math.max(t[j * n + i]!, t[j * n + i + 1]!, t[(j + 1) * n + i]!, t[(j + 1) * n + i + 1]!);
}
/** The highest canopy within `r` of (x, z): every cell of the disc. Build-time only. */
function canopyNear(c: Canopy, x: number, z: number, r: number): number {
  let high = canopyAt(c, x, z);
  for (let dz = -r; dz <= r; dz += c.cell * 0.5) for (let dx = -r; dx <= r; dx += c.cell * 0.5) {
    if (dx * dx + dz * dz <= r * r) high = Math.max(high, canopyAt(c, x + dx, z + dz));
  }
  return high;
}

// --- paths.

/** A point of a path at angle `a` (radians), world metres. */
export function pathAt(p: Path, a: number, out: { x: number; z: number }) {
  const lx = Math.sin(a) * p.ax + Math.sin(2 * a + p.p1) * p.bx;
  const lz = Math.cos(a) * p.az + Math.sin(3 * a + p.p2) * p.bz;
  const c = Math.cos(p.turn), s = Math.sin(p.turn);
  out.x = p.cx + lx * c - lz * s;
  out.z = p.cz + lx * s + lz * c;
  return out;
}
const at2 = { x: 0, z: 0 };
/** A path's length, metres. */
function pathLength(p: Path): number {
  let len = 0, px = 0, pz = 0;
  for (let k = 0; k <= 256; k++) {
    pathAt(p, (k / 256) * Math.PI * 2, at2);
    if (k) len += Math.hypot(at2.x - px, at2.z - pz);
    px = at2.x; pz = at2.z;
  }
  return len;
}
/**
 * Heights along a path for fish spread `spread` round it: `clear` over the canopy, raised over the
 * highest corals near each sample, smoothed (never below what a sample needs), and never shallower
 * than FISH_TOP below the water with the spread.
 */
function pathHeights(p: Path, c: Canopy, water: number, spread: number, clear: number): Float64Array {
  const need = new Float64Array(PATH_SAMPLES);
  for (let k = 0; k < PATH_SAMPLES; k++) {
    pathAt(p, (k / PATH_SAMPLES) * Math.PI * 2, at2);
    need[k] = canopyNear(c, at2.x, at2.z, spread + 0.6) + clear + spread * 0.45;
  }
  // Each sample the highest need of its neighbours, then blurred: smooth, and never under a need.
  const wide = new Float64Array(PATH_SAMPLES), out = new Float64Array(PATH_SAMPLES);
  for (let k = 0; k < PATH_SAMPLES; k++) {
    let m = -Infinity;
    for (let d = -3; d <= 3; d++) m = Math.max(m, need[(k + d + PATH_SAMPLES) % PATH_SAMPLES]!);
    wide[k] = m;
  }
  for (let k = 0; k < PATH_SAMPLES; k++) {
    let s = 0;
    for (let d = -2; d <= 2; d++) s += wide[(k + d + PATH_SAMPLES) % PATH_SAMPLES]!;
    out[k] = Math.min(water - FISH_TOP - spread * 0.45, Math.max(need[k]!, s / 5));
  }
  return out;
}
/** A path's height at angle `a`, between its samples. */
function heightAt(g: Group, a: number): number {
  const f = ((a / (Math.PI * 2)) % 1 + 1) % 1 * PATH_SAMPLES, k = Math.floor(f), t = f - k;
  const y0 = g.heights[k % PATH_SAMPLES]!, y1 = g.heights[(k + 1) % PATH_SAMPLES]!;
  const e = t * t * (3 - 2 * t);
  return y0 + (y1 - y0) * e;
}

/**
 * How far along its path a group is at time t, radians: the base speed rising and falling with two
 * slow waves (`vary`), never stopping. The integral of 1 + v1 sin(w1 t) + v2 sin(w2 t).
 */
export function along(g: Group, t: number): number {
  const w1 = 0.11 + 0.05 * rand(g.seed, 1, 81), w2 = 0.29 + 0.1 * rand(g.seed, 2, 81);
  const q1 = rand(g.seed, 3, 81) * 6.283, q2 = rand(g.seed, 4, 81) * 6.283;
  const v1 = g.vary * 0.65, v2 = g.vary * 0.35;
  return g.speed * (t - (v1 / w1) * Math.cos(w1 * t + q1) - (v2 / w2) * Math.cos(w2 * t + q2)) + rand(g.seed, 5, 81) * 6.283;
}

// --- the groups.

/**
 * Every group of fish round a reef, deterministic for its pieces, centre, radius, water and floor:
 * chromis over three coral heads, clownfish at three anemones, a school of sergeant majors, of blue
 * tangs and of yellow tangs, two pairs of butterflyfish and two parrotfish alone. Each species' groups
 * add up to its FISH_CAPS.
 */
export function fishGroups(pieces: readonly Piece[], centre: Plan, radius: number, water: number, floor: (x: number, z: number) => number): Group[] {
  const c = canopy(pieces, centre, radius, floor);
  const none = new Float64Array(0), still: Path = { cx: centre.x, cz: centre.z, ax: 0, az: 0, bx: 0, bz: 0, p1: 0, p2: 0, turn: 0 };
  const out: Group[] = [];
  let seed = 1;
  const base = (species: Species, mode: Mode, count: number, size: number, tint: number, spread: number): Group => ({
    species, mode, count, size, tint, spread, tall: spread * 0.4, home: { x: centre.x, y: 0, z: centre.z }, path: still, length: 0, heights: none, speed: 0, vary: 0, seed: seed++,
  });

  // Chromis: a cloud over each of three coral heads, a metre or so over the corals.
  const heads = mounds(centre, radius);
  const tints = [0xffffff, 0xd8f0ff, 0xe8fff0];
  [0, 2, 5].forEach((m, k) => {
    const h = heads[m % heads.length]!;
    const g = base("chromis", "hover", 18, 0.19, tints[k]!, 1.1);
    // Over the head, but inside the reef.
    const d = Math.hypot(h.x - centre.x, h.z - centre.z), keep = Math.min(1, (radius * 0.6) / Math.max(d, 1e-6));
    const x = centre.x + (h.x - centre.x) * keep, z = centre.z + (h.z - centre.z) * keep;
    // Between the corals (with the clearance and its bob) and the surface: as tall a cloud as fits there.
    const low = canopyNear(c, x, z, g.spread * 1.4 + 1.2) + FISH_CLEAR + 0.1, high = water - FISH_TOP - 0.1;
    g.tall = Math.max(0, Math.min(g.spread * 0.45, (high - low) / 2));
    g.home = { x, y: Math.min(high - g.tall, Math.max(low + g.tall, (low + high) / 2)), z };
    out.push(g);
  });

  // Clownfish at the three anemones nearest the reef's middle: a pair, and a third at the first.
  const anemones = pieces.filter((p) => p.kind === "anemone").slice().sort((a, b) => Math.hypot(a.x - centre.x, a.z - centre.z) - Math.hypot(b.x - centre.x, b.z - centre.z)).slice(0, 3);
  const clowns = [3, 3, 2];
  anemones.forEach((a, k) => {
    const g = base("clownfish", "anemone", clowns[k]!, 0.28, 0xffffff, 0.32 * a.scale + 0.1);
    g.home = { x: a.x, y: floor(a.x, a.z) + TALL.anemone * a.scale * 0.95, z: a.z };
    out.push(g);
  });
  // Fewer anemones than three: the rest of the clownfish join the first (or hover by the middle).
  const placed = out.filter((g) => g.species === "clownfish").reduce((n, g) => n + g.count, 0);
  if (placed < FISH_CAPS.clownfish) {
    const first = out.find((g) => g.species === "clownfish");
    if (first) first.count += FISH_CAPS.clownfish - placed;
    else { const g = base("clownfish", "anemone", FISH_CAPS.clownfish, 0.28, 0xffffff, 0.4); g.home = { x: centre.x, y: canopyAt(c, centre.x, centre.z) + 0.4, z: centre.z }; out.push(g); }
  }

  const travel = (species: Species, mode: Mode, count: number, size: number, spread: number, scale: number, turn: number, speedMs: number, vary: number, clear: number) => {
    const g = base(species, mode, count, size, 0xffffff, spread);
    const r = radius * scale;
    g.path = {
      cx: centre.x + (rand(g.seed, 6, 82) - 0.5) * radius * 0.1, cz: centre.z + (rand(g.seed, 7, 82) - 0.5) * radius * 0.1,
      ax: r * 0.78, az: r * 0.62, bx: r * 0.16, bz: r * 0.14, p1: rand(g.seed, 8, 82) * 6.283, p2: rand(g.seed, 9, 82) * 6.283, turn,
    };
    g.length = pathLength(g.path);
    g.speed = (speedMs / g.length) * Math.PI * 2;
    g.vary = vary;
    g.heights = pathHeights(g.path, c, water, spread, clear);
    out.push(g);
  };
  // Schools round the reef: sergeant majors highest and widest, the tangs between.
  travel("sergeant", "school", FISH_CAPS.sergeant, 0.19, 1.3, 0.62, 0.4, 0.55, 0.5, FISH_CLEAR + 0.9);
  travel("blueTang", "school", FISH_CAPS.blueTang, 0.28, 0.9, 0.5, 2.1, 0.5, 0.45, FISH_CLEAR + 0.6);
  travel("yellowTang", "school", FISH_CAPS.yellowTang, 0.2, 0.9, 0.42, 3.6, 0.42, 0.45, FISH_CLEAR + 0.45);
  // Butterflyfish in pairs, close over the corals.
  travel("butterfly", "cruise", 2, 0.17, 0.25, 0.36, 1.2, 0.32, 0.4, FISH_CLEAR + 0.3);
  travel("butterfly", "cruise", 2, 0.17, 0.25, 0.3, 4.4, 0.3, 0.4, FISH_CLEAR + 0.3);
  // Parrotfish alone, slow and low, wide round the reef.
  travel("parrot", "cruise", 1, 0.62, 0.1, 0.55, 5.2, 0.38, 0.55, FISH_CLEAR + 0.35);
  travel("parrot", "cruise", 1, 0.55, 0.1, 0.4, 0.9, 0.34, 0.55, FISH_CLEAR + 0.35);
  return out;
}

// --- each fish at a moment.

/** One fish now: its place (world metres), turn (yaw as three's rotation.y of a fish modelled nose to +x), pitch, roll, and its body's beat. */
export interface Swim {
  x: number; y: number; z: number; yaw: number; pitch: number; roll: number;
  /** Size multiplier on the group's body length. */
  scale: number;
  /** The tail beat's phase (radians), its strength (0–1), and the pectoral fins' phase. */
  beat: number; amp: number; flap: number;
  /** Its speed now, metres per second. */
  speed: number;
}
export const newSwim = (): Swim => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, scale: 1, beat: 0, amp: 0, flap: 0, speed: 0 });

const tmp = { x: 0, z: 0 }, ahead = { x: 0, z: 0 };
const P0 = newSwim(), P1 = newSwim(), P2 = newSwim();

/** The heading a hovering group faces at time t: wandering slowly, the same for all of it. */
export function hoverHeading(g: Group, t: number): number {
  return rand(g.seed, 10, 83) * 6.283 + 1.1 * Math.sin(t * 0.045 + g.seed) + 0.6 * Math.sin(t * 0.13 + g.seed * 2.3) + 0.25 * Math.sin(t * 0.37 + g.seed * 0.7);
}

/** Where fish i of a group is at time t (place only). */
function place(g: Group, i: number, t: number, out: Swim) {
  const s1 = rand(i, g.seed, 84), s2 = rand(i, g.seed, 85), s3 = rand(i, g.seed, 86), s4 = rand(i, g.seed, 87);
  if (g.mode === "hover") {
    // A loose cloud round the home spot, its shape turning with the group's heading; each fish on its own small loop.
    const h = hoverHeading(g, t), c = Math.cos(h), s = Math.sin(h);
    const fx = (s1 - 0.5) * 2 * g.spread, fz = (s2 - 0.5) * 1.4 * g.spread, fy = (s3 - 0.5) * 2 * g.tall;
    const r = 0.08 + 0.14 * s4, w = 0.5 + 0.6 * s2;
    const lx = fx + Math.cos(t * w + s3 * 6.283) * r, lz = fz + Math.sin(t * w * 1.3 + s1 * 6.283) * r;
    // The whole cloud drifts a little about its spot.
    const dx = Math.sin(t * 0.06 + g.seed) * 0.5, dz = Math.cos(t * 0.05 + g.seed * 1.7) * 0.5;
    out.x = g.home.x + dx + lx * c + lz * s;
    out.z = g.home.z + dz - lx * s + lz * c;
    out.y = g.home.y + fy + Math.sin(t * (0.4 + 0.3 * s4) + s1 * 6.283) * 0.08;
  } else if (g.mode === "anemone") {
    // Small loops over the anemone, some one way and some the other, bobbing in and out of its tentacles.
    const dir = s1 < 0.5 ? -1 : 1, r = g.spread * (0.45 + 0.55 * s2), w = dir * (0.5 + 0.5 * s3);
    const a = t * w + s4 * 6.283;
    out.x = g.home.x + Math.cos(a) * r + Math.sin(t * 0.7 + s1 * 5) * 0.06;
    out.z = g.home.z + Math.sin(a * 1.0 + 0.4 * Math.sin(t * 0.5 + s2 * 6)) * r * 0.8;
    out.y = g.home.y + 0.08 + 0.14 * (0.5 + 0.5 * Math.sin(t * (0.6 + 0.4 * s2) + s3 * 6.283));
  } else {
    // Along the path: each fish behind the leader by its own lag, set to the side and above or below
    // in the path's own frame, so the school keeps its shape and turns as one.
    const lead = i === 0 ? 0 : (0.4 + 1.8 * s1) * g.spread, side = i === 0 ? 0 : (s2 - 0.5) * 2 * g.spread, up = i === 0 ? 0 : (s3 - 0.5) * 0.8 * g.spread;
    const a = along(g, t) - (lead / g.length) * Math.PI * 2;
    pathAt(g.path, a, tmp);
    pathAt(g.path, a + 0.01, ahead);
    const tx = ahead.x - tmp.x, tz = ahead.z - tmp.z, tl = Math.hypot(tx, tz) + 1e-9;
    // The left of the way it goes, and a little weaving of its own.
    const nx = -tz / tl, nz = tx / tl;
    const weave = Math.sin(t * (0.7 + 0.5 * s4) + s1 * 6.283) * 0.12 * g.spread;
    out.x = tmp.x + nx * (side + weave);
    out.z = tmp.z + nz * (side + weave);
    out.y = heightAt(g, a) + up + Math.sin(t * (0.3 + 0.3 * s2) + s4 * 6.283) * 0.06;
  }
}

/**
 * Fish i of a group at time t: where it is, which way it faces (along where it goes; a hovering cloud
 * all faces its group's heading), its pitch and its roll into turns, its size, and how its tail and
 * fins beat (faster and stronger the faster it swims). Writes into `out` and returns it; allocates nothing.
 */
export function swimAt(g: Group, i: number, t: number, out: Swim): Swim {
  const dt = 0.12;
  place(g, i, t, P0); place(g, i, t + dt, P1); place(g, i, t + 2 * dt, P2);
  const s1 = rand(i, g.seed, 88), s2 = rand(i, g.seed, 89);
  const dx = P1.x - P0.x, dy = P1.y - P0.y, dz = P1.z - P0.z, flat = Math.hypot(dx, dz);
  const speed = Math.hypot(flat, dy) / dt;
  out.x = P0.x; out.y = P0.y; out.z = P0.z;
  out.scale = 0.85 + 0.3 * s1;
  if (g.mode === "hover") {
    out.yaw = hoverHeading(g, t) + (s2 - 0.5) * 0.5 + Math.sin(t * (0.3 + s1 * 0.4) + s2 * 6.283) * 0.12;
    out.pitch = Math.sin(t * 0.5 + s1 * 6.283) * 0.08;
    out.roll = 0;
    out.beat = t * (11 + 4 * s1) + s2 * 6.283;
    out.amp = 0.28;
    out.flap = t * (16 + 5 * s2) + s1 * 6.283;
  } else {
    out.yaw = Math.atan2(-dz, dx);
    out.pitch = Math.max(-0.5, Math.min(0.5, Math.atan2(dy, flat + 1e-6)));
    // Turning: the change of heading over the next moment, banking into it the faster it goes.
    const yaw2 = Math.atan2(-(P2.z - P1.z), P2.x - P1.x);
    let turn = yaw2 - out.yaw;
    while (turn > Math.PI) turn -= Math.PI * 2;
    while (turn < -Math.PI) turn += Math.PI * 2;
    out.roll = Math.max(-0.45, Math.min(0.45, -(turn / dt) * speed * 0.35));
    // About one beat per body length swum, and a steady idle beat when slow.
    const length = g.size * out.scale;
    const travelled = g.mode === "anemone" ? t * (0.5 + 0.5 * s1) * g.spread : (along(g, t) / (Math.PI * 2)) * g.length;
    out.beat = (travelled / length) * Math.PI * 2 * 0.85 + t * 4 + s2 * 6.283;
    out.amp = Math.min(1, 0.35 + 0.6 * (speed / (length * 3)));
    out.flap = t * (6 + 3 * s2) + s1 * 6.283;
  }
  out.speed = speed;
  return out;
}
