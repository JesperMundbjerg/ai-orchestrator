// The founder's owl's baked shapes: a Eurasian eagle-owl (ear tufts, orange eyes, a tawny facial
// disc with a dark rim, a streaked buff front, feathered legs and dark talons), and the ski boots and
// skis it wears on the mountain. Built once, vertex-coloured and faceted like the office; in the owl's
// own units (Bird at scale 1), facing -Z. `owlRig` and `poseRig` place the parts from an OwlPose.
import { BoxGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, Euler, Float32BufferAttribute, Group, IcosahedronGeometry, Matrix4, Quaternion, Vector3, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { BODY_TILT, BOOT_HEIGHT, HEAD_PIVOT, PLATE, SHOULDER_Y, SKI_BACK, SKI_FRONT, SKI_HALF_WIDTH, SKI_THICK, TIP_AT, type OwlPose } from "./owlPose.ts";

type V3 = [number, number, number];
type Turn = V3 | Quaternion;
/** Ball: 20 faces; round: 80; smooth: 320; cone: n-sided, base at the origin, tip up +Y; disc: a flat 12-sided disc facing -Z; box. */
type Kind = "ball" | "round" | "smooth" | "cone" | "cone4" | "disc" | "box";
interface Shaper {
  part: (kind: Kind, at: V3, size: V3, color: string, turn?: Turn) => void;
  /** A small mark lying on an ellipsoid's surface: at azimuth (0 is -Z, positive towards +X) and elevation, its depth along the surface normal. */
  mark: (centre: V3, radii: V3, azimuth: number, elevation: number, size: V3, color: string, spin?: number) => void;
  blob: (at: V3, size: V3, color: string, cone?: boolean, yaw?: number, round?: boolean) => void;
  box: (at: V3, size: V3, color: string, turn?: V3) => void;
}

const FORWARD = new Vector3(0, 0, -1), UP = new Vector3(0, 1, 0);
const source = (kind: Kind): BufferGeometry => {
  switch (kind) {
    case "ball": return new IcosahedronGeometry(1, 0);
    case "round": return new IcosahedronGeometry(1, 1);
    case "smooth": return new IcosahedronGeometry(1, 2);
    case "cone": return new ConeGeometry(1, 1, 5).translate(0, 0.5, 0);
    case "cone4": return new ConeGeometry(1, 1, 4).translate(0, 0.5, 0);
    case "disc": return new CircleGeometry(1, 12).rotateY(Math.PI);
    case "box": return new BoxGeometry();
  }
};
const quat = (turn: Turn | undefined) => turn instanceof Quaternion ? turn : new Quaternion().setFromEuler(new Euler(...(turn ?? [0, 0, 0])));
/** The turn that points +Y along this direction. */
const toward = (x: number, y: number, z: number) => new Quaternion().setFromUnitVectors(UP, new Vector3(x, y, z).normalize());

function bake(draw: (s: Shaper) => void): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const add = (from: BufferGeometry, matrix: Matrix4, hex: string) => {
    const part = from.index ? from.toNonIndexed() : from;
    if (part !== from) from.dispose();
    part.deleteAttribute("uv");
    part.deleteAttribute("normal");
    part.applyMatrix4(matrix);
    const color = new Color(hex), colors = new Float32Array(part.getAttribute("position").count * 3);
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
    part.setAttribute("color", new Float32BufferAttribute(colors, 3));
    parts.push(part);
  };
  const part: Shaper["part"] = (kind, at, size, hex, turn) => add(source(kind), new Matrix4().compose(new Vector3(...at), quat(turn), new Vector3(...size)), hex);
  const n = new Vector3(), d = new Vector3();
  const mark: Shaper["mark"] = (c, r, az, el, size, hex, spin = 0) => {
    d.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    n.set(d.x / r[0], d.y / r[1], d.z / r[2]).normalize();
    // Its long side runs along the surface's up (a meridian), turned by `spin`.
    const q = new Quaternion().setFromUnitVectors(FORWARD, n).multiply(new Quaternion().setFromAxisAngle(FORWARD, spin));
    part("ball", [c[0] + r[0] * d.x, c[1] + r[1] * d.y, c[2] + r[2] * d.z], size, hex, q);
  };
  draw({
    part, mark,
    blob: (at, size, hex, cone = false, yaw = 0, round = false) => {
      const g = cone ? new ConeGeometry(1, 1, 4).rotateX(-Math.PI / 2) : new IcosahedronGeometry(1, round ? 1 : 0);
      add(g, new Matrix4().makeTranslation(...at).multiply(new Matrix4().makeRotationY(yaw)).multiply(new Matrix4().makeScale(...size)), hex);
    },
    box: (at, size, hex, turn = [0, 0, 0]) => part("box", at, size, hex, turn),
  });
  const geometry = mergeGeometries(parts)!;
  parts.forEach(p => p.dispose());
  // Flat shading takes its normals from the faces; these are only for anything that asks.
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

// Eagle-owl plumage.
const BACK = "#76502f", BACK_DARK = "#553a23", BACK_LIGHT = "#9c7449", BELLY = "#d6a868", BREAST = "#c68f52";
const STREAK = "#4a3020", BAR = "#a57a4b", DISC = "#dcaa6c", RIM = "#452d1d", BROW = "#efe0c0", THROAT = "#ecdfc2";
const IRIS = "#f5911f", PUPIL = "#0b0806", BEAK = "#2b2522", TALON = "#1b1512";
export const THIGH_COLOR = "#c49863", SHIN_COLOR = "#dcc093";

/** The body's core in its upright frame (before BODY_TILT): centre and radii. */
export const CORE: { at: V3; radii: V3 } = { at: [0, -0.02, 0], radii: [0.25, 0.32, 0.235] };
const BELLY_AT: V3 = [0, -0.01, -0.08], BELLY_R: V3 = [0.212, 0.3, 0.185];

/**
 * The body: an upright egg, tilted forward by BODY_TILT (so seated, leaning back by as much, it sits
 * upright), with a buff front streaked above and barred below, a mottled back and a short tail.
 */
export function owlBody(): BufferGeometry {
  const g = bake(({ part, mark }) => {
    part("smooth", CORE.at, CORE.radii, BACK);
    part("round", BELLY_AT, BELLY_R, BELLY);
    // Bold dark streaks down the breast, finer bars across the belly below.
    const front: V3 = [BELLY_R[0] + 0.003, BELLY_R[1] + 0.003, BELLY_R[2] + 0.004];
    for (let row = 0; row < 3; row++) for (let i = 0; i < 4 - (row % 2); i++) {
      const az = (i - (3 - (row % 2)) / 2) * 0.36;
      mark(BELLY_AT, front, az, 0.68 - row * 0.2, [0.011, 0.04, 0.008], STREAK);
    }
    for (let row = 0; row < 4; row++) for (let i = -2; i <= 2; i++) {
      if ((row + i) % 2) continue;
      mark(BELLY_AT, front, i * 0.28, 0.08 - row * 0.19, [0.036, 0.008, 0.008], BAR);
    }
    // The back, as the chase camera sees it: fine dark streaks, a few paler flecks.
    const back: V3 = [CORE.radii[0] + 0.003, CORE.radii[1] + 0.003, CORE.radii[2] + 0.004];
    for (let i = 0; i < 12; i++) {
      const az = Math.PI + (i % 6 - 2.5) * 0.3, el = 0.5 - Math.floor(i / 6) * 0.42 + (i % 2) * 0.12;
      mark(CORE.at, back, az, el, i % 4 === 1 ? [0.022, 0.016, 0.006] : [0.01, 0.038, 0.006], i % 4 === 1 ? BACK_LIGHT : BACK_DARK);
    }
    // Feathered trousers round the hips.
    for (const side of [-1, 1]) part("round", [side * 0.1, -0.25, -0.07], [0.085, 0.09, 0.085], THIGH_COLOR);
    // A short tail, fanned, down and back.
    for (let i = -2; i <= 2; i++) {
      part("ball", [i * 0.042, -0.26, 0.21 - Math.abs(i) * 0.01], [0.04, 0.13, 0.016], i % 2 ? BACK : BACK_DARK, [-1.2, 0, -i * 0.12]);
      part("ball", [i * 0.05, -0.31, 0.3 - Math.abs(i) * 0.012], [0.034, 0.03, 0.012], BACK_LIGHT, [-1.2, 0, -i * 0.12]);
    }
  });
  return g.rotateX(-BODY_TILT);
}

/** Where the head's middle is from its pivot (HEAD_PIVOT), and its radii: wider than tall. */
export const SKULL: { at: V3; radii: V3 } = { at: [0, 0.16, -0.03], radii: [0.245, 0.205, 0.215] };

/**
 * The head, from its pivot at the neck: a big, slightly flattened round head; a two-lobed tawny facial
 * disc with a dark rim; large forward-facing orange eyes (dark ring, iris, pupil, highlight) set in it,
 * pale brows in a V, a small hooked beak between and below them, a white throat and ear tufts.
 */
export function owlHead(): BufferGeometry {
  const [cx, cy, cz] = SKULL.at;
  const at = (x: number, y: number, z: number): V3 => [cx + x, cy + y, cz + z];
  return bake(({ part, mark }) => {
    part("smooth", SKULL.at, SKULL.radii, BACK);
    // Crown and nape: dark streaks, a few paler flecks.
    const crown: V3 = [SKULL.radii[0] + 0.004, SKULL.radii[1] + 0.004, SKULL.radii[2] + 0.004];
    for (let i = 0; i < 14; i++) {
      const az = Math.PI + (i % 5 - 2) * 0.42 + (i % 2) * 0.1, el = 0.8 - Math.floor(i / 5) * 0.38;
      mark(SKULL.at, crown, az, el, i % 5 === 3 ? [0.018, 0.014, 0.005] : [0.009, 0.03, 0.005], i % 5 === 3 ? BACK_LIGHT : BACK_DARK);
    }
    for (const side of [-1, 1]) for (let i = 0; i < 3; i++) mark(SKULL.at, crown, side * (0.95 + i * 0.28), 0.5 - i * 0.15, [0.009, 0.028, 0.005], BACK_DARK);
    // The facial disc: two tawny lobes, one round each eye, and behind them a dark rim that shows
    // only round their edge.
    for (const side of [-1, 1]) {
      part("round", at(side * 0.09, -0.012, -0.13), [0.14, 0.168, 0.07], RIM, [0, side * 0.2, 0]);
      part("round", at(side * 0.087, -0.004, -0.14), [0.116, 0.142, 0.096], DISC, [0, side * 0.2, 0]);
    }
    // Pale brows rising from the beak to the ear tufts, in a stern V.
    for (const side of [-1, 1]) part("ball", at(side * 0.06, 0.085, -0.214), [0.066, 0.019, 0.03], BROW, [0, side * 0.25, side * 0.38]);
    // The eyes look straight ahead, set in the disc.
    for (const side of [-1, 1]) {
      const x = side * 0.087, y = 0.006, yaw: V3 = [0, side * 0.12, 0];
      part("disc", at(x, y, -0.236), [0.064, 0.064, 0.012], PUPIL, yaw);
      part("disc", at(x, y, -0.241), [0.055, 0.055, 0.01], IRIS, yaw);
      part("disc", at(x + side * 0.002, y - 0.002, -0.246), [0.029, 0.029, 0.006], PUPIL, yaw);
      part("disc", at(x + 0.018, y + 0.02, -0.25), [0.011, 0.011, 0.004], "#fffaf0", yaw);
      // A heavy upper lid, which gives the stare.
      part("ball", at(x, y + 0.055, -0.234), [0.066, 0.016, 0.02], DISC, [0.25, side * 0.12, 0]);
    }
    // A small hooked beak, pointing down, from a dark cere between the eyes.
    part("ball", at(0, -0.03, -0.236), [0.026, 0.024, 0.02], BEAK);
    part("cone4", at(0, -0.035, -0.246), [0.024, 0.075, 0.02], BEAK, toward(0, -1, -0.32));
    part("cone4", at(0, -0.1, -0.262), [0.012, 0.022, 0.01], BEAK, toward(0, -0.5, 0.6));
    // The white throat under the face.
    part("round", at(0, -0.168, -0.112), [0.08, 0.036, 0.05], THROAT);
    // Ear tufts, up and out, a little back; dark with a paler front edge.
    for (const side of [-1, 1]) {
      part("cone", at(side * 0.135, 0.13, -0.065), [0.048, 0.16, 0.026], BACK_DARK, toward(side * 0.42, 0.9, 0.12));
      part("cone", at(side * 0.13, 0.125, -0.085), [0.03, 0.12, 0.014], BREAST, toward(side * 0.38, 0.92, 0.04));
    }
  });
}

/** The inner wing, from the shoulder out along +X to the wrist (TIP_AT): coverts over barred secondaries, pale underneath. */
export function owlWing(): BufferGeometry {
  return bake(({ part, blob }) => {
    blob([0.2, -0.012, 0.02], [0.25, 0.05, 0.2], "#e3c9a0");
    blob([0.2, 0.004, 0], [0.26, 0.062, 0.2], BACK);
    blob([0.18, 0.04, -0.06], [0.2, 0.03, 0.1], BACK_LIGHT);
    for (let i = 0; i < 5; i++) {
      const x = 0.07 + i * 0.075;
      part("ball", [x, -0.004, 0.13], [0.05, 0.02, 0.12], i % 2 ? BACK : BACK_DARK);
      part("ball", [x, 0.006, 0.15], [0.044, 0.018, 0.016], BAR);
    }
  });
}
/** Primaries, fanned and barred; they overlap the wrist so folding never opens a visible gap. */
export function owlWingTip(): BufferGeometry {
  return bake(({ part, blob }) => {
    for (let i = 0; i < 5; i++) {
      const yaw = -i * 0.13, length = 0.26 - i * 0.02, x = 0.16 - i * 0.022, z = -0.1 + i * 0.066;
      blob([x, -0.006, z], [length, 0.028, 0.056], i % 2 ? "#694a30" : "#5a3f28", false, yaw);
      for (const along of [0.15, 0.55]) {
        const ax = x + Math.cos(yaw) * length * (along - 0.1), az = z - Math.sin(yaw) * length * (along - 0.1);
        part("ball", [ax, 0.006, az], [0.016, 0.022, 0.05], "#c9a06a", [0, yaw, 0]);
      }
    }
    blob([0.07, 0.026, 0.015], [0.06, 0.022, 0.17], BACK_LIGHT);
  });
}

/** A leg segment: a six-sided taper from its base (y 0, radius 1) to its end (y 1, radius 0.8), scaled per instance. */
export function legSegment(): BufferGeometry {
  const g = new CylinderGeometry(0.8, 1, 1, 6).translate(0, 0.5, 0);
  g.deleteAttribute("uv");
  return g;
}
/** Feathered all the way down: thick thighs, feathered shins. */
export const THIGH_RADIUS = 0.066, SHIN_RADIUS = 0.034;

/** A foot at the ankle (origin): feathered toes, three forward (-Z) and one back, each with a dark curved talon. */
export function owlFoot(): BufferGeometry {
  return bake(({ part }) => {
    part("round", [0, 0, 0], [0.042, 0.036, 0.042], SHIN_COLOR);
    for (const yaw of [-0.45, 0, 0.45, Math.PI]) {
      const s = Math.sin(yaw), c = Math.cos(yaw), reach = yaw === Math.PI ? 0.04 : 0.058;
      part("ball", [-s * reach, -0.014, -c * reach], [0.024, 0.02, reach * 0.95], SHIN_COLOR, [0, yaw, 0]);
      // The talon hooks down from the toe's end.
      const tx = -s * reach * 1.85, tz = -c * reach * 1.85;
      part("cone4", [tx, -0.012, tz], [0.011, 0.034, 0.011], TALON, toward(-s, -0.25, -c));
      part("cone4", [tx - s * 0.03, -0.02, tz - c * 0.03], [0.008, 0.024, 0.008], TALON, toward(-s * 0.3, -1, -c * 0.3));
    }
  });
}

export const BOOT = "#f4f6f8", BOOT_DARK = "#2b2e34", BOOT_RED = "#c8302a";
/**
 * A ski boot round the ankle (origin): a white shell with a dark sole, two buckles and a red power
 * strap; the sole's underside is BOOT_HEIGHT - PLATE below the ankle, where it stands on the binding.
 */
export function skiBoot(): BufferGeometry {
  const sole = -(BOOT_HEIGHT - PLATE);
  return bake(({ blob, box }) => {
    box([0, sole + 0.016, -0.035], [0.118, 0.032, 0.34], BOOT_DARK);
    box([0, sole + 0.07, -0.045], [0.13, 0.078, 0.3], BOOT);
    box([0, sole + 0.08, -0.17], [0.122, 0.06, 0.09], BOOT, [0.45, 0, 0]);
    box([0, 0.0, 0.02], [0.126, 0.15, 0.15], BOOT, [-0.18, 0, 0]);
    box([0, 0.062, 0.03], [0.134, 0.028, 0.158], BOOT_RED, [-0.18, 0, 0]);
    box([0, sole + 0.11, -0.11], [0.136, 0.016, 0.03], BOOT_DARK);
    box([0, -0.03, -0.05], [0.136, 0.016, 0.03], BOOT_DARK, [-0.18, 0, 0]);
    // A cuff of leg feathers where the leg goes in.
    blob([0, 0.085, 0.02], [0.058, 0.034, 0.058], SHIN_COLOR, false, 0, true);
  });
}

const SKI = "#d8392b", SKI_STRIPE = "#f2c230", BINDING = "#2b2e34", STEEL = "#9aa3ad";
/**
 * One ski with its binding, origin at the binding's point on the ski's top surface, tip forward
 * (-Z). Sized like the waiting pair (skiShapes.owlSkis), which is the same pair at the owl's usual scale.
 */
export function skiWithBinding(): BufferGeometry {
  const w = SKI_HALF_WIDTH * 2, length = SKI_FRONT + SKI_BACK, tip = 0.26, tail = 0.16;
  return bake(({ box }) => {
    box([0, -SKI_THICK / 2, (SKI_BACK - SKI_FRONT) / 2], [w, SKI_THICK, length], SKI);
    // The shovel rising at the tip, the tail kicked up a little.
    box([0, -SKI_THICK / 2 + Math.sin(0.5) * tip / 2, -SKI_FRONT - Math.cos(0.5) * tip / 2 + 0.01], [w, SKI_THICK * 0.9, tip], SKI, [0.5, 0, 0]);
    box([0, -SKI_THICK / 2 + Math.sin(0.35) * tail / 2, SKI_BACK + Math.cos(0.35) * tail / 2 - 0.01], [w, SKI_THICK * 0.85, tail], SKI, [-0.35, 0, 0]);
    box([0, 0.001, -0.48], [w + 0.003, 0.008, 0.11], SKI_STRIPE);
    box([0, 0.001, 0.46], [w + 0.003, 0.008, 0.07], SKI_STRIPE);
    // The binding: a plate the boot stands on, a toe piece and a heel piece with its lever, the brake arms.
    box([0, PLATE / 2, -0.02], [0.11, PLATE, 0.46], BINDING);
    box([0, PLATE + 0.03, -0.235], [0.12, 0.06, 0.075], BINDING);
    box([0, PLATE + 0.045, -0.272], [0.07, 0.035, 0.02], SKI_STRIPE);
    box([0, PLATE + 0.04, 0.178], [0.12, 0.08, 0.09], BINDING);
    box([0, PLATE + 0.088, 0.212], [0.05, 0.018, 0.11], SKI_STRIPE, [-0.25, 0, 0]);
    for (const side of [-1, 1]) box([side * 0.068, PLATE + 0.01, 0.12], [0.012, 0.014, 0.12], STEEL, [0.3, 0, 0]);
  });
}

/** The owl's moving parts: body (bob and lean), head on it (nod and look), and each wing with its tip. Left is index 0 (-X), mirrored. */
export interface OwlRig { root: Group; body: Group; head: Group; wings: [Group, Group]; tips: [Group, Group] }
export function owlRig(): OwlRig {
  const root = new Group(), body = new Group(), head = new Group();
  head.position.set(...HEAD_PIVOT);
  root.add(body); body.add(head);
  const wing = (side: -1 | 1) => {
    const w = new Group(), t = new Group();
    w.scale.set(side, 1, 1);
    t.position.set(TIP_AT, 0, 0);
    w.add(t); body.add(w);
    return [w, t] as const;
  };
  const [lw, lt] = wing(-1), [rw, rt] = wing(1);
  return { root, body, head, wings: [lw, rw], tips: [lt, rt] };
}
/** Places the rig's parts as the pose says; allocates nothing. */
export function poseRig(rig: OwlRig, p: OwlPose): void {
  rig.body.position.y = p.bob;
  rig.body.rotation.set(p.lean, 0, p.roll);
  // The head turns (Y) then nods (X) on its neck.
  rig.head.rotation.set(p.nod, p.look, 0, "YXZ");
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1, wing = rig.wings[i]!;
    // Sweep back (Y), turn about its length (X), then raise or lower (Z); mirrored per side.
    wing.position.set(side * p.shoulder, SHOULDER_Y, 0);
    wing.rotation.set(-p.twist, -side * p.sweep, side * p.flap - p.tilt, "YXZ");
    // Mirroring the left wing also mirrors its wrist: both tips sweep back on recovery.
    rig.tips[i]!.rotation.y = -p.fold;
  }
}
