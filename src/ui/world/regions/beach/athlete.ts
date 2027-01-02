// A beach-volleyball athlete's skeleton: 22 rigid bones, their joint angles (a pose) and the
// forward kinematics that turn a pose into one 4×4 matrix per bone. Pure: no three.js, no React, no
// allocation after module load. rally.ts poses the athletes; Players.tsx draws them, every vertex
// of an athlete bound to one bone (people/, athletePeople.ts), the matrices read from a small texture.
//
// Frames: an athlete stands facing +z with y up, so its left side is +x. The root is the pelvis,
// placed in plan at (x, z) and turned by `yaw` about y (three's rotation.y: yaw 0 faces +z, π/2
// faces +x). Its height is not posed: after the bones are placed the whole body is lifted so its
// lowest point is on the sand (y 0), plus the pose's AIR, the clearance of a jump. Standing,
// crouching, lying in a dive and landing therefore all keep the body on the ground with no IK.

/** The bones, in parent-before-child order. */
export const BONE = {
  pelvis: 0, chest: 1, head: 2, hair: 3, ponytail: 4, cap: 5, visor: 6, glasses: 7,
  lUpper: 8, lFore: 9, lHand: 10, rUpper: 11, rFore: 12, rHand: 13,
  lThigh: 14, lShin: 15, lFoot: 16, rThigh: 17, rShin: 18, rFoot: 19,
  number1: 20, number2: 21,
} as const;
export const BONES = 22;
export const PARENT: readonly number[] = [-1, 0, 1, 2, 2, 2, 2, 2, 1, 8, 9, 1, 11, 12, 0, 14, 15, 0, 17, 18, 1, 1];

/** Segment lengths and joint places (metres, an athlete of scale 1: about 1.9 m tall). */
export const BODY = {
  hip: 0.98, waist: 0.1, shoulderY: 0.46, shoulderX: 0.19, neck: 0.55,
  upper: 0.3, fore: 0.26, hand: 0.18, hipX: 0.095, thigh: 0.44, shin: 0.43, ankle: 0.07,
} as const;

/** Each bone's joint, in its parent's frame (the root's in the athlete's frame, at the pelvis). */
const OFFSET = new Float64Array([
  0, BODY.hip, 0, // pelvis
  0, BODY.waist, 0, // chest (the waist joint)
  0, BODY.neck, 0.01, // head (the base of the neck)
  0, 0, 0, 0, 0.2, -0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, // hair, ponytail (tied at the back of the head), cap, visor, glasses
  BODY.shoulderX, BODY.shoulderY, 0, 0, -BODY.upper, 0, 0, -BODY.fore, 0, // left arm
  -BODY.shoulderX, BODY.shoulderY, 0, 0, -BODY.upper, 0, 0, -BODY.fore, 0, // right arm
  BODY.hipX, -0.04, 0, 0, -BODY.thigh, 0, 0, -BODY.shin, 0, // left leg
  -BODY.hipX, -0.04, 0, 0, -BODY.thigh, 0, 0, -BODY.shin, 0, // right leg
  0, 0, 0, 0, 0, 0, // the jersey's numbers: in the chest's frame
]);

/**
 * A pose: joint angles in radians, and AIR in metres. Signs read as an athlete would: flex raises
 * a limb forward (an arm straight overhead is π), abduction takes it out to its own side, a knee
 * and an elbow bend with positive angles, PITCH and BEND lean forward, and ANKLE is the foot's own
 * pitch against level ground (0 flat, positive toes down), whatever the leg does.
 */
export const P = {
  PITCH: 0, ROLL: 1, BEND: 2, TWIST: 3, SIDE: 4, HEAD_PITCH: 5, HEAD_YAW: 6,
  L_FLEX: 7, L_ABD: 8, L_TWIST: 9, L_ELBOW: 10, L_WRIST: 11,
  R_FLEX: 12, R_ABD: 13, R_TWIST: 14, R_ELBOW: 15, R_WRIST: 16,
  L_HIP: 17, L_HIP_ABD: 18, L_KNEE: 19, L_ANKLE: 20,
  R_HIP: 21, R_HIP_ABD: 22, R_KNEE: 23, R_ANKLE: 24,
  AIR: 25, PONY: 26,
} as const;
export const POSE_LEN = 27;

/** How an athlete looks: its size, and which of the optional bones it shows. */
export interface Look {
  scale: number;
  /** 0 short hair, 1 a ponytail. */
  hair: 0 | 1;
  /** 0 bare-headed, 1 a cap, 2 a visor. */
  hat: 0 | 1 | 2;
  glasses: boolean;
  /** The jersey's number, 1 or 2. */
  number: 1 | 2;
}

/** Whether `look` shows bone `b`; a hidden bone is drawn collapsed to a point. */
export function shows(look: Look, b: number): boolean {
  switch (b) {
    case BONE.hair: return look.hat !== 1 || look.hair === 1;
    case BONE.ponytail: return look.hair === 1;
    case BONE.cap: return look.hat === 1;
    case BONE.visor: return look.hat === 2;
    case BONE.glasses: return look.glasses;
    case BONE.number1: return look.number === 1;
    case BONE.number2: return look.number === 2;
    default: return true;
  }
}

/**
 * Points on the body's surface, in their bone's frame, that may touch the ground: heels, toes,
 * knees, hands, chest, belly and forehead. The lowest is put on the sand.
 */
const GROUND_POINTS: readonly (readonly [number, number, number, number])[] = [
  [BONE.lFoot, 0, -BODY.ankle, -0.06], [BONE.lFoot, 0, -BODY.ankle, 0.19],
  [BONE.rFoot, 0, -BODY.ankle, -0.06], [BONE.rFoot, 0, -BODY.ankle, 0.19],
  [BONE.lShin, 0, -0.02, 0.06], [BONE.rShin, 0, -0.02, 0.06],
  [BONE.lHand, 0, -0.17, 0], [BONE.rHand, 0, -0.17, 0],
  [BONE.chest, 0, 0.3, 0.14], [BONE.chest, 0, 0.08, 0.13], [BONE.pelvis, 0, -0.02, 0.12],
  [BONE.head, 0, 0.17, 0.12], [BONE.lThigh, 0, -0.22, 0.08], [BONE.rThigh, 0, -0.22, 0.08],
];

// Scratch, allocated once: the bones' matrices in the court's frame, and one local matrix.
const world = new Float64Array(BONES * 16);
const local = new Float64Array(16);

function identity(m: Float64Array, x: number, y: number, z: number) {
  m.fill(0);
  m[0] = m[5] = m[10] = m[15] = 1;
  m[12] = x; m[13] = y; m[14] = z;
}
/** m = m · Rx(a), in place (column-major). */
function rx(m: Float64Array, a: number) {
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let r = 0; r < 3; r++) {
    const y = m[4 + r]!, z = m[8 + r]!;
    m[4 + r] = y * c + z * s;
    m[8 + r] = z * c - y * s;
  }
}
function ry(m: Float64Array, a: number) {
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let r = 0; r < 3; r++) {
    const x = m[r]!, z = m[8 + r]!;
    m[r] = x * c - z * s;
    m[8 + r] = x * s + z * c;
  }
}
function rz(m: Float64Array, a: number) {
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let r = 0; r < 3; r++) {
    const x = m[r]!, y = m[4 + r]!;
    m[r] = x * c + y * s;
    m[4 + r] = y * c - x * s;
  }
}
/** world[b] = world[parent] · local. */
function place(b: number) {
  const p = PARENT[b]!, o = b * 16, q = p * 16;
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    world[o + c * 4 + r] = world[q + r]! * local[c * 4]! + world[q + 4 + r]! * local[c * 4 + 1]! + world[q + 8 + r]! * local[c * 4 + 2]! + world[q + 12 + r]! * local[c * 4 + 3]!;
  }
}
function joint(b: number) {
  identity(local, OFFSET[b * 3]!, OFFSET[b * 3 + 1]!, OFFSET[b * 3 + 2]!);
}

/** The y of point (px, py, pz) of bone b, as last placed. */
const yOf = (b: number, px: number, py: number, pz: number) => world[b * 16 + 1]! * px + world[b * 16 + 5]! * py + world[b * 16 + 9]! * pz + world[b * 16 + 13]!;

/**
 * Pose one athlete: `pose` (POSE_LEN values from `at`) at plan (x, z) turned by `yaw`, its lowest
 * point AIR over the sand. Writes BONES column-major 4×4 matrices (three's Matrix4 layout) into
 * `out` from `outAt`, in the court's frame; a bone `look` hides is collapsed to a point.
 * Given `height`, the pelvis is put at that y instead of settling the body on the sand (someone
 * lying on a lounger); given `mask` (bit b set: bone b shown), it says which bones show instead of `look`.
 */
export function poseBones(pose: ArrayLike<number>, at: number, x: number, z: number, yaw: number, look: Look, out: Float32Array, outAt: number, height = NaN, mask = -1): void {
  const a = (k: number) => pose[at + k]!;
  const s = look.scale;
  // The root: the pelvis, its height settled below.
  identity(world, x, 0, z);
  ry(world, yaw); rx(world, a(P.PITCH)); rz(world, a(P.ROLL));
  for (let i = 0; i < 12; i++) world[i] = world[i]! * s;
  for (let b = 1; b < BONES; b++) {
    joint(b);
    switch (b) {
      case BONE.chest: ry(local, a(P.TWIST)); rx(local, a(P.BEND)); rz(local, a(P.SIDE)); break;
      case BONE.head: ry(local, a(P.HEAD_YAW)); rx(local, -a(P.HEAD_PITCH)); break;
      case BONE.ponytail: rx(local, a(P.PONY)); break;
      case BONE.lUpper: rx(local, -a(P.L_FLEX)); rz(local, a(P.L_ABD)); ry(local, a(P.L_TWIST)); break;
      case BONE.rUpper: rx(local, -a(P.R_FLEX)); rz(local, -a(P.R_ABD)); ry(local, -a(P.R_TWIST)); break;
      case BONE.lFore: rx(local, -a(P.L_ELBOW)); break;
      case BONE.rFore: rx(local, -a(P.R_ELBOW)); break;
      case BONE.lHand: rx(local, -a(P.L_WRIST)); break;
      case BONE.rHand: rx(local, -a(P.R_WRIST)); break;
      case BONE.lThigh: rx(local, -a(P.L_HIP)); rz(local, a(P.L_HIP_ABD)); break;
      case BONE.rThigh: rx(local, -a(P.R_HIP)); rz(local, -a(P.R_HIP_ABD)); break;
      case BONE.lShin: rx(local, a(P.L_KNEE)); break;
      case BONE.rShin: rx(local, a(P.R_KNEE)); break;
      // The foot's own pitch against the ground: undo the leg's forward turns, then the ankle.
      case BONE.lFoot: rx(local, a(P.L_ANKLE) - a(P.PITCH) + a(P.L_HIP) - a(P.L_KNEE)); break;
      case BONE.rFoot: rx(local, a(P.R_ANKLE) - a(P.PITCH) + a(P.R_HIP) - a(P.R_KNEE)); break;
    }
    place(b);
  }
  // Settle on the sand: the lowest ground point at AIR (the points scale with the bones).
  let lift: number;
  if (Number.isNaN(height)) {
    let low = Infinity;
    for (const [b, px, py, pz] of GROUND_POINTS) low = Math.min(low, yOf(b, px, py, pz));
    lift = a(P.AIR) - low;
  } else lift = height;
  for (let b = 0; b < BONES; b++) {
    const o = b * 16, w = outAt + b * 16;
    if (mask === -1 ? shows(look, b) : (mask >> b) & 1) {
      for (let k = 0; k < 16; k++) out[w + k] = world[o + k]!;
      out[w + 13] = world[o + 13]! + lift;
    } else {
      for (let k = 0; k < 12; k++) out[w + k] = 0;
      out[w + 12] = world[o + 12]!; out[w + 13] = world[o + 13]! + lift; out[w + 14] = world[o + 14]!; out[w + 15] = 1;
    }
  }
}

/** Point (px, py, pz) of bone b, in a bone set written by poseBones, into `out` (x, y, z from `outAt`). */
export function bonePoint(bones: ArrayLike<number>, at: number, b: number, px: number, py: number, pz: number, out: Float64Array | number[], outAt = 0): void {
  const o = at + b * 16;
  for (let r = 0; r < 3; r++) out[outAt + r] = bones[o + r]! * px + bones[o + 4 + r]! * py + bones[o + 8 + r]! * pz + bones[o + 12 + r]!;
}
