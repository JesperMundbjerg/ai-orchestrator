// A bottlenose dolphin's mesh as plain arrays (no three.js), so its shape can be tested and its
// triangles counted. Metres; the nose points along +x, up is +y, the right flank +z; the origin is
// near the centre of mass, so the pose turns it about the right place.
//
// One body lofted from cross-sections (rostrum, the crease, the melon, the full girth, the
// laterally flattened peduncle), and the fins lofted as thin aerofoils: a falcate dorsal fin, two
// pectoral flippers and the two flukes with their median notch. The eyes are small dark lenses.
// Colours are countershaded (dark cape, grey flanks, pale belly and lower jaw) in linear space.
// The tail beat bends this rest shape in the vertex shader (Dolphins.tsx, `flexAt` below).

/** Nose to fluke notch. */
export const LENGTH = 2.6;
/** Where the rostrum's tip is on x. */
export const NOSE_X = 1.05;
/** The blowhole, on the top of the head (x, y). */
export const BLOWHOLE = { x: NOSE_X - 0.17 * LENGTH, y: 0.2 };
/** Half the body's greatest depth: under the surface means the back is under it too. */
export const HALF_DEPTH = 0.25;

// Rings along the body and points round each ring.
const RINGS = 56, AROUND = 24;
// Chord points per aerofoil side and stations along each fin's span.
const CHORD = 8, SPAN = 9;
const EYE_LAT = 6, EYE_LON = 10;
const FINS = 5;

export const BODY_TRIANGLES = (RINGS - 1) * AROUND * 2 + AROUND * 2;
export const FIN_TRIANGLES = (SPAN - 1) * (CHORD * 2 - 2) * 2;
export const EYE_TRIANGLES = EYE_LON * (EYE_LAT - 1) * 2;
/** Triangles of one dolphin. */
export const TRIANGLES = BODY_TRIANGLES + FINS * FIN_TRIANGLES + 2 * EYE_TRIANGLES;

// The body's sections along s (0 at the rostrum's tip, 1 at the fluke notch): the radius above the
// section's centre, below it, the half width, and the centre's height.
const S = [0, 0.015, 0.045, 0.07, 0.085, 0.11, 0.15, 0.2, 0.28, 0.38, 0.48, 0.58, 0.68, 0.78, 0.86, 0.93, 0.965, 1];
const TOP = [0.006, 0.026, 0.036, 0.046, 0.085, 0.13, 0.17, 0.205, 0.235, 0.25, 0.245, 0.222, 0.176, 0.125, 0.085, 0.045, 0.024, 0.004];
const BOTTOM = [0.006, 0.026, 0.04, 0.05, 0.06, 0.082, 0.112, 0.15, 0.2, 0.232, 0.225, 0.192, 0.145, 0.1, 0.066, 0.034, 0.019, 0.004];
const WIDE = [0.006, 0.03, 0.045, 0.058, 0.075, 0.1, 0.13, 0.162, 0.195, 0.215, 0.205, 0.17, 0.12, 0.07, 0.04, 0.03, 0.025, 0.004];
const MID = [-0.022, -0.022, -0.026, -0.03, -0.02, 0, 0.01, 0.012, 0.012, 0.015, 0.015, 0.01, 0.01, 0.005, 0, 0, 0, 0];

/** Monotone cubic interpolation (no overshoot between the sections). */
export function pchip(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let i = 0;
  while (x > xs[i + 1]!) i++;
  const slope = (k: number) => {
    if (k === 0 || k === n - 1) return 0;
    const a = (ys[k]! - ys[k - 1]!) / (xs[k]! - xs[k - 1]!), b = (ys[k + 1]! - ys[k]!) / (xs[k + 1]! - xs[k]!);
    if (a * b <= 0) return 0;
    const wa = 2 * (xs[k + 1]! - xs[k]!) + (xs[k]! - xs[k - 1]!), wb = (xs[k + 1]! - xs[k]!) + 2 * (xs[k]! - xs[k - 1]!);
    return (wa + wb) / (wa / a + wb / b);
  };
  const h = xs[i + 1]! - xs[i]!, t = (x - xs[i]!) / h, m0 = slope(i) * h, m1 = slope(i + 1) * h;
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i]! + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * ys[i + 1]! + (t3 - t2) * m1;
}

export type Section = { top: number; bottom: number; wide: number; mid: number };
/** The body's cross-section at s. */
export function section(s: number, out: Section = { top: 0, bottom: 0, wide: 0, mid: 0 }): Section {
  out.top = pchip(S, TOP, s); out.bottom = pchip(S, BOTTOM, s); out.wide = pchip(S, WIDE, s); out.mid = pchip(S, MID, s);
  return out;
}
export const xAt = (s: number) => NOSE_X - s * LENGTH;
export const sAt = (x: number) => (NOSE_X - x) / LENGTH;

// --- the tail beat -------------------------------------------------------------------------------
// The same maths as the vertex shader in Dolphins.tsx: a wave travelling tailwards whose height
// grows from a small heave at the head to its most at the flukes.

/** Wave number of the body wave, per metre from the nose. */
export const WAVE = (2 * Math.PI) / (1.1 * LENGTH);
/** How much of the beat's height reaches a point `u` metres behind the nose. */
export function envelope(u: number): number {
  const t = Math.min(1, Math.max(0, (u - 0.7) / 1.95));
  return 0.06 + 0.94 * Math.pow(t, 1.6);
}
/** Half the body's length either side of the origin, for the arch. */
const HALF = LENGTH / 2;
/**
 * The centreline's lift at `u` metres behind the nose, for a beat at `phase` of height `amp`, with
 * the body arched by `arch` (m: the ends lower than the middle, as when rolling through the surface
 * to breathe or over the top of a leap; negative bows it the other way).
 */
export const lift = (u: number, phase: number, amp: number, arch = 0) =>
  amp * envelope(u) * Math.sin(phase - WAVE * u) - arch * ((u - NOSE_X) / HALF) ** 2;

/** A rest-shape point bent by the beat (as the shader bends it), written into `out` as [x, y, z]. */
export function flexAt(x: number, y: number, z: number, phase: number, amp: number, out: number[], arch = 0): number[] {
  const u = NOSE_X - x, e = 0.02;
  const dydu = (lift(u + e, phase, amp, arch) - lift(u - e, phase, amp, arch)) / (2 * e);
  const th = Math.atan(-dydu), c = Math.cos(th), s = Math.sin(th);
  out[0] = x - y * s; out[1] = lift(u, phase, amp, arch) + y * c; out[2] = z;
  return out;
}

// --- colour ----------------------------------------------------------------------------------------
const lin = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => Math.pow(v / 255, 2.2));
const CAPE = lin(0x535b63), FLANK = lin(0x8b949b), BELLY = lin(0xebe7e1), FIN = lin(0x5a6168), EYE = lin(0x101214);
const mix = (a: number[], b: number[], t: number) => [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t);
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The skin's colour at s, at height `up` (-1 belly to 1 back) round the section. */
export function skin(s: number, up: number): number[] {
  // The pale belly reaches up the flank in a soft wave, higher behind the flipper, and covers the lower jaw.
  const line = -0.25 + 0.16 * Math.sin(s * 15 + 0.6) - (s < 0.09 ? 0.2 : 0) - 0.12 * smooth(0.3, 0.5, s) * smooth(0.75, 0.6, s);
  const pale = smooth(line + 0.18, line - 0.22, up);
  // The darker cape along the back, from the melon past the dorsal fin.
  const cape = smooth(0.25, 0.75, up) * smooth(0.05, 0.16, s) * smooth(0.92, 0.7, s);
  let c = mix(FLANK, CAPE, cape);
  // A faint dark streak from the eye towards the flipper.
  const streak = Math.exp(-(((s - 0.19) / 0.06) ** 2)) * Math.exp(-(((up + 0.05 - (s - 0.13) * 1.2) / 0.12) ** 2));
  c = mix(c, CAPE, 0.45 * streak);
  // The blowhole: a small dark crescent on top of the head.
  const hole = Math.exp(-(((s - 0.17) / 0.008) ** 2)) * smooth(0.93, 0.99, up);
  c = mix(c, EYE, 0.8 * hole);
  return mix(c, BELLY, pale);
}

// --- building --------------------------------------------------------------------------------------
export type Part = { name: string; /** First index and number of indices. */ start: number; count: number };
export type DolphinMesh = { positions: Float32Array; normals: Float32Array; colors: Float32Array; indices: Uint16Array; parts: Part[] };

class Builder {
  p: number[] = []; c: number[] = []; i: number[] = []; parts: Part[] = [];
  /** Name what is built from here on. */
  part(name: string) {
    const last = this.parts[this.parts.length - 1];
    if (last) last.count = this.i.length - last.start;
    this.parts.push({ name, start: this.i.length, count: 0 });
  }
  done() { this.part("end"); this.parts.pop(); }
  vertex(x: number, y: number, z: number, col: number[]): number {
    this.p.push(x, y, z); this.c.push(col[0]!, col[1]!, col[2]!);
    return this.p.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) { this.i.push(a, b, c); }
  /** Quads between consecutive rings of `n` points starting at `a` and `b` (closed round); `flip` turns them the other way out. */
  band(a: number, b: number, n: number, flip = false) {
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      if (flip) { this.tri(a + k, b + k1, b + k); this.tri(a + k, a + k1, b + k1); }
      else { this.tri(a + k, b + k, b + k1); this.tri(a + k, b + k1, a + k1); }
    }
  }
}

function body(b: Builder) {
  b.part("body");
  const sec = section(0);
  const first = b.p.length / 3;
  for (let r = 0; r < RINGS; r++) {
    // Closer rings at the head, where the shape changes fastest.
    const t = r / (RINGS - 1), s = 0.0015 + (0.9985 - 0.0015) * (t < 0.3 ? Math.pow(t / 0.3, 1.5) * 0.3 * 0.75 : 0.225 + (t - 0.3) / 0.7 * 0.775);
    section(s, sec);
    const x = xAt(s);
    for (let k = 0; k < AROUND; k++) {
      const a = (k / AROUND) * Math.PI * 2, up = Math.sin(a), side = Math.cos(a);
      // A slightly squared section: fuller flanks than an ellipse.
      const sq = Math.sign(up) * Math.pow(Math.abs(up), 0.9), sw = Math.sign(side) * Math.pow(Math.abs(side), 0.85);
      b.vertex(x, sec.mid + (up > 0 ? sec.top : sec.bottom) * sq, sec.wide * sw, skin(s, up));
    }
  }
  // Close both ends with a point each.
  const nose = b.vertex(NOSE_X + 0.004, MID[0]!, 0, skin(0, 0)), tail = b.vertex(xAt(1) - 0.004, 0, 0, skin(1, 0));
  for (let r = 0; r < RINGS - 1; r++) b.band(first + r * AROUND, first + (r + 1) * AROUND, AROUND, true);
  const last = first + (RINGS - 1) * AROUND;
  for (let k = 0; k < AROUND; k++) {
    const k1 = (k + 1) % AROUND;
    b.tri(nose, first + k1, first + k);
    b.tri(tail, last + k1, last + k);
  }
}

type Vec = [number, number, number];
/** A fin lofted along its span: at each station h (0 root, 1 tip) its leading and trailing edge points, half thickness and the plane's normal. */
function fin(b: Builder, station: (h: number) => { le: Vec; te: Vec; half: number }, normal: Vec, col: (h: number, side: number) => number[]) {
  const first = b.p.length / 3, ring = CHORD * 2 - 2;
  for (let j = 0; j < SPAN; j++) {
    const h = j / (SPAN - 1), { le, te, half } = station(h);
    for (let k = 0; k < ring; k++) {
      // Round the aerofoil: along the upper side from the leading edge to the trailing edge, back along the lower.
      const upper = k < CHORD, q = upper ? k / (CHORD - 1) : (ring - k) / (CHORD - 1);
      const u = 0.5 - 0.5 * Math.cos(q * Math.PI);
      const thick = half * 2.6 * Math.sqrt(u) * (1 - u) * (upper ? 1 : -1);
      b.vertex(le[0]! + (te[0]! - le[0]!) * u + normal[0]! * thick, le[1]! + (te[1]! - le[1]!) * u + normal[1]! * thick, le[2]! + (te[2]! - le[2]!) * u + normal[2]! * thick, col(h, upper ? 1 : -1));
    }
  }
  // Outward on the upper side is +normal: turn the bands so they face that way (a mirrored fin is wound the other way).
  const root = station(0), tip = station(0.5);
  const sp = [0, 1, 2].map((k) => tip.le[k]! - root.le[k]!), c = [0, 1, 2].map((k) => root.te[k]! - root.le[k]!);
  const facing = (sp[1]! * c[2]! - sp[2]! * c[1]!) * normal[0]! + (sp[2]! * c[0]! - sp[0]! * c[2]!) * normal[1]! + (sp[0]! * c[1]! - sp[1]! * c[0]!) * normal[2]!;
  for (let j = 0; j < SPAN - 1; j++) b.band(first + j * ring, first + (j + 1) * ring, ring, facing < 0);
}

function fins(b: Builder) {
  const sec = section(0);
  const topAt = (x: number) => { section(sAt(x), sec); return sec.mid + sec.top; };
  // Dorsal fin: falcate, swept back, its root sunk a little into the back.
  const dle = xAt(0.43), dte = xAt(0.6);
  b.part("dorsal");
  fin(b, (h) => {
    const lx = dle - 0.41 * Math.pow(h, 1.6), tx = dte + 0.03 * h + 0.085 * Math.sin(Math.PI * h) * (1 - h * 0.3);
    const tip = h > 0.97 ? (h - 0.97) / 0.03 : 0;
    const ly = topAt(dle) * (1 - h) + topAt(-0.48) * h - 0.035 * (1 - h) + 0.29 * h, ty = topAt(dte) * (1 - h) + topAt(-0.48) * h - 0.035 * (1 - h) + 0.29 * h;
    const m = (lx + tx) / 2;
    return { le: [lx + (m - lx) * tip, ly, 0], te: [tx + (m - tx) * tip, ty - 0.012 * h, 0], half: 0.034 * (1 - h) + 0.003 };
  }, [0, 0, 1], () => FIN);
  // Pectoral flippers: low on the flanks behind the head, swept back and down.
  for (const side of [1, -1]) {
    const s0 = 0.278;
    section(s0, sec);
    const root: Vec = [xAt(s0), sec.mid - sec.bottom * 0.4, side * sec.wide * 0.7];
    const d: Vec = [-0.5, -0.5, side * 0.71];
    const span = 0.36;
    b.part(`flipper ${side > 0 ? "right" : "left"}`);
    fin(b, (h) => {
      const chord = 0.15 * Math.sqrt(Math.max(0, 1 - Math.pow(h, 2.4))) + 0.006;
      const mx = root[0] + d[0] * span * h - 0.05 * h * h, my = root[1] + d[1] * span * h, mz = root[2] + d[2] * span * h;
      return { le: [mx + chord * 0.4, my, mz], te: [mx - chord * 0.6, my, mz], half: 0.028 * (1 - h) + 0.003 };
      // The flipper's plane holds its span and the body's length; its upper side faces up and out.
    }, [0, side * d[2] / 0.866, -side * d[1] / 0.866], (h, up) => (up > 0 ? FIN : mix(FIN, FLANK, 0.5)));
    // Flukes: flat, crescent-swept, meeting at a notch on the midline.
    b.part(`fluke ${side > 0 ? "right" : "left"}`);
    fin(b, (h) => {
      const lx = xAt(0.9) - 0.34 * Math.pow(h, 1.5), tx = xAt(1) + 0.012 - 0.17 * Math.pow(h, 2.6);
      const z = side * 0.33 * Math.pow(h, 0.95);
      const m = (lx + tx) / 2, tip = h > 0.95 ? (h - 0.95) / 0.05 : 0;
      return { le: [lx + (m - lx) * tip, 0, z], te: [tx + (m - tx) * tip, 0, z * 1.02], half: 0.03 * (1 - h) + 0.003 };
    }, [0, 1, 0], (h, up) => (up > 0 ? FIN : mix(FIN, FLANK, 0.6)));
  }
}

function eyes(b: Builder) {
  const s = 0.142, sec = section(s), x = xAt(s), y = sec.mid + 0.012;
  b.part("eyes");
  for (const side of [1, -1]) {
    const z = side * (sec.wide * 0.93), r = 0.012, first = b.p.length / 3;
    for (let i = 0; i < EYE_LAT; i++) {
      const v = (i / (EYE_LAT - 1)) * Math.PI;
      for (let j = 0; j < EYE_LON; j++) {
        const a = (j / EYE_LON) * Math.PI * 2;
        b.vertex(x + r * 1.3 * Math.sin(v) * Math.cos(a), y + r * Math.sin(v) * Math.sin(a), z + side * r * 0.6 * Math.cos(v), EYE);
      }
    }
    for (let i = 0; i < EYE_LAT - 1; i++) b.band(first + i * EYE_LON, first + (i + 1) * EYE_LON, EYE_LON, side < 0);
  }
}

/** Smooth normals from the triangles' areas. */
function normalsOf(p: Float32Array, idx: Uint16Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] = n[k]! + nx; n[k + 1] = n[k + 1]! + ny; n[k + 2] = n[k + 2]! + nz; }
  }
  for (let k = 0; k < n.length; k += 3) {
    const l = Math.hypot(n[k]!, n[k + 1]!, n[k + 2]!) || 1;
    n[k] = n[k]! / l; n[k + 1] = n[k + 1]! / l; n[k + 2] = n[k + 2]! / l;
  }
  return n;
}

/** The whole dolphin, built once. */
export function buildDolphin(): DolphinMesh {
  const b = new Builder();
  body(b); fins(b); eyes(b); b.done();
  const positions = new Float32Array(b.p), indices = new Uint16Array(b.i);
  return { positions, normals: normalsOf(positions, indices), colors: new Float32Array(b.c), indices, parts: b.parts };
}
