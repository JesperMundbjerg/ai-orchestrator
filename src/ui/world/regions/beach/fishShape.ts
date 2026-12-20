// A reef fish's shape from its species' form (fish.ts): a lofted body with volume from every angle
// (egg-shaped sections along a profile that swells behind the head and narrows to the tail stalk),
// the tail fin, dorsal and anal fins, pectoral and pelvic fins (thin, two-faced, thickest at their
// roots), and eyes standing slightly proud. One length long, nose to +x, back to +y. Each vertex
// carries `aFish` (u: 0 at the tail's tip to 1 at the nose; v: −1 belly to 1 back on the body, across
// a fin's span on the fins; e: 0 at a fin's root to 1 at its edge) and `aPart` (0 body, 1 fin, 2 eye,
// 3 pectoral), which fishMaterial.ts patterns and moves by.
import { BufferGeometry, Float32BufferAttribute, Vector3 } from "three";
import type { Form } from "./fish.ts";

/** Built triangles: positions, normals and the two pattern attributes. */
class Mesh {
  p: number[] = []; n: number[] = []; f: number[] = []; part: number[] = [];
  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, e: number, part: number) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.f.push(u, v, e); this.part.push(part);
  }
}
type V = { x: number; y: number; z: number; u: number; v: number; e: number };

/** The body's half-height at s (0 tail base, 1 nose), in body lengths. */
export function bodyHeight(form: Form, s: number): number {
  if (s >= 1) return 0;
  if (s < form.peak) return form.depth * (form.peduncle + (1 - form.peduncle) * Math.pow(Math.sin((Math.PI / 2) * (s / form.peak)), 0.9));
  return form.depth * Math.sqrt(Math.max(0, 1 - Math.pow((s - form.peak) / (1 - form.peak), form.snout)));
}
/** The body's half-width at s. */
export function bodyWidth(form: Form, s: number): number {
  if (s >= 1) return 0;
  const ped = 0.35;
  if (s < form.peak) return form.width * (ped + (1 - ped) * Math.pow(Math.sin((Math.PI / 2) * (s / form.peak)), 0.8));
  return form.width * Math.sqrt(Math.max(0, 1 - Math.pow((s - form.peak) / (1 - form.peak), form.snout * 1.3)));
}
/** x of the body at s. */
const bodyX = (form: Form, s: number) => -0.5 + form.caudalLen + s * (1 - form.caudalLen);
/** A point on the body's section at s, angle a (0 at the side, π/2 the back): egg-shaped, fullest a little above the middle. */
function section(form: Form, s: number, a: number) {
  const h = bodyHeight(form, s), w = bodyWidth(form, s), sa = Math.sin(a), ca = Math.cos(a);
  const y = h * Math.sign(sa) * Math.pow(Math.abs(sa), 0.9);
  const z = w * Math.sign(ca) * Math.pow(Math.abs(ca), 0.75) * (1 - 0.12 * sa);
  return { x: bodyX(form, s), y, z };
}

function body(m: Mesh, form: Form) {
  const R = form.rings, S = form.segments;
  // Rings from the tail's base to just short of the nose, closer together towards the head.
  const ring = (j: number) => 1 - Math.pow(1 - j / R, 1.25);
  const pos: { x: number; y: number; z: number; v: number; u: number }[][] = [];
  for (let j = 0; j < R; j++) {
    const s = Math.min(0.985, ring(j)), row = [];
    for (let k = 0; k < S; k++) {
      const a = (k / S) * Math.PI * 2, q = section(form, s, a);
      row.push({ ...q, v: Math.sin(a), u: q.x + 0.5 });
    }
    pos.push(row);
  }
  const nose = { x: 0.5, y: -form.depth * 0.04, z: 0, v: 0, u: 1 };
  const tail = { x: bodyX(form, 0) - 0.004, y: 0, z: 0, v: 0, u: bodyX(form, 0) + 0.5 };
  // Smooth normals: summed face normals per shared point.
  const nrm = pos.map((row) => row.map(() => new Vector3()));
  const noseN = new Vector3(), tailN = new Vector3();
  const tris: [any, Vector3, any, Vector3, any, Vector3][] = [];
  const face = (a: any, na: Vector3, b: any, nb: Vector3, c: any, nc: Vector3) => {
    const e1 = new Vector3(b.x - a.x, b.y - a.y, b.z - a.z), e2 = new Vector3(c.x - a.x, c.y - a.y, c.z - a.z);
    const fn = e1.cross(e2);
    na.add(fn); nb.add(fn); nc.add(fn);
    tris.push([a, na, b, nb, c, nc]);
  };
  for (let j = 0; j < R - 1; j++) for (let k = 0; k < S; k++) {
    const k2 = (k + 1) % S;
    const a = pos[j]![k]!, b = pos[j + 1]![k]!, c = pos[j + 1]![k2]!, d = pos[j]![k2]!;
    face(a, nrm[j]![k]!, b, nrm[j + 1]![k]!, c, nrm[j + 1]![k2]!);
    face(a, nrm[j]![k]!, c, nrm[j + 1]![k2]!, d, nrm[j]![k2]!);
  }
  for (let k = 0; k < S; k++) {
    const k2 = (k + 1) % S;
    face(pos[R - 1]![k2]!, nrm[R - 1]![k2]!, pos[R - 1]![k]!, nrm[R - 1]![k]!, nose, noseN);
    face(pos[0]![k]!, nrm[0]![k]!, pos[0]![k2]!, nrm[0]![k2]!, tail, tailN);
  }
  for (const [a, na, b, nb, c, nc] of tris) for (const [q, n] of [[a, na], [b, nb], [c, nc]] as const) {
    const l = n.length() || 1;
    m.vert(q.x, q.y, q.z, n.x / l, n.y / l, n.z / l, q.u, q.v, 0, 0);
  }
}

/**
 * A thin fin over a grid of points `at(r, c)` (r 0 root to 1 edge, c across), two-faced: the faces
 * stand apart by `thick(r)` along `side` (thickest at the root), so it has a little body edge-on too.
 */
function fin(m: Mesh, rows: number, cols: number, at: (r: number, c: number) => V, side: Vector3, thick: (r: number) => number, part: number) {
  const grid: V[][] = [];
  for (let i = 0; i <= rows; i++) { const row = []; for (let j = 0; j <= cols; j++) row.push(at(i / rows, j / cols)); grid.push(row); }
  for (const dir of [1, -1]) {
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const q = [grid[i]![j]!, grid[i + 1]![j]!, grid[i + 1]![j + 1]!, grid[i]![j + 1]!];
      const off = (p: V) => {
        const t = thick(p.e) * 0.5 * dir;
        return { x: p.x + side.x * t, y: p.y + side.y * t, z: p.z + side.z * t, p };
      };
      const [a, b, c, d] = q.map(off) as [any, any, any, any];
      // The face's own normal, outwards on this side.
      const n = new Vector3(b.x - a.x, b.y - a.y, b.z - a.z).cross(new Vector3(d.x - a.x, d.y - a.y, d.z - a.z)).normalize();
      if (n.dot(side) * dir < 0) n.negate();
      const order = n.clone().dot(new Vector3(b.x - a.x, b.y - a.y, b.z - a.z).cross(new Vector3(c.x - a.x, c.y - a.y, c.z - a.z))) > 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c];
      for (const o of order) m.vert(o.x, o.y, o.z, n.x, n.y, n.z, o.p.u, o.p.v, o.p.e, part);
    }
  }
}

function tailFin(m: Mesh, form: Form) {
  const x0 = bodyX(form, 0) + 0.02, hb = bodyHeight(form, 0) * 0.85, span = form.caudalSpan, L = form.caudalLen;
  const tipX = (a: number) => {
    const q = Math.abs(a);
    switch (form.caudal) {
      case "fork": return -0.5 + L * 0.55 * Math.pow(1 - q, 1.3);
      case "lunate": return -0.5 + L * 0.32 * (1 - q * q);
      case "truncate": return -0.5 + L * 0.06 * (1 - q * q);
      default: return -0.5 + L * 0.3 * q * q;
    }
  };
  fin(m, 3, 8, (r, c) => {
    const a = c * 2 - 1;
    const reach = form.caudal === "round" ? Math.sin((r * Math.PI) / 2) : Math.pow(r, 0.8);
    const tipSpan = form.caudal === "round" ? span * (1 - 0.3 * a * a) : span;
    const x = x0 + (tipX(a) - x0) * r, y = a * (hb + (tipSpan - hb) * reach);
    return { x, y, z: 0, u: x + 0.5, v: a, e: r };
  }, new Vector3(0, 0, 1), (e) => 0.012 * (1 - e) + 0.002, 1);
}

function midFin(m: Mesh, form: Form, f: { from: number; to: number; height: number; notch?: number }, up: 1 | -1) {
  fin(m, 1, 8, (r, c) => {
    const s = f.from + (f.to - f.from) * c, t = c;
    let tall = f.height * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.05)), 0.55);
    if (f.notch) tall *= 1 - f.notch * Math.exp(-(((t - 0.42) / 0.11) ** 2));
    const root = bodyHeight(form, s) * 0.9, x = bodyX(form, s) - 0.05 * r * f.height / 0.1;
    return { x, y: up * (root + tall * r), z: 0, u: x + 0.5, v: up, e: r };
  }, new Vector3(0, 0, 1), (e) => 0.014 * (1 - e) + 0.002, 1);
}

function pairedFin(m: Mesh, form: Form, s: number, size: number, drop: number, outward: number, downward: number, part: number, rows: number, cols: number) {
  for (const side of [1, -1]) {
    const x0 = bodyX(form, s), y0 = -bodyHeight(form, s) * drop, z0 = side * bodyWidth(form, s) * 0.85;
    const dirL = new Vector3(-1, -downward, side * outward).normalize();
    const dirW = new Vector3(0.2, 1, 0).normalize();
    const normal = dirL.clone().cross(dirW).normalize();
    fin(m, rows, cols, (r, c) => {
      const a = c * 2 - 1, w = size * 0.42 * Math.pow(Math.sin(Math.PI * (0.12 + 0.88 * r)), 0.7) * (r < 0.05 ? 0.4 : 1);
      const x = x0 + dirL.x * r * size + dirW.x * a * w, y = y0 + dirL.y * r * size + dirW.y * a * w, z = z0 + dirL.z * r * size + dirW.z * a * w;
      return { x, y, z, u: x + 0.5, v: a, e: r };
    }, normal, (e) => 0.006 * (1 - e) + 0.0015, part);
  }
}

function eyes(m: Mesh, form: Form) {
  const s = form.eye.at, r = form.eye.r, h = bodyHeight(form, s);
  const y = form.eye.up * h;
  // On the body's surface at that height, set in by a third of the eye.
  const a = Math.asin(Math.max(-1, Math.min(1, form.eye.up)));
  const surf = section(form, s, a);
  // The outer half of a sphere on each side: the half inside the head is never seen.
  const lat = 5, lon = 6;
  for (const side of [1, -1]) {
    const cx = bodyX(form, s), cz = side * (Math.abs(surf.z) - r * 0.3);
    const pt = (i: number, j: number) => {
      const th = (i / lat) * Math.PI, ph = (j / lon) * Math.PI;
      const nx = Math.sin(th) * Math.cos(ph), ny = Math.cos(th), nz = side * Math.sin(th) * Math.sin(ph);
      return { x: cx + nx * r, y: y + ny * r, z: cz + nz * r, nx, ny, nz };
    };
    for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) {
      const a1 = pt(i, j), b1 = pt(i + 1, j), c1 = pt(i + 1, j + 1), d1 = pt(i, j + 1);
      // Wound to face out on either side (the far eye is mirrored).
      const ex = b1.x - a1.x, ey = b1.y - a1.y, ez = b1.z - a1.z, fx = c1.x - a1.x, fy = c1.y - a1.y, fz = c1.z - a1.z;
      const out = (ey * fz - ez * fy) * (a1.nx + c1.nx) + (ez * fx - ex * fz) * (a1.ny + c1.ny) + (ex * fy - ey * fx) * (a1.nz + c1.nz) > 0;
      for (const q of out ? [a1, b1, c1, a1, c1, d1] : [a1, c1, b1, a1, d1, c1]) m.vert(q.x, q.y, q.z, q.nx, q.ny, q.nz, cx + 0.5, 0, 0, 2);
    }
  }
}

/** The whole fish for a form (see the top of this file). */
export function fishGeometry(form: Form): BufferGeometry {
  const m = new Mesh();
  body(m, form);
  tailFin(m, form);
  midFin(m, form, form.dorsal, 1);
  midFin(m, form, form.anal, -1);
  pairedFin(m, form, form.pectoral.at, form.pectoral.size, 0.25, 0.55, 0.15, 3, 2, 4);
  pairedFin(m, form, form.pectoral.at - 0.06, form.pectoral.size * 0.55, 0.85, 0.2, 0.9, 1, 1, 3);
  eyes(m, form);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(m.p, 3));
  g.setAttribute("normal", new Float32BufferAttribute(m.n, 3));
  g.setAttribute("aFish", new Float32BufferAttribute(m.f, 3));
  g.setAttribute("aPart", new Float32BufferAttribute(m.part, 1));
  g.computeBoundingSphere();
  return g;
}
