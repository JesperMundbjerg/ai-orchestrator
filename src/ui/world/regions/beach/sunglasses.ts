// The bench's sunglasses: one small vertex-coloured geometry, built in the eagle model's own units
// round the bridge (BRIDGE in the model's frame: X to its right, Y up, Z back, the face to −Z), so
// worn they sit at BRIDGE on its head frame (Bird's head matrix, benchSit.head), held in its beak at
// GRIP turned by HELD, and lying on a bench by LYING. Two lenses turned out a little over its
// side-set eyes, a thin rim round each, a bridge over the cere, and temples back along the head.
import { BufferGeometry, Euler, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from "three";

/** Where the bridge sits when worn, and where the beak holds it (the gape, between the mandibles), in the model's frame. */
export const BRIDGE = [0, 0.206, -0.499] as const;
export const GRIP = [0, 0.15, -0.538] as const;
/** In the beak: turned so the temples point forward and down, out of its face. Not quite a half turn, so the slerp onto the face always turns the same way. */
export const HELD = new Quaternion().setFromEuler(new Euler(0.55, 2.9, 0, "YXZ"));

/** Each lens: its centre beside the bridge (model frame, the right one; the left mirrors it), its half-width and half-height, and its turn out from straight ahead. */
const LENS = { x: 0.094, y: 0.184, z: -0.486, rx: 0.031, ry: 0.024, out: 0.72 };
const RIM = 0.0045, SEG = 16, SIDES = 6;
const FRAME = [0.05, 0.05, 0.055], GLASS = [0.06, 0.09, 0.12];

/** The lowest points (lens bottoms, temple tips) relative to the bridge: lying, they rest on the seat (see `lying`). */
export const LENS_BOTTOM = LENS.y - LENS.ry - RIM - BRIDGE[1];
/** Lying, the glasses tip back this far about the lens bottoms so the temples rest on the seat too. */
export const LIE_TILT = 0.26;

type P = [number, number, number];

/** The geometry, relative to the bridge: about 26 cm across in the model's units (the eagle's head is about 16 cm across at the eyes, its brow included), 600 triangles. */
export function sunglassesGeometry(): BufferGeometry {
  const pos: number[] = [], col: number[] = [];
  const tri = (a: P, b: P, c: P, rgb: number[]) => {
    for (const p of [a, b, c]) pos.push(p[0] - BRIDGE[0], p[1] - BRIDGE[1], p[2] - BRIDGE[2]);
    for (let k = 0; k < 3; k++) col.push(rgb[0]!, rgb[1]!, rgb[2]!);
  };
  /** A round tube along points (closed: back to the first), radius r. */
  const tube = (pts: P[], r: number, closed: boolean, rgb: number[]) => {
    const rings: P[][] = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!, b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
      let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      // A side perpendicular to the tangent: from up, or from x where the tube runs up.
      const ux = Math.abs(ty) > 0.9 ? 1 : 0, uy = Math.abs(ty) > 0.9 ? 0 : 1;
      let sx = ty * 0 - tz * uy, sy = tz * ux - tx * 0, sz = tx * uy - ty * ux;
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
        tri(A[k]!, B[k]!, B[k2]!, rgb); tri(A[k]!, B[k2]!, A[k2]!, rgb);
      }
    }
  };
  for (const side of [1, -1]) {
    const cx = side * LENS.x, ux = Math.cos(LENS.out) * side, uz = Math.sin(LENS.out);
    const at = (t: number, grow = 1): P => [cx + ux * LENS.rx * grow * Math.cos(t), LENS.y + LENS.ry * grow * Math.sin(t) * (Math.sin(t) > 0 ? 0.92 : 1.08), LENS.z + uz * LENS.rx * grow * Math.cos(t)];
    // The lens: a fan, a touch inside the rim.
    const ring = Array.from({ length: SEG }, (_, i) => at((i / SEG) * Math.PI * 2, 0.97));
    const centre: P = [cx, LENS.y, LENS.z];
    for (let i = 0; i < SEG; i++) tri(centre, ring[i]!, ring[(i + 1) % SEG]!, GLASS);
    tube(Array.from({ length: SEG }, (_, i) => at((i / SEG) * Math.PI * 2)), RIM, true, FRAME);
    // The temple: from the rim's outer end back along the head, hooking down behind the eye.
    const hinge = at(0.12);
    tube([hinge, [side * 0.106, LENS.y + 0.009, -0.445], [side * 0.092, LENS.y + 0.008, -0.41], [side * 0.08, LENS.y - 0.006, -0.388]], RIM * 0.8, false, FRAME);
  }
  // The bridge: inner rim to inner rim, arched over the cere.
  const inner = (side: number): P => [side * (LENS.x - Math.cos(LENS.out) * LENS.rx * 0.92), LENS.y + LENS.ry * 0.35, LENS.z - Math.sin(LENS.out) * LENS.rx * 0.92];
  tube([inner(1), [0.035, BRIDGE[1] - 0.002, BRIDGE[2] - 0.002], [0, BRIDGE[1], BRIDGE[2]], [-0.035, BRIDGE[1] - 0.002, BRIDGE[2] - 0.002], inner(-1)], RIM, false, FRAME);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), q = new Quaternion(), m = new Matrix4();
/**
 * Lying on a bench, world: their lens bottoms on the seat at (x, y, z), facing the way `yaw` says
 * (lift convention: towards the court), tipped back LIE_TILT onto their temples, at `scale` (the
 * seated eagle's).
 */
export function lying(out: Matrix4, x: number, y: number, z: number, yaw: number, scale: number): Matrix4 {
  // Ry(yaw + π) turns the model's face (−Z) to the heading; about the lens bottoms, tipped back.
  out.makeRotationAxis(Y, yaw + Math.PI).setPosition(x, y, z);
  out.multiply(m.makeScale(scale, scale, scale));
  out.multiply(m.makeRotationFromQuaternion(q.setFromAxisAngle(X, LIE_TILT)));
  return out.multiply(m.makeTranslation(0, -LENS_BOTTOM, -(LENS.z - BRIDGE[2])));
}
