// The ski boots and skis the founder's eagle wears on the mountain: baked once, vertex-coloured and
// faceted like the office, in the bird's own units (Bird at scale 1), facing -Z. (The eagle itself is
// a model, models/eagle.glb, posed by eagleRig.ts.)
import { BoxGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, Euler, Float32BufferAttribute, IcosahedronGeometry, Matrix4, Quaternion, Vector3, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { BOOT_HEIGHT, PLATE, SKI_BACK, SKI_FRONT, SKI_HALF_WIDTH, SKI_THICK } from "./owlPose.ts";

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

/** The eagle's dark brown leg feathers, where the leg goes into the boot. */
const TROUSER = "#3b2a1d";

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
    blob([0, 0.085, 0.02], [0.05, 0.03, 0.05], TROUSER, false, 0, true);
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
