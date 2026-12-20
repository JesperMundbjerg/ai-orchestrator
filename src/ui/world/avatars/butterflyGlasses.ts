// The butterfly's sunglasses on a beach-volley seat (founder: "the butterfly should also get glasses
// on when sitting down at beach volley"). Pure: the tiny pair's geometry, fitted to its head in the
// model's own units (models/butterfly.glb: X to its right, Y up, Z back, the face to -Z), the fit the
// seat's own pair takes as it arrives, and the moment on the seat, written into caller-owned objects.
//
// The seat's pair is the beach's (regions/beach/Bench.tsx, read only here): it keeps its own take and
// drop timeline and is moved through `benchSit.reach` and `benchSit.head` exactly as for the eagle,
// with the butterfly's head frame standing in for the eagle's. The butterfly flutters over to the pair
// lying beside it, takes it in its legs, carries it back, and the pair settles on its face, shrinking
// on the way up to the butterfly's size (HANDOVER). Once on, the seat's pair is drawn at nothing and the
// butterfly's own pair takes its place: round lenses wrapped over each compound eye, a bridge over the
// face below the antennae, short arms back along the head, in the eagle pair's look (its colours and
// sunglassesLook.ts material, imported). Standing up, the seat's pair reappears on its
// face and drops back onto the seat where it lay (the beach's drop, unchanged).
import { BufferGeometry, Float32BufferAttribute, Matrix4, Vector3 } from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { BRIDGE, faceWidth, FRAME, LENS as EAGLE_LENS, LENS_FOOT, LENS_MID, LENS_TOP } from "../regions/beach/sunglasses.ts";
import { beat, LEG_FOOT, STAND, type ButterflyPose } from "./butterflyPose.ts";
import type { P3 } from "../owlPose.ts";

// The seat's moment (regions/beach/bench.ts: SETTLE, TAKEN, LIFTED, GLASSES_ON, FOLDED), repeated here
// so this chunk does not pull in the beach's courts and rally; test/butterfly-glasses.test.ts holds them equal.
export const SETTLE = 0.4, TAKEN = 1.1, LIFTED = 1.7, GLASSES_ON = 2.05, FOLDED = 2.5;
/** Of TAKEN − SETTLE, the flight over to the pair (the rest it hovers over it, taking it). */
const REACH = 0.55;

/** The right compound eye (butterfly.py build_eyes): its centre and radius. */
export const EYE: readonly [number, number, number] = [0.024, 0.01, -0.153];
export const EYE_R = 0.031;
/**
 * Each lens (the right one; the left mirrors it): a cap of a sphere round the eye, `gap` out from it,
 * facing `dir` (forward, out and a touch up), reaching `ax` radians round it across and `ay` up and
 * down, rounded-square by `square` (a superellipse).
 */
export const LENS = { gap: 0.007, dir: [0.7, 0.14, -0.7] as const, ax: 0.8, ay: 0.72, square: 2.6 } as const;
/** Where the bridge sits worn, on the face's midline below the antennae: the geometry's origin. */
export const FIT: readonly [number, number, number] = [0, 0.028, -0.2];
const RIM = 0.0032, ARM = 0.0026, SEG = 20, SIDES = 5;
/** How much deeper a lens's foot hangs on the nose's side: the eagle pair's light aviator teardrop (its colours and material too: regions/beach/sunglasses.ts, sunglassesLook.ts). */
const TEAR = 0.1;

type P = [number, number, number];
const R = EYE_R + LENS.gap;
const D = new Vector3(...LENS.dir).normalize();
/** Across the lens (out and back) and up it. */
const T1 = new Vector3().crossVectors(D, new Vector3(0, 1, 0)).normalize(), T2 = new Vector3().crossVectors(T1, D).normalize();
const t = new Vector3();
/** A point of the right lens at (u, v) in its unit square (u out and back, v up), `grow` further out from the eye. */
export function lensPoint(u: number, v: number, grow = 0): P {
  t.copy(D).addScaledVector(T1, Math.tan(u * LENS.ax)).addScaledVector(T2, Math.tan(v * LENS.ay)).normalize().multiplyScalar(R + grow);
  return [EYE[0] + t.x, EYE[1] + t.y, EYE[2] + t.z];
}
/** The superellipse at angle a (0 out, π/2 up), scaled k (1 its edge). */
const square = (a: number, k = 1): [number, number] => {
  const c = Math.cos(a), s = Math.sin(a), e = 2 / LENS.square;
  const u = Math.sign(c) * Math.abs(c) ** e, v = s > 0 ? Math.abs(s) ** e * 0.94 : -(Math.abs(s) ** e) * (1 + TEAR * Math.max(0, -u));
  return [u * k, v * k];
};
/** The arm, from the lens's outer edge back along the side of the head, above the eye line, to behind the eye. */
const ARM_PATH: P[] = [lensPoint(0.98, 0.2, RIM * 0.4), [0.061, 0.02, -0.137], [0.053, 0.021, -0.125], [0.037, 0.02, -0.116]];
/** The bridge, from each lens's inner edge across the front of the face. */
const inner = lensPoint(-0.98, 0.3, RIM * 0.4);
const BRIDGE_PATH: P[] = [[-inner[0], inner[1], inner[2]], [-0.012, FIT[1] - 0.001, FIT[2] + 0.002], [0, FIT[1], FIT[2]], [0.012, FIT[1] - 0.001, FIT[2] + 0.002], inner];

/** The pair, relative to FIT: about 13 cm across in the model's units over eyes 11 cm apart outside, 620 triangles (under 700). */
export function butterflyGlassesGeometry(): BufferGeometry {
  const pos: number[] = [], col: number[] = [], glass: number[] = [];
  const tri = (a: P, b: P, c: P, ca: readonly number[], cb = ca, cc = ca, isLens = 0) => {
    for (const p of [a, b, c]) pos.push(p[0] - FIT[0], p[1] - FIT[1], p[2] - FIT[2]);
    for (const rgb of [ca, cb, cc]) col.push(rgb[0]!, rgb[1]!, rgb[2]!);
    glass.push(isLens, isLens, isLens);
  };
  const tube = (pts: P[], r: number, closed: boolean) => {
    const rings: P[][] = [], n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!, b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
      const tg = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      const up = Math.abs(tg.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      const s = new Vector3().crossVectors(tg, up).normalize(), w = new Vector3().crossVectors(s, tg);
      const ring: P[] = [];
      for (let k = 0; k < SIDES; k++) {
        const a2 = (k / SIDES) * Math.PI * 2, c = Math.cos(a2) * r, sn = Math.sin(a2) * r;
        ring.push([pts[i]![0] + s.x * c + w.x * sn, pts[i]![1] + s.y * c + w.y * sn, pts[i]![2] + s.z * c + w.z * sn]);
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
  /** The coating by height on the lens (foot −1 to top 1), as the eagle's: violet at the top, electric blue, ice blue at the foot. */
  const tint = (v: number) => {
    const [a, b, t] = v > 0 ? [LENS_MID, LENS_TOP, Math.min(1, v) ** 0.8] : [LENS_MID, LENS_FOOT, Math.min(1, -v) ** 1.2];
    return [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t);
  };
  for (const side of [1, -1]) {
    const at = (a: number, k: number): [P, number] => { const [u, v] = square(a, k); return [mirror(lensPoint(u, v), side), v]; };
    const mid = mirror(lensPoint(0, 0), side);
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2, a1 = ((i + 1) / SEG) * Math.PI * 2;
      const [i0, vi0] = at(a0, 0.5), [i1, vi1] = at(a1, 0.5), [o0, vo0] = at(a0, 0.98), [o1, vo1] = at(a1, 0.98);
      // Wound so the front faces out, away from the eye, for either side (u runs out and back, v up).
      const f = (a: P, b: P, c: P, va: number, vb: number, vc: number) => (side > 0 ? tri(a, b, c, tint(va), tint(vb), tint(vc), 1) : tri(a, c, b, tint(va), tint(vc), tint(vb), 1));
      f(mid, i1, i0, 0, vi1, vi0);
      f(i0, i1, o1, vi0, vi1, vo1); f(i0, o1, o0, vi0, vo1, vo0);
    }
    tube(Array.from({ length: SEG }, (_, i) => { const [u, v] = square((i / SEG) * Math.PI * 2); return mirror(lensPoint(u, v, RIM * 0.3), side); }), RIM, true);
    tube(ARM_PATH.map((p) => mirror(p, side)), ARM, false);
  }
  tube(BRIDGE_PATH, RIM * 0.9, false);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new Float32BufferAttribute(col, 3));
  g.setAttribute("lens", new Float32BufferAttribute(glass, 1));
  // Smooth normals (shared where triangles meet), so the mirror lenses and round wire carry one unbroken reflection.
  const merged = mergeVertices(g);
  merged.computeVertexNormals();
  g.dispose();
  return merged.toNonIndexed();
}

/**
 * The seat's pair (the eagle's shape, regions/beach/sunglasses.ts) as it settles on the butterfly's
 * face: at `scale` of its size (the butterfly's model units), its bridge at `at`, worked out so the
 * middle of its right lens lands on the middle of the butterfly's own (wherever the eagle pair's
 * bridge sits), so handing over to them moves the lenses not at all.
 */
const HANDOVER_SCALE = 0.6;
const OWN_LENS = lensPoint(0, 0), EAGLE_LENS_MID = [faceWidth(EAGLE_LENS.z) + EAGLE_LENS.gap, EAGLE_LENS.y, EAGLE_LENS.z] as const;
export const HANDOVER = {
  at: [0, OWN_LENS[1] - HANDOVER_SCALE * (EAGLE_LENS_MID[1] - BRIDGE[1]), OWN_LENS[2] - HANDOVER_SCALE * (EAGLE_LENS_MID[2] - BRIDGE[2])] as const,
  scale: HANDOVER_SCALE,
} as const;
/** The seat's pair drawn at nothing once the butterfly's own is on (any smaller is lost in the float's precision). */
const GONE = 1e-4;
const mt = new Matrix4(), ms = new Matrix4(), mb = new Matrix4().makeTranslation(-BRIDGE[0], -BRIDGE[1], -BRIDGE[2]);
/**
 * The head frame the seat's pair is given (as Bird gives the eagle's): the butterfly's head frame
 * (its bone's world matrix times its inverse bind) moved so the seat pair's bridge lands at
 * HANDOVER.at, scaled HANDOVER.scale, or to nothing when `gone`.
 */
export function seatPairFrame(out: Matrix4, head: Matrix4, gone: boolean): Matrix4 {
  const k = gone ? GONE : HANDOVER.scale;
  return out.copy(head).multiply(mt.makeTranslation(HANDOVER.at[0], HANDOVER.at[1], HANDOVER.at[2])).multiply(ms.makeScale(k, k, k)).multiply(mb);
}
/** The butterfly's own pair worn: the head frame moved to FIT. */
export const wornFrame = (out: Matrix4, head: Matrix4): Matrix4 => out.copy(head).multiply(mt.makeTranslation(FIT[0], FIT[1], FIT[2]));

const ease = (v: number) => { const u = v <= 0 ? 0 : v >= 1 ? 1 : v; return u * u * (3 - 2 * u); };
export interface Fetch {
  /** How far over at the pair (0 on its own place, 1 hovering over the pair). */
  fly: number;
  /** In the air, wings beating (0 to 1): from leaving its place to just after landing back. */
  air: number;
  /** The pair from its legs (0) to in front of its face (1), and from there onto its face (`on`). */
  carry: number;
  on: number;
  /** Its own pair on its face (the seat's drawn at nothing). */
  worn: boolean;
}
/** The butterfly's part of the seat's moment, `t` seconds after it sat. */
export function fetchAt(t: number, out: Fetch): Fetch {
  out.fly = ease((t - SETTLE) / REACH) * (1 - ease((t - TAKEN) / (LIFTED - TAKEN)));
  out.air = ease((t - SETTLE) / 0.3) * (1 - ease((t - LIFTED) / 0.3));
  out.carry = ease((t - TAKEN) / (LIFTED - TAKEN));
  out.on = ease((t - LIFTED) / (GLASSES_ON - LIFTED));
  out.worn = t >= GLASSES_ON;
  return out;
}

/** In front of its face, where it carries the pair's hinge before setting it on (model frame, as the head frame maps it). */
export const FRONT: readonly [number, number, number] = [-0.07, 0.02, -0.29];
/** Standing up, the pair slips off its face this far (model frame), down and forward, before the seat's drop takes it. */
export const SLIP: readonly [number, number, number] = [0, -0.035, -0.06];
/** Its legs' point under its middle, where it holds the pair in flight (root frame, from its middle). */
export const HOLD: readonly [number, number, number] = [0, -STAND, -0.01];

/** Where it holds the pair's hinge (world): from its legs to in front of its face, then onto it. */
export function gripAt(f: Fetch, legs: P3, front: P3, face: P3, out: P3): P3 {
  for (const k of ["x", "y", "z"] as const) out[k] = legs[k] + (front[k] - legs[k]) * f.carry + (face[k] - front[k]) * f.on;
  return out;
}

/** The flight over and back arcs this high (model units) over the straight line. */
export const ARC = 0.12;
const HIND_LAG = 0.45, HIND_SHARE = 0.92;
/**
 * The flight to the pair on top of the seated pose: its middle carried from where it stands towards
 * `hover` (root frame: its legs' point over the pair's hinge) along an arc, the wings beating at
 * `phase`, a touch nose-up, the legs hanging below it to hold the pair. `w` scales it all (the sit weight).
 */
export function fetchPose(out: ButterflyPose, f: Fetch, hover: P3, phase: number, w = 1): ButterflyPose {
  const air = f.air * w, fly = f.fly * w;
  if (air <= 0) return out;
  out.at.x += (hover.x - out.at.x) * fly;
  out.at.y += (hover.y - out.at.y) * fly + ARC * Math.sin(Math.PI * f.fly) * w;
  out.at.z += (hover.z - out.at.z) * fly;
  for (let i = 0; i < 2; i++) {
    out.fore[i] = out.fore[i]! + (beat(phase) - out.fore[i]!) * air;
    out.hind[i] = out.hind[i]! + (beat(phase - HIND_LAG) * HIND_SHARE + 0.02 - out.hind[i]!) * air;
    out.sweep[i] = out.sweep[i]! * (1 - air) + 0.1 * Math.cos(phase) * air;
    out.twist[i] = out.twist[i]! * (1 - air) + 0.28 * Math.sin(phase) * air;
  }
  out.pitch += (0.2 - out.pitch) * air;
  out.roll *= 1 - air;
  out.look *= 1 - air;
  for (let k = 0; k < 4; k++) {
    const side = k < 2 ? -1 : 1, rest = LEG_FOOT[k % 2]!, F = out.feet[k]!;
    F.x += (side * rest[0] - F.x) * air; F.y += (rest[1] - F.y) * air; F.z += (rest[2] - F.z) * air;
  }
  return out;
}

/** The hover point (root frame) for a hinge at `hinge` (root frame): its legs' point on it. */
export function hoverOver(hinge: P3, out: P3): P3 {
  out.x = hinge.x - HOLD[0]; out.y = hinge.y - HOLD[1]; out.z = hinge.z - HOLD[2];
  return out;
}
