// Paints one tile of the map: a drawn map in the office's own greens and cream, from the same pure
// functions the world is built of, so its shores, woods, snow, paths, walls and caves are the real
// ones. Runs in a worker (worker.ts). docs/MINIMAP.md.
import type { Rect } from "../building.ts";
import { BRIDGES, GRAND, ORIGIN, PEARL, PIECES, polar, RINGS, SHELL, STAIRS, TERRACES } from "../regions/atlantis/plan.ts";
import { COURTS, COURT } from "../regions/beach/region.ts";
import { inHall, LINES, MOUTHS, ROOMS, TRENCH, WORLDS, type Hall } from "../regions/deep/network.ts";
import { JETTY, LENGTH } from "../regions/fishing/region.ts";
import { BOTTOM, RUN, TOP } from "../regions/mountain/mountain.ts";
import { ALONG, at, BOW, STERN, VENTS } from "../regions/the-deep/plan.ts";
import { CHUNK, generate, groundAt, height, noise, WATER, type Place } from "../wilds/land.ts";
import { newGround } from "../wilds/terrainMesh.ts";
import { depthColor, span, TILE, type Tile } from "./frame.ts";

/** What the map needs of the building, as drawn now. */
export interface House { bounds: Rect; outline: Rect; hall: Rect; rooms: Rect[]; beds: Rect[]; paths: Rect[]; pond: { x: number; z: number; r: number }; door: { x: number; z: number; width: number } }

const INK = "#4a5a3e", CREAM = "#fbf7e9";
/** The ground's samples, as far apart as the drawn land's own. */
const CELL = 4;
const MEADOW = [207, 220, 172], ROCK = [176, 170, 152], SNOW = [252, 253, 250], GROOMED = [232, 241, 244], FOREST = [150, 176, 140];
const SURFACE = [[190, 221, 214], [132, 184, 186]];
const STONE = [233, 228, 208];
const clamp = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const bright = (v: number) => 255 * clamp(v) ** (1 / 2.2);
/** The meadow's own moss (wilds/land.ts), as light: a region's ground is drawn by how it differs from it. */
const MOSS = [0.22, 0.34, 0.13].map(bright);
const rgb = (c: readonly number[], a = 1) => `rgba(${c[0]! | 0},${c[1]! | 0},${c[2]! | 0},${a})`;

type Pen = OffscreenCanvasRenderingContext2D;

/** Heights and ground at every CELL metres of the tile and one beyond: y, r, g, b, snow, rock, groomed, forest, and its slope along x and z. */
const PARTS = 10;
function sampled(x0: number, z0: number, size: number, office: Rect) {
  const n = size / CELL + 3, wide = n + 2, all = new Float32Array(wide * wide), at = new Float32Array(n * n * PARTS), g = newGround();
  // One more all round, so a slope at the tile's edge is its neighbour's too.
  for (let j = 0; j < wide; j++) for (let i = 0; i < wide; i++) all[j * wide + i] = height(x0 + (i - 2) * CELL, z0 + (j - 2) * CELL, office);
  const h = (i: number, j: number) => all[(j + 1) * wide + i + 1]!;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = (j * n + i) * PARTS;
    at[k] = h(i, j);
    groundAt(g, x0 + (i - 1) * CELL, z0 + (j - 1) * CELL, at[k]!, Math.hypot(h(i + 1, j) - h(i - 1, j), h(i, j + 1) - h(i, j - 1)) / (2 * CELL));
    for (let c = 0; c < 3; c++) at[k + 1 + c] = bright(g[c]!) - MOSS[c]!;
    for (let c = 3; c < 7; c++) at[k + 1 + c] = g[c]!;
    at[k + 8] = (h(i + 1, j) - h(i - 1, j)) / (2 * CELL); at[k + 9] = (h(i, j + 1) - h(i, j - 1)) / (2 * CELL);
  }
  return { n, at };
}

function land(pen: Pen, t: Tile, x0: number, z0: number, office: Rect) {
  const size = span(t.level), { n, at } = sampled(x0, z0, size, office), image = pen.createImageData(TILE, TILE), out = image.data;
  const p = new Float32Array(PARTS), under = t.layer === "under", px = 1 / t.level;
  for (let v = 0; v < TILE; v++) for (let u = 0; u < TILE; u++) {
    const gx = (u + 0.5) * px / CELL + 1, gz = (v + 0.5) * px / CELL + 1, i = gx | 0, j = gz | 0, fx = gx - i, fz = gz - j;
    const a = (j * n + i) * PARTS, b = a + PARTS, c = a + n * PARTS, d = c + PARTS;
    const wa = (1 - fx) * (1 - fz), wb = fx * (1 - fz), wc = (1 - fx) * fz, wd = fx * fz;
    for (let k = 0; k < PARTS; k++) p[k] = at[a + k]! * wa + at[b + k]! * wb + at[c + k]! * wc + at[d + k]! * wd;
    const y = p[0]!, sx = p[8]!, sz = p[9]!;
    const steep = Math.sqrt(sx * sx + sz * sz), o = (v * TILE + u) * 4, x = x0 + (u + 0.5) * px, z = z0 + (v + 0.5) * px;
    // Metres from the shore, near it.
    const shore = (y - WATER) / Math.max(steep, 0.05);
    let r: number, gr: number, bl: number;
    if (y < WATER) {
      const deep = WATER - y;
      if (under) [r, gr, bl] = depthColor(deep);
      else {
        const k = smooth(0, 7, deep), w = SURFACE;
        r = w[0]![0]! + (w[1]![0]! - w[0]![0]!) * k; gr = w[0]![1]! + (w[1]![1]! - w[0]![1]!) * k; bl = w[0]![2]! + (w[1]![2]! - w[0]![2]!) * k;
      }
      // Lines drawn round the shore, as on old maps.
      for (const line of [3.2, 6.6]) { const near = 1 - clamp(Math.abs(-shore - line) / 0.55); r -= near * 26; gr -= near * 16; bl -= near * 12; }
    } else if (under) {
      const grain = (noise(x / 9, z / 9) - 0.5) * 9 + (noise(x / 2.3, z / 2.3) - 0.5) * 7;
      r = STONE[0]! + grain; gr = STONE[1]! + grain; bl = STONE[2]! + grain;
    } else {
      const wash = (noise(x / 41, z / 41) - 0.5) * 16 + (noise(x / 5, z / 5) - 0.5) * 6;
      r = MEADOW[0]! + p[1]! * 0.5 + wash; gr = MEADOW[1]! + p[2]! * 0.5 + wash * 0.7; bl = MEADOW[2]! + p[3]! * 0.5 + wash;
      const mix = (c: readonly number[], w: number) => { r += (c[0]! - r) * w; gr += (c[1]! - gr) * w; bl += (c[2]! - bl) * w; };
      const snow = smooth(0.35, 0.65, p[4]!);
      mix(SNOW, snow); mix(FOREST, p[7]! * snow * 0.55); mix(ROCK, smooth(0.35, 0.65, p[5]!)); mix(GROOMED, p[6]! * 0.9);
      // Light from the top left, and a line for every 20 m of the mountain.
      const light = Math.max(-1, Math.min(1, (sx + sz) * 0.8));
      const shade = light > 0 ? light * 22 : light * 62;
      r += shade * 1.05; gr += shade * 0.92; bl += shade * 0.7;
      if (y > 14) { const off = Math.abs(((y + 10) % 20) - 10) / Math.max(steep, 0.05); const line = (1 - clamp(off / (0.45 + px * 0.6))) * 24; r -= line; gr -= line; bl -= line; }
    }
    const edge = (1 - clamp(Math.abs(shore) / (0.45 + px * 0.4))) * 0.75;
    out[o] = r + (82 - r) * edge; out[o + 1] = gr + (112 - gr) * edge; out[o + 2] = bl + (104 - bl) * edge; out[o + 3] = 255;
  }
  pen.putImageData(image, 0, 0);
}

function trees(pen: Pen, x0: number, z0: number, size: number, office: Rect) {
  const all: Place[] = [], reach = 6;
  for (let cz = Math.floor((z0 - reach) / CHUNK); cz * CHUNK < z0 + size + reach; cz++) for (let cx = Math.floor((x0 - reach) / CHUNK); cx * CHUNK < x0 + size + reach; cx++) {
    for (const p of generate(cx, cz, office).places) if (p.kind === "pine" || p.kind === "oak") all.push(p);
  }
  all.sort((a, b) => a.z - b.z);
  pen.fillStyle = "rgba(70,92,52,0.28)";
  pen.beginPath();
  for (const p of all) { const r = 2.5 * p.size; pen.moveTo(p.x + 1 + r, p.z + 1.1); pen.arc(p.x + 1, p.z + 1.1, r, 0, 7); }
  pen.fill();
  for (const p of all) {
    const r = 2.5 * p.size, tone = (p.yaw * 7) % 1;
    if (p.kind === "oak") {
      pen.fillStyle = rgb([128 + tone * 22, 162 + tone * 16, 98 + tone * 12]);
      pen.beginPath(); pen.arc(p.x, p.z, r, 0, 7); pen.fill();
      pen.fillStyle = "rgba(214,228,170,0.45)";
      pen.beginPath(); pen.arc(p.x - r * 0.3, p.z - r * 0.32, r * 0.5, 0, 7); pen.fill();
    } else {
      pen.fillStyle = rgb([84 + tone * 18, 124 + tone * 16, 88 + tone * 10]);
      pen.beginPath(); pen.moveTo(p.x, p.z - r * 1.5); pen.lineTo(p.x + r * 0.95, p.z + r * 0.75); pen.lineTo(p.x - r * 0.95, p.z + r * 0.75); pen.fill();
      pen.fillStyle = "rgba(190,214,168,0.35)";
      pen.beginPath(); pen.moveTo(p.x, p.z - r * 1.5); pen.lineTo(p.x, p.z + r * 0.75); pen.lineTo(p.x - r * 0.95, p.z + r * 0.75); pen.fill();
    }
  }
}

const rect = (pen: Pen, r: Rect) => pen.rect(r.minX, r.minZ, r.maxX - r.minX, r.maxZ - r.minZ);
const fill = (pen: Pen, rs: readonly Rect[], c: string) => { pen.fillStyle = c; pen.beginPath(); for (const r of rs) rect(pen, r); pen.fill(); };
function way(pen: Pen, points: readonly (readonly [number, number])[], width: number, color: string, dash: number[] = []) {
  pen.strokeStyle = color; pen.lineWidth = width; pen.lineJoin = pen.lineCap = "round"; pen.setLineDash(dash);
  pen.beginPath(); points.forEach(([x, z], i) => (i ? pen.lineTo(x, z) : pen.moveTo(x, z))); pen.stroke(); pen.setLineDash([]);
}

/** What people have made: the trail, the run and its lift, the courts, the boardwalk, the jetty. */
function made(pen: Pen, house: House) {
  const trail: [number, number][] = [], z0 = house.outline.maxZ + 1;
  for (let i = 0; i <= 24; i++) { const t = i / 24; trail.push([BOTTOM.x * t + Math.sin(t * 15) * 3 * Math.sin(t * Math.PI), z0 + (BOTTOM.z - z0) * t]); }
  way(pen, trail, 3.4, "rgba(251,247,233,0.75)"); way(pen, trail, 1.5, "#a98d5e", [3.5, 4]);
  const run: [number, number][] = [];
  for (let i = 0; i < RUN.length; i += 4) run.push([RUN[i]!, RUN[i + 1]!]);
  way(pen, run, 1.6, "rgba(96,140,164,0.85)", [5, 5]);
  way(pen, [[BOTTOM.x, BOTTOM.z], [TOP.x, TOP.z]], 1.1, "#6b5b46");
  for (let i = 0; i <= 12; i++) { const t = i / 12, x = BOTTOM.x + (TOP.x - BOTTOM.x) * t, z = BOTTOM.z + (TOP.z - BOTTOM.z) * t; pen.fillStyle = "#6b5b46"; pen.beginPath(); pen.arc(x, z, i % 12 ? 1.5 : 4, 0, 7); pen.fill(); }
  // The boardwalk down to the courts (regions/beach/scenery.ts BOARDWALK, in the world).
  way(pen, [[10, -68], [8, -89.5]], 2.2, "#a98d5e"); way(pen, [[10, -68], [8, -89.5]], 1.4, "#e4cfa0", [0.6, 1.8]);
  for (const c of COURTS) {
    pen.fillStyle = "#f3d9a4"; pen.strokeStyle = CREAM; pen.lineWidth = 0.7;
    pen.beginPath(); pen.rect(c.x - COURT.half, c.z - COURT.halfWidth, 2 * COURT.half, 2 * COURT.halfWidth); pen.fill(); pen.stroke();
    way(pen, [[c.x, c.z - COURT.halfWidth - 1], [c.x, c.z + COURT.halfWidth + 1]], 0.6, "#8a6f45");
  }
  way(pen, [[JETTY.x, JETTY.z], [JETTY.x + Math.sin(JETTY.yaw) * LENGTH, JETTY.z + Math.cos(JETTY.yaw) * LENGTH]], 2, "#8a6f45");
}

function building(pen: Pen, h: House) {
  const o = h.outline;
  pen.fillStyle = "rgba(60,76,44,0.28)"; pen.beginPath(); rect(pen, { minX: o.minX + 1.4, maxX: o.maxX + 1.6, minZ: o.minZ + 1.6, maxZ: o.maxZ + 1.8 }); pen.fill();
  fill(pen, [o], "#efe3c4");
  fill(pen, [h.hall], "#f6efd9");
  fill(pen, h.beds, "#a9c486"); fill(pen, h.paths, "#f1e3bf");
  pen.fillStyle = "#a6d2cc"; pen.beginPath(); pen.arc(h.pond.x, h.pond.z, h.pond.r, 0, 7); pen.fill();
  pen.fillStyle = "#7fa263";
  for (const b of h.beds) for (let x = b.minX + 1; x < b.maxX; x += 2.1) for (let z = b.minZ + 1; z < b.maxZ; z += 2.1) { pen.beginPath(); pen.arc(x, z, 0.62, 0, 7); pen.fill(); }
  fill(pen, h.rooms, "#d2835b");
  // Each roof's sunny side.
  fill(pen, h.rooms.map((r) => ({ ...r, maxZ: (r.minZ + r.maxZ) / 2 })), "rgba(255,236,206,0.28)");
  pen.strokeStyle = CREAM; pen.lineWidth = 0.5; pen.beginPath(); for (const r of h.rooms) rect(pen, r); pen.stroke();
  pen.strokeStyle = "#6e4a33"; pen.lineWidth = 0.9; pen.beginPath(); rect(pen, o); pen.stroke();
  way(pen, [[h.door.x - h.door.width / 2, h.door.z], [h.door.x + h.door.width / 2, h.door.z]], 1.5, CREAM);
}

// --- Under the land.

const disc = (pen: Pen, x: number, z: number, r: number) => { pen.beginPath(); pen.arc(x, z, r, 0, 7); pen.fill(); };
/** Atlantis from above, off its own plan: the hill's terraces, the two rings with their houses, the canals between, its bridges. */
function atlantis(pen: Pen) {
  const { x, z, y } = ORIGIN, tone = (top: number) => rgb(depthColor((WATER - y) - 14 - top * 1.3)), edge = "rgba(20,48,72,0.55)";
  const ring = (inner: number, outer: number, top: number, from = 0, to = Math.PI * 2) => {
    pen.beginPath(); pen.arc(x, z, outer, from, to); pen.arc(x, z, inner, to, from, true); pen.closePath();
    pen.fillStyle = tone(top); pen.fill(); pen.strokeStyle = edge; pen.lineWidth = 0.5; pen.stroke();
  };
  // The grand canal cuts the rings in the west.
  for (const r of [RINGS.b, RINGS.a]) { const cut = Math.asin(GRAND / r.inner); ring(r.inner, r.outer, r.top, Math.PI + cut, Math.PI * 3 - cut); }
  for (const b of BRIDGES) {
    if (b.broken) continue;
    const [c, s] = polar(b.at, 1), [from, to] = b.over === "inner" ? [TERRACES[0].r, RINGS.a.inner] : [RINGS.a.outer, RINGS.b.inner];
    way(pen, [[x + c * from, z + s * from], [x + c * to, z + s * to]], 2.2, tone(9));
  }
  for (const t of TERRACES) { pen.fillStyle = tone(t.top); disc(pen, x, z, t.r); pen.strokeStyle = edge; pen.lineWidth = 0.5; pen.stroke(); }
  way(pen, [[x + STAIRS.from, z], [x + STAIRS.to, z]], STAIRS.half * 1.3, "#dcebe4");
  for (const p of PIECES) {
    if (!/^(house|tower|beacon)/.test(p.kind)) continue;
    pen.save(); pen.translate(x + p.x, z + p.z); pen.rotate(-p.yaw);
    pen.fillStyle = "rgba(16,40,62,0.4)"; pen.fillRect(-1.7, -1.5, 4, 3.8);
    pen.fillStyle = p.kind.startsWith("house") ? (p.seed > 0.5 ? "#e9dcb8" : "#d8cfae") : "#f4ecd2";
    if (p.kind.startsWith("house")) pen.fillRect(-1.9, -1.8, 3.8, 3.6); else disc(pen, 0, 0, 2.3);
    pen.restore();
  }
  // The shell over the temple, and its pearl.
  const s = x + SHELL.x;
  pen.fillStyle = "#f3e3d3"; pen.strokeStyle = "#a9826f"; pen.lineWidth = 0.5;
  pen.beginPath(); pen.moveTo(s - 9, z);
  for (let k = 0; k <= 8; k++) { const a = -1.15 + (k / 8) * 2.3; pen.lineTo(s - 9 + Math.cos(a) * 13, z + Math.sin(a) * 13); }
  pen.closePath(); pen.fill(); pen.stroke();
  for (let k = 1; k < 8; k++) { const a = -1.15 + (k / 8) * 2.3; way(pen, [[s - 9, z], [s - 9 + Math.cos(a) * 12.4, z + Math.sin(a) * 12.4]], 0.35, "#a9826f"); }
  pen.fillStyle = "#ffffff"; disc(pen, x + PEARL.x, z, 1.9);
}
/** What lies in each hall, where there is a drawing for it: a new one is an empty hall until then. */
const INSIDE: Record<string, ((pen: Pen) => void) | undefined> = {
  atlantis,
  // Lights in the dark, always the same ones.
  "glow-cavern": (pen) => {
    const h = WORLDS["glow-cavern"];
    for (let i = 0; i < 46; i++) {
      const a = i * 2.4, r = h.reach * 0.9 * Math.sqrt((i + 0.5) / 46), x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r, big = 0.6 + ((i * 7) % 5) * 0.2;
      pen.fillStyle = i % 3 ? "rgba(150,255,222,0.16)" : "rgba(214,176,255,0.18)"; disc(pen, x, z, big * 3.2);
      pen.fillStyle = i % 3 ? "#bdf7e2" : "#e2c8fb"; disc(pen, x, z, big);
    }
  },
  "the-deep": (pen) => {
    const line = [[TRENCH.a[0], TRENCH.a[2]], [TRENCH.b[0], TRENCH.b[2]]] as const;
    way(pen, line, TRENCH.r * 2, "#121f3f"); way(pen, line, TRENCH.r * 0.9, "#0a1228");
    // The wreck's two halves, and the vents' glow.
    for (const [w, long] of [[STERN, 9], [BOW, 8]] as const) {
      const p = at(w.u, w.v, 0);
      pen.save(); pen.translate(p.x, p.z); pen.rotate(Math.atan2(ALONG.z, ALONG.x) - w.turn);
      pen.fillStyle = "#a58a63"; pen.beginPath(); pen.ellipse(0, 0, long, 3, 0, 0, 7); pen.fill();
      pen.strokeStyle = "#5d4a32"; pen.lineWidth = 0.6; pen.stroke(); way(pen, [[-long * 0.8, 0], [long * 0.8, 0]], 0.5, "#5d4a32"); pen.restore();
    }
    for (const v of VENTS) { const p = at(v.u, v.v, 0); pen.fillStyle = "rgba(240,140,70,0.25)"; disc(pen, p.x, p.z, 3); pen.fillStyle = "#f0a060"; disc(pen, p.x, p.z, 1); }
  },
};

/** A hall's wall in plan, as it is at its widest: metres from its middle, all the way round. */
const ROUND = 120;
function wallOf(h: Hall): [number, number][] {
  const y = h.floor + (h.ceiling - h.floor) * 0.35, out: [number, number][] = [];
  for (let k = 0; k < ROUND; k++) {
    const a = (k / ROUND) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    let r = h.reach + 4;
    while (r > h.reach * 0.7 && inHall(h, h.x + c * r, y, h.z + s * r) < 0) r -= 0.5;
    out.push([h.x + c * r, h.z + s * r]);
  }
  return out;
}
const HALLS: readonly Hall[] = [...ROOMS, ...Object.values(WORLDS)];
let walls: [number, number][][] | null = null;

/** Every stretch of every passage and every hall, the deepest first, so what lies above covers what it crosses. */
type Piece = { y: number; draw: (pen: Pen) => void };
let pieces: Piece[] | null = null;
const WALL = 0.9;
function caves(): Piece[] {
  walls ??= HALLS.map(wallOf);
  const out: Piece[] = HALLS.map((h, k) => ({ y: h.floor, draw: (pen) => {
    const shape = () => { pen.beginPath(); walls![k]!.forEach(([x, z], i) => (i ? pen.lineTo(x, z) : pen.moveTo(x, z))); pen.closePath(); };
    const g = pen.createRadialGradient(h.x, h.z, h.reach * 0.55, h.x, h.z, h.reach), floor = WATER - h.floor, ceiling = WATER - h.ceiling;
    g.addColorStop(0, rgb(depthColor(floor))); g.addColorStop(1, rgb(depthColor(floor + (ceiling - floor) * 0.3)));
    shape(); pen.fillStyle = g; pen.fill(); pen.strokeStyle = INK; pen.lineWidth = WALL * 1.6; pen.lineJoin = "round"; pen.stroke();
    INSIDE[h.id]?.(pen);
  } }));
  for (const l of LINES) {
    const a = l.at, n = a.length / 4, nx = new Float64Array(n), nz = new Float64Array(n);
    let lx = 1, lz = 0;
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1) * 4, i1 = Math.min(n - 1, i + 1) * 4, dx = a[i1]! - a[i0]!, dz = a[i1 + 2]! - a[i0 + 2]!, len = Math.hypot(dx, dz);
      // Straight down it has no side of its own: it keeps the last.
      if (len > 0.4) { lx = -dz / len; lz = dx / len; }
      nx[i] = lx; nz[i] = lz;
    }
    for (let i = 0; i < n - 1; i++) {
      const k = i * 4, x = a[k]!, y = a[k + 1]!, z = a[k + 2]!, r = a[k + 3]!, x1 = a[k + 4]!, z1 = a[k + 6]!, r1 = a[k + 7]!;
      if (HALLS.some((h) => inHall(h, x, y, z) > 1)) continue;
      const quad = (pen: Pen, more: number) => {
        const q = r + more, q1 = r1 + more;
        pen.beginPath(); pen.moveTo(x + nx[i]! * q, z + nz[i]! * q); pen.lineTo(x1 + nx[i + 1]! * q1, z1 + nz[i + 1]! * q1); pen.lineTo(x1 - nx[i + 1]! * q1, z1 - nz[i + 1]! * q1); pen.lineTo(x - nx[i]! * q, z - nz[i]! * q); pen.fill();
      };
      const color = rgb(depthColor(WATER - y));
      out.push({ y, draw: (pen) => {
        pen.fillStyle = INK; quad(pen, WALL);
        pen.fillStyle = color; quad(pen, 0);
        // Over the seam to the next.
        pen.beginPath(); pen.arc(x1, z1, r1 * 0.97, 0, 7); pen.fill();
      } });
    }
  }
  return out.sort((a, b) => a.y - b.y);
}

function under(pen: Pen) {
  pieces ??= caves();
  for (const p of pieces) p.draw(pen);
  for (const m of MOUTHS) {
    pen.fillStyle = rgb(depthColor(20)); pen.strokeStyle = CREAM; pen.lineWidth = 1;
    pen.beginPath(); pen.arc(m.x, m.z, m.r, 0, 7); pen.fill(); pen.stroke();
    pen.strokeStyle = INK; pen.lineWidth = 0.6; pen.beginPath(); pen.arc(m.x, m.z, m.r + 0.9, 0, 7); pen.stroke();
  }
}

export function paint(pen: Pen, t: Tile, house: House): void {
  const size = span(t.level), x0 = t.ix * size, z0 = t.iz * size;
  pen.setTransform(1, 0, 0, 1, 0, 0);
  land(pen, t, x0, z0, house.bounds);
  pen.setTransform(t.level, 0, 0, t.level, -x0 * t.level, -z0 * t.level);
  if (t.layer === "under") return under(pen);
  made(pen, house);
  trees(pen, x0, z0, size, house.bounds);
  building(pen, house);
}
