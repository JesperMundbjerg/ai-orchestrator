// Small helpers the fishermen share: a pool of scratch vectors, so a frame allocates nothing, easing,
// springs and a seeded random.
import { Matrix4, Quaternion, Vector3 } from "three";

const POOL = Array.from({ length: 512 }, () => new Vector3());
let at = 0;
/** A scratch vector, good until some 500 more have been asked for: never keep one. */
export function v(x = 0, y = 0, z = 0): Vector3 {
  at = (at + 1) & 511;
  return POOL[at]!.set(x, y, z);
}
export const clamp = (x: number, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (t: number) => { const u = clamp(t); return u * u * (3 - 2 * u); };

/** A seeded random in [0, 1). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A value that follows its goal without ever jumping (critically damped unless `damp` says less). */
export class Spring {
  x: number;
  v = 0;
  goal: number;
  rate: number;
  damp: number;
  constructor(x: number, rate: number, damp = 1) { this.x = x; this.goal = x; this.rate = rate; this.damp = damp; }
  step(dt: number, rate = this.rate): number {
    this.v += ((this.goal - this.x) * rate * rate - 2 * this.damp * rate * this.v) * dt;
    return (this.x += this.v * dt);
  }
}

/** The rotation taking +Y to `y` and +X as near `x` as it can be, into `q`. */
const m4 = new Matrix4();
export function facing(q: Quaternion, y: Vector3, x: Vector3): Quaternion {
  const Y = v().copy(y).normalize(), X = v().copy(x).addScaledVector(Y, -x.dot(Y));
  if (X.lengthSq() < 1e-10) X.set(Math.abs(Y.x) < 0.9 ? 1 : 0, 0, Math.abs(Y.x) < 0.9 ? 0 : 1).addScaledVector(Y, -(Math.abs(Y.x) < 0.9 ? Y.x : Y.z));
  X.normalize();
  return q.setFromRotationMatrix(m4.makeBasis(X, Y, v().crossVectors(X, Y)));
}
