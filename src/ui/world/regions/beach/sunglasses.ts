// The seats' sunglasses: one small vertex-coloured geometry, built in the eagle model's own units
// round the bridge (BRIDGE in the model's frame: X to its right, Y up, Z back, the face to −Z), so
// worn they sit at BRIDGE on its head frame (Bird's head matrix, benchSit.head), held by the wing at
// HINGE (the left lens's outer end, where its arm starts), and lying on a seat by `lying`.
//
// Fitted to the eagle's head (models/eagle.glb; test/beach-bench-glasses.test.ts holds them to the
// model): the eyes are on the sides of the head, under a heavy brow, so each lens wraps the side of the
// face in front of its eye, following the head's outline at eye height (FACE) a little more than an
// eye's depth out, its top leaning out past the brow; the bridge arches over the top of the beak's
// base (the cere) and each arm runs back along the side of the head above the eye line to behind it.
import { BufferGeometry, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from "three";

/** Where the bridge sits when worn: over the cere, on the head's midline (model frame). */
export const BRIDGE = [0, 0.22, -0.503] as const;

/**
 * The head's half-width at eye height (y 0.18), by z (model frame), from the face back past the
 * eye: measured off models/eagle.glb, the eye's bulge included.
 */
const FACE: ReadonlyArray<readonly [number, number]> = [[-0.51, 0.037], [-0.5, 0.049], [-0.49, 0.057], [-0.48, 0.065], [-0.47, 0.07], [-0.46, 0.07], [-0.45, 0.072], [-0.44, 0.074], [-0.43, 0.076]];
export function faceWidth(z: number): number {
  if (z <= FACE[0]![0]) return FACE[0]![1];
  for (let i = 1; i < FACE.length; i++) {
    const [z1, w1] = FACE[i]!, [z0, w0] = FACE[i - 1]!;
    if (z <= z1) return w0 + ((w1 - w0) * (z - z0)) / (z1 - z0);
  }
  return FACE[FACE.length - 1]![1];
}

/**
 * Each lens (the right one; the left mirrors it): its middle's z and y, its half-extents along z and
 * y, how far out it stands from the face (GAP, at its middle's height), how far its top leans out
 * more than its bottom (per unit of height: past the brow) and how square it is (a superellipse).
 */
export const LENS = { z: -0.473, y: 0.178, rz: 0.029, ry: 0.0205, gap: 0.017, lean: 0.36, square: 3 } as const;
const RIM = 0.0045, SEG = 18, SIDES = 5, ARM = 0.0036;
/** The frame's colour; the lens dark, a little bluer and lighter at its foot, with a pale streak across its top for the sky's reflection. */
const FRAME = [0.035, 0.035, 0.04], DARK = [0.02, 0.025, 0.035], FOOT = [0.07, 0.1, 0.14], STREAK = [0.42, 0.48, 0.55];

type P = [number, number, number];
/** A point of the right lens's surface: (u, v) in its unit square, u forward (−z), v up. */
function lensPoint(u: number, v: number, grow = 0): P {
  const z = LENS.z - u * (LENS.rz + grow), y = LENS.y + v * (LENS.ry + grow);
  return [faceWidth(z) + LENS.gap + (y - LENS.y) * LENS.lean, y, z];
}
/** The outline: the superellipse at angle a (0 forward, π/2 up). */
const outline = (a: number, grow = 0): P => {
  const c = Math.cos(a), s = Math.sin(a), e = 2 / LENS.square;
  // A touch flatter along the top than the bottom.
  return lensPoint(Math.sign(c) * Math.abs(c) ** e, Math.sign(s) * Math.abs(s) ** e * (s > 0 ? 0.94 : 1), grow);
};
/** Where the wing holds them: the left lens's outer end (the hinge), model frame. */
const hinge = outline(Math.PI, RIM * 0.5);
export const HINGE = [-hinge[0], hinge[1], hinge[2]] as const;

/** The lowest point under the bridge, and the arms' tips: lying on a seat they rest on both. */
const ARM_PATH = (side: number): P[] => {
  const h = outline(Math.PI - 0.12, RIM * 0.4);
  return [[side * h[0], h[1], h[2]], [side * 0.0885, LENS.y + 0.011, -0.425], [side * 0.087, LENS.y + 0.011, -0.4], [side * 0.0855, LENS.y + 0.002, -0.386]];
};
const lowest = outline(-Math.PI / 2)[1];
export const LENS_BOTTOM = lowest - RIM - BRIDGE[1];
const tip = ARM_PATH(1)[3]!;
/** Lying, the glasses tip back this far about the lens bottoms so the arms' tips rest on the seat too. */
export const LIE_TILT = Math.atan2(tip[1] - ARM - (lowest - RIM), tip[2] - LENS.z);

/** The geometry, relative to the bridge: about 18 cm across in the model's units (the head is about 15 cm across at the eyes), under 620 triangles. */
export function sunglassesGeometry(): BufferGeometry {
  const pos: number[] = [], col: number[] = [];
  const tri = (a: P, b: P, c: P, ca: number[], cb = ca, cc = ca) => {
    for (const p of [a, b, c]) pos.push(p[0] - BRIDGE[0], p[1] - BRIDGE[1], p[2] - BRIDGE[2]);
    for (const rgb of [ca, cb, cc]) col.push(rgb[0]!, rgb[1]!, rgb[2]!);
  };
  /** A tube along points (closed: back to the first), radius r. */
  const tube = (pts: P[], r: number, closed: boolean) => {
    const rings: P[][] = [], n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!, b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
      let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      // A side perpendicular to the tangent: from up, or from x where the tube runs up.
      const ux = Math.abs(ty) > 0.9 ? 1 : 0, uy = Math.abs(ty) > 0.9 ? 0 : 1;
      let sx = -tz * uy, sy = tz * ux, sz = tx * uy - ty * ux;
      const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
      const vx = ty * sz - tz * sy, vy = tz * sx - tx * sz, vz = tx * sy - ty * sx;
      const ring: P[] = [];
      for (let k = 0; k < SIDES; k++) {
        const t = (k / SIDES) * Math.PI * 2, c = Math.cos(t) * r, s = Math.sin(t) * r;
        ring.push([pts[i]![0] + sx * c + vx * s, pts[i]![1] + sy * c + vy * s, pts[i]![2] + sz * c + vz * s]);
      }
      rings.push(ring);
    }
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const A = rings[i]!, B = rings[(i + 1) % n]!;
      for (let k = 0; k < SIDES; k++) {
        const k2 = (k + 1) % SIDES;
        tri(A[k]!, B[k]!, B[k2]!, FRAME); tri(A[k]!, B[k2]!, A[k2]!, FRAME);
      }
    }
  };
  const mirror = (p: P, side: number): P => [side * p[0], p[1], p[2]];
  /** The lens's colour at height v (−1 foot to 1 top): dark, lighter at the foot, a streak near the top. */
  const tint = (v: number) => {
    const foot = Math.max(0, -v) ** 1.5, streak = Math.max(0, 1 - Math.abs(v - 0.45) / 0.2) * 0.7;
    return [0, 1, 2].map((k) => DARK[k]! + (FOOT[k]! - DARK[k]!) * foot + (STREAK[k]! - DARK[k]!) * streak);
  };
  for (const side of [1, -1]) {
    // The lens: a middle, an inner ring and the outline (wrapped on the face), facing out; the rim round it.
    const at = (a: number, k: number): P => {
      const c = Math.cos(a), s = Math.sin(a), e = 2 / LENS.square;
      return mirror(lensPoint(Math.sign(c) * Math.abs(c) ** e * k, Math.sign(s) * Math.abs(s) ** e * (s > 0 ? 0.94 : 1) * k), side);
    };
    const mid = mirror(lensPoint(0, 0), side);
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2, a1 = ((i + 1) / SEG) * Math.PI * 2;
      const i0 = at(a0, 0.5), i1 = at(a1, 0.5), o0 = at(a0, 0.98), o1 = at(a1, 0.98);
      const v = (p: P) => (p[1] - LENS.y) / LENS.ry;
      // Wound so the front faces out (away from the head), for either side.
      const t = (a: P, b: P, c: P) => (side > 0 ? tri(a, c, b, tint(v(a)), tint(v(c)), tint(v(b))) : tri(a, b, c, tint(v(a)), tint(v(b)), tint(v(c))));
      t(mid, i1, i0);
      t(i0, i1, o1); t(i0, o1, o0);
    }
    tube(Array.from({ length: SEG }, (_, i) => mirror(outline((i / SEG) * Math.PI * 2), side)), RIM, true);
    // The arm: from the hinge back along the side of the head, over the eye line, ending behind it.
    tube(ARM_PATH(side), ARM, false);
  }
  // The bridge: from each lens's front end, in close over the cere and across its top.
  const front = outline(0, RIM * 0.3);
  tube([[-front[0], front[1] + 0.006, front[2]], [-0.036, BRIDGE[1] - 0.005, BRIDGE[2] + 0.001], [0, BRIDGE[1], BRIDGE[2]], [0.036, BRIDGE[1] - 0.005, BRIDGE[2] + 0.001], [front[0], front[1] + 0.006, front[2]]], RIM * 0.9, false);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), q = new Quaternion(), m = new Matrix4();
/**
 * Lying on a seat, world: their lens bottoms on it at (x, y, z), the lenses facing the way `yaw` says
 * (lift convention), tipped back LIE_TILT onto their arms, at `scale` (the seated eagle's).
 */
export function lying(out: Matrix4, x: number, y: number, z: number, yaw: number, scale: number): Matrix4 {
  // Ry(yaw + π) turns the model's face (−Z) to the heading; about the lens bottoms, tipped back.
  out.makeRotationAxis(Y, yaw + Math.PI).setPosition(x, y, z);
  out.multiply(m.makeScale(scale, scale, scale));
  out.multiply(m.makeRotationFromQuaternion(q.setFromAxisAngle(X, LIE_TILT)));
  return out.multiply(m.makeTranslation(0, -LENS_BOTTOM, -(LENS.z - BRIDGE[2])));
}
