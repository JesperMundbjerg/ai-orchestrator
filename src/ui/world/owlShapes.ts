// The founder's owl's baked shapes: a round robin's body and wings, its legs and feet, and the ski
// boots and skis it wears on the mountain. Built once, vertex-coloured and faceted like the office;
// in the owl's own units (Bird at scale 1), facing -Z.
import { BoxGeometry, Color, ConeGeometry, CylinderGeometry, Euler, Float32BufferAttribute, IcosahedronGeometry, Matrix4, Quaternion, Vector3, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { BOOT_HEIGHT, PLATE, SKI_BACK, SKI_FRONT, SKI_HALF_WIDTH, SKI_THICK } from "./owlPose.ts";

type V3 = [number, number, number];
type Blob = (at: V3, size: V3, color: string, cone?: boolean, yaw?: number, round?: boolean) => void;
type Box = (at: V3, size: V3, color: string, turn?: V3) => void;

function bake(draw: (blob: Blob, box: Box) => void): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const add = (source: BufferGeometry, matrix: Matrix4, hex: string) => {
    const part = source.index ? source.toNonIndexed() : source;
    if (part !== source) source.dispose();
    part.deleteAttribute("uv");
    part.applyMatrix4(matrix);
    const color = new Color(hex), colors = new Float32Array(part.getAttribute("position").count * 3);
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
    part.setAttribute("color", new Float32BufferAttribute(colors, 3));
    parts.push(part);
  };
  draw(
    (at, size, hex, cone = false, yaw = 0, round = false) => {
      const source = cone ? new ConeGeometry(1, 1, 4).rotateX(-Math.PI / 2) : new IcosahedronGeometry(1, round ? 1 : 0);
      add(source, new Matrix4().makeTranslation(...at).multiply(new Matrix4().makeRotationY(yaw)).multiply(new Matrix4().makeScale(...size)), hex);
    },
    (at, size, hex, turn = [0, 0, 0]) => {
      add(new BoxGeometry(), new Matrix4().compose(new Vector3(...at), new Quaternion().setFromEuler(new Euler(...turn)), new Vector3(...size)), hex);
    },
  );
  const geometry = mergeGeometries(parts)!;
  parts.forEach(part => part.dispose());
  geometry.computeBoundingSphere();
  return geometry;
}

/** A round robin: russet bib, cream belly, bright eyes and a short feather fan. Only the wrists and shoulders move. */
export function birdBody(): BufferGeometry {
  return bake(blob => {
    // One subdivision on the round core only; feathers stay crisp, twenty-face forms.
    blob([0, 0, 0], [0.32, 0.34, 0.37], "#eee0bd", false, 0, true);
    blob([0, 0.1, 0.08], [0.31, 0.28, 0.34], "#82634b", false, 0, true);
    blob([0, 0.08, -0.2], [0.28, 0.3, 0.24], "#d7773e", false, 0, true);
    blob([0, 0.32, -0.24], [0.255, 0.255, 0.25], "#947153", false, 0, true);
    blob([0, 0.25, -0.41], [0.16, 0.14, 0.105], "#e4924d", false, 0, true);
    blob([0, 0.28, -0.53], [0.065, 0.05, 0.16], "#493a30", true);
    for (const side of [-1, 1]) {
      blob([side * 0.212, 0.35, -0.34], [0.059, 0.067, 0.055], "#f3dfb4");
      blob([side * 0.246, 0.355, -0.355], [0.036, 0.045, 0.036], "#252821");
      blob([side * 0.261, 0.374, -0.375], [0.012, 0.014, 0.013], "#fff9e7");
    }
    for (let i = -2; i <= 2; i++) {
      blob([i * 0.074, -0.025, 0.47 - Math.abs(i) * 0.025], [0.066, 0.034, 0.25], i % 2 ? "#795640" : "#644b3b", false, i * 0.2);
      blob([i * 0.113, -0.014, 0.64 - Math.abs(i) * 0.035], [0.064, 0.027, 0.065], "#bd9566", false, i * 0.2);
    }
  });
}
export function birdWing(): BufferGeometry {
  return bake(blob => {
    blob([0.22, 0, 0.015], [0.29, 0.072, 0.235], "#85634a");
    blob([0.26, 0.045, 0.07], [0.2, 0.032, 0.115], "#b28a5e");
  });
}
/** Separate primaries overlap the wrist so folding never opens a visible gap. */
export function birdWingTip(): BufferGeometry {
  return bake(blob => {
    for (let i = 0; i < 4; i++) {
      blob([0.17 - i * 0.025, -0.006, -0.11 + i * 0.09], [0.27 - i * 0.025, 0.032, 0.068], i % 2 ? "#71513d" : "#604936", false, -i * 0.13);
    }
    blob([0.08, 0.029, 0.015], [0.055, 0.023, 0.18], "#d7b884");
  });
}

/** A leg segment: a six-sided taper from its base (y 0, radius 1) to its end (y 1, radius 0.8), scaled per instance. */
export function legSegment(): BufferGeometry {
  const g = new CylinderGeometry(0.8, 1, 1, 6).translate(0, 0.5, 0);
  g.deleteAttribute("uv");
  return g;
}
export const THIGH_RADIUS = 0.06, SHIN_RADIUS = 0.024, THIGH_COLOR = "#8a6a4f", SHIN_COLOR = "#b07a4c";

/** A bare foot at the ankle (origin): three toes forward (-Z), one back. */
export function birdFoot(): BufferGeometry {
  return bake(blob => {
    for (const yaw of [-0.42, 0, 0.42]) blob([Math.sin(yaw) * -0.06, -0.012, -Math.cos(yaw) * 0.06], [0.022, 0.018, 0.072], "#a77348", false, yaw);
    blob([0, -0.01, 0.035], [0.018, 0.016, 0.04], "#a77348");
    blob([0, 0, 0], [0.03, 0.026, 0.032], "#a77348");
  });
}

export const BOOT = "#f4f6f8", BOOT_DARK = "#2b2e34", BOOT_RED = "#c8302a";
/**
 * A ski boot round the ankle (origin): a white shell with a dark sole, two buckles and a red power
 * strap; the sole's underside is BOOT_HEIGHT - PLATE below the ankle, where it stands on the binding.
 */
export function skiBoot(): BufferGeometry {
  const sole = -(BOOT_HEIGHT - PLATE);
  return bake((blob, box) => {
    box([0, sole + 0.016, -0.035], [0.118, 0.032, 0.34], BOOT_DARK);
    box([0, sole + 0.07, -0.045], [0.13, 0.078, 0.3], BOOT);
    box([0, sole + 0.08, -0.17], [0.122, 0.06, 0.09], BOOT, [0.45, 0, 0]);
    box([0, 0.0, 0.02], [0.126, 0.15, 0.15], BOOT, [-0.18, 0, 0]);
    box([0, 0.062, 0.03], [0.134, 0.028, 0.158], BOOT_RED, [-0.18, 0, 0]);
    box([0, sole + 0.11, -0.11], [0.136, 0.016, 0.03], BOOT_DARK);
    box([0, -0.03, -0.05], [0.136, 0.016, 0.03], BOOT_DARK, [-0.18, 0, 0]);
    // A little cuff of feathers where the leg goes in.
    blob([0, 0.08, 0.02], [0.05, 0.03, 0.05], "#b07a4c");
  });
}

const SKI = "#d8392b", SKI_STRIPE = "#f2c230", BINDING = "#2b2e34", STEEL = "#9aa3ad";
/**
 * One ski with its binding, origin at the binding's point on the ski's top surface, tip forward
 * (-Z). Sized like the waiting pair (skiShapes.owlSkis), which is the same pair at the owl's usual scale.
 */
export function skiWithBinding(): BufferGeometry {
  const w = SKI_HALF_WIDTH * 2, length = SKI_FRONT + SKI_BACK, tip = 0.26, tail = 0.16;
  return bake((_, box) => {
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
