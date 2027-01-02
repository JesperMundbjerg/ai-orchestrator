// Where everything in Atlantis stands: pure (no three.js, clock or random state), so the drawing, the
// solid parts the swimmer meets and the tests all read the same city. Local metres: x east, z south,
// y up from the hall's floor, the origin in the middle of the hall (`ORIGIN` in the world). Angles in
// plan are atan2(z, x): 0 east, 90 south, 180 west, 270 north, in degrees.
//
// From the middle out: the temple hill in three terraces, the inner canal, ring A with its houses,
// the outer canal, ring B with houses and towers, and the sand under the hall's walls. The grand
// canal cuts both rings in the west, from the harbour gate to the temple stairs.
import { WORLDS } from "../deep/network.ts";

const HALL = WORLDS.atlantis;
export const ORIGIN = { x: HALL.x, y: HALL.floor, z: HALL.z } as const;

/** The hill's terraces, from the ground up: radius and top. */
export const TERRACES = [{ r: 25, top: 5 }, { r: 20.5, top: 9 }, { r: 16, top: 12 }] as const;
export const TEMPLE_FLOOR = 13;
/** The two rings of land between the canals. */
export const RINGS = { a: { inner: 31, outer: 40, top: 5 }, b: { inner: 47, outer: 58, top: 4 } } as const;
/** The grand canal runs along z = 0 in the west, this far to each side. */
export const GRAND = 5.5;
/** The stairs from the grand canal's bed up to the temple. */
export const STAIRS = { from: -32, to: -14, half: 5 } as const;
/** The shell over the temple: where its ribs meet, and how far they reach. */
export const SHELL = { x: 6, y: 13.5, reach: 14.5 } as const;
export const PEARL = { x: -1, y: 18.2, z: 0, r: 1.7 } as const;
/** The passage under the hill: in from the inner canal in the south, to the round treasure room, up a shaft into the temple. */
export const VAULT = { r: 6.5, height: 7.5, passage: 1.9, shaft: { x: 9, z: 0, r: 1.7 } } as const;
/** The round court with the mosaic floor, on ring B by the south tunnel. */
export const COURT = { angle: 55, r: 52.5, reach: 5.4 } as const;
/** The viaduct from the north tunnel to the hill. */
export const VIADUCT = { angle: 270, from: 62, to: 23, top: 10, half: 1.7, span: 6.5 } as const;

export type Kind =
  | "house-a" | "house-b" | "house-c" | "house-d" | "tower" | "tower-broken" | "beacon" | "gate" | "bridge" | "bridge-broken"
  | "stoa" | "stoa-broken" | "statue" | "statue-fallen" | "column" | "column-broken" | "drum" | "block" | "lamp";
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

/** Bridges over the canals: the angle, and which canal. */
export const BRIDGES: readonly { at: number; over: "inner" | "outer"; broken?: true }[] = [
  { at: 35, over: "inner" }, { at: 325, over: "inner" }, { at: 90, over: "inner", broken: true },
  { at: 35, over: "outer" }, { at: 90, over: "outer" }, { at: 140, over: "outer" }, { at: 224, over: "outer" }, { at: 325, over: "outer" }, { at: 0, over: "outer", broken: true },
];
/** Towers on ring B, by angle; `up` over the kit's own height. */
export const TOWERS: readonly { at: number; r: number; up: number; kind: "tower" | "tower-broken" | "beacon" }[] = [
  { at: 157, r: 53, up: 0.9, kind: "tower" }, { at: 231, r: 53, up: 1, kind: "tower" }, { at: 118, r: 53.5, up: 1.1, kind: "tower" },
  { at: 256, r: 53.5, up: 1.05, kind: "tower-broken" }, { at: 20, r: 53, up: 1.05, kind: "tower" }, { at: 306, r: 52, up: 1, kind: "beacon" }, { at: 345, r: 53.5, up: 0.85, kind: "tower-broken" },
  { at: 62, r: 35.5, up: 0.8, kind: "tower" }, { at: 292, r: 35.5, up: 0.85, kind: "tower" },
];

function build(): Piece[] {
  const out: Piece[] = [];
  let n = 0;
  const put = (kind: Kind, x: number, y: number, z: number, yaw: number, size: Piece["size"] = [1, 1, 1], lean?: Piece["lean"]) => {
    out.push({ kind, x, y, z, yaw, size, ...(lean ? { lean } : {}), seed: hash(n++, 1) });
  };
  const A = RINGS.a, B = RINGS.b;

  // The harbour gate, over the grand canal's end, and the guardians on either side further in.
  put("gate", -55, 0, 0, Math.PI / 2);
  for (const side of [-1, 1]) put("statue", -35.5, A.top, side * 8.4, Math.PI / 2, [side, 1, 1]);
  const fallen = polar(208, 43.5);
  put("statue-fallen", fallen[0], 0.6, fallen[1], facing(208, "out") + 1.2);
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
    if (r < A.outer && x < -28 && Math.abs(z) < 13 + half) return false;
    if (BRIDGES.some((b) => (b.over === "outer" || r < A.outer) && apart(deg, b.at) < reach + (2.2 / r) / RAD)) return false;
    if (TOWERS.some((t) => Math.hypot(x - polar(t.at, t.r)[0], z - polar(t.at, t.r)[1]) < 4.4 + half)) return false;
    const [cx, cz] = polar(COURT.angle, COURT.r);
    if (Math.hypot(x - cx, z - cz) < COURT.reach + 1.5 + half) return false;
    return !(z < 0 && Math.abs(x) < VIADUCT.half + 1.2 + half);
  };
  const HOUSES: readonly Kind[] = ["house-a", "house-b", "house-c", "house-d"];
  const rows = [
    { r: 35.4, top: A.top, way: "out" as const, step: 7.2, salt: 11 },
    { r: 50.6, top: B.top, way: "in" as const, step: 6.6, salt: 12 },
    { r: 55.4, top: B.top, way: "out" as const, step: 6.9, salt: 13 },
  ];
  for (const row of rows) {
    const many = Math.floor((2 * Math.PI * row.r) / row.step);
    for (let i = 0; i < many; i++) {
      const deg = ((i + (hash(i, row.salt) - 0.5) * 0.22) / many) * 360, r = row.r + (hash(i, row.salt + 20) - 0.5) * 0.7;
      if (!free(deg, r, 2.7) || hash(i, row.salt + 40) < 0.07) continue;
      const [x, z] = polar(deg, r), k = Math.min(3, Math.floor(hash(i, row.salt + 60) * 4));
      put(HOUSES[k]!, x, row.top, z, facing(deg, row.way) + (hash(i, row.salt + 80) - 0.5) * 0.14, [0.92 + hash(i, row.salt + 100) * 0.2, 0.85 + hash(i, row.salt + 120) * 0.4, 0.92 + hash(i, row.salt + 140) * 0.14]);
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
  // Lamps along the canals.
  for (let i = 0; i < 44; i++) {
    const deg = (i / 44) * 360, outer = i % 2 === 0, [x, z] = polar(deg, outer ? B.inner + 0.7 : A.inner + 0.7);
    if (Math.abs(z) < GRAND + 1 && x < 0) continue;
    put("lamp", x, outer ? B.top : A.top, z, 0);
  }
  for (const side of [-1, 1]) for (let x = -57; x <= -32; x += 4.2) if (x < -B.inner || x > -A.outer) put("lamp", x, x < -B.inner ? B.top : A.top, side * (GRAND + 0.7), 0);
  // What has come down: drums, blocks and columns on the canals' beds and the terraces.
  for (let i = 0; i < 120; i++) {
    const deg = hash(i, 201) * 360, where = hash(i, 202), r = where < 0.35 ? 26 + hash(i, 203) * 4 : where < 0.75 ? 41 + hash(i, 203) * 5 : 59.5 + hash(i, 203) * 4;
    const [x, z] = polar(deg, r), big = 0.6 + hash(i, 204) * 0.9;
    if (Math.abs(z) < GRAND && x < 0) continue;
    put(hash(i, 205) < 0.4 ? "drum" : "block", x, 0.25 * big, z, hash(i, 206) * 6.28, [big, big, big], [(hash(i, 207) - 0.5) * 1.2, (hash(i, 208) - 0.5) * 1.2]);
  }
  return out;
}
export const PIECES: readonly Piece[] = build();
