// The office's poses (walking, crafts, the gym, ping pong: Avatar.tsx, gym.ts, pingpong.ts) on the world's people. Those
// poses are turns of a simpler body's joints, and the bars, paddles and tools are placed by them, in that body's units:
// hips 0.86 up, shoulders 1.42 up, arms of two 0.27 halves. Here they become a Pose for a Figure: the hands exactly where
// the joints have them, the feet where they stand, and the real back, arms and legs in between.
import { Euler, Quaternion, Vector3, type Object3D } from "three";
import type { Figure, Pose } from "./figure.ts";
import { v } from "./maths.ts";

/** The joints the poses turn; of a pair, the first is at -x and the second, the one that holds things, at +x. */
export interface RigJoints {
  upper: Object3D | null; head: Object3D | null;
  legs: (Object3D | null)[]; knees: (Object3D | null)[]; ankles: (Object3D | null)[];
  arms: (Object3D | null)[]; elbows: (Object3D | null)[];
}
/** What bears them: their feet, a seat, the floor they sit on, the bench they lie on, or the bar they hang from. */
export type Stance = "stand" | "sit" | "floor" | "lie" | "hang";
export interface Bearing {
  stance: Stance;
  /** The floor and, sitting, the seat's top, in the body's frame and units. */
  ground: number;
  seat: number;
  /** 0 with something in the hands or the hands on something, 1 with both free: the arms then hang closer, as the body's own do. */
  loose: number;
  /** Where the hands hold a bar, across the body. */
  bar: boolean;
  /** The lower foot is set on the ground and the hips with it, as on a walk. */
  planted: boolean;
  /** How far the head is turned to somebody they listen or talk to, about y. */
  aside: number;
}
const HIP = 0.86, SHOULDER = 1.42, OUT = 0.27, HALF = 0.27, THIGH = 0.43, SHIN = 0.36;
/** From the middle of a sitter's hip joint down to what they sit on. */
const SIT = 0.095;
const NONE = new Euler(), Q = new Quaternion(), QE = new Quaternion(), QU = new Quaternion();
const turn = (o: Object3D | null | undefined) => o?.rotation ?? NONE;

/** Fills `pose` from the joints, for a body whose shoulders are `build` times as wide as theirs. */
export function rigPose(j: RigJoints, b: Bearing, build: number, f: Figure, pose: Pose): Pose {
  const rest = f.rest, bend = turn(j.upper).x, head = turn(j.head);
  const drop = rest.pelvis.y - rest.thigh_L.y, leg = rest.thigh_L.y - rest.foot_L.y;
  pose.yaw = pose.twist = pose.side = 0;
  // The pelvis tips with a bow and the back does the rest.
  pose.tilt = (b.stance === "floor" ? 0.10 : b.stance === "sit" ? 0.06 : 0.02) - bend * 0.45;
  pose.bend = 0.04 + bend * 0.55;
  const hips = pose.hips.set(0, 0, -0.01);
  let mean = 0;
  const feet = [1, 0].map((i) => {
    const t = turn(j.legs[i]).x, k = t + turn(j.knees[i]).x, a = k + turn(j.ankles[i]).x;
    return { y: HIP - THIGH * Math.cos(t) - SHIN * Math.cos(k), z: -THIGH * Math.sin(t) - SHIN * Math.sin(k), pitch: a };
  });
  mean = (feet[0]!.y + feet[1]!.y) / 2;
  const middle = (feet[0]!.z + feet[1]!.z) / 2, grown = leg / (THIGH + SHIN);
  if (b.stance === "stand") {
    // The same bend at the knees on longer legs: the hips as much further from the feet. A walker's foot in the air counts less.
    const low = Math.min(feet[0]!.y, feet[1]!.y), down = b.planted ? b.ground + 0.07 - low : 0, base = mean * 0.3 + low * 0.7;
    hips.y = base + rest.foot_L.y - 0.07 + (HIP - base) * grown + drop;
    hips.z = middle * (1 - grown) - 0.01;
    if (b.planted) {
      // On longer legs the same swing ends as much higher.
      hips.y = Math.max(...feet.map((q) => b.ground + rest.foot_L.y + Math.sqrt(Math.max(0, leg * leg - (q.z - middle) ** 2)))) * 0.25
        + Math.min(...feet.map((q) => b.ground + rest.foot_L.y + Math.sqrt(Math.max(0, leg * leg - (q.z - middle) ** 2)))) * 0.75 + drop - 0.004;
      for (const q of feet) q.y += down;
    }
  } else if (b.stance === "sit" || b.stance === "floor") hips.y = b.seat + SIT + drop;
  else hips.y = HIP + SHOULDER - HIP - f.chestUp;
  (["L", "R"] as const).forEach((n, i) => {
    const s = n === "L" ? 1 : -1, foot = pose.feet[n], from = feet[i]!;
    foot.yaw = s * (b.stance === "lie" || b.stance === "hang" ? 0.05 : 0.13);
    foot.pitch = from.pitch;
    if (b.stance === "sit") {
      // The shins hang over the seat's edge and the feet are on the floor, one a little before the other.
      foot.at.set(s * 0.115, b.ground + rest.foot_L.y, 0.46 + s * 0.035);
      foot.pitch = 0;
    } else if (b.stance === "floor") {
      foot.at.set(s * 0.14, b.ground + rest.foot_L.y, 0.62 + s * 0.06);
      foot.pitch = -0.1;
    } else {
      // On the toes or the heel, the ankle is that much higher.
      const up = b.planted ? Math.max(0, Math.sin(from.pitch)) * 0.12 + Math.max(0, -Math.sin(from.pitch)) * 0.045 : 0;
      foot.at.set(s * (b.stance === "stand" ? 0.108 : 0.1), from.y + rest.foot_L.y - 0.07 + up, from.z);
    }
  });
  // Where they look: as the head is turned, over the bent back.
  const nod = bend + head.x, way = head.y + b.aside;
  pose.look.set(Math.sin(way) * Math.cos(nod), -Math.sin(nod), Math.cos(way) * Math.cos(nod)).multiplyScalar(6).add(v(0, hips.y + 0.63, 0));
  QU.setFromAxisAngle(v(1, 0, 0), bend);
  (["L", "R"] as const).forEach((n, k) => {
    const i = 1 - k, s = n === "L" ? 1 : -1, grip = pose.hands[n];
    Q.setFromEuler(turn(j.arms[i]));
    const shoulder = v(s * OUT * build, SHOULDER - HIP, 0);
    const elbow = v(0, -HALF, 0).applyQuaternion(Q).add(shoulder);
    QE.setFromEuler(turn(j.elbows[i])).premultiply(Q);
    grip.at.set(0, -HALF, 0).applyQuaternion(QE).add(elbow).applyQuaternion(QU);
    grip.at.y += HIP;
    elbow.applyQuaternion(QU).y += HIP;
    // Their own shoulders are narrower: free arms hang from those.
    grip.at.x -= s * b.loose * Math.max(0, OUT * build - Math.abs(rest[`upper_${n}`].x) - 0.045) * 0.8;
    // And they are longer: hanging free, nearly straight.
    grip.at.addScaledVector(v().copy(grip.at).sub(v(s * OUT * build, SHOULDER - HIP, 0).applyQuaternion(QU).add(v(0, HIP, 0))).normalize(), 0.045 * b.loose);
    if (b.stance === "floor") grip.at.set(s * 0.25, b.ground + 0.035, -0.30);
    if (b.bar) grip.axis.set(-s, 0, 0).applyQuaternion(QU);
    else grip.axis.set(0, 0, 1).applyQuaternion(QE).applyQuaternion(QU);
    grip.curl = 0.3 + 0.65 * (b.bar ? 1 : 1 - b.loose);
    // The elbow where theirs is, and out and back when their arm is straight.
    const line = v().copy(grip.at).sub(v().copy(shoulder).applyQuaternion(QU).add(v(0, HIP, 0))), mid = v().copy(elbow).sub(grip.at).addScaledVector(line, 0.5);
    (grip.pole ??= new Vector3()).copy(mid).multiplyScalar(9).add(v(s * 0.10, -0.36, -0.30).applyQuaternion(QU));
  });
  return pose;
}
