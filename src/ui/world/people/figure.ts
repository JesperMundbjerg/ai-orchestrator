// One person's body: where the pelvis, feet and hands are to be becomes a rotation and a place for
// every bone (two-bone reach for arms and legs), so hands are on what they hold and feet stay where
// they stand, whatever the back does. The bones are the model's (scripts/blender/people_body.py): a
// person stands facing +z, so their left is +x. All in the frame of where they stand or sit. First
// made for the fishermen; every human in the world is posed with it (docs/PEOPLE.md).
import { Matrix4, Quaternion, Vector3 } from "three";
import { clamp, facing, v } from "./maths.ts";

export const BODY = ["pelvis", "spine", "chest", "neck", "head", "upper_L", "fore_L", "hand_L", "upper_R", "fore_R", "hand_R",
  "fingers_L", "tips_L", "thumb_L", "fingers_R", "tips_R", "thumb_R", "thigh_L", "shin_L", "foot_L", "thigh_R", "shin_R", "foot_R"] as const;
/** Between two bones that bend against each other, one that takes half the turn: a raised arm keeps its shoulder, a bent knee its roundness. */
const HALVES = [["shoulder_L", "chest", "upper_L"], ["shoulder_R", "chest", "upper_R"], ["elbow_L", "upper_L", "fore_L"], ["elbow_R", "upper_R", "fore_R"],
  ["hip_L", "pelvis", "thigh_L"], ["hip_R", "pelvis", "thigh_R"], ["knee_L", "thigh_L", "shin_L"], ["knee_R", "thigh_R", "shin_R"]] as const;
/** What a person carries: a ponytail that swings, a hat that may lie elsewhere than on the head, and a thing for each hand. */
export const CARRIED = ["pony", "hat", "gear_L", "gear_R"] as const;
/** Every bone of the model, in its order. */
export const BONES = [...BODY, ...HALVES.map((h) => h[0]), ...CARRIED] as const;
export type Bone = (typeof BONES)[number];
export type Rest = Record<Bone, Vector3>;
export type Side = "L" | "R";

/** How a hand holds: round an axis through `at` (the thumb's side towards `axis`), the palm coming from the arm. */
export interface Grip {
  at: Vector3;
  axis: Vector3;
  /** 0 an open hand, 1 a fist round a rod's handle. */
  curl: number;
  /** Where the elbow points, if it is known. */
  pole?: Vector3;
}
export interface Pose {
  /** The pelvis, its turn and its tip backward. */
  hips: Vector3; yaw: number; tilt: number;
  /** The back: bent forward, turned and leaning to the left. */
  bend: number; twist: number; side: number;
  /** Where the eyes look. */
  look: Vector3;
  /** The ankles, and each foot's turn and pitch (positive: the heel up). */
  feet: Record<Side, { at: Vector3; yaw: number; pitch: number }>;
  hands: Record<Side, Grip>;
}
export const newPose = (): Pose => ({
  hips: new Vector3(), yaw: 0, tilt: 0, bend: 0, twist: 0, side: 0, look: new Vector3(0, 1.5, 5),
  feet: { L: { at: new Vector3(), yaw: 0.12, pitch: 0 }, R: { at: new Vector3(), yaw: -0.12, pitch: 0 } },
  hands: { L: { at: new Vector3(), axis: new Vector3(0, 0, 1), curl: 0.5 }, R: { at: new Vector3(), axis: new Vector3(0, 0, 1), curl: 0.5 } },
});

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1), BACK = new Vector3(0, 0, -1);
/** Where in the hand a handle runs: metres along the hand from the wrist, and out from its palm. */
export const HOLD = { along: 0.078, out: 0.0235 };

export class Figure {
  readonly rest: Rest;
  /** The hand's size against a big man's. */
  readonly hand: number;
  readonly at = {} as Record<Bone, Vector3>;
  readonly turn = {} as Record<Bone, Quaternion>;
  /** How far each hand fell short of what it was to hold (metres); 0 when it has it. */
  readonly short: Record<Side, number> = { L: 0, R: 0 };
  /** The height of the shoulders' middle over the pelvis, standing straight. */
  readonly chestUp: number;
  private readonly m = new Matrix4();

  constructor(rest: Rest) {
    this.rest = rest;
    this.hand = rest.hand_L.distanceTo(rest.fingers_L) / 0.088;
    this.chestUp = rest.upper_L.y - rest.pelvis.y;
    for (const b of BONES) { this.at[b] = rest[b].clone(); this.turn[b] = new Quaternion(); }
  }

  /** Puts `child` where its parent, turned as it is, has it. */
  carry(child: Bone, parent: Bone): Vector3 {
    return this.at[child].copy(this.rest[child]).sub(this.rest[parent]).applyQuaternion(this.turn[parent]).add(this.at[parent]);
  }

  /** A limb's two bones from its root to `target`, its joint bending towards `pole`; returns what it lacked. */
  private reach(root: Bone, joint: Bone, end: Bone, target: Vector3, pole: Vector3, forward: Vector3): number {
    const r = this.rest, a = r[root].distanceTo(r[joint]), b = r[joint].distanceTo(r[end]), from = this.at[root];
    const way = v().copy(target).sub(from), far = way.length(), d = clamp(far, Math.abs(a - b) + 0.02, a + b - 0.002);
    way.multiplyScalar(1 / Math.max(far, 1e-6));
    const x = (a * a - b * b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x));
    const out = v().copy(pole).addScaledVector(way, -pole.dot(way)).normalize();
    this.at[joint].copy(from).addScaledVector(way, x).addScaledVector(out, h);
    this.at[end].copy(from).addScaledVector(way, d);
    // Each bone turns from its rest direction, hinging about the joint's own axis.
    const u = v().copy(this.at[joint]).sub(from), l = v().copy(this.at[end]).sub(this.at[joint]);
    const hinge = v().crossVectors(u, l).normalize();
    if (h < 1e-4) hinge.crossVectors(out, way).negate();
    const q = Q0;
    for (const [bone, next, dir] of [[root, joint, u], [joint, end, l]] as const) {
      const d0 = v().copy(r[next]).sub(r[bone]), h0 = v().crossVectors(d0, forward);
      facing(this.turn[bone], dir, hinge).multiply(facing(q, d0, h0).invert());
    }
    return Math.max(0, far - (a + b - 0.002));
  }

  /** The whole body into `pose`. */
  solve(p: Pose): void {
    const { at, turn, rest } = this;
    at.pelvis.copy(p.hips);
    turn.pelvis.setFromAxisAngle(Y, p.yaw).multiply(Q0.setFromAxisAngle(X, -p.tilt));
    const back = (child: Bone, parent: Bone, k: number) => {
      this.carry(child, parent);
      turn[child].copy(turn[parent]).multiply(Q0.setFromAxisAngle(Y, p.twist * k)).multiply(Q0.setFromAxisAngle(X, p.bend * k)).multiply(Q0.setFromAxisAngle(Z, -p.side * k));
    };
    back("spine", "pelvis", 0.45);
    back("chest", "spine", 0.55);
    // The head turns to what it looks at, the neck half of it.
    this.carry("neck", "chest");
    const eye = v().copy(at.neck).addScaledVector(v(0, 1, 0).applyQuaternion(turn.chest), 0.14);
    const to = v().copy(p.look).sub(eye).applyQuaternion(Q0.copy(turn.chest).invert());
    // What is behind is not looked for over the other shoulder: the head comes back to the middle, never snapping across.
    const way = Math.atan2(to.x, to.z), yaw = Math.sign(way) * Math.min(1.25, Math.abs(way), (Math.PI - Math.abs(way)) * 1.4), pitch = clamp(Math.atan2(-to.y, Math.hypot(to.x, to.z)), -0.75, 0.85);
    Q1.setFromAxisAngle(Y, yaw * 0.5).multiply(Q0.setFromAxisAngle(X, pitch * 0.45));
    turn.neck.copy(turn.chest).multiply(Q1);
    this.carry("head", "neck");
    turn.head.copy(turn.neck).multiply(Q1.setFromAxisAngle(Y, yaw * 0.5)).multiply(Q0.setFromAxisAngle(X, pitch * 0.55));
    for (const n of ["L", "R"] as const) {
      const s = n === "L" ? 1 : -1, foot = p.feet[n];
      this.carry(`thigh_${n}`, "pelvis");
      // Knees point where the foot does, a little outward.
      const knee = v(s * 0.16, 0.25, 1).applyAxisAngle(Y, p.yaw * 0.5 + foot.yaw);
      this.reach(`thigh_${n}`, `shin_${n}`, `foot_${n}`, foot.at, knee, BACK);
      turn[`foot_${n}`].setFromAxisAngle(Y, foot.yaw).multiply(Q0.setFromAxisAngle(X, foot.pitch));
      this.arm(n, s, p.hands[n]);
    }
    for (const b of ["pony", "hat"] as const) { this.carry(b, "head"); turn[b].copy(turn.head); }
  }

  /** What hand `n` holds: its thing (gear), upright along the grip's axis, at the grip. */
  hold(n: Side): void {
    const g = `gear_${n}` as const, hand = this.turn[`hand_${n}`];
    this.held(n, this.at[g]);
    // In the hand's own frame the grip's axis is +z (the thumb's side) and the knuckles point along the hand.
    const up = v(0, 0, 1).applyQuaternion(hand), on = v().copy(this.rest[`fingers_${n}`]).sub(this.rest[`hand_${n}`]).applyQuaternion(hand);
    facing(this.turn[g], up, v().crossVectors(up, on));
  }

  /**
   * Every bone as the skin takes it, three texels (the rows of a 3×4 matrix) each, into `out` from
   * `at`, `frame` placing where the person stands (it may scale them).
   */
  write(frame: Matrix4, out: Float32Array, at: number): void {
    for (const [half, a, b] of HALVES) { this.at[half].copy(this.at[b]); this.turn[half].copy(this.turn[a]).slerp(this.turn[b], 0.5); }
    for (const b of BONES) {
      const e = M0.multiplyMatrices(frame, this.matrix(b, M1)).elements;
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out[at++] = e[c * 4 + r]!;
    }
  }

  private arm(n: Side, s: number, g: Grip): void {
    const { at, turn, rest } = this, k = this.hand;
    const upper = `upper_${n}` as const, fore = `fore_${n}` as const, hand = `hand_${n}` as const;
    this.carry(upper, "chest");
    const a0 = v().copy(rest[`fingers_${n}`]).sub(rest[hand]).normalize(), f0 = v(0, 0, 1);
    const p0 = v().crossVectors(a0, f0).multiplyScalar(s);
    const axis = v().copy(g.axis).normalize();
    const pole = g.pole ?? v(s * 0.55, -1, -0.35).applyQuaternion(turn.chest);
    // The hand lies across what it holds, as near as it can in line with the forearm: settled in a few rounds.
    const wrist = v().copy(g.at), along = v(), palm = v();
    const elbow = v().copy(at[upper]).addScaledVector(pole, 0.2);
    for (let i = 0; i < 4; i++) {
      along.copy(g.at).sub(elbow);
      along.addScaledVector(axis, -along.dot(axis));
      if (along.lengthSq() < 1e-6) along.set(0, -1, 0).addScaledVector(axis, axis.y);
      along.normalize();
      palm.crossVectors(along, axis).multiplyScalar(s);
      wrist.copy(g.at).addScaledVector(along, -HOLD.along * k).addScaledVector(palm, -HOLD.out * k);
      this.short[n] = this.reach(upper, fore, hand, wrist, pole, Z);
      elbow.copy(at[fore]);
    }
    M0.makeBasis(along, palm, axis); M1.makeBasis(a0, p0, f0).transpose();
    turn[hand].setFromRotationMatrix(this.m.multiplyMatrices(M0, M1));
    // Fingers close towards the palm about the thumb's side.
    const close = v(0, 0, -s), c = g.curl;
    for (const [bone, parent, a] of [[`fingers_${n}`, hand, 0.15 + 1.12 * c], [`tips_${n}`, `fingers_${n}`, 0.1 + 1.35 * c]] as const) {
      this.carry(bone, parent);
      turn[bone].copy(turn[parent]).multiply(Q0.setFromAxisAngle(close, a));
    }
    const thumb = `thumb_${n}` as const;
    this.carry(thumb, hand);
    turn[thumb].copy(turn[hand]).multiply(Q0.setFromAxisAngle(a0, s * 0.75 * c)).multiply(Q1.setFromAxisAngle(p0, s * -0.18 * c));
  }

  /** Bone `b` as the skin's matrix: from where it was in rest to where it is, in the standing frame. */
  matrix(b: Bone, out: Matrix4): Matrix4 {
    const r = this.rest[b], p = v().copy(r).applyQuaternion(this.turn[b]);
    return out.makeRotationFromQuaternion(this.turn[b]).setPosition(this.at[b].x - p.x, this.at[b].y - p.y, this.at[b].z - p.z);
  }
  /** Where a hand holds, as it ended up (the grip it was given, unless that was out of reach). */
  held(n: Side, out: Vector3): Vector3 {
    const r = this.rest, a = v().copy(r[`fingers_${n}`]).sub(r[`hand_${n}`]).normalize(), p = v().crossVectors(a, Z).multiplyScalar(n === "L" ? 1 : -1);
    return out.copy(a).multiplyScalar(HOLD.along * this.hand).addScaledVector(p, HOLD.out * this.hand).applyQuaternion(this.turn[`hand_${n}`]).add(this.at[`hand_${n}`]);
  }
}
const Q0 = new Quaternion(), Q1 = new Quaternion(), M0 = new Matrix4(), M1 = new Matrix4();
