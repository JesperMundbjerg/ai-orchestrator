// The seats' sunglasses: one small vertex-coloured geometry (a gold wire frame round blue-violet
// mirrored lenses; sunglassesLook.ts gives them their shine), built in the eagle model's own units
// round the bridge (BRIDGE in the model's frame: X to its right, Y up, Z back, the face to −Z), so
// worn they sit at BRIDGE on its head frame (Bird's head matrix, benchSit.head), held by the wing at
// HINGE (the left lens's outer end, where its arm starts), and lying on a seat by `lying`.
//
// Fitted to the eagle's head (models/eagle.glb; test/beach-bench-glasses.test.ts holds them to the
// model): the eyes are on the sides of the head, under a heavy brow, so each lens wraps the side of the
// face in front of its eye, following the head's outline at eye height (FACE) a little more than an
// eye's depth out, its top leaning out past the brow; the bridge is a nearly straight bar between the
// lenses' front ends with one small smooth bump, crossing the top of the beak just in front of the
// cere and resting a few millimetres over it, and each arm runs back along the side of the head above
// the eye line to behind it.
import { BufferGeometry, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from "three";

/** Where the bridge sits when worn: the top of its bump, over the beak just in front of the cere, on the head's midline (model frame). */
export const BRIDGE = [0, 0.1985, -0.5235] as const;
/** The bridge's points from a lens to the middle, as fractions of the way in (closer where it bends). */
const ACROSS = [0, 0.3, 0.5, 0.68, 0.85, 1] as const;
/** Where on a lens's outline the bridge leaves it (angle up from forward): its upper front corner, so the bump over the beak is small. */
const BRIDGE_FROM = 0.5;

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
/** How much deeper a lens's foot hangs at its front (the nose's side) than at its middle: a light aviator teardrop. */
const TEAR = 0.1;
/** The lens's rings out from its middle (fractions of its outline): enough for its wrap on the face and its gradient. */
const RINGS = [0.36, 0.7, 0.98] as const;
/**
 * Linear colours, worn as a metal's reflectance (sunglassesLook.ts: everything is metal): the frame
 * gold; the lens a mirror coating from violet at its top through electric blue to ice blue at its foot.
 */
export const FRAME = [1.0, 0.6, 0.17] as const;
export const LENS_TOP = [0.5, 0.1, 0.78] as const, LENS_MID = [0.1, 0.24, 0.95] as const, LENS_FOOT = [0.1, 0.62, 0.98] as const;

type P = [number, number, number];
/** A point of the right lens's surface: (u, v) in its unit square, u forward (−z), v up. */
function lensPoint(u: number, v: number, grow = 0): P {
  const z = LENS.z - u * (LENS.rz + grow), y = LENS.y + v * (LENS.ry + grow);
  return [faceWidth(z) + LENS.gap + (y - LENS.y) * LENS.lean, y, z];
}
/** The outline, scaled k about the middle: the superellipse at angle a (0 forward, π/2 up). */
const outline = (a: number, grow = 0, k = 1): P => {
  const c = Math.cos(a), s = Math.sin(a), e = 2 / LENS.square, u = Math.sign(c) * Math.abs(c) ** e;
  // A straighter brow along the top; the foot hangs a little deeper towards the nose.
  const v = s > 0 ? Math.abs(s) ** (2 / (LENS.square + 1.5)) * 0.94 : -(Math.abs(s) ** e) * (1 + TEAR * Math.max(0, u));
  return lensPoint(u * k, v * k, grow);
};
/** Where the wing holds them: the left lens's outer end (the hinge), model frame. */
const hinge = outline(Math.PI, RIM * 0.5);
export const HINGE = [-hinge[0], hinge[1], hinge[2]] as const;

/** The lowest point under the bridge, and the arms' tips: lying on a seat they rest on both. */
const ARM_PATH = (side: number): P[] => {
  const h = outline(Math.PI - 0.12, RIM * 0.4);
  return [[side * h[0], h[1], h[2]], [side * 0.0885, LENS.y + 0.011, -0.425], [side * 0.087, LENS.y + 0.011, -0.4], [side * 0.0855, LENS.y + 0.002, -0.386]];
};
/** The outline's lowest point (forward of the middle, where the teardrop hangs). */
const lowest = Math.min(...Array.from({ length: 4 * SEG }, (_, i) => outline((i / (4 * SEG)) * Math.PI * 2)[1]));
export const LENS_BOTTOM = lowest - RIM - BRIDGE[1];
const tip = ARM_PATH(1)[3]!;
/** Lying, the glasses tip back this far about the lens bottoms so the arms' tips rest on the seat too. */
export const LIE_TILT = Math.atan2(tip[1] - ARM - (lowest - RIM), tip[2] - LENS.z);

/** The geometry, relative to the bridge: about 18 cm across in the model's units (the head is about 15 cm across at the eyes), within PAIR_TRIANGLES (benchPlace.ts). */
export function sunglassesGeometry(): BufferGeometry {
  const pos: number[] = [], col: number[] = [], glass: number[] = [];
  const tri = (a: P, b: P, c: P, ca: readonly number[], cb = ca, cc = ca, isLens = 0) => {
    for (const p of [a, b, c]) pos.push(p[0] - BRIDGE[0], p[1] - BRIDGE[1], p[2] - BRIDGE[2]);
    for (const rgb of [ca, cb, cc]) col.push(rgb[0]!, rgb[1]!, rgb[2]!);
    glass.push(isLens, isLens, isLens);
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
  for (const side of [1, -1]) {
    // The lens: a middle and rings out to the outline (wrapped on the face), facing out; the rim round it.
    const at = (a: number, k: number): P => mirror(outline(a, 0, k), side);
    const mid = mirror(lensPoint(0, 0), side);
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2, a1 = ((i + 1) / SEG) * Math.PI * 2;
      // Wound so the front faces out (away from the head), for either side.
      const t = (a: P, b: P, c: P) => (side > 0 ? tri(a, c, b, lensTint(a), lensTint(c), lensTint(b), 1) : tri(a, b, c, lensTint(a), lensTint(b), lensTint(c), 1));
      t(mid, at(a1, RINGS[0]), at(a0, RINGS[0]));
      for (let r = 1; r < RINGS.length; r++) {
        const i0 = at(a0, RINGS[r - 1]!), i1 = at(a1, RINGS[r - 1]!), o0 = at(a0, RINGS[r]!), o1 = at(a1, RINGS[r]!);
        t(i0, i1, o1); t(i0, o1, o0);
      }
    }
    tube(Array.from({ length: SEG }, (_, i) => mirror(outline((i / SEG) * Math.PI * 2), side)), RIM, true);
    // The arm: from the hinge back along the side of the head, over the eye line, ending behind it.
    tube(ARM_PATH(side), ARM, false);
  }
  // The bridge: a nearly straight bar from lens to lens, level at first, then one small smooth bump
  // (flat at its top) up to the top of the beak; seen from above it bows forward round the beak.
  const end = outline(BRIDGE_FROM, RIM * 0.3);
  const across = (w: number, side: number): P => {
    const rise = Math.min(1, Math.max(0, (w - 0.25) / 0.75)), h = rise * rise * (3 - 2 * rise);
    return [side * end[0] * (1 - w), end[1] + (BRIDGE[1] - end[1]) * h, end[2] + (BRIDGE[2] - end[2]) * (1 - (1 - w) ** 2)];
  };
  tube([...ACROSS.map((w) => across(w, -1)), ...ACROSS.slice(0, -1).reverse().map((w) => across(w, 1))], RIM * 0.9, false);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new Float32BufferAttribute(col, 3));
  g.setAttribute("lens", new Float32BufferAttribute(glass, 1));
  g.setAttribute("normal", new Float32BufferAttribute(smoothNormals(pos), 3));
  return g;
}

/** The lens's coating at a point (by its height on the lens: foot −1 to top 1): violet, blue, ice blue. */
export function lensTint(p: readonly number[]): number[] {
  const v = Math.max(-1, Math.min(1, (p[1]! - LENS.y) / LENS.ry));
  const [a, b, t] = v > 0 ? [LENS_MID, LENS_TOP, v ** 0.8] : [LENS_MID, LENS_FOOT, (-v) ** 1.2];
  return [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t);
}

/**
 * Normals shared by every triangle meeting at a point (the mesh is unindexed): a round wire and a
 * smoothly curved lens, so the mirror carries one unbroken reflection instead of facets.
 */
function smoothNormals(pos: readonly number[]): number[] {
  const sums = new Map<string, [number, number, number]>(), keys: string[] = [];
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i + 3]! - pos[i]!, ay = pos[i + 4]! - pos[i + 1]!, az = pos[i + 5]! - pos[i + 2]!;
    const bx = pos[i + 6]! - pos[i]!, by = pos[i + 7]! - pos[i + 1]!, bz = pos[i + 8]! - pos[i + 2]!;
    // The face's normal, weighted by its area.
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    for (let k = 0; k < 9; k += 3) {
      const key = `${pos[i + k]!.toFixed(6)},${pos[i + k + 1]!.toFixed(6)},${pos[i + k + 2]!.toFixed(6)}`;
      keys.push(key);
      const s = sums.get(key);
      if (s) { s[0] += nx; s[1] += ny; s[2] += nz; } else sums.set(key, [nx, ny, nz]);
    }
  }
  return keys.flatMap((key) => { const [x, y, z] = sums.get(key)!, l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; });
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
