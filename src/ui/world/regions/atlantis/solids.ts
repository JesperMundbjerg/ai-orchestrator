// What of Atlantis is solid to a swimmer and the camera: one function, metres of free water to the nearest stone (../deep/
// swimSolids.ts). The land, the hill with its passage, the temple and the viaduct are worked out from the plan's measures;
// the pieces that stand on it are a few simple shapes each (SHAPES), kept in a grid so that a question meets only its
// neighbours. Lamps, corals and weed give way. Pure, and nothing is allocated once it is built. Metres from the truth:
// an animal's width at the outside, and never a wall where water is seen to be open (scratch check: docs/ATLANTIS.md).
import type { Solid } from "../deep/swimSolids.ts";
import { CLIFF, COURT, GAPS, GRAND, ORIGIN, PEARL, PIECES, polar, RINGS, SHELL, STAIRS, TEMPLE_FLOOR, TERRACES, VAULT, VIADUCT, type Kind } from "./plan.ts";

/** Further from everything than this it only says so. */
export const FAR = 3;
/** Kinds of shape, seven numbers each: a box (middle, half sizes), an upright cone (x, z, foot, top, radius at each), a round bar (ends, radius), an upright wall (x, z to x, z, foot, top, half its thickness), a flat cap of sand (x, z, height, radius at y 0). */
const BOX = 0, CONE = 1, BAR = 2, WALL = 3, CAP = 4, ARCH = 5;
type Shape = readonly [kind: number, ...numbers: number[]];

const box = (x: number, y0: number, z: number, w: number, h: number, d: number): Shape => [BOX, x, y0 + h / 2, z, w / 2, h / 2, d / 2];
const cone = (x: number, z: number, y0: number, y1: number, r0: number, r1 = r0): Shape => [CONE, x, z, y0, y1, r0, r1];
const bar = (a: readonly [number, number, number], b: readonly [number, number, number], r: number): Shape => [BAR, ...a, ...b, r];
const wall = (x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, r: number): Shape => [WALL, x0, z0, x1, z1, y0, y1, r];
const guardian = (side: 1 | -1): Shape[] => [
  box(0, -0.3, 0, 5.3, 2.5, 5.3), cone(0, 0.1, 2.2, 9.4, 2.05, 1.45), cone(0, 0.1, 9.4, 12.9, 1.55, 1.95), bar([0, 15.2, 0], [0, 15.5, 0.1], 1.15), box(0, 15.2, 0.55, 4, 2.6, 0.7),
  bar([side * 1.95, 12.3, 0], [side * 2.5, 10.4, -1.3], 0.5), bar([side * -1.95, 12.3, 0], [side * -2.2, 10.3, -1], 0.5), bar([side * -2.2, 10.3, -1], [side * -0.4, 11.2, -1.75], 0.45),
  // The trident: its staff, and its three points as one.
  cone(side * 2.5, -2.05, 2.2, 17.5, 0.16), wall(side * 2.5 - 0.95, -2.05, side * 2.5 + 0.95, -2.05, 16.2, 19.8, 0.28),
];
/** Each kind's shapes in its own metres, as the kit's pieces are modelled (scripts/blender/atlantis_town.py, _statue.py). What is not here gives way. */
const SHAPES: Partial<Record<Kind, readonly Shape[]>> = {
  "house-a": [box(0, -1, 0, 4.9, 4.6, 4.3), box(-0.85, 3.5, 0.5, 3, 3.1, 3), box(2.9, -1, 0.9, 0.85, 3.4, 1.9), box(2.9, -1, -0.9, 0.85, 1.8, 1.8)],
  "house-b": [box(0, -1, 0, 4.3, 8, 3.9), box(-0.1, 2.9, -2.4, 3.7, 0.95, 1.2)],
  "house-c": [box(0, -1, 0, 5.1, 4.2, 4.1), [BAR, -1.1, 3.05, 0, 1.1, 3.05, 0, 2.05], box(0, 3.2, 0, 5.3, 1.1, 3.2)],
  "house-d": [box(0, -1, 0, 4.7, 5.4, 4.3), cone(0, 0, 4.4, 6.1, 1.95, 1.9), cone(0, 0, 6.1, 7, 1.8, 0.7)],
  "house-ruin": [wall(-2.3, -1.9, 2.3, -1.9, -1, 1.9, 0.21), wall(-2.3, 1.9, 2.3, 1.9, -1, 3.4, 0.21), wall(-2.14, -1.9, -2.14, 1.9, -1, 2.2, 0.21), wall(2.14, -1.9, 2.14, 1.9, -1, 1.5, 0.21), box(0, -1, 0, 4, 1.5, 3.6)],
  facade: [box(0, -1, 2, 7.2, 9.4, 3), box(-3.3, -1, 0.3, 1.1, 8.4, 2.4), box(3.3, -1, 0.3, 1.1, 8.4, 2.4), box(0, 7, 0.3, 5.5, 1.4, 2.4)],
  mound: [[CAP, 0, 0, 1.1, 3.5]],
  tower: [cone(0, 0, -0.3, 0.8, 4, 3.8), cone(0, 0, 0.8, 17, 3.65, 2.6), cone(0, 0, 16.9, 17.6, 2.8), cone(0, 0, 17.6, 21, 2.45), cone(0, 0, 21, 23, 2.4, 0.6)],
  "tower-broken": [cone(0, 0, -0.3, 0.8, 4, 3.8), cone(0, 0, 0.8, 10.2, 3.65, 3.05)],
  beacon: [box(0, -0.3, 0, 9.3, 1.5, 9.3), box(0, 1.2, 0, 8.1, 1.7, 8.1), cone(0, 0, 2.8, 21, 3.95, 2.9), cone(0, 0, 20.9, 21.5, 3.4), cone(0, 0, 21.5, 25.4, 2.95), cone(0, 0, 25.4, 31.4, 2.7, 0.1)],
  gate: [
    ...([-8.2, 8.2] as const).flatMap((x) => [box(x, -1, 0, 5.5, 4.6, 6.5), box(x, 3.6, 0, 4.7, 10.1, 5.7), box(x, 13.7, 0, 3.5, 2.1, 4.3), box(x, 15.8, 0, 3.2, 1.7, 2.6)]),
    box(0, 10.6, 0, 12, 2.6, 3.3), box(0, 13.2, 0, 3, 1.5, 0.9), wall(-5.5, -1.2, -3, -5.5, -1, 9.5, 0.2), wall(5.5, -1.2, 3.9, -5.9, -1, 9.5, 0.2),
  ],
  bridge: [[ARCH, -5, 5]],
  "bridge-broken": [[ARCH, -5, -2.5], [ARCH, 3.1, 5]],
  stoa: [box(0, -1, 0.45, 6, 5.1, 2.5)],
  "stoa-broken": [box(-1.8, -1, 0.45, 2.4, 5.1, 2.5), cone(0, -0.4, -1, 1.7, 0.32), cone(2, -0.4, -1, 0.7, 0.32)],
  statue: guardian(1), "statue-queen": guardian(-1),
  "statue-fallen": [bar([-7.4, 0.8, -2.4], [-2.6, 1, -0.9], 1.5), bar([1, 0.8, 0.4], [4.4, 1.5, -0.2], 1.6), bar([4.4, 1.5, -0.2], [8.6, 2, -0.8], 1.1)],
  column: [box(0, 0, 0, 2, 0.3, 2), cone(0, 0, 0.3, 7, 0.68, 0.86), cone(0, 0, 7, 7.55, 1.1, 1.2), box(0, 7.55, 0, 2.5, 0.45, 2.5)],
  "column-broken": [box(0, 0, 0, 2, 0.3, 2), cone(0, 0, 0.3, 3.7, 0.68, 0.7)],
  drum: [cone(0, 0, -0.7, 0.55, 0.72)], block: [bar([-0.3, 0.1, 0], [0.3, 0.1, 0], 0.5)],
  crystal: [cone(0, 0, -0.3, 1.5, 0.45, 0.15)],
};

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
/** Outside a box-like thing by a, b and c along its three ways (negative within): metres to it. */
function corner(a: number, b: number, c: number): number {
  const p = a > 0 ? a : 0, q = b > 0 ? b : 0, r = c > 0 ? c : 0;
  return p || q || r ? Math.sqrt(p * p + q * q + r * r) : Math.max(a, b, c);
}

// The pieces, flat: each a turn back into its own frame and a run of shapes, in the world's metres from the city's middle.
const at: number[] = [], shapes: number[] = [];
const PLACE = 15, SHAPE = 8, CELL = 4, HALF = 24;
const grid: number[][] = Array.from({ length: (2 * HALF) ** 2 }, () => []);

function build() {
  for (const p of PIECES) {
    const own = SHAPES[p.kind];
    if (!own) continue;
    const [sx, sy, sz] = p.size, [lx, lz] = p.lean ?? [0, 0];
    // R = Ry Rx Rz (city.ts); its transpose takes a point back.
    const cy = Math.cos(p.yaw), ys = Math.sin(p.yaw), cx = Math.cos(lx), xs = Math.sin(lx), cz = Math.cos(lz), zs = Math.sin(lz);
    const from = shapes.length / SHAPE, wide = (sx + sz) / 2;
    let reach = 0, low = Infinity, high = -Infinity;
    for (const [kind, ...n] of own) {
      const v = [...n, 0, 0, 0, 0, 0, 0, 0].slice(0, 7);
      if (kind === BOX) { v[0]! *= sx; v[1]! *= sy; v[2]! *= sz; v[3]! *= sx; v[4]! *= sy; v[5]! *= sz; }
      else if (kind === CONE) { v[0]! *= sx; v[1]! *= sz; v[2]! *= sy; v[3]! *= sy; v[4]! *= wide; v[5]! *= wide; }
      else if (kind === BAR) { v[0]! *= sx; v[1]! *= sy; v[2]! *= sz; v[3]! *= sx; v[4]! *= sy; v[5]! *= sz; v[6]! *= Math.min(sx, sy, sz); }
      else if (kind === WALL) { v[0]! *= sx; v[1]! *= sz; v[2]! *= sx; v[3]! *= sz; v[4]! *= sy; v[5]! *= sy; }
      else if (kind === CAP) { v[2]! *= sy; v[3]! *= wide; }
      else if (kind === ARCH) { v[0]! *= sx; v[1]! *= sx; v[2] = sx; }
      shapes.push(kind, ...v);
      const [a, b, c, d, e, f, g] = v as [number, number, number, number, number, number, number];
      const [out, y0, y1] = kind === BOX ? [Math.hypot(Math.abs(a) + d, Math.abs(c) + f), b - e, b + e] : kind === CONE ? [Math.hypot(a, b) + Math.max(e, f), c, d]
        : kind === BAR ? [Math.max(Math.hypot(a, c), Math.hypot(d, f)) + g, Math.min(b, e) - g, Math.max(b, e) + g] : kind === WALL ? [Math.max(Math.hypot(a, b), Math.hypot(c, d)) + g, e, f]
        : kind === CAP ? [d, -0.3, c] : [Math.hypot(Math.max(Math.abs(a), Math.abs(b)), 1.85), -6, 1.9];
      reach = Math.max(reach, out); low = Math.min(low, y0); high = Math.max(high, y1);
    }
    const tip = Math.max(Math.abs(lx), Math.abs(lz)) * Math.max(Math.abs(low), Math.abs(high));
    reach += tip;
    const id = at.length / PLACE;
    at.push(p.x, p.y, p.z, cy * cz + ys * xs * zs, cx * zs, -ys * cz + cy * xs * zs, -cy * zs + ys * xs * cz, cx * cz, ys * zs + cy * xs * cz, ys * cx, -xs, cy * cx, from, shapes.length / SHAPE, 0);
    const r = reach + FAR, i0 = Math.floor((p.x - r) / CELL) + HALF, i1 = Math.floor((p.x + r) / CELL) + HALF, j0 = Math.floor((p.z - r) / CELL) + HALF, j1 = Math.floor((p.z + r) / CELL) + HALF;
    for (let j = Math.max(0, j0); j <= Math.min(2 * HALF - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(2 * HALF - 1, i1); i++) {
      const dx = Math.max(Math.abs((i - HALF + 0.5) * CELL - p.x) - CELL / 2, 0), dz = Math.max(Math.abs((j - HALF + 0.5) * CELL - p.z) - CELL / 2, 0);
      if (dx * dx + dz * dz < r * r) grid[j * 2 * HALF + i]!.push(id, p.y + low - tip, p.y + high + tip);
    }
  }
}
build();

/** One shape of a piece, in the piece's own frame. */
function shapeAt(s: number, x: number, y: number, z: number): number {
  const a = shapes[s + 1]!, b = shapes[s + 2]!, c = shapes[s + 3]!, d = shapes[s + 4]!, e = shapes[s + 5]!, f = shapes[s + 6]!, g = shapes[s + 7]!;
  switch (shapes[s]) {
    case BOX: return corner(Math.abs(x - a) - d, Math.abs(y - b) - e, Math.abs(z - c) - f);
    case CONE: {
      const t = clamp((y - c) / (d - c), 0, 1), r = Math.sqrt((x - a) ** 2 + (z - b) ** 2) - (e + (f - e) * t), side = Math.abs(f - e) / (d - c);
      return corner(r / Math.sqrt(1 + side * side), c - y, y - d);
    }
    case BAR: {
      const bx = d - a, by = e - b, bz = f - c, px = x - a, py = y - b, pz = z - c, t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz), 0, 1);
      return Math.sqrt((px - bx * t) ** 2 + (py - by * t) ** 2 + (pz - bz * t) ** 2) - g;
    }
    case WALL: {
      const bx = c - a, bz = d - b, px = x - a, pz = z - b, t = clamp((px * bx + pz * bz) / (bx * bx + bz * bz), 0, 1);
      return corner(Math.sqrt((px - bx * t) ** 2 + (pz - bz * t) ** 2) - g, e - y, y - f);
    }
    case CAP: {
      const R = (d * d + c * c) / (2 * c);
      return Math.max(Math.sqrt((x - a) ** 2 + (y - c + R) ** 2 + (z - b) ** 2) - R, -0.3 - y);
    }
    default: {
      // A bridge's arch from a to b along x, c its stretch: the deck with its parapets, the round opening under it taken out.
      const q = x / c, deck = (y - 1.15 * (1 - clamp((q / 5) ** 2, 0, 1)) - 0.62) * 0.88;
      const under = y < -2.3 ? 4.45 * c - Math.abs(x) : (1 - Math.sqrt((q / 4.45) ** 2 + ((y + 2.3) / 2.75) ** 2)) * 2.75;
      return Math.max(corner(Math.max(a - x, x - b), Math.abs(z) - 1.85, deck), under);
    }
  }
}

const RAD = Math.PI / 180;
/** How far a point at angle t (radians) and radius r is inside the wedge `half` to each side of `mid`, across its nearer side; negative outside. */
function wedge(t: number, r: number, mid: number, half: number): number {
  let d = Math.abs(t - mid) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  const a = half - d;
  return a > Math.PI / 2 ? r : a < -Math.PI / 2 ? -r : r * Math.sin(a);
}
/** A round slab: between two radii, from y0 up to y1. */
const ringOf = (r: number, y: number, r0: number, r1: number, y0: number, y1: number) => corner(Math.max(r0 - r, r - r1), y0 - y, y - y1);

const court = polar(COURT.angle, COURT.r);
/** The quays' landing stairs (atlantis_hill.py steps_down): sector, ring, which side. */
const LANDINGS = [1, 2, 5, 6].flatMap((i) => (["a", "b"] as const).map((k) => ({ t: (i + 0.5) * (Math.PI / 4) + 0.1, r: k === "a" ? RINGS.a.outer + 0.72 : RINGS.b.inner - 0.72, top: RINGS[k].top })));
const BEAM = [[-2.72, -1.22], [-0.28, 0.25], [1.05, 2.72]].map(([a, b]) => ({ mid: (a! + b!) / 2, half: (b! - a!) / 2 }));
const SHELL_A = 1.66, BROKEN = { from: (12 / 17 * 2 - 1) * SHELL_A, to: (14 / 17 * 2 - 1) * SHELL_A, left: 0.6 };

/** The land and what is built into it: the rings, the cliff's terraces, the hill with its hollows, the stairs. */
function landAt(x: number, y: number, z: number, r: number, t: number): number {
  let d = FAR;
  // The rings, cut by the grand canal; their landing stairs.
  const cut = x < 0 ? GRAND - 0.12 - Math.abs(z) : -FAR;
  if (r < 65) {
    for (const g of [RINGS.a, RINGS.b]) d = Math.min(d, Math.max(ringOf(r, y, g.inner - 0.12, g.outer + 0.12, -3, g.top), cut));
    for (const l of LANDINGS) {
      const c = Math.cos(l.t), s = Math.sin(l.t), out = x * c + z * s - l.r, along = -x * s + z * c;
      if (Math.abs(out) > 4 || Math.abs(along) > 7) continue;
      // (ten steps down along the quay, as one slope)
      const top = l.top * (1 - (along + 2.6 + 0.5) / 5.72);
      d = Math.min(d, corner(Math.abs(out) - 0.75, Math.abs(along) - 2.86, (y - top) * 0.76));
    }
  } else if (r > CLIFF[0].inner - FAR) {
    let gap = -Infinity;
    for (const g of GAPS) gap = Math.max(gap, wedge(t, r, g.at * RAD, g.half * RAD));
    for (const c of CLIFF) d = Math.min(d, Math.max(ringOf(r, y, c.inner - 0.3, 99, -3, c.top), gap));
  }
  if (r > CLIFF[0].inner - FAR && r < 66) {
    let gap = -Infinity;
    for (const g of GAPS) gap = Math.max(gap, wedge(t, r, g.at * RAD, g.half * RAD));
    d = Math.min(d, Math.max(ringOf(r, y, CLIFF[0].inner - 0.3, 99, -3, CLIFF[0].top), gap));
  }
  if (r < 37) {
    // The hill, less its passage, its room and its shaft.
    let h = ringOf(r, y, -1, 14.6, -3, TEMPLE_FLOOR);
    for (const c of TERRACES) h = Math.min(h, ringOf(r, y, -1, c.r + 0.2, -3, c.top));
    h = Math.min(h, corner(Math.abs(x) - 3.2, Math.max(-3 - y, y - 5.2), Math.abs(z - 25.4) - 0.5));
    const w = VAULT.passage, side = y < w ? w - Math.abs(x) : w - Math.sqrt(x * x + (y - w) ** 2);
    const passage = Math.min(side, y - 0.15, z - VAULT.r + 3.5, 31 - z);
    const room = Math.min(y - 0.12, y < 3.3 ? VAULT.r - r : (1 - Math.sqrt((r / VAULT.r) ** 2 + ((y - 3.3) / (VAULT.height - 3.3)) ** 2)) * (VAULT.height - 3.3));
    const shaft = Math.min(VAULT.shaft.r - Math.sqrt((x - VAULT.shaft.x) ** 2 + (z - VAULT.shaft.z) ** 2), y - 4, TEMPLE_FLOOR + 2 - y);
    h = Math.max(h, passage, room, shaft);
    // (the treasure on its pillar)
    if (y < 4 && r < 7) h = Math.min(h, corner(Math.sqrt((x + 1.4) ** 2 + (z - 0.3) ** 2) - 0.75, -y, y - 2.8));
    d = Math.min(d, h);
    // The great stairs, and their cheeks in four steps.
    if (x < -10) {
      const line = (TEMPLE_FLOOR * (x - STAIRS.from)) / (STAIRS.to - STAIRS.from), az = Math.abs(z);
      d = Math.min(d, corner(Math.max(STAIRS.from - x, x + 13), az - STAIRS.half, (y - line) * 0.8));
      for (let k = 0; k < 4; k++) {
        const x0 = STAIRS.from - 0.4 + k * 5.2, x1 = Math.min(x0 + 5.2, -13.4);
        d = Math.min(d, corner(Math.max(x0 - x, x - x1), Math.abs(az - STAIRS.half - 0.95) - 0.95, Math.max(-3 - y, y - 1.6 - k * 3.9)));
      }
    }
  }
  const mosaic = Math.sqrt((x - court[0]) ** 2 + (z - court[1]) ** 2);
  return Math.min(d, ringOf(mosaic, y, -1, COURT.reach + 0.8, RINGS.b.top - 1, RINGS.b.top + 0.16));
}

/** The temple over its floor: the beam on the columns, the pearl on its altar, the great shell. */
function templeAt(x: number, y: number, z: number, r: number, t: number): number {
  let d = FAR;
  const beam = ringOf(r, y, 11.5, 14.45, TEMPLE_FLOOR + 8, TEMPLE_FLOOR + 10.4);
  if (beam < d) for (const b of BEAM) d = Math.min(d, Math.max(beam, -wedge(t, r, b.mid, b.half)));
  const px = x - PEARL.x, pz = z - PEARL.z, q = Math.sqrt(px * px + pz * pz);
  d = Math.min(d, ringOf(q, y, -1, 2.5, TEMPLE_FLOOR - 1, TEMPLE_FLOOR + 0.4), ringOf(q, y, -1, 1.85, TEMPLE_FLOOR, TEMPLE_FLOOR + 2.8), Math.sqrt(q * q + (y - PEARL.y) ** 2) - PEARL.r - 0.15);
  // The lip round the shaft, and the shell's hinge.
  const sx = Math.sqrt((x - VAULT.shaft.x) ** 2 + z * z);
  d = Math.min(d, ringOf(sx, y, VAULT.shaft.r, VAULT.shaft.r + 0.42, TEMPLE_FLOOR - 1, TEMPLE_FLOOR + 0.25));
  d = Math.min(d, corner(Math.abs(x - SHELL.x - 1.3) - 1.2, Math.abs(y - SHELL.y - 0.45) - 0.95, Math.abs(Math.abs(z) - 4.3) - 2.6), Math.sqrt((x - SHELL.x - 1.2) ** 2 + (y - SHELL.y - 0.3) ** 2 + (z / 1.5) ** 2) - 1.4);
  // The shell: a cupped sheet over a fan of 190 degrees, two of its ribs broken off.
  const up = y - SHELL.y, rho = Math.sqrt(up * up + z * z), a = Math.atan2(z, up), ca = clamp(a, -SHELL_A, SHELL_A);
  const whole = Math.sqrt((Math.cos(ca) * SHELL.reach) ** 2 + (Math.sin(ca) * SHELL.side) ** 2), f = clamp(rho / whole, 0, 1);
  const sheet = SHELL.x + 1.2 + Math.sin(f * 1.9) * 4.4 - f * f * 5.6 + 0.5 * (0.5 + 0.35 * f);
  const over = rho - whole, beside = Math.abs(a) > SHELL_A ? rho * Math.sin(Math.min(Math.PI / 2, Math.abs(a) - SHELL_A)) : -1;
  let s = corner((Math.abs(x - sheet) - 0.75) * 0.68, over, beside);
  if (a > BROKEN.from && a < BROKEN.to) s = Math.max(s, Math.min(rho - whole * BROKEN.left, rho * Math.sin(a - BROKEN.from), rho * Math.sin(BROKEN.to - a)));
  return Math.min(d, s);
}

/** The viaduct from the north: its piers, its deck, and the span that fell. */
function viaductAt(x: number, y: number, z: number): number {
  const { from, to, top, half, span } = VIADUCT, out = -z;
  let d = FAR;
  for (let r = from as number, i = 0; r > to - 1; r -= span, i++) {
    if (Math.abs(out - r) < 1.2 + FAR) d = Math.min(d, corner(Math.abs(x) - half, Math.max(-3 - y, y - top + 0.3), Math.abs(out - r) - 0.85), corner(Math.abs(x) - half - 0.15, Math.abs(y - top + 4.32) - 0.18, Math.abs(out - r) - 1));
    if (i === 3 || r - span <= to - 1) continue;
    const mid = r - span / 2;
    if (Math.abs(out - mid) > span / 2 + FAR) continue;
    d = Math.min(d, corner(Math.abs(x) - half - 0.2, Math.max(top - 1.15 - y, y - top), Math.abs(out - mid) - span / 2), corner(Math.abs(Math.abs(x) - half + 0.05) - 0.15, Math.abs(y - top - 0.35) - 0.4, Math.abs(out - mid) - span / 2));
  }
  return d;
}

/** Metres of free water from a place in the world to the city's nearest stone: positive in the water, 0 at a surface, negative within; `FAR` at most. */
export function solidDistance(wx: number, wy: number, wz: number): number {
  const x = wx - ORIGIN.x, y = wy - ORIGIN.y, z = wz - ORIGIN.z, r = Math.sqrt(x * x + z * z), t = Math.atan2(z, x);
  let d = landAt(x, y, z, r, t);
  if (r < 24 && y > TEMPLE_FLOOR - 4) d = Math.min(d, templeAt(x, y, z, r, t));
  if (z < 0 && Math.abs(x) < VIADUCT.half + FAR + 1) d = Math.min(d, viaductAt(x, y, z));
  const i = Math.floor(x / CELL) + HALF, j = Math.floor(z / CELL) + HALF;
  if (i < 0 || j < 0 || i >= 2 * HALF || j >= 2 * HALF) return d;
  const near = grid[j * 2 * HALF + i]!;
  for (let k = 0; k < near.length; k += 3) {
    if (y < near[k + 1]! - d || y > near[k + 2]! + d) continue;
    const o = near[k]! * PLACE, px = x - at[o]!, py = y - at[o + 1]!, pz = z - at[o + 2]!;
    const lx = at[o + 3]! * px + at[o + 4]! * py + at[o + 5]! * pz, ly = at[o + 6]! * px + at[o + 7]! * py + at[o + 8]! * pz, lz = at[o + 9]! * px + at[o + 10]! * py + at[o + 11]! * pz;
    for (let s = at[o + 12]!; s < at[o + 13]!; s++) { const v = shapeAt(s * SHAPE, lx, ly, lz); if (v < d) d = v; }
  }
  return d;
}

/** The whole city as one solid for swimming and the camera (../deep/swimSolids.ts addSolid). */
export const CITY: Solid = { box: [ORIGIN.x - 92, ORIGIN.y - 3, ORIGIN.z - 92, ORIGIN.x + 92, ORIGIN.y + 37, ORIGIN.z + 92], distance: solidDistance };
