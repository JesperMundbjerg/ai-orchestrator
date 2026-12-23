// Baked low-poly ski-area models: one merged, vertex-coloured geometry per kind. Skier jackets
// carry a `skiTint` weight so each instance's colour reaches only the jacket.
import { BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Euler, Float32BufferAttribute, IcosahedronGeometry, Matrix4, Quaternion, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { GAUGE, HANGER, placement, type SkiArea } from "./ski.ts";
import { SEAT_FRONT, SEAT_TOP } from "./liftRide.ts";
import { BOTTOM, PISTE_HALF_WIDTH, RUN, RUN_LENGTHS, TOP } from "./mountain.ts";
import { OBSTACLE, OBSTACLES, PINE_R, ROCK_R, STUMP_R } from "./offPiste.ts";

type V3 = [number, number, number];
class Parts {
  list: BufferGeometry[] = [];
  /** A unit shape placed at `at`, scaled by `size`, turned by Euler `turn` (YXZ, like the instances). */
  add(g: BufferGeometry, at: V3, size: V3, hex: string, turn: V3 = [0, 0, 0], tint = 0) {
    const raw = g.index ? g.toNonIndexed() : g;
    if (raw !== g) g.dispose();
    raw.deleteAttribute("uv");
    raw.deleteAttribute("normal");
    raw.applyMatrix4(new Matrix4().compose(new Vector3(...at), new Quaternion().setFromEuler(new Euler(...turn, "YXZ")), new Vector3(...size)));
    const n = raw.getAttribute("position").count, c = new Color(hex), colors = new Float32Array(n * 3);
    for (let i = 0; i < colors.length; i += 3) c.toArray(colors, i);
    raw.setAttribute("color", new Float32BufferAttribute(colors, 3));
    raw.setAttribute("skiTint", new Float32BufferAttribute(new Float32Array(n).fill(tint), 1));
    this.list.push(raw);
  }
  box(at: V3, size: V3, hex: string, turn?: V3, tint = 0) { this.add(new BoxGeometry(), at, size, hex, turn, tint); }
  blob(at: V3, size: V3, hex: string, tint = 0, detail = 0) { this.add(new IcosahedronGeometry(1, detail), at, size, hex, undefined, tint); }
  rod(at: V3, length: number, radius: number, hex: string, turn: V3 = [0, 0, 0], sides = 5) { this.add(new CylinderGeometry(radius, radius, 1, sides), at, [1, length, 1], hex, turn); }
  /** A straight member between two points. */
  beam(a: V3, b: V3, radius: number, hex: string, sides = 5) {
    const d = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), length = d.length();
    const g = new CylinderGeometry(radius, radius, length, sides);
    g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.normalize()));
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    this.add(g, [0, 0, 0], [1, 1, 1], hex);
  }
  finish(): BufferGeometry {
    const out = mergeGeometries(this.list)!;
    this.list.forEach((p) => p.dispose());
    out.computeVertexNormals();
    out.computeBoundingSphere();
    return out;
  }
}

const PANTS = "#262c36", BOOT = "#1d2025", HELMET = "#e9edf2", GOGGLE = "#f0a33c", GLOVE = "#202328", POLE = "#a4abb3", SKI = "#c8402a";
const legs = (m: Parts, hipY: number, kneeZ: number, kneeY: number, ankleZ: number) => {
  for (const s of [-1, 1]) {
    const x = s * 0.11;
    m.beam([x, 0.17, ankleZ], [x, kneeY, kneeZ], 0.075, PANTS);
    m.beam([x, kneeY, kneeZ], [x * 1.05, hipY, -0.02], 0.085, PANTS);
    m.box([x, 0.1, ankleZ + 0.02], [0.13, 0.17, 0.3], BOOT);
    m.box([x, 0.015, 0.08], [0.085, 0.025, 1.7], SKI);
    m.box([x, 0.04, 0.9], [0.085, 0.025, 0.08], SKI, [-0.6, 0, 0]);
  }
};
const head = (m: Parts, at: V3) => {
  m.blob(at, [0.13, 0.135, 0.14], HELMET);
  m.box([at[0], at[1] - 0.01, at[2] + 0.11], [0.19, 0.06, 0.05], GOGGLE);
  m.blob([at[0], at[1] - 0.12, at[2] + 0.06], [0.08, 0.06, 0.07], "#d9a988");
};

/** Carving: knees and hips flexed, chest forward, hands ahead, pole tips trailing. Faces +Z. */
export function skierCarving(): BufferGeometry {
  const m = new Parts();
  legs(m, 0.82, 0.2, 0.5, 0.0);
  m.beam([0, 0.84, -0.04], [0, 1.32, 0.2], 0.19, "#ffffff", 6);
  m.list.at(-1)!.getAttribute("skiTint").array.fill(1);
  head(m, [0, 1.52, 0.33]);
  for (const s of [-1, 1]) {
    const shoulder: V3 = [s * 0.21, 1.3, 0.17], hand: V3 = [s * 0.32, 1.0, 0.5];
    m.beam(shoulder, hand, 0.055, "#ffffff");
    m.list.at(-1)!.getAttribute("skiTint").array.fill(1);
    m.blob(hand, [0.05, 0.05, 0.05], GLOVE);
    m.beam(hand, [s * 0.4, 0.02, -0.22], 0.012, POLE, 4);
  }
  return m.finish();
}
/** Standing, gliding or waiting: nearly upright, poles planted beside the boots. */
export function skierStanding(): BufferGeometry {
  const m = new Parts();
  legs(m, 0.9, 0.08, 0.5, 0.0);
  m.beam([0, 0.92, -0.02], [0, 1.43, 0.04], 0.19, "#ffffff", 6);
  m.list.at(-1)!.getAttribute("skiTint").array.fill(1);
  head(m, [0, 1.63, 0.07]);
  for (const s of [-1, 1]) {
    const shoulder: V3 = [s * 0.22, 1.4, 0.03], hand: V3 = [s * 0.33, 1.0, 0.18];
    m.beam(shoulder, hand, 0.055, "#ffffff");
    m.list.at(-1)!.getAttribute("skiTint").array.fill(1);
    m.blob(hand, [0.05, 0.05, 0.05], GLOVE);
    m.beam(hand, [s * 0.38, 0.02, 0.16], 0.012, POLE, 4);
  }
  return m.finish();
}
/** Riding: seated on the chair (origin at the seat under the grip), skis hanging forward. */
export function skierSitting(): BufferGeometry {
  const m = new Parts();
  for (const s of [-1, 1]) {
    const x = s * 0.12;
    m.beam([x, 0.08, 0.2], [x, 0.08, 0.62], 0.085, PANTS);
    m.beam([x, 0.08, 0.62], [x, -0.36, 0.7], 0.075, PANTS);
    m.box([x, -0.44, 0.74], [0.13, 0.17, 0.3], BOOT);
    m.box([x, -0.5, 0.86], [0.085, 0.025, 1.7], SKI, [0.22, 0, 0]);
  }
  m.beam([0, 0.1, 0.18], [0, 0.6, 0.12], 0.19, "#ffffff", 6);
  m.list.at(-1)!.getAttribute("skiTint").array.fill(1);
  head(m, [0, 0.82, 0.18]);
  for (const s of [-1, 1]) {
    m.beam([s * 0.22, 0.56, 0.12], [s * 0.26, 0.28, 0.46], 0.055, "#ffffff");
    m.list.at(-1)!.getAttribute("skiTint").array.fill(1);
    m.blob([s * 0.26, 0.27, 0.48], [0.05, 0.05, 0.05], GLOVE);
  }
  m.beam([-0.42, 0.27, 0.5], [0.42, 0.27, 0.5], 0.012, POLE, 4);
  return m.finish();
}

/** Half the gap between the owl's skis, centre to centre: owlPose.SKI_GAUGE at the owl's usual scale. */
export const OWL_SKI_GAUGE = 0.085;
/**
 * The founder's owl's pair of skis, lying flat side by side: origin at the soles under the
 * bindings, tips towards +Z, sized for the owl as drawn at its usual zoom (about 0.45 m tall).
 * Stood on end they are the pair waiting at the top station; on the owl's feet they are drawn by
 * the owl itself (owlShapes.skiWithBinding, the same skis in its own units), and this pair hides.
 */
export function owlSkis(): BufferGeometry {
  const m = new Parts();
  for (const s of [-1, 1]) {
    const x = s * OWL_SKI_GAUGE;
    m.box([x, 0.012, 0.03], [0.09, 0.024, 0.86], "#d8392b");
    m.box([x, 0.045, 0.52], [0.09, 0.022, 0.16], "#d8392b", [-0.5, 0, 0]);
    m.box([x, 0.026, -0.43], [0.09, 0.02, 0.1], "#d8392b", [0.35, 0, 0]);
    m.box([x, 0.026, 0.3], [0.092, 0.006, 0.07], "#f2c230");
    m.box([x, 0.045, -0.03], [0.1, 0.05, 0.17], "#23262b");
    m.box([x, 0.05, 0.08], [0.08, 0.045, 0.06], "#f2c230");
  }
  return m.finish();
}

const FRAME = "#3b434d", SEAT_BLUE = "#1d6aa3";
/** A double chair hanging from its grip (origin), facing +Z. */
export function chair(): BufferGeometry {
  const m = new Parts();
  m.box([0, 0.02, 0], [0.16, 0.24, 0.42], FRAME);
  m.beam([0, 0, 0], [0, -HANGER + 0.55, -0.1], 0.04, FRAME);
  m.beam([0, -HANGER + 0.55, -0.1], [0, -HANGER + 0.42, -0.12], 0.04, FRAME);
  m.beam([-0.62, -HANGER + 0.42, -0.12], [0.62, -HANGER + 0.42, -0.12], 0.035, FRAME);
  m.box([0, -HANGER + 0.18, -0.1], [1.2, 0.42, 0.06], SEAT_BLUE, [-0.12, 0, 0]);
  m.box([0, -HANGER + SEAT_TOP - 0.035, SEAT_FRONT - 0.26], [1.2, 0.07, 0.52], SEAT_BLUE);
  for (const s of [-1, 1]) {
    m.beam([s * 0.62, -HANGER + 0.42, -0.12], [s * 0.62, -HANGER - 0.06, 0.05], 0.03, FRAME);
    m.beam([s * 0.62, -HANGER + 0.22, -0.05], [s * 0.62, -HANGER + 0.22, 0.42], 0.025, FRAME);
  }
  // The safety bar, lowered, with its footrest.
  m.beam([-0.62, -HANGER + 0.42, -0.12], [-0.62, -HANGER + 0.36, 0.62], 0.025, FRAME);
  m.beam([-0.62, -HANGER + 0.36, 0.62], [0.55, -HANGER + 0.36, 0.62], 0.025, FRAME);
  m.beam([0, -HANGER + 0.36, 0.62], [0, -HANGER - 0.5, 0.72], 0.025, FRAME);
  m.beam([-0.45, -HANGER - 0.5, 0.72], [0.45, -HANGER - 0.5, 0.72], 0.03, FRAME);
  return m.finish();
}

const STEEL = "#7b848f", CONCRETE = "#8f8d86", LIFT_RED = "#b8432d", WOOD = "#7a5234", ROOF = "#3d3f44";
/** Towers, both stations with their bull wheels and huts, and piste-edge poles, in world space. */
export function liftStructure(area: SkiArea): BufferGeometry {
  const m = new Parts();
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line, yaw = Math.atan2(dx, dz);
  const across = (x: number, y: number, z: number, side: number): V3 => [x + dz * side, y, z - dx * side];
  for (const s of area.supports.slice(1, -1)) {
    const top = s.cable + 0.55;
    m.box([s.x, s.ground + 0.25, s.z], [1.3, 0.7, 1.3], CONCRETE, [0, yaw, 0]);
    m.add(new CylinderGeometry(0.2, 0.32, 1, 6), [s.x, (s.ground + top) / 2, s.z], [1, top - s.ground, 1], STEEL);
    m.box([s.x, top, s.z], [GAUGE * 2 + 1.1, 0.28, 0.32], STEEL, [0, yaw, 0]);
    for (const side of [-GAUGE, GAUGE]) m.box(across(s.x, s.cable + 0.18, s.z, side), [0.22, 0.22, 1.5], ROOF, [0, yaw, 0]);
    // A ladder up the mast and a small maintenance platform.
    m.box([s.x + dx * 0.32, (s.ground + top) / 2, s.z + dz * 0.32], [0.3, top - s.ground, 0.04], STEEL, [0, yaw, 0]);
  }
  for (const [station, along, wheelSide] of [[BOTTOM, 0, -1], [TOP, area.line, 1]] as const) {
    const cable = area.cableAt(along), g = area.supports[along ? area.supports.length - 1 : 0]!.ground;
    const back = (d: number): [number, number] => [station.x + dx * d * wheelSide, station.z + dz * d * wheelSide];
    const [wx, wz] = back(0.6);
    m.box([wx, (g + cable) / 2 - 0.2, wz], [1.4, cable - g + 0.2, 1.4], CONCRETE, [0, yaw, 0]);
    m.add(new CylinderGeometry(GAUGE + 0.15, GAUGE + 0.15, 0.35, 18), [station.x, cable, station.z], [1, 1, 1], ROOF);
    // The red wheel housing over the bull wheel, sloping down towards the line.
    const [hx, hz] = back(0.4);
    m.box([hx, cable + 0.65, hz], [GAUGE * 2 + 1.6, 0.8, GAUGE * 2 + 2.2], LIFT_RED, [0.06 * wheelSide, yaw, 0]);
    m.box([hx, cable + 1.1, hz], [GAUGE * 2 + 1.2, 0.18, GAUGE * 2 + 1.6], ROOF, [0.06 * wheelSide, yaw, 0]);
    // The lift operator's hut beside the loading/unloading point.
    const [px, pz] = back(-1.5), hut = across(px, g, pz, -(GAUGE + 4.2));
    m.box([hut[0], g + 1.25, hut[2]], [2.6, 2.5, 2.4], WOOD, [0, yaw, 0]);
    m.box([hut[0], g + 2.65, hut[2]], [3.1, 0.3, 2.9], ROOF, [0, yaw, 0]);
    m.box(across(hut[0], g + 1.6, hut[2], 1.31), [0.05, 0.7, 1.4], "#b9d6e6", [0, yaw, 0]);
  }
  // Orange piste-edge poles with dark tips, every 24 m down both sides.
  for (let i = 0, next = 0; i < RUN_LENGTHS.length - 1; i++) {
    if (RUN_LENGTHS[i]! < next) continue;
    next += 24;
    const x = RUN[i * 2]!, z = RUN[i * 2 + 1]!, tx = RUN[i * 2 + 2]! - x, tz = RUN[i * 2 + 3]! - z, l = Math.hypot(tx, tz) || 1;
    for (const side of [-1, 1]) {
      const px = x - (tz / l) * side * (PISTE_HALF_WIDTH + 1), pz = z + (tx / l) * side * (PISTE_HALF_WIDTH + 1);
      const g = area.groundAt(px, pz);
      m.rod([px, g + 0.75, pz], 1.5, 0.04, "#e8702a", undefined, 4);
      m.rod([px, g + 1.58, pz], 0.18, 0.045, "#1f1f22", undefined, 4);
    }
  }
  return m.finish();
}

/** Both cable lines and the wheel bends, as line segments in world space. */
export function cablePoints(area: SkiArea): Float32Array {
  const wheel = Math.PI * GAUGE, along: number[] = [];
  for (const s of area.supports) along.push(s.along);
  for (let k = 1; k < 12; k++) along.push(area.line + (wheel * k) / 12);
  for (const s of area.supports.slice().reverse()) along.push(area.line + wheel + (area.line - s.along));
  for (let k = 1; k <= 12; k++) along.push(area.line * 2 + wheel + (wheel * k) / 12);
  const out: number[] = [], grip = placement();
  for (let i = 0; i < along.length - 1; i++) for (const s of [along[i]!, along[i + 1]!]) {
    area.gripAt(s, grip);
    out.push(grip.x, grip.y + 0.04, grip.z);
  }
  return new Float32Array(out);
}

const NEEDLES = ["#2c5640", "#355f45", "#2a4d3b"], SNOW_CAP = "#eef2f7", BARK = "#5b4330", STONE = ["#8a867d", "#7b776f", "#96918a"];
/**
 * The off-piste's trees, rocks and stumps (offPiste.ts), or the stumps alone once the flora draws the
 * rest (offPisteFlora.ts), in world space, one merged geometry: one
 * draw call for all of them. Each is drawn as wide at the eagle's height as what the eagle meets
 * of it: a young spruce's lowest branches sweep down to the snow, a rock's flank, a stump. Their
 * feet sit at the lowest snow under them, so none floats on the slope.
 */
export function offPisteObstacles(area: SkiArea, stumpsOnly = false): BufferGeometry {
  const m = new Parts();
  OBSTACLES.forEach((o, n) => {
    if (stumpsOnly && o.kind !== OBSTACLE.stump) return;
    let y = Infinity;
    for (let k = 0; k < 6; k++) y = Math.min(y, area.groundAt(o.x + Math.sin(k) * o.r, o.z + Math.cos(k) * o.r));
    const z = o.size, turn: V3 = [0, o.yaw, 0];
    if (o.kind === OBSTACLE.pine) {
      m.add(new CylinderGeometry(0.1, 0.16, 1, 6), [o.x, y + 0.45 * z, o.z], [z, 0.9 * z, z], BARK);
      // Three tiers, the lowest PINE_R wide at the eagle's middle, each with snow on its shoulders.
      for (const [base, wide, tall] of [[0.2, 1.2, 1.6], [1.05, 0.92, 1.45], [1.9, 0.64, 1.3]] as const) {
        const r = (wide * PINE_R) / 1.05;
        m.add(new ConeGeometry(r, tall, 7), [o.x, y + (base + tall / 2) * z, o.z], [z, z, z], NEEDLES[n % 3]!, turn);
        m.add(new ConeGeometry(r * 0.55, tall * 0.4, 7), [o.x, y + (base + tall * 0.62) * z, o.z], [z, z, z], SNOW_CAP, turn);
      }
    } else if (o.kind === OBSTACLE.rock) {
      m.add(new IcosahedronGeometry(1, 0), [o.x, y + 0.3 * z, o.z], [ROCK_R * z, 0.75 * z, ROCK_R * 0.9 * z], STONE[n % 3]!, turn);
      m.add(new IcosahedronGeometry(1, 0), [o.x, y + 0.72 * z, o.z], [ROCK_R * 0.7 * z, 0.22 * z, ROCK_R * 0.6 * z], SNOW_CAP, turn);
    } else {
      m.add(new CylinderGeometry(STUMP_R * 0.85, STUMP_R, 1, 7), [o.x, y + 0.25 * z, o.z], [z, 0.55 * z, z], BARK, turn);
      m.add(new CylinderGeometry(STUMP_R * 0.9, STUMP_R * 0.85, 1, 7), [o.x, y + 0.55 * z, o.z], [z, 0.07 * z, z], SNOW_CAP, turn);
    }
  });
  return m.finish();
}

/** One clod of snow thrown up by a crash, a unit across: the crash's puff draws a few, instanced. */
export function snowClod(): BufferGeometry {
  const m = new Parts();
  m.blob([0, 0, 0], [0.5, 0.42, 0.5], SNOW_CAP, 0, 1); // round enough beside smooth snow
  return m.finish();
}
