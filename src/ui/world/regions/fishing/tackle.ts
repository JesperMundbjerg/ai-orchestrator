// A rod as it bends, and a fish as it swims or hangs: chains of bones placed from a few numbers.
// A rod's lengths are the model's (scripts/blender/fishing_things.py; test/fishing.test.ts compares).
import { Matrix4, Quaternion, Vector3 } from "three";
import { clamp, ease, facing, mix, v } from "../../people/maths.ts";

export const JOINTS = 10, GRIP = 0.24, FORE = 0.43, BEND_FROM = 0.54;
export const CRANK = { x: -0.032, y: 0.28, z: -0.075 }, KNOB = { x: -0.030, y: 0.052 };
export const RODS = { jetty: 3.1, wader: 2.7, rower: 2.4 } as const;
/** Fish: how far back from the nose each bone stands, for a fish a metre long. */
export const FISH_JOINTS = [0, 0.30, 0.52, 0.70, 0.84] as const;

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0);
const Q = new Quaternion(), QB = new Quaternion();

export class Rod {
  readonly length: number;
  /** In the standing frame: the butt, the way the handle points, and which way is up for the reel below it. */
  readonly butt = new Vector3(); readonly dir = new Vector3(0, 0, 1); readonly up = new Vector3(0, 1, 0);
  /** What pulls at the tip: a direction, and how hard (0 straight, 1 bent right round to it). */
  readonly pull = new Vector3(0, -1, 0); load = 0;
  /** A sideways whip of the blank, as an angle at the tip about the rod's own X. */
  whip = 0;
  crank = 0;
  readonly at = Array.from({ length: JOINTS }, () => new Vector3());
  readonly turn = Array.from({ length: JOINTS }, () => new Quaternion());
  readonly tip = new Vector3(); readonly tipDir = new Vector3();
  readonly base = new Quaternion();
  constructor(length: number) { this.length = length; }

  place(): void {
    const u = v().copy(this.dir).normalize();
    // Local +Y along the rod, +Z up, the reel hanging on -Z: X = Y × Z.
    facing(this.base, u, v().crossVectors(u, this.up));
    const seg = (this.length - BEND_FROM) / JOINTS, to = v().copy(this.pull).normalize();
    const p = v().copy(this.butt), d = v();
    const side = v(1, 0, 0).applyQuaternion(this.base);
    // Round the shortest way to the pull; straight back along the rod there is none, so it leans to the
    // reel's side, where a rod bends, and never flips from one side to the other.
    const angle = Math.min(2.5, Math.acos(clamp(u.dot(to), -1, 1))), round = v().crossVectors(u, to).addScaledVector(side, -0.25 * (1 - u.dot(to)) - 1e-4).normalize();
    for (let i = 0; i < JOINTS; i++) {
      const s = ((i + 1) / JOINTS) ** 1.7;
      // Towards the pull along the shortest way, further the nearer the tip.
      Q.setFromAxisAngle(round, angle * clamp(this.load) * s);
      QB.setFromAxisAngle(side, this.whip * s);
      Q.premultiply(QB);
      d.copy(u).applyQuaternion(Q);
      this.turn[i]!.copy(Q).multiply(this.base);
      this.at[i]!.copy(p);
      p.addScaledVector(d, i === 0 ? BEND_FROM + seg : seg);
      // The first bone is the whole handle and its first stretch of blank: keep it straight.
      if (i === 0) { this.turn[0]!.copy(this.base); p.copy(this.butt).addScaledVector(u, BEND_FROM + seg); }
    }
    this.tip.copy(p); this.tipDir.copy(d);
  }
  /** Bone `i`'s skin matrix (its rest joint is on the rod's own Y axis). */
  matrix(i: number, out: Matrix4): Matrix4 {
    const y = i === 0 ? 0 : BEND_FROM + ((this.length - BEND_FROM) * i) / JOINTS, q = this.turn[i]!, p = v(0, y, 0).applyQuaternion(q), a = this.at[i]!;
    return out.makeRotationFromQuaternion(q).setPosition(a.x - p.x, a.y - p.y, a.z - p.z);
  }
  crankMatrix(out: Matrix4): Matrix4 {
    QB.copy(this.base).multiply(Q.setFromAxisAngle(X, this.crank));
    const c = v(CRANK.x, CRANK.y, CRANK.z), a = v().copy(c).applyQuaternion(this.base).add(this.butt).sub(c.applyQuaternion(QB));
    return out.makeRotationFromQuaternion(QB).setPosition(a);
  }
  /** A place on the handle, `y` from the butt. */
  on(y: number, out: Vector3): Vector3 { return out.copy(this.dir).normalize().multiplyScalar(y).add(this.butt); }
  /** The crank's knob, and its axis, for the left hand. */
  knob(out: Vector3, axis: Vector3): Vector3 {
    axis.set(-1, 0, 0).applyQuaternion(this.base);
    return out.set(CRANK.x + KNOB.x, CRANK.y + Math.cos(this.crank) * KNOB.y, CRANK.z + Math.sin(this.crank) * KNOB.y).applyQuaternion(this.base).add(this.butt);
  }
  /** A point of the blank or a guide just under it, `f` from the handle (0) to the tip (1), for the line along the rod. */
  guide(f: number, out: Vector3): Vector3 {
    const s = clamp(f) * JOINTS, i = Math.min(JOINTS - 1, Math.floor(s)), seg = (this.length - BEND_FROM) / JOINTS;
    const along = i === 0 ? BEND_FROM + seg * s : seg * (s - i);
    return out.set(0, along, -mix(0.022, 0.006, f)).applyQuaternion(this.turn[i]!).add(this.at[i]!);
  }
}

/** A fish from its nose back: where the nose is, which way it points, and how its body bends. */
export class Fish {
  readonly nose = new Vector3(); readonly dir = new Vector3(0, 0, 1); readonly top = new Vector3(0, 1, 0);
  size = 0.3; shown = 0;
  /** The bend of the body: how far its wave swings (radians a joint), its phase, and a steady curl to one side. */
  swing = 0.15; phase = 0; curl = 0;
  matrices(out: Matrix4[], first: number): void {
    const s = this.size * this.shown;
    if (s <= 0) { for (let i = 0; i < FISH_JOINTS.length; i++) out[first + i]!.makeScale(0, 0, 0); return; }
    // Local +Z to the nose, +Y to the back fin.
    const z = v().copy(this.dir).normalize(), x = v().crossVectors(this.top, z);
    if (x.lengthSq() < 1e-6) x.set(1, 0, 0).addScaledVector(z, -z.x);
    x.normalize();
    const y = v().crossVectors(z, x);
    Q.setFromRotationMatrix(M.makeBasis(x, y, z));
    const p = v().copy(this.nose), back = v();
    for (let i = 0; i < FISH_JOINTS.length; i++) {
      if (i > 0) {
        p.add(back.set(0, 0, -(FISH_JOINTS[i]! - FISH_JOINTS[i - 1]!) * s).applyQuaternion(Q));
        Q.multiply(QB.setFromAxisAngle(Y, this.curl * 0.5 + this.swing * (0.5 + 0.3 * i) * Math.sin(this.phase - i * 1.05)));
      }
      const r = back.set(0, 0, -FISH_JOINTS[i]! * s).applyQuaternion(Q);
      out[first + i]!.compose(v(p.x - r.x, p.y - r.y, p.z - r.z), Q, S.setScalar(s));
    }
  }
}
const M = new Matrix4(), S = new Vector3();

/** How far a line `length` long hangs below straight between ends `apart` (a shallow curve's sag). */
export const sagOf = (length: number, apart: number) => Math.sqrt(Math.max(0, (length - apart) * apart * 0.375));
export { ease };
