// The shapes a person in the office is made of: built once and shared by everyone, so a crowd costs
// a mesh per body part and no geometry or material of its own. Each part is a few primitives merged
// into one geometry (one draw call); colours come from a shared material per colour (`paint`).
//
// Lengths are in the body's own units, the ones gym.ts's reach and pingpong.ts's stance work in:
// hips 0.86 up, shoulders 1.42 up, arms of two 0.27 halves, thighs 0.43, shins 0.36, feet 0.07.
// A limb hangs down from its joint (y 0 at the joint, -length at the next one) and is rounded at
// both ends about the joints themselves, so a bent knee or elbow stays closed.

import { BoxGeometry, CircleGeometry, ConeGeometry, CylinderGeometry, DoubleSide, LatheGeometry, MeshStandardMaterial, SphereGeometry, TorusGeometry, Vector2, type BufferGeometry, type Side } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Look } from "./look.ts";

/** A limb's outline from the joint it hangs from (`top`) to the next (`bottom`), as [radius, y] pairs from the bottom up. */
export interface LimbShape {
  length: number;
  /** Radius at the upper joint, which is also the radius of its rounded end there. */
  top: number;
  /** Radius at the lower joint, likewise. */
  bottom: number;
  /** Bulges along the way: [fraction of the way up from the lower joint, radius]. */
  bulges?: [number, number][];
}

/** The limbs, tapering from a fuller top (thigh, calf, upper arm) to a slimmer wrist or ankle. */
export const LIMBS = {
  thigh: { length: 0.43, top: 0.086, bottom: 0.064, bulges: [[0.35, 0.074], [0.75, 0.09]] },
  shin: { length: 0.36, top: 0.064, bottom: 0.042, bulges: [[0.35, 0.05], [0.72, 0.069]] },
  upperArm: { length: 0.27, top: 0.066, bottom: 0.046, bulges: [[0.7, 0.059]] },
  forearm: { length: 0.215, top: 0.048, bottom: 0.033, bulges: [[0.75, 0.051]] },
} satisfies Record<string, LimbShape>;

const CAP_STEPS = 4;
const ALONG_STEPS = 7;

/** A limb's outline, from the lower joint's pole up to the upper joint's: [radius, y] points. */
export function limbOutline(shape: LimbShape): [number, number][] {
  const { length, top, bottom } = shape;
  const marks: [number, number][] = [[0, bottom], ...(shape.bulges ?? []), [1, top]];
  const radiusAt = (u: number) => {
    let i = 0;
    while (i < marks.length - 2 && u > marks[i + 1]![0]) i++;
    const [u0, r0] = marks[i]!, [u1, r1] = marks[i + 1]!;
    const f = (u - u0) / (u1 - u0);
    return r0 + (r1 - r0) * f * f * (3 - 2 * f);
  };
  const out: [number, number][] = [];
  // The rounded end at the lower joint, then along the limb, then the rounded end at the upper joint.
  for (let i = 0; i < CAP_STEPS; i++) {
    const a = -Math.PI / 2 + (i / CAP_STEPS) * (Math.PI / 2);
    out.push([Math.max(1e-4, bottom * Math.cos(a)), -length + bottom * Math.sin(a)]);
  }
  for (let i = 0; i <= ALONG_STEPS; i++) {
    const u = i / ALONG_STEPS;
    out.push([radiusAt(u), -length + u * length]);
  }
  for (let i = 1; i <= CAP_STEPS; i++) {
    const a = (i / CAP_STEPS) * (Math.PI / 2);
    out.push([Math.max(1e-4, top * Math.cos(a)), top * Math.sin(a)]);
  }
  return out;
}

const lathe = (points: [number, number][], segments: number, phiStart = 0, phiLength = Math.PI * 2) =>
  new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), segments, phiStart, phiLength);

type Place = { at?: [number, number, number]; scale?: [number, number, number]; turn?: [number, number, number] };
/** A primitive scaled, turned (x, then y, then z) and moved into place, ready to merge. */
function placed(g: BufferGeometry, { at = [0, 0, 0], scale = [1, 1, 1], turn = [0, 0, 0] }: Place): BufferGeometry {
  g.scale(...scale);
  if (turn[0]) g.rotateX(turn[0]);
  if (turn[1]) g.rotateY(turn[1]);
  if (turn[2]) g.rotateZ(turn[2]);
  g.translate(...at);
  return g;
}
const merge = (...parts: BufferGeometry[]) => {
  const g = mergeGeometries(parts.map((p) => p.toNonIndexed()), false)!;
  for (const p of parts) p.dispose();
  return g;
};
const ball = (place: Place, w = 10, h = 8) => placed(new SphereGeometry(1, w, h), place);

// ---------------------------------------------------------------- limbs, hands and feet

export const THIGH = lathe(limbOutline(LIMBS.thigh), 10);
/** Knee-length shorts over a bare thigh, open at the hem. */
export const SHORTS_LEG = lathe([[0.086, -0.3], [0.089, -0.28], [0.096, -0.12], [0.096, 0], [0.075, 0.06], [1e-4, 0.088]], 10);
export const SHIN = lathe(limbOutline(LIMBS.shin), 10);
export const UPPER_ARM = lathe(limbOutline(LIMBS.upperArm), 10);
export const FOREARM = lathe(limbOutline(LIMBS.forearm), 10);
/** A T-shirt's short sleeve over the top of the upper arm. */
export const SLEEVE = lathe([[1e-4, -0.135], [0.07, -0.135], [0.074, -0.12], [0.074, -0.04], [0.07, 0], [0.055, 0.045], [0.03, 0.068], [1e-4, 0.075]], 10);
/**
 * A mitten hand round the grip point (the origin, where gym.ts puts the bar and pingpong.ts the
 * paddle's handle): a flat palm and fingers, and a thumb forward.
 */
export const HAND = merge(
  ball({ at: [0, 0.012, 0], scale: [0.027, 0.045, 0.044] }),
  ball({ at: [0, -0.03, -0.004], scale: [0.025, 0.04, 0.04] }, 8, 6),
  ball({ at: [0, 0.01, 0.038], scale: [0.016, 0.03, 0.016], turn: [0.5, 0, 0] }, 8, 6),
);

/** A rounded shoe on a flat sole, from the ankle (origin) down to the floor (-0.07), toes forward. */
export const SHOE = merge(
  placed(new SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), { at: [0, -0.05, 0.035], scale: [0.058, 0.07, 0.122] }),
  placed(new CylinderGeometry(1, 1, 1, 12), { at: [0, -0.059, 0.035], scale: [0.062, 0.022, 0.126] }),
);

// ---------------------------------------------------------------- the trunk

/** The shirt's outline from the waist to the shoulders, round the body's centre line: [radius, y]. */
const TORSO_OUTLINE: [number, number][] = [
  [1e-4, 0.88], [0.15, 0.88], [0.163, 0.92], [0.168, 1.0], [0.164, 1.08], [0.176, 1.17],
  [0.198, 1.27], [0.214, 1.34], [0.222, 1.39], [0.214, 1.44], [0.185, 1.475], [0.13, 1.5], [0.07, 1.51], [1e-4, 1.512],
];
/** How deep the torso is for its width. */
export const TORSO_DEPTH = 0.66;
/** The torso, with a collar round the neck; scaled across by build and front to back by TORSO_DEPTH. */
export const TORSO = merge(
  lathe(TORSO_OUTLINE, 16),
  placed(new TorusGeometry(0.068, 0.018, 6, 14), { at: [0, 1.49, 0], turn: [Math.PI / 2, 0, 0], scale: [1, 1 / TORSO_DEPTH, 1] }),
);
/** The shirt showing down the open front of a jacket. */
export const JACKET_FRONT = lathe(
  TORSO_OUTLINE.filter(([, y]) => y > 1.08 && y < 1.48).map(([r, y]) => [r * 1.015, y]),
  4,
  -0.32,
  0.64,
);
/** The hips, in the trousers' (or shorts' or skirt's) colour: they cover the tops of the legs. */
export const PELVIS = lathe([[1e-4, 0.75], [0.11, 0.75], [0.165, 0.78], [0.19, 0.84], [0.19, 0.9], [0.176, 0.96], [0.166, 1.0], [1e-4, 1.0]], 14);
export const PELVIS_DEPTH = 0.74;
/** An A-line skirt from the waist to above the knee, open at the hem. */
export const SKIRT = lathe([[0.25, 0.68], [0.245, 0.7], [0.215, 0.8], [0.188, 0.9], [0.17, 0.98], [0.166, 1.01], [1e-4, 1.012]], 16);
export const SKIRT_DEPTH = 0.8;
/** A small badge on the chest, in the agent's accent colour. */
export const BADGE = new CircleGeometry(0.035, 16);
export const NECK = new CylinderGeometry(0.054, 0.062, 0.13, 10);

// ---------------------------------------------------------------- the head

export const HEAD_R = 0.165;
/** The head, a little taller than wide, with a nose and ears. */
export const HEAD = merge(
  placed(new SphereGeometry(HEAD_R, 22, 16), { scale: [1, 1.05, 1] }),
  ball({ at: [0, -0.018, HEAD_R - 0.004], scale: [0.024, 0.024, 0.026] }, 8, 6),
  ...([-1, 1] as const).map((s) => ball({ at: [s * (HEAD_R - 0.004), -0.005, -0.008], scale: [0.02, 0.04, 0.03] }, 8, 6)),
);
/** Both eyes in one: dark ovals. */
export const EYES = merge(...([-1, 1] as const).map((s) => ball({ at: [s * 0.057, 0.02, 0.15], scale: [0.019, 0.026, 0.013] })));
/** Both eyes' highlights, which give a face life. */
export const GLINTS = merge(...([-1, 1] as const).map((s) => ball({ at: [s * 0.057 + 0.007, 0.03, 0.161], scale: [0.006, 0.006, 0.004] }, 6, 4)));
/** Both eyebrows, in the hair's colour. */
export const BROWS = merge(...([-1, 1] as const).map((s) => placed(new BoxGeometry(0.048, 0.011, 0.012), { at: [s * 0.06, 0.068, 0.142], turn: [-0.35, 0, s * -0.14] })));
export const MOUTH = placed(new TorusGeometry(0.032, 0.008, 6, 12, Math.PI), { at: [0, -0.06, 0.15], turn: [0, 0, Math.PI] });

// ---------------------------------------------------------------- hair

/** Close-cropped hair over the top and back of the head. */
const cap = () => placed(new SphereGeometry(0.172, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), { at: [0, 0.03, -0.01], turn: [-0.45, 0, 0], scale: [1.06, 1, 1.08] });
/** Hair down over the sides and back to `low` (of the way down the head), open at the face for `open` radians either side of it. */
const helmet = (low: number, open = 0.95) => placed(new SphereGeometry(0.176, 20, 12, Math.PI / 2 + open, Math.PI * 2 - 2 * open, 0, Math.PI * low), { at: [0, 0.008, -0.012], scale: [1.06, 1.04, 1.06] });

export const HAIR: Record<Look["hairStyle"], BufferGeometry | null> = {
  bald: null,
  short: merge(cap(), helmet(0.5, 1.35)),
  long: merge(cap(), helmet(0.7), ball({ at: [0, -0.12, -0.09], scale: [0.16, 0.21, 0.09] }, 14, 10)),
  bob: merge(cap(), helmet(0.66), placed(new TorusGeometry(0.155, 0.035, 6, 20, Math.PI * 2 - 1.9), { at: [0, -0.07, -0.012], turn: [Math.PI / 2, -(Math.PI / 2 + 0.95), 0], scale: [1.08, 1.08, 1] })),
  bun: merge(cap(), helmet(0.55, 1.2), ball({ at: [0, 0.16, -0.1], scale: [0.072, 0.072, 0.072] }, 12, 10)),
  spiky: merge(cap(), ...[-0.08, 0, 0.08].flatMap((x) => [-0.06, 0.04].map((z) => placed(new ConeGeometry(0.042, 0.12, 6), { at: [x, 0.18, z], turn: [z * 3, 0, -x * 3] })))),
  curly: merge(
    ...Array.from({ length: 11 }, (_, i) => {
      const a = (i / 11) * Math.PI * 2;
      return ball({ at: [Math.sin(a) * 0.12, 0.1 + (i % 2) * 0.04, Math.cos(a) * 0.12 - 0.03], scale: [0.065, 0.065, 0.065] }, 8, 6);
    }),
    ball({ at: [0, 0.15, -0.02], scale: [0.1, 0.08, 0.1] }, 10, 8),
    ball({ at: [0, 0.02, -0.08], scale: [0.15, 0.14, 0.1] }, 10, 8),
  ),
  mohawk: merge(cap(), ball({ at: [0, 0.17, -0.01], scale: [0.03, 0.09, 0.16] }, 10, 8)),
};

// ---------------------------------------------------------------- what they wear on the head

export const GLASSES = merge(
  ...([-1, 1] as const).map((s) => placed(new TorusGeometry(0.035, 0.007, 6, 16), { at: [s * 0.058, 0.02, 0.165] })),
  placed(new BoxGeometry(0.05, 0.008, 0.008), { at: [0, 0.02, 0.165] }),
  ...([-1, 1] as const).map((s) => placed(new BoxGeometry(0.006, 0.006, 0.15), { at: [s * 0.152, 0.02, 0.09] })),
);
export const HEADBAND = placed(new TorusGeometry(0.18, 0.018, 8, 24, Math.PI), { at: [0, 0.02, 0], turn: [0, Math.PI / 2, 0] });
export const EARCUPS = merge(...([-1, 1] as const).map((s) => placed(new CylinderGeometry(0.06, 0.06, 0.05, 16), { at: [s * 0.17, 0, 0], turn: [0, 0, Math.PI / 2] })));
export const CAP = merge(
  placed(new SphereGeometry(0.178, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), { at: [0, 0.07, 0] }),
  placed(new CylinderGeometry(0.1, 0.1, 0.015, 20, 1, false, -Math.PI / 2, Math.PI), { at: [0, 0.07, 0.16], turn: [-0.15, 0, 0] }),
);
export const BEANIE = merge(
  placed(new SphereGeometry(0.17, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), { at: [0, 0.06, 0], turn: [-0.3, 0, 0], scale: [1.1, 1.05, 1.1] }),
  placed(new TorusGeometry(0.17, 0.028, 6, 22), { at: [0, 0.035, -0.02], turn: [Math.PI / 2 - 0.3, 0, 0], scale: [1.08, 1.08, 1] }),
);

// ---------------------------------------------------------------- materials

const paints = new Map<string, MeshStandardMaterial>();
/**
 * One shared material per colour and finish: everyone in the same shirt colour draws with the same
 * material. The palette is small, so the cache stays small; nothing here is disposed.
 */
export function paint(color: string, roughness = 0.8, side: Side = 0, glow = 0): MeshStandardMaterial {
  const key = `${color}|${roughness}|${side}|${glow}`;
  let m = paints.get(key);
  if (!m) {
    m = new MeshStandardMaterial({ color, roughness, side, ...(glow ? { emissive: color, emissiveIntensity: glow } : {}) });
    paints.set(key, m);
  }
  return m;
}
export const FACE_DARK = "#1b1d22";
export const EYE_GLINT = "#ffffff";
export const LIPS = "#7a3b34";
export const FRAMES = "#1c1c1c";
export const BAND = "#22252b";
export { DoubleSide };
