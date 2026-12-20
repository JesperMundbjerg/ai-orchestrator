// The coral reef in the beach sea, as pure numbers: where each coral, sponge, rock and kelp stands,
// and the seabed it suits (its fish are in fish.ts). No three.js, React or clock: the drawing
// (Reef.tsx) builds from this once.

/** A plan point in world metres. */
export interface Plan { x: number; z: number }

export type Kind = "staghorn" | "brain" | "table" | "fan" | "anemone" | "tube" | "barrel" | "rock" | "kelp" | "finger";
export const KINDS: readonly Kind[] = ["staghorn", "brain", "table", "fan", "anemone", "tube", "barrel", "rock", "kelp", "finger"];

/** The most of each kind a reef holds: the capacity of its instanced mesh. */
export const CAPS: Record<Kind, number> = { staghorn: 90, brain: 60, table: 28, fan: 50, anemone: 48, tube: 40, barrel: 16, rock: 70, kelp: 72, finger: 60 };

/** Colours per kind, sRGB hex: each piece takes one, by its seeded `tint`. */
export const PALETTE: Record<Kind, readonly number[]> = {
  staghorn: [0xf0a35c, 0xd98fd0, 0x8fd6c8, 0xf2d06b, 0xb5e36f],
  brain: [0xd9c36a, 0x9bc46d, 0xe6a06e, 0xc7a4e0, 0x7fc0b0],
  table: [0x9fd18a, 0xd6b6e6, 0xe8c27a, 0x8cc7d9],
  fan: [0xb3245a, 0x7c3fc4, 0xf06a2e, 0xf2c23a, 0xd14f8f],
  anemone: [0xff8fb0, 0xc9f06b, 0xff9f45, 0x9fe8ff, 0xf5f0c8],
  tube: [0xb64bd8, 0xf2a03d, 0x4b8bd8, 0xe6d24a, 0xe05a6a],
  barrel: [0xc0704f, 0xa05a86, 0xd0905a],
  rock: [0x9a8a80, 0x8a8a7a, 0xa08a8e, 0x9a9484],
  kelp: [0x6f7a2e, 0x5d6f2a, 0x847a34],
  finger: [0xf06ab0, 0xffb04a, 0x9ed65a, 0xe85a5a, 0xc4a0f0],
};

/** One piece of the reef: its kind, where it stands, its size (a scale on its unit shape), turn, lean and colour index. */
export interface Piece { kind: Kind; x: number; z: number; scale: number; yaw: number; lean: number; tint: number }

/** A mound of coral (a bommie): the reef is densest on these. */
export interface Mound { x: number; z: number; r: number }

/** Spacing of the jittered lattice of candidate spots, in metres. */
const CELL = 1.1;

/** A seeded integer hash in [0, 1); its own salts, so the reef never follows the meadow's noise. */
export function rand(x: number, z: number, salt: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1) ^ 0x7eef;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** Smooth value noise in [0, 1). */
export function wave(x: number, z: number, salt: number): number {
  const ix = Math.floor(x), iz = Math.floor(z), u = smooth(x - ix), v = smooth(z - iz);
  const a = rand(ix, iz, salt), b = rand(ix + 1, iz, salt), c = rand(ix, iz + 1, salt), d = rand(ix + 1, iz + 1, salt);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** The reef's mounds: a ring of them round a central one, seeded, all inside the radius. */
export function mounds(centre: Plan, radius: number): Mound[] {
  const out: Mound[] = [{ x: centre.x, z: centre.z, r: radius * 0.32 }];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand(i, 3, 11) * 0.8;
    const d = radius * (0.48 + rand(i, 5, 12) * 0.22);
    out.push({ x: centre.x + Math.cos(a) * d, z: centre.z + Math.sin(a) * d, r: radius * (0.16 + rand(i, 7, 13) * 0.1) });
  }
  return out;
}

/** How much reef grows at (x, z), 0 to 1: high on the mounds, thinning to the rim and in sand patches. */
export function density(x: number, z: number, centre: Plan, radius: number, hills: readonly Mound[]): number {
  let m = 0;
  for (const h of hills) {
    const d = Math.hypot(x - h.x, z - h.z) / h.r;
    m = Math.max(m, 1 - smooth(d - 0.2));
  }
  const rim = 1 - smooth((Math.hypot(x - centre.x, z - centre.z) - radius * 0.75) / (radius * 0.25));
  const sand = smooth((wave(x / 5 + 40, z / 5 - 12, 21) - 0.26) / 0.16);
  return Math.min(1, m * 0.8 + 0.42) * rim * sand;
}

/** Which kind grows at a spot: hard corals on the mounds, sponges, fans and anemones between, kelp and rocks round the edge. */
function choose(p: number, edge: number, mound: number): Kind {
  // Weights shift from the mound tops (hard corals) to the rim (kelp, rocks).
  const w: [Kind, number][] = [
    ["staghorn", 0.5 + 2.0 * mound], ["brain", 0.3 + 1.2 * mound], ["table", 0.15 + 0.7 * mound], ["finger", 0.35 + 1.0 * mound],
    ["fan", 0.7], ["anemone", 0.6], ["tube", 0.45], ["barrel", 0.25],
    ["rock", 0.45 + 1.0 * edge], ["kelp", 2.2 * edge],
  ];
  let total = 0;
  for (const [, v] of w) total += v;
  let at = p * total;
  for (const [k, v] of w) { at -= v; if (at < 0) return k; }
  return "rock";
}

/** Sizes per kind: the smallest and largest scale on its unit shape. */
const SIZE: Record<Kind, [number, number]> = {
  staghorn: [1.1, 2.3], brain: [0.5, 1.2], table: [0.8, 1.6], fan: [1.0, 1.9], anemone: [0.65, 1.05],
  tube: [0.8, 1.5], barrel: [0.8, 1.3], rock: [0.4, 1.1], kelp: [3.2, 6.5], finger: [0.7, 1.4],
};

/**
 * The whole reef, deterministic for a centre and radius: a jittered lattice of spots inside the
 * radius, kept by the density, each given a kind, size, turn, lean and colour; never more of a kind
 * than CAPS holds. Kelp keeps to the deeper rim, and nothing grows in the sand patches.
 */
export function layoutReef(centre: Plan, radius: number): Piece[] {
  const hills = mounds(centre, radius);
  const out: Piece[] = [];
  const count: Record<Kind, number> = { staghorn: 0, brain: 0, table: 0, fan: 0, anemone: 0, tube: 0, barrel: 0, rock: 0, kelp: 0, finger: 0 };
  const n = Math.ceil(radius / CELL);
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const x = centre.x + (i + rand(i, j, 1) - 0.5) * CELL;
      const z = centre.z + (j + rand(i, j, 2) - 0.5) * CELL;
      const r = Math.hypot(x - centre.x, z - centre.z);
      if (r > radius - 0.5) continue;
      const dense = density(x, z, centre, radius, hills);
      if (rand(i, j, 3) > dense) continue;
      let mound = 0;
      for (const h of hills) mound = Math.max(mound, 1 - smooth(Math.hypot(x - h.x, z - h.z) / h.r - 0.3));
      const edge = smooth((r / radius - 0.55) / 0.35);
      const kind = choose(rand(i, j, 4), edge, mound);
      if (count[kind] >= CAPS[kind]) continue;
      count[kind]++;
      const [lo, hi] = SIZE[kind];
      out.push({
        kind, x, z,
        scale: lo + (hi - lo) * rand(i, j, 5) * (0.6 + 0.4 * dense),
        yaw: rand(i, j, 6) * Math.PI * 2,
        lean: (rand(i, j, 7) - 0.5) * 0.3,
        tint: Math.floor(rand(i, j, 8) * PALETTE[kind].length),
      });
    }
  }
  return out;
}

/** The shallowest and deepest the seabed lies below the water over the reef, in metres. */
export const DEPTH = { least: 3.5, most: 9.5 };
/** Metres beyond the reef's radius over which `reefSeabed` blends back into the seabed below. */
export const SEABED_FALL = 16;

/**
 * A seabed for the reef, for the beach region's height hook: flattened towards DEPTH below the
 * water over the reef (shallowest on the mounds, deepest between them and at the rim), blending back
 * into `below` over SEABED_FALL beyond the radius, and exactly `below` from there on. Pure and
 * allocation-free per call, apart from the mounds, which the caller makes once (`mounds`).
 */
export function reefSeabed(x: number, z: number, below: number, centre: Plan, radius: number, water: number, hills: readonly Mound[]): number {
  const r = Math.hypot(x - centre.x, z - centre.z);
  const w = 1 - smooth((r - radius) / SEABED_FALL);
  if (w <= 0) return below;
  let m = 0;
  for (const h of hills) m = Math.max(m, 1 - smooth(Math.hypot(x - h.x, z - h.z) / (h.r * 1.6)));
  const ripple = wave(x / 3, z / 3, 31) - 0.5;
  const depth = DEPTH.most - (DEPTH.most - DEPTH.least) * (m * 0.85 + 0.15 * (1 - smooth(r / radius))) + ripple * 0.6;
  const level = water - Math.min(DEPTH.most, Math.max(DEPTH.least, depth));
  return below + (level - below) * w;
}
