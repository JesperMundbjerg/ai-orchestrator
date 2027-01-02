// Where everything in Atlantis stands: pure (no three.js, clock or random state), so the drawing, the
// solid parts the swimmer meets and the tests all read the same city. Local metres: x east, z south,
// y up from the hall's floor, the origin in the middle of the hall (`ORIGIN` in the world). Angles in
// plan are atan2(z, x): 0 east, 90 south, 180 west, 270 north, in degrees.
//
// From the middle out: the temple hill in three terraces, the inner canal, ring A with its houses,
// the outer canal, ring B with houses and towers, a lane of sand, and the cliff quarter: three
// terraces climbing the bowl of the hall's walls, its upper fronts carved into the rock. The grand
// canal cuts the rings in the west, from the harbour gate to the temple stairs.
import { distance, WORLDS } from "../deep/network.ts";

const HALL = WORLDS.atlantis;
export const ORIGIN = { x: HALL.x, y: HALL.floor, z: HALL.z } as const;

/** The hill's terraces, from the ground up: radius and top. */
export const TERRACES = [{ r: 25, top: 5 }, { r: 20.5, top: 9 }, { r: 16, top: 12 }] as const;
export const TEMPLE_FLOOR = 13;
/** The two rings of land between the canals. */
export const RINGS = { a: { inner: 31, outer: 40, top: 5 }, b: { inner: 47, outer: 58, top: 4 } } as const;
/** The cliff quarter's terraces: each runs from its retaining wall back into the rock. */
export const CLIFF = [{ inner: 62, outer: 69, top: 5.5 }, { inner: 68, outer: 75, top: 10.5 }, { inner: 73.5, outer: 80.5, top: 15.5 }] as const;
/** Where the cliff quarter leaves the tunnels free: the angle and how far to each side, degrees. */
export const GAPS = [{ at: 180, half: 15 }, { at: 270, half: 8 }, { at: 55, half: 9 }] as const;
/** The grand canal runs along z = 0 in the west, this far to each side. */
export const GRAND = 5.5;
/** The stairs from the grand canal's bed up to the temple. */
export const STAIRS = { from: -32, to: -14, half: 5 } as const;
/** The shell over the temple: where its ribs meet, and how far they reach. */
export const SHELL = { x: 6.4, y: 13.4, reach: 18.5, side: 13.4 } as const;
export const PEARL = { x: -2, y: 18.4, z: 0, r: 1.8 } as const;
/** The passage under the hill: in from the inner canal in the south, to the round treasure room, up a shaft into the temple. */
export const VAULT = { r: 6.5, height: 7.5, passage: 1.9, shaft: { x: 3.4, z: 0, r: 1.5 } } as const;
/** The round court with the mosaic floor, on ring B by the south tunnel. */
export const COURT = { angle: 55, r: 52.5, reach: 4.5 } as const;
/** The viaduct from the north tunnel to the hill. */
export const VIADUCT = { angle: 270, from: 62, to: 23, top: 10, half: 1.7, span: 6.5 } as const;

export type Kind =
  | "house-a" | "house-b" | "house-c" | "house-d" | "house-ruin" | "facade" | "mound" | "tower" | "tower-broken" | "beacon" | "gate" | "bridge" | "bridge-broken"
  | "stoa" | "stoa-broken" | "statue" | "statue-queen" | "statue-fallen" | "column" | "column-broken" | "drum" | "block" | "lamp" | "crystal" | "crack" | Growth;
export type Growth = "bank" | "weed" | "kelp" | "staghorn" | "fan" | "brain" | "table" | "sponge";
export interface Piece {
  kind: Kind;
  x: number; y: number; z: number;
  /** About y: a piece's own front is its -z side at yaw 0. */
  yaw: number;
  /** Across, up and deep, over the kit piece's own size. */
  size: readonly [number, number, number];
  /** Leaning, radians about its own x and z. */
  lean?: readonly [number, number];
  /** 0 to 1, its own: which windows are lit, its tint. */
  seed: number;
}

const RAD = Math.PI / 180;
function hash(n: number, salt: number): number {
  let h = Math.imul(n + 1, 374761393) ^ Math.imul(salt + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** How far apart two angles are, degrees. */
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
/** The point at an angle and a radius. */
export const polar = (deg: number, r: number): [number, number] => [Math.cos(deg * RAD) * r, Math.sin(deg * RAD) * r];
/** The yaw with which a piece at this angle faces the middle (`in`) or away from it. */
export const facing = (deg: number, way: "in" | "out"): number => {
  const [x, z] = polar(deg, way === "in" ? -1 : 1);
  return Math.atan2(-x, -z);
};

/** The lowest the roof comes over a place and `r` metres round it, metres over the hall's floor. */
function roofAt(x: number, z: number, r: number): number {
  let low = 46;
  for (let i = 0; i < 13; i++) {
    const k = i ? (i % 2 ? r : r * 0.5) : 0, [dx, dz] = polar(i * 30, k);
    let y = 20;
    while (y < low && distance(ORIGIN.x + x + dx, ORIGIN.y + y, ORIGIN.z + z + dz) > 0) y += 0.25;
    low = y;
  }
  return low;
}
/** The cavern's own uneven bed at a place, metres over the hall's floor: under the canals, the lanes and all that lies in them. */
export function bedAt(x: number, z: number): number {
  let y = 1.5;
  while (y > -1.5 && distance(ORIGIN.x + x, ORIGIN.y + y, ORIGIN.z + z) > 0) y -= 0.05;
  return y;
}
/** The cracks in the roof that let the day in: where, how wide, and the place on the ground each shines at. */
export const CRACKS = ([[-22, 3, 9, 5, 0], [-42, -32, 6.5, -44, -24], [34, 26, 8, 38, 32], [16, -42, 7, 22, -48]] as const).map(([x, z, r, tx, tz]) => ({ x, y: roofAt(x, z, r * 0.8), z, r, to: { x: tx, z: tz } }));

/** Bridges over the canals: the angle, and which canal. */
export const BRIDGES: readonly { at: number; over: "inner" | "outer"; broken?: true }[] = [
  { at: 35, over: "inner" }, { at: 325, over: "inner" }, { at: 116, over: "inner", broken: true },
  { at: 35, over: "outer" }, { at: 90, over: "outer" }, { at: 140, over: "outer" }, { at: 224, over: "outer" }, { at: 325, over: "outer" }, { at: 0, over: "outer", broken: true },
];
/** Towers on ring B, by angle; `up` over the kit's own height. */
export const TOWERS: readonly { at: number; r: number; up: number; kind: "tower" | "tower-broken" | "beacon" }[] = [
  { at: 157, r: 53, up: 0.9, kind: "tower" }, { at: 231, r: 53, up: 1, kind: "tower" }, { at: 118, r: 53.5, up: 1.1, kind: "tower" },
  { at: 256, r: 53.5, up: 1.05, kind: "tower-broken" }, { at: 20, r: 53, up: 1.05, kind: "tower" }, { at: 306, r: 52, up: 1, kind: "beacon" }, { at: 345, r: 53.5, up: 0.85, kind: "tower-broken" },
  { at: 62, r: 35.5, up: 0.8, kind: "tower" }, { at: 292, r: 35.5, up: 0.85, kind: "tower" },
];

/** Before the passage under the hill. */
const atDoor = (x: number, z: number) => z > 0 && z < 32 && Math.abs(x) < 3.5;

function build(): Piece[] {
  const out: Piece[] = [];
  let n = 0;
  const put = (kind: Kind, x: number, y: number, z: number, yaw: number, size: Piece["size"] = [1, 1, 1], lean?: Piece["lean"]) => {
    out.push({ kind, x, y, z, yaw, size, ...(lean ? { lean } : {}), seed: hash(n++, 1) });
  };
  const A = RINGS.a, B = RINGS.b;

  // The harbour gate, over the grand canal's end, and the guardians on either side further in.
  put("gate", -55, 0, 0, Math.PI / 2);
  put("statue", -35.5, A.top, -8.4, Math.PI / 2);
  put("statue-queen", -35.5, A.top, 8.4, Math.PI / 2);
  const fallen = polar(208, 43.5);
  put("statue-fallen", fallen[0], 0.6, fallen[1], facing(208, "out"));
  // Over the grand canal, inside the gate.
  put("bridge", -51, B.top, 0, Math.PI / 2, [1.25, 1, 1]);

  for (const b of BRIDGES) {
    const [from, to] = b.over === "inner" ? [TERRACES[0].r, A.inner] : [A.outer, B.inner], [x, z] = polar(b.at, (from + to) / 2);
    put(b.broken ? "bridge-broken" : "bridge", x, b.over === "inner" ? A.top : (A.top + B.top) / 2, z, facing(b.at, "in") + Math.PI / 2, [(to - from + 1.6) / 10, 1, 1]);
  }
  for (const t of TOWERS) {
    const [x, z] = polar(t.at, t.r);
    put(t.kind, x, t.r > A.outer ? B.top : A.top, z, facing(t.at, "in"), [1, t.up, 1], t.at === 345 ? [0.09, -0.05] : undefined);
  }

  // Houses: rows along the rings, leaving the grand canal, the bridges' streets, towers, court and viaduct free.
  const free = (deg: number, r: number, half: number) => {
    const reach = (half / r) / RAD, [x, z] = polar(deg, r);
    if (Math.abs(z) < GRAND + 2.2 + half && x < 0) return false;
    if (r < A.outer && x < -28 && Math.abs(z) < 11.4 + half) return false;
    if (BRIDGES.some((b) => (b.over === "outer" || r < A.outer) && apart(deg, b.at) < reach + (2.2 / r) / RAD)) return false;
    if (TOWERS.some((t) => Math.hypot(x - polar(t.at, t.r)[0], z - polar(t.at, t.r)[1]) < 4.4 + half)) return false;
    const [cx, cz] = polar(COURT.angle, COURT.r);
    if (Math.hypot(x - cx, z - cz) < COURT.reach + 1.5 + half) return false;
    return !(z < 0 && Math.abs(x) < VIADUCT.half + 1.2 + half);
  };
  const HOUSES: readonly Kind[] = ["house-a", "house-b", "house-c", "house-d"];
  const rows = [
    { r: 35.4, top: A.top, way: "out" as const, step: 6, salt: 11, tall: 0, ruin: 0.16, cliff: false },
    { r: 50.4, top: B.top, way: "in" as const, step: 6.1, salt: 12, tall: 0.05, ruin: 0.24, cliff: false },
    { r: 55.4, top: B.top, way: "out" as const, step: 6.2, salt: 13, tall: 0.15, ruin: 0.3, cliff: false },
    { r: 65.2, top: CLIFF[0].top, way: "in" as const, step: 6, salt: 14, tall: 0.2, ruin: 0.34, cliff: true },
    { r: 71, top: CLIFF[1].top, way: "in" as const, step: 5.9, salt: 15, tall: 0.3, ruin: 0.36, cliff: true },
    { r: 76.4, top: CLIFF[2].top, way: "in" as const, step: 6, salt: 16, tall: 0.25, ruin: 0.34, cliff: true },
  ];
  for (const row of rows) {
    const many = Math.floor((2 * Math.PI * row.r) / row.step);
    for (let i = 0; i < many; i++) {
      const own = (k: number) => hash(i, row.salt + k * 20);
      const deg = (((i + (own(0) - 0.5) * 0.22) / many) * 360 + 360) % 360, r = row.r + (own(1) - 0.5) * 0.7;
      if (row.cliff ? GAPS.some((g) => apart(deg, g.at) < g.half + (3.4 / r) / RAD) : !free(deg, r, 2.7)) continue;
      const [x, z] = polar(deg, r), yaw = facing(deg, row.way) + (own(4) - 0.5) * 0.14;
      // On the highest terrace every fourth front is carved out of the rock itself.
      if (row.top === CLIFF[2].top && i % 4 === 1) { const [fx, fz] = polar(deg, r + 1.2); put("facade", fx, row.top, fz, facing(deg, "in"), [1, 0.9 + own(6) * 0.25, 1]); continue; }
      const size: Piece["size"] = [0.92 + own(5) * 0.2, 0.85 + own(6) * 0.4 + row.tall, 0.92 + own(7) * 0.14];
      if (own(2) < row.ruin) {
        // Ruined, or whole and half buried.
        if (own(8) < 0.62) put("house-ruin", x, row.top, z, yaw, [size[0], 0.8 + own(6) * 0.5, size[2]]);
        else put(HOUSES[Math.min(3, Math.floor(own(3) * 4))]!, x, row.top - 1.5, z, yaw, size, [0.05 * (own(9) - 0.5), 0.1 * (own(10) - 0.5)]);
        put("mound", x, row.top, z, yaw + own(11) * 6.28, [0.9 + own(12) * 0.4, 0.8 + own(13) * 0.5, 0.9 + own(14) * 0.4]);
      } else put(HOUSES[Math.min(3, Math.floor(own(3) * 4))]!, x, row.top, z, yaw, size);
    }
  }

  // Colonnades on the quays of the outer canal.
  for (const [from, to, broken] of [[60, 84, 75], [98, 132, 112], [232, 262, 241], [278, 316, 300], [332, 354, 340]] as const) {
    const step = (6 / 39) / RAD;
    for (let a = from + step / 2; a < to; a += step) { const [x, z] = polar(a, 38.9); put(apart(a, broken) < step / 2 ? "stoa-broken" : "stoa", x, A.top, z, facing(a, "out"), [1, 1, 1]); }
  }
  // The mosaic court's columns.
  const [cx, cz] = polar(COURT.angle, COURT.r);
  for (let i = 0; i < 12; i++) { const [x, z] = polar(i * 30 + 15, COURT.reach); put(i === 2 || i === 7 || i === 8 ? "column-broken" : "column", cx + x, B.top, cz + z, 0, [0.8, 0.62, 0.8]); }
  // The temple's ring of columns, open to the stairs.
  for (let i = 0; i < 20; i++) {
    const deg = i * 18 + 9;
    if (apart(deg, 180) < 20) continue;
    const [x, z] = polar(deg, 13);
    put(i === 2 || i === 3 || i === 16 ? "column-broken" : "column", x, TEMPLE_FLOOR, z, 0);
  }
  // Lamps along the streets and up the temple stairs; crystals low along the canals' walls.
  const lamp = (x: number, y: number, z: number) => put("lamp", x, y, z, 0);
  for (let i = 0; i < 44; i++) {
    const deg = (i / 44) * 360, [x, z] = polar(deg, i % 2 === 0 ? B.inner + 0.7 : A.inner + 0.7);
    if (Math.abs(z) < GRAND + 1 && x < 0) continue;
    lamp(x, i % 2 === 0 ? B.top : A.top, z);
  }
  for (const side of [-1, 1]) {
    for (let x = -57; x <= -32; x += 4.2) if (x < -B.inner || x > -A.outer) lamp(x, x < -B.inner ? B.top : A.top, side * (GRAND + 0.7));
    for (let i = 0; i < 4; i++) for (const x of [0.6, 3.6]) if (i < 3 || x < 1) lamp(STAIRS.from + x + i * 5.2, 1.6 + i * 3.9, side * (STAIRS.half + 1));
    // At the guardians' feet, lighting them from below.
    for (const z of [5.9, 11.2]) lamp(-39.1, A.top, side * z);
  }
  for (const [k, t] of CLIFF.entries()) for (let i = 0; i < 22; i++) {
    const deg = ((i + 0.5 * (k % 2)) / 22) * 360, [x, z] = polar(deg, t.inner + 0.6);
    if (GAPS.some((g) => apart(deg, g.at) < g.half + 1)) continue;
    lamp(x, t.top, z);
  }
  for (let i = 0; i < 64; i++) {
    const deg = hash(i, 301) * 360, r = [TERRACES[0].r + 0.7, A.inner - 0.5, A.outer + 0.5, B.inner - 0.5, B.outer + 0.6][i % 5]!, [x, z] = polar(deg, r), big = 0.6 + hash(i, 302) * 0.8;
    if ((Math.abs(z) < GRAND + 1 && x < 0) || atDoor(x, z)) continue;
    put("crystal", x, bedAt(x, z), z, hash(i, 303) * 6.28, [big, big, big]);
  }
  for (const side of [-1, 1]) for (let x = -56; x < -33; x += 5.7) if (x < -B.inner - 1 || x > -A.outer + 1) put("crystal", x, 0, side * (GRAND - 0.4), x, [0.8, 0.8, 0.8]);
  for (const [i, c] of CRACKS.entries()) put("crack", c.x, c.y - 1.6, c.z, i * 1.9, [c.r / 5, 1, c.r / 5]);
  for (const a of [20, 110, 200, 290]) { const [x, z] = polar(a, COURT.reach - 0.1); lamp(cx + x, B.top, cz + z); }
  // What has come down: drums, blocks and columns on the canals' beds and the terraces.
  for (let i = 0; i < 130; i++) {
    const deg = hash(i, 201) * 360, where = hash(i, 202), r = where < 0.35 ? 26 + hash(i, 203) * 4 : where < 0.75 ? 41 + hash(i, 203) * 5 : 59.5 + hash(i, 203) * 4;
    const [x, z] = polar(deg, r), big = 0.6 + hash(i, 204) * 0.9;
    if ((Math.abs(z) < GRAND && x < 0) || atDoor(x, z)) continue;
    put(hash(i, 205) < 0.4 ? "drum" : "block", x, bedAt(x, z) + 0.25 * big, z, hash(i, 206) * 6.28, [big, big, big], [(hash(i, 207) - 0.5) * 1.2, (hash(i, 208) - 0.5) * 1.2]);
  }
  return out;
}

/** The ground at a place, metres over the hall's floor: the canals' beds, the rings, the hill, the cliff's terraces. */
export function groundAt(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r >= CLIFF[2].inner) return CLIFF[2].top;
  if (r >= CLIFF[1].inner) return CLIFF[1].top;
  if (r >= CLIFF[0].inner) return CLIFF[0].top;
  if (x < STAIRS.to && Math.abs(z) < GRAND) return 0;
  if (r <= TERRACES[2].r) return TERRACES[2].top;
  if (r <= TERRACES[1].r) return TERRACES[1].top;
  if (r <= TERRACES[0].r) return TERRACES[0].top;
  return r >= RINGS.a.inner && r <= RINGS.a.outer ? RINGS.a.top : r >= RINGS.b.inner && r <= RINGS.b.outer ? RINGS.b.top : 0;
}

/** How high a garden's sand lies, d metres from its middle (atlantis_growth.py bank). */
const bankAt = (d: number) => { const v = Math.min(1, d / 3.5); return 0.36 * (1 - v * v) ** 1.2 - 0.3 * v ** 3; };
/** What grows: weed over the ledges, kelp in the canals, corals in gardens of their own where nobody walked. */
function grown(): Piece[] {
  const out: Piece[] = [];
  let n = 0;
  const put = (kind: Growth, x: number, y: number, z: number, yaw: number, big: number, tall = big) => out.push({ kind, x, y, z, yaw, size: [big, tall, big], seed: hash(n++, 401) });
  const open = (deg: number) => GAPS.every((g) => apart(deg, g.at) > g.half + 2);
  // Ledges: radius, height, which way they face.
  const ledges = [
    [RINGS.a.outer, RINGS.a.top, "out", 30], [RINGS.a.inner, RINGS.a.top, "in", 18], [RINGS.b.inner, RINGS.b.top, "in", 32], [RINGS.b.outer, RINGS.b.top, "out", 20],
    [TERRACES[0].r, TERRACES[0].top, "out", 16], [TERRACES[1].r, TERRACES[1].top, "out", 16], [TERRACES[2].r, TERRACES[2].top, "out", 12], [CLIFF[0].inner, CLIFF[0].top, "in", 20], [CLIFF[1].inner, CLIFF[1].top, "in", 20],
  ] as const;
  for (const [k, [r, top, way, many]] of ledges.entries()) for (let i = 0; i < many; i++) {
    // (in patches of two or three, not evenly)
    const patch = hash(Math.floor(i / 3), 410 + k) * 360, deg = (patch + (i % 3) * (2.1 / r) / RAD) % 360, [x, z] = polar(deg, r);
    if ((x < 0 && Math.abs(z) < GRAND + 2.4) || (r > 60 && !open(deg)) || BRIDGES.some((b) => apart(deg, b.at) < 4)) continue;
    const big = 0.75 + hash(i, 430 + k) * 0.6;
    put("weed", x, top, z, facing(deg, way), big, big * (0.7 + hash(i, 450 + k) * 0.55));
  }
  for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
    const x = i < 4 ? -55.9 + i * 2.5 : -38.1 + (i - 4) * 1.5;
    if (hash(i, 470 + side) < 0.7) put("weed", x, i < 4 ? RINGS.b.top : RINGS.a.top, side * GRAND, side > 0 ? 0 : Math.PI, 0.8 + hash(i, 472 + side) * 0.5);
  }
  for (const side of [-1, 1]) for (let i = 0; i < 9; i++) if (hash(i, 480 + side) < 0.6) put("weed", side * (VIADUCT.half + 0.05), VIADUCT.top, -28 - i * 3.9, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0.9 + hash(i, 482) * 0.5);
  for (let i = 0; i < 46; i++) {
    const deg = (hash(Math.floor(i / 3), 501) * 360 + (i % 3) * 3.2) % 360, r = [26.6, 29.6, 41.5, 45.6, 59.4][Math.floor(i / 3) % 5]! + hash(i, 502) * 0.9 - 0.45, [x, z] = polar(deg, r);
    if ((x < 0 && Math.abs(z) < GRAND + 3) || !open(deg) || atDoor(x, z)) continue;
    put("kelp", x, bedAt(x, z) - 0.05, z, hash(i, 503) * 6.28, 0.75 + hash(i, 504) * 0.55, r > 30 && r < 46 ? 0.6 + hash(i, 505) * 0.5 : 0.8 + hash(i, 505) * 0.9);
  }
  const KINDS: readonly Growth[] = ["staghorn", "brain", "table", "fan", "sponge", "staghorn", "fan"];
  // Gardens: the grand canal's feet, the beds, the terraces' corners.
  const gardens: [number, number][] = [[-29.5, 7.6], [-29.5, -7.6], [-44, 8.4], [-44, -8.2], [-60, 9.5], [-60.5, -9.5], [-33.4, 4.1], [-40.2, -4.3], [-48.5, 4.2], [-54.5, -4.2], [-36, -4.4], [-28.6, 10.5], [-28.4, -11]];
  for (let i = 0; i < 74; i++) {
    const deg = hash(i, 520) * 360, r = [28, 41.8, 60, 23.2, 45.4, 18.4, 27.5, 41.6, 59.6, 45.2][i % 10]!;
    const at = polar(deg, r);
    if ((at[0] < 0 && Math.abs(at[1]) < GRAND + 3) || !open(deg) || (at[1] > 0 && Math.hypot(at[0], at[1] - 27) < 5)) continue;
    gardens.push(at);
  }
  for (const [i, [gx, gz]] of gardens.entries()) {
    // Its own bank of sand, running on into the next one's along a bed; narrower on a terrace.
    const y = groundAt(gx, gz), wide = y ? 0.56 : 0.95 + hash(i, 530) * 0.35, bed = y || bedAt(gx, gz);
    put("bank", gx, bed + (y ? 0 : 0.06), gz, hash(i, 529) * 6.28, wide, y ? 0.7 : 1);
    for (let k = 0; k < 6; k++) {
      const a = hash(i * 7 + k, 531) * 6.28, d = k ? (0.9 + hash(i * 7 + k, 532) * 1.7) * (y ? 0.7 : 1) : 0, x = gx + Math.cos(a) * d, z = gz + Math.sin(a) * d;
      // (kept on the garden's own floor, and out of the swimmer's lane up the grand canal)
      if (groundAt(x, z) !== y || (x < STAIRS.from && Math.abs(z) < GRAND - 2.4)) continue;
      put(KINDS[Math.floor(hash(i * 7 + k, 533) * KINDS.length)]!, x, bed + bankAt(d / wide) * (y ? 0.7 : 1), z, hash(i * 7 + k, 534) * 6.28, (y ? 0.7 : 1) * (0.7 + hash(i * 7 + k, 535) * 0.95));
    }
  }
  return out;
}
export const GROWTH: readonly Piece[] = grown();
export const PIECES: readonly Piece[] = [...build(), ...GROWTH];
