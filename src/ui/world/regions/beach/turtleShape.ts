// A green sea turtle's mesh as plain arrays (no three.js), so its shape can be tested and its
// triangles counted. Metres for a turtle of 1 m straight carapace length; the head points along +x,
// up is +y, the right side +z; the origin is the middle of the shell, so the pose turns it there.
//
// One closed shell: a low, heart-shaped carapace domed a little ahead of its middle, its rim lifted
// over the neck, a thin lip, and the flatter pale plastron under it. A head lofted from the neck under
// the shell's front to a blunt snout ending in a horny beak, two eyes on its sides, two long front
// flippers (aerofoil paddles swept back), two short rounded rear flippers and a short tail. Every
// vertex carries its part (what the shader paints it as: the scutes, the plastron's plates, scaled
// skin, an eye, the beak), its limb with a weight (what the vertex shader turns about the limb's
// pivot: the stroke, the steering, the head's turn) and for the shell its plan coordinates, from
// which the shader lays out the scutes (Turtles.tsx).

/** Straight carapace length at scale 1 (an adult green turtle's is 0.8 to 1.2 m). */
export const LENGTH = 1;
/** How many turtles the drawing holds (its instanced mesh's capacity). */
export const TURTLES = 4;

/** What the shader paints a vertex as (`aPart`); neighbours on one surface have neighbouring ids, so nothing between them is painted as a third. */
export const PART = { carapace: 0, plastron: 1, skin: 2, beak: 3, eye: 4 } as const;
/** Which limb turns a vertex (`aLimb.x`); right is +z. */
export const LIMB = { none: 0, frontRight: 1, frontLeft: 2, rearRight: 3, rearLeft: 4, head: 5 } as const;

/** The pivots the vertex shader turns each limb about, by LIMB index (shoulders, hips, the neck's root). */
export const PIVOTS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [0.24, -0.025, 0.28], [0.24, -0.025, -0.28],
  [-0.32, -0.045, 0.19], [-0.32, -0.045, -0.19],
  [0.36, -0.03, 0],
];

/** The carapace's plan: half its length along x, half its width, and the dome's apex (plan x). */
export const CARAPACE = { half: 0.5, halfWidth: 0.39, apex: 0.06, height: 0.19 };
/** How far the plastron reaches below the shell's middle. */
export const PLASTRON_DEPTH = 0.15;
/** The shell's top above its middle and the lowest of the plastron below it: the body's half depth, roughly. */
export const TOP = CARAPACE.height + 0.012, BOTTOM = PLASTRON_DEPTH + 0.03;
/** The front flipper's span from the shoulder: the widest reach of the turtle. */
export const FLIPPER_SPAN = 0.52;

// Points round the shell, rings over the carapace (s from the apex to the rim) and under the plastron.
const AROUND = 40;
const TOP_S = [0.1, 0.22, 0.34, 0.46, 0.57, 0.67, 0.76, 0.84, 0.9, 0.95, 1];
const UNDER_S = [0.97, 0.88, 0.74, 0.56, 0.36, 0.16];
// The head: rings along it, points round each.
const HEAD_RINGS = 15, HEAD_AROUND = 18;
// Flippers: stations along the span, points round each aerofoil.
const FRONT_SPAN = 13, REAR_SPAN = 7, FOIL = 12;
const EYE_LAT = 6, EYE_LON = 10;
const TAIL_AROUND = 8, TAIL_RINGS = 3;

/** Triangles of the shell: two pole fans and the rings between (top rings, the lip, the plastron's). */
export const SHELL_TRIANGLES = AROUND * 2 + (TOP_S.length + 1 + UNDER_S.length - 1) * AROUND * 2;
export const HEAD_TRIANGLES = HEAD_AROUND * 2 + (HEAD_RINGS - 1) * HEAD_AROUND * 2;
const flipperTriangles = (span: number) => (span - 1) * FOIL * 2 + FOIL * 2;
export const FLIPPER_TRIANGLES = 2 * flipperTriangles(FRONT_SPAN) + 2 * flipperTriangles(REAR_SPAN);
export const EYE_TRIANGLES = EYE_LON * (EYE_LAT - 1) * 2;
export const TAIL_TRIANGLES = (TAIL_RINGS - 1) * TAIL_AROUND * 2 + TAIL_AROUND * 2;
/** Triangles of one turtle. */
export const TRIANGLES = SHELL_TRIANGLES + HEAD_TRIANGLES + FLIPPER_TRIANGLES + 2 * EYE_TRIANGLES + TAIL_TRIANGLES;

/** What the turtles cost at most: one instanced mesh, every turtle in view. The beach region (region.ts) adds it to its budget. */
export const TURTLES_BUDGET = { calls: 1, triangles: TURTLES * TRIANGLES, instances: TURTLES };

export type TurtleMesh = {
  positions: Float32Array; normals: Float32Array;
  /** Per vertex: PART. */
  part: Float32Array;
  /** Per vertex: LIMB and how much of the limb's turn it takes (0 at the root, 1 out on it). */
  limb: Float32Array;
  /** Per vertex: the shell's plan coordinates (x / half length, z / half width, s from apex to rim); zero elsewhere. */
  plan: Float32Array;
  indices: Uint16Array;
  parts: { name: string; start: number; count: number }[];
};

const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The carapace's rim in plan at angle a (0 ahead, π behind), at s = 1: broadest a little ahead of the middle, tapering behind. */
export function outline(a: number): [number, number] {
  const c = Math.cos(a);
  return [CARAPACE.half * c, CARAPACE.halfWidth * Math.sin(a) * (1 + 0.08 * c - 0.05 * Math.cos(2 * a)) * (1 - 0.1 * Math.max(0, -c) ** 3)];
}
/** The rim's height at angle a: lifted over the neck, a little lower behind. */
export const rimAt = (a: number) => 0.012 + 0.04 * Math.max(0, Math.cos(a)) ** 6 - 0.012 * Math.max(0, -Math.cos(a)) ** 4;
/** The carapace's height at plan fraction s from the apex (0) to the rim (1), at angle a. */
export const domeAt = (s: number, a: number) => 0.012 + (rimAt(a) - 0.012) * s ** 3 + CARAPACE.height * (1 - 0.1 * s * (1 - Math.cos(a)) / 2) * Math.pow(Math.max(0, 1 - s * s), 0.62);

// The head along t (0 inside the shell, 1 at the snout's tip): x, half width, half height, centre's height.
const headX = (t: number) => 0.33 + 0.37 * t;
const HEAD_FULL = 0.56;
const headTaper = (t: number) => (t <= HEAD_FULL ? 1 : Math.pow(Math.max(0, 1 - ((t - HEAD_FULL) / (1 - HEAD_FULL)) ** 2.4), 0.5));
export const headWidth = (t: number) => (0.062 + 0.014 * smoothstep(0.2, 0.55, t)) * headTaper(t);
export const headHeight = (t: number) => (0.048 + 0.016 * smoothstep(0.25, 0.55, t)) * headTaper(t) ** 0.8;
export const headMid = (t: number) => -0.03 + 0.045 * smoothstep(0.1, 0.8, t);
/** Where the eyes sit along the head, and their radius. */
export const EYE_T = 0.69, EYE_R = 0.0155;

class Builder {
  pos: number[] = []; part: number[] = []; limb: number[] = []; plan: number[] = []; idx: number[] = [];
  parts: { name: string; start: number; count: number }[] = [];
  private from = 0;
  v(x: number, y: number, z: number, part: number, limb = 0, w = 0, pu = 0, pv = 0, ps = 0): number {
    this.pos.push(x, y, z); this.part.push(part); this.limb.push(limb, w); this.plan.push(pu, pv, ps);
    return this.pos.length / 3 - 1;
  }
  t(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  /** Quads between two rings of the same length, closed round. */
  band(r0: readonly number[], r1: readonly number[]) {
    const n = r0.length;
    for (let j = 0; j < n; j++) { const k = (j + 1) % n; this.t(r0[j]!, r1[j]!, r1[k]!); this.t(r0[j]!, r1[k]!, r0[k]!); }
  }
  fan(pole: number, ring: readonly number[], reverse: boolean) {
    const n = ring.length;
    for (let j = 0; j < n; j++) { const k = (j + 1) % n; if (reverse) this.t(pole, ring[k]!, ring[j]!); else this.t(pole, ring[j]!, ring[k]!); }
  }
  /** Ends a named part, turning its triangles so they face away from its middle. */
  end(name: string) {
    const start = this.from, count = this.idx.length - start, p = this.pos, I = this.idx;
    let cx = 0, cy = 0, cz = 0;
    for (let i = start; i < start + count; i++) { cx += p[I[i]! * 3]!; cy += p[I[i]! * 3 + 1]!; cz += p[I[i]! * 3 + 2]!; }
    cx /= count; cy /= count; cz /= count;
    if (facing(p, I, start, count, cx, cy, cz) < 0) for (let i = start; i < start + count; i += 3) { const a = I[i + 1]!; I[i + 1] = I[i + 2]!; I[i + 2] = a; }
    this.parts.push({ name, start, count });
    this.from = this.idx.length;
  }
}

/** How much a run of triangles faces away from (cx, cy, cz): positive when outwards. */
export function facing(p: ArrayLike<number>, I: ArrayLike<number>, start: number, count: number, cx: number, cy: number, cz: number): number {
  let out = 0;
  for (let i = start; i < start + count; i += 3) {
    const a = I[i]! * 3, b = I[i + 1]! * 3, c = I[i + 2]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!, wx = p[c]! - p[a]!, wy = p[c + 1]! - p[a + 1]!, wz = p[c + 2]! - p[a + 2]!;
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    out += nx * ((p[a]! + p[b]! + p[c]!) / 3 - cx) + ny * ((p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3 - cy) + nz * ((p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3 - cz);
  }
  return out;
}

function shell(b: Builder) {
  const { half, halfWidth, apex } = CARAPACE;
  const ring = (s: number, under: boolean, y: (a: number) => number, scale = 1) => {
    const r: number[] = [];
    for (let j = 0; j < AROUND; j++) {
      const a = (j / AROUND) * Math.PI * 2, [ox, oz] = outline(a);
      const cx = under ? 0.02 : apex;
      const x = cx * (1 - s) + ox * scale * s, z = oz * scale * s;
      r.push(b.v(x, y(a), z, under ? PART.plastron : PART.carapace, 0, 0, x / half, z / halfWidth, under ? -s : s));
    }
    return r;
  };
  const top = b.v(apex, domeAt(0, 0), 0, PART.carapace, 0, 0, apex / half, 0, 0);
  const rings = TOP_S.map((s) => ring(s, false, (a) => domeAt(s, a)));
  // The lip: the rim's thin edge, turning under.
  rings.push(ring(1, false, (a) => rimAt(a) - 0.028));
  // The plastron: smaller than the carapace, flatter, its middle deepest.
  const plastron = (s: number) => (a: number) => rimAt(a) - 0.05 - (PLASTRON_DEPTH - 0.05 + rimAt(a) * 0.2) * Math.pow(Math.max(0, 1 - s * s), 0.45);
  for (const s of UNDER_S) rings.push(ring(s, true, plastron(s), 0.9));
  const bottom = b.v(0.02, plastron(0)(Math.PI / 2), 0, PART.plastron, 0, 0, 0.04, 0, 0);
  b.fan(top, rings[0]!, false);
  for (let i = 0; i + 1 < rings.length; i++) b.band(rings[i]!, rings[i + 1]!);
  b.fan(bottom, rings[rings.length - 1]!, true);
  b.end("shell");
}

function head(b: Builder) {
  const rings: number[][] = [];
  for (let i = 0; i < HEAD_RINGS; i++) {
    const t = (i + 0.5) / HEAD_RINGS * 0.985, r: number[] = [];
    const w = headWidth(t), h = headHeight(t), y0 = headMid(t);
    const weight = smoothstep(0.08, 0.45, t);
    for (let j = 0; j < HEAD_AROUND; j++) {
      const a = (j / HEAD_AROUND) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      // Flatter under the jaw than over the crown; the upper beak overhangs the lower one a little.
      const below = s < 0;
      let x = headX(t);
      if (t > 0.82 && below) x -= 0.012 * smoothstep(0.82, 1, t);
      const y = y0 + (below ? 0.78 * h * s : h * s * (1 + 0.08 * c * c));
      const beak = t > 0.9 || (t > 0.8 && below && Math.abs(c) < 0.8);
      r.push(b.v(x, y, w * c * (below ? 1 : 1 - 0.1 * s * s), beak ? PART.beak : PART.skin, LIMB.head, weight));
    }
    rings.push(r);
  }
  const back = b.v(headX(0), headMid(0), 0, PART.skin, LIMB.head, 0);
  const tip = b.v(headX(1) - 0.004, headMid(1) - 0.004, 0, PART.beak, LIMB.head, 1);
  b.fan(back, rings[0]!, false);
  for (let i = 0; i + 1 < rings.length; i++) b.band(rings[i]!, rings[i + 1]!);
  b.fan(tip, rings[rings.length - 1]!, true);
  b.end("head");
}

/** An eye on the head's `side` (+1 right): a small dark sphere, half sunk into the head's flank. */
function eye(b: Builder, side: number) {
  const t = EYE_T, w = headWidth(t), h = headHeight(t), y0 = headMid(t), up = 0.42;
  const cy = y0 + h * Math.sin(up), cz = side * w * Math.cos(up) * (1 - 0.1 * Math.sin(up) ** 2) * 0.93, cx = headX(t);
  const rings: number[][] = [];
  for (let i = 1; i < EYE_LAT; i++) {
    const th = (i / EYE_LAT) * Math.PI, r: number[] = [];
    for (let j = 0; j < EYE_LON; j++) {
      const ph = (j / EYE_LON) * Math.PI * 2;
      // The sphere's axis points out of the head's side (z), a little flattened.
      r.push(b.v(cx + EYE_R * Math.sin(th) * Math.cos(ph), cy + EYE_R * 0.85 * Math.sin(th) * Math.sin(ph), cz + side * EYE_R * 0.8 * Math.cos(th), PART.eye, LIMB.head, 1));
    }
    rings.push(r);
  }
  const outer = b.v(cx, cy, cz + side * EYE_R * 0.8, PART.eye, LIMB.head, 1), inner = b.v(cx, cy, cz - side * EYE_R * 0.8, PART.eye, LIMB.head, 1);
  b.fan(outer, rings[0]!, false);
  for (let i = 0; i + 1 < rings.length; i++) b.band(rings[i]!, rings[i + 1]!);
  b.fan(inner, rings[rings.length - 1]!, true);
  b.end(side > 0 ? "eye right" : "eye left");
}

/**
 * A flipper lofted as an aerofoil along a swept spine from its pivot: `spine(t)` the offset from
 * the pivot (right side), `chord(t)` and `thick(t)` its section, leading edge forward.
 */
function flipper(b: Builder, name: string, limb: number, side: number, stations: number, spine: (t: number) => [number, number, number], chord: (t: number) => number, thick: (t: number) => number, rootWeight: number) {
  const [px, py, pz] = PIVOTS[limb]!;
  const rings: number[][] = [];
  for (let i = 0; i < stations; i++) {
    const t = i / (stations - 1) * 0.97, [sx, sy, sz] = spine(t);
    // The spine's direction in plan; the chord runs across it, its leading edge towards +x.
    const [ax, , az] = spine(Math.max(0, t - 0.02)), [bx, , bz] = spine(Math.min(1, t + 0.02));
    let dx = bx - ax, dz = bz - az;
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    let cx = dz, cz = -dx;
    if (cx < 0) { cx = -cx; cz = -cz; }
    const c = chord(t), th = thick(t), w = smoothstep(0, rootWeight, t), r: number[] = [];
    for (let j = 0; j < FOIL; j++) {
      const a = (j / FOIL) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      // Leading edge at ca = 1, rounder and thicker; the trailing edge thin.
      const along = c * (0.5 * ca - 0.12), across = th * 0.5 * sa * (0.55 + 0.45 * ca) * (ca > 0 ? 1 : 0.7 + 0.3 * (1 + ca));
      const x = px + sx + cx * along, y = py + sy + across, z = pz + side * (sz + cz * along);
      r.push(b.v(x, y, z, PART.skin, limb, w));
    }
    rings.push(r);
  }
  const [rx, ry, rz] = spine(0), [tx, ty, tz] = spine(1);
  const root = b.v(px + rx, py + ry, pz + side * rz, PART.skin, limb, 0);
  const tip = b.v(px + tx, py + ty, pz + side * tz, PART.skin, limb, 1);
  b.fan(root, rings[0]!, false);
  for (let i = 0; i + 1 < rings.length; i++) b.band(rings[i]!, rings[i + 1]!);
  b.fan(tip, rings[rings.length - 1]!, true);
  b.end(name);
}

function tail(b: Builder) {
  const rings: number[][] = [];
  for (let i = 0; i < TAIL_RINGS; i++) {
    const t = i / (TAIL_RINGS - 1), x = -0.4 - 0.15 * t, y = -0.045 - 0.012 * t, r0 = 0.036 * (1 - 0.75 * t), ring: number[] = [];
    for (let j = 0; j < TAIL_AROUND; j++) {
      const a = (j / TAIL_AROUND) * Math.PI * 2;
      ring.push(b.v(x, y + r0 * 0.7 * Math.sin(a), r0 * Math.cos(a), PART.skin));
    }
    rings.push(ring);
  }
  const root = b.v(-0.38, -0.045, 0, PART.skin), tip = b.v(-0.575, -0.06, 0, PART.skin);
  b.fan(root, rings[0]!, false);
  for (let i = 0; i + 1 < rings.length; i++) b.band(rings[i]!, rings[i + 1]!);
  b.fan(tip, rings[rings.length - 1]!, true);
  b.end("tail");
}

/** The front flipper's spine (right side): out from the shoulder, sweeping back and a little down. */
export const frontSpine = (t: number): [number, number, number] => [-0.34 * Math.pow(t, 1.5) * FLIPPER_SPAN / 0.52, -0.035 * t, FLIPPER_SPAN * t];
const frontChord = (t: number) => 0.11 + 0.27 * t - 0.355 * t * t;
const frontThick = (t: number) => 0.038 * (1 - t) + 0.006;
const rearSpine = (t: number): [number, number, number] => [-0.15 * t, -0.012 * t, 0.16 * t];
const rearChord = (t: number) => 0.075 + 0.16 * t - 0.175 * t * t;
const rearThick = (t: number) => 0.028 * (1 - t) + 0.01;

/** One turtle, built once. */
export function buildTurtle(): TurtleMesh {
  const b = new Builder();
  shell(b);
  head(b);
  eye(b, 1); eye(b, -1);
  flipper(b, "front flipper right", LIMB.frontRight, 1, FRONT_SPAN, frontSpine, frontChord, frontThick, 0.16);
  flipper(b, "front flipper left", LIMB.frontLeft, -1, FRONT_SPAN, frontSpine, frontChord, frontThick, 0.16);
  flipper(b, "rear flipper right", LIMB.rearRight, 1, REAR_SPAN, rearSpine, rearChord, rearThick, 0.3);
  flipper(b, "rear flipper left", LIMB.rearLeft, -1, REAR_SPAN, rearSpine, rearChord, rearThick, 0.3);
  tail(b);
  const positions = new Float32Array(b.pos), indices = new Uint16Array(b.idx);
  // Smooth normals: each vertex the area-weighted sum of its faces' normals.
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * 3, c1 = indices[i + 1]! * 3, c2 = indices[i + 2]! * 3;
    const ux = positions[c1]! - positions[a]!, uy = positions[c1 + 1]! - positions[a + 1]!, uz = positions[c1 + 2]! - positions[a + 2]!;
    const wx = positions[c2]! - positions[a]!, wy = positions[c2 + 1]! - positions[a + 1]!, wz = positions[c2 + 2]! - positions[a + 2]!;
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    for (const k of [a, c1, c2]) { normals[k] = normals[k]! + nx; normals[k + 1] = normals[k + 1]! + ny; normals[k + 2] = normals[k + 2]! + nz; }
  }
  for (let k = 0; k < normals.length; k += 3) {
    const l = Math.hypot(normals[k]!, normals[k + 1]!, normals[k + 2]!) || 1;
    normals[k] = normals[k]! / l; normals[k + 1] = normals[k + 1]! / l; normals[k + 2] = normals[k + 2]! / l;
  }
  return { positions, normals, part: new Float32Array(b.part), limb: new Float32Array(b.limb), plan: new Float32Array(b.plan), indices, parts: b.parts };
}
