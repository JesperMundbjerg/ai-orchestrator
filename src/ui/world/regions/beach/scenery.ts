// The beach round the courts, in the region's frame (origin at CENTRE, y the world's height):
// palms on the dune and the shore, spectator stands at the courts' west end, a boardwalk down the
// dune, a rope fence along its foot, bunting over the gap between the courts, umbrellas, loungers
// and towels by the water, a lifeguard tower, a kayak and a surfboard, driftwood and dune grass.
// Everything goes into the region's one merged Parts; shadows are cast into the sand (Caster).
import { Color } from "three";
import { LEVEL } from "./region.ts";
import { Parts, seeded, type V3 } from "./sceneryParts.ts";

/** The ground's height at a point of the region's frame. */
export type Ground = (x: number, z: number) => number;

const TRUNK = "#8a6b4a", TRUNK_RING = "#6e533a", FROND = ["#4c8a2c", "#3f7a26", "#5a9634"], FROND_DRY = "#a08a4c";
const WOOD = "#b48955", WOOD_DARK = "#86603a", WHITE = "#f4f2ec", ROPE = "#d9cfb8";
const STRIPES = [["#e2472f", WHITE], ["#2f7fd8", WHITE], ["#f2c230", "#2aa59a"], ["#ef7b2f", WHITE], ["#2aa59a", WHITE]] as const;

/** Where the palms stand (region frame) and how they lean (plan direction, radians from +x). */
export const PALMS: ReadonlyArray<{ x: number; z: number; h: number; lean: number }> = [
  { x: -21, z: -21, h: 8.5, lean: 0.9 }, { x: -12, z: -24, h: 9.6, lean: 1.4 }, { x: -3, z: -22, h: 7.6, lean: 1.9 },
  { x: 8, z: -23.5, h: 9.2, lean: 1.2 }, { x: 18, z: -21, h: 8.2, lean: 2.2 }, { x: 25, z: -12, h: 7.4, lean: 2.7 },
  { x: -27, z: 9, h: 8.0, lean: -0.6 }, { x: 26, z: 14, h: 9.0, lean: 2.9 }, { x: 30, z: 4, h: 7.0, lean: 2.4 },
];

export function scenery(p: Parts, ground: Ground) {
  palms(p, ground);
  stands(p);
  boardwalk(p, ground);
  fence(p, ground);
  bunting(p);
  shore(p, ground);
  grass(p, ground);
}

/** A palm: a curved, tapering, ringed trunk leaning out, a crown of drooping fronds, coconuts. */
function palms(p: Parts, ground: Ground) {
  PALMS.forEach((palm, i) => {
    const y0 = ground(palm.x, palm.z) - 0.3, lx = Math.cos(palm.lean), lz = Math.sin(palm.lean);
    const bend = 1.6 + seeded(i, 1) * 1.4, SEG = 10;
    const point = (t: number): V3 => { const out = bend * t * t; return [palm.x + lx * out, y0 + palm.h * t, palm.z + lz * out]; };
    for (let k = 0; k < SEG; k++) {
      const a = point(k / SEG), b = point((k + 1) / SEG), r = 0.26 - 0.1 * (k / SEG);
      p.rod(a, b, r, k % 2 ? TRUNK : TRUNK_RING, 7, r * 0.9);
    }
    const top = point(1);
    p.blob([top[0], top[1] + 0.1, top[2]], [0.32, 0.38, 0.32], "#6c5a34");
    for (let c = 0; c < 4; c++) { const a = c * 1.7 + i; p.blob([top[0] + Math.cos(a) * 0.22, top[1] - 0.25, top[2] + Math.sin(a) * 0.22], [0.13, 0.15, 0.13], c % 2 ? "#5f4a26" : "#7a6a2e"); }
    const FRONDS = 11;
    for (let f = 0; f < FRONDS; f++) {
      const yaw = (f / FRONDS) * Math.PI * 2 + seeded(i, f + 3) * 0.4, dry = f % 5 === 4;
      const length = 3.2 + seeded(i, f + 20) * 1.2, rise = 0.5 + seeded(i, f + 40) * 0.6, droop = dry ? 3.2 : 1.6 + seeded(i, f + 60) * 0.8;
      frond(p, top, yaw, length, rise, droop, dry ? FROND_DRY : FROND[(i + f) % 3]!);
    }
    p.cast("crown", top[0], top[2], top[1] - ground(top[0], top[2]), 3.6, 0.85);
    p.cast("line", palm.x, palm.z, palm.h, 0.24, 0.7);
  });
}

/** A frond from the crown: a midrib arching up then down, with leaflets either side. */
function frond(p: Parts, top: V3, yaw: number, length: number, rise: number, droop: number, hex: string) {
  const dx = Math.cos(yaw), dz = Math.sin(yaw), sx = -dz, sz = dx, N = 9;
  const at = (t: number): V3 => [top[0] + dx * length * t, top[1] + rise * 4 * t * (1 - t) * 0.6 - droop * t * t, top[2] + dz * length * t];
  const tris: number[] = [];
  for (let k = 0; k < N; k++) {
    const t0 = k / N, t1 = (k + 1) / N, a = at(t0), b = at(t1);
    const w = 0.85 * Math.sin(Math.PI * Math.min(1, t1 * 1.1)) + 0.08;
    // Leaflets: a narrow blade each side, hanging down and swept forward, a V along the midrib.
    for (const s of [-1, 1]) {
      const tip: V3 = [b[0] + sx * s * w + dx * 0.18, b[1] - 0.22 - w * 0.25, b[2] + sz * s * w + dz * 0.18];
      tris.push(...a, ...b, ...tip);
    }
    // The midrib.
    tris.push(a[0] + sx * 0.03, a[1], a[2] + sz * 0.03, b[0], b[1], b[2], a[0] - sx * 0.03, a[1], a[2] - sz * 0.03);
  }
  p.tris(tris, hex);
}

/** Spectator stands: three tiers of benches on a wooden frame at each court's west end, facing +x. */
function stands(p: Parts) {
  for (const z of [7, -7]) p.at([-15.2, LEVEL, z], Math.PI / 2, () => {
    for (let r = 0; r < 3; r++) {
      const y = 0.45 + r * 0.42, back = -r * 0.62;
      p.box([0, y, back], [6.4, 0.06, 0.34], r % 2 ? WOOD : WOOD_DARK);
      p.box([0, y - 0.22, back - 0.28], [6.4, 0.05, 0.3], WOOD_DARK);
      for (let k = -3; k <= 3; k++) p.box([k, y / 2, back], [0.07, y, 0.07], "#7f8a94");
    }
    for (const s of [-1, 1]) p.rod([s * 3.25, 0, -1.6], [s * 3.25, 2.4, -1.4], 0.03, "#7f8a94", 5);
    p.rod([-3.25, 2.3, -1.45], [3.25, 2.3, -1.45], 0.03, "#7f8a94", 5);
    p.cast("blot", 0, -0.8, 0.9, 3.3, 0.7);
  });
}

/** A boardwalk of planks from the dune top down to the courts, on posts where the ground falls. */
function boardwalk(p: Parts, ground: Ground) {
  const from = [-22, -36], to = [-10, -18.5], n = 32;
  const dx = to[0]! - from[0]!, dz = to[1]! - from[1]!, length = Math.hypot(dx, dz), yaw = Math.atan2(dx, dz);
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / n, x = from[0]! + dx * t, z = from[1]! + dz * t;
    const y = Math.max(ground(x - 0.6 * Math.cos(yaw), z + 0.6 * Math.sin(yaw)), ground(x + 0.6 * Math.cos(yaw), z - 0.6 * Math.sin(yaw))) + 0.12;
    p.box([x, y, z], [1.5, 0.05, length / n - 0.05], k % 3 ? WOOD : "#c09a66", yaw);
    if (k % 4 === 0) for (const s of [-1, 1]) {
      const px = x + s * 0.8 * Math.cos(yaw), pz = z - s * 0.8 * Math.sin(yaw);
      p.post([px, ground(px, pz) - 0.2, pz], y - ground(px, pz) + 1.1, 0.05, WOOD_DARK, 5);
    }
  }
  for (const s of [-1, 1]) {
    const a = [from[0]! + s * 0.8 * Math.cos(yaw), from[1]! - s * 0.8 * Math.sin(yaw)], b = [to[0]! + s * 0.8 * Math.cos(yaw), to[1]! - s * 0.8 * Math.sin(yaw)];
    for (let k = 0; k < 8; k++) {
      const t0 = k / 8, t1 = (k + 1) / 8;
      const x0 = a[0]! + (b[0]! - a[0]!) * t0, z0 = a[1]! + (b[1]! - a[1]!) * t0, x1 = a[0]! + (b[0]! - a[0]!) * t1, z1 = a[1]! + (b[1]! - a[1]!) * t1;
      p.rod([x0, ground(x0, z0) + 1.05, z0], [x1, ground(x1, z1) + 1.05, z1], 0.035, ROPE, 5);
    }
  }
}

/** Short posts with a sagging rope along the dune's foot, behind the courts. */
function fence(p: Parts, ground: Ground) {
  const z = -19.5;
  let last: V3 | null = null;
  for (let x = -18; x <= 22; x += 2.5) {
    if (x > -12.5 && x < -8) { last = null; continue; } // the boardwalk comes through here
    const y = ground(x, z);
    p.post([x, y - 0.2, z], 1.0, 0.045, WOOD_DARK, 5);
    const top: V3 = [x, y + 0.72, z];
    if (last) {
      const mid: V3 = [(last[0] + top[0]) / 2, (last[1] + top[1]) / 2 - 0.12, z];
      p.rod(last, mid, 0.018, ROPE, 4); p.rod(mid, top, 0.018, ROPE, 4);
    }
    last = top;
  }
}

/** Bunting across the gap between the courts, between two tall flag poles at the pad's ends. */
function bunting(p: Parts) {
  const ends = [-16, 16], H = 5.6, y0 = LEVEL;
  for (const x of ends) {
    p.post([x, y0 - 0.3, 0], H + 0.6, 0.05, "#e9ecef", 8);
    p.ball([x, y0 + H + 0.32, 0], 0.07, "#f2c230", 6, 4);
    // A long flag at the top.
    p.tris([x, y0 + H + 0.2, 0, x, y0 + H - 0.5, 0, x + Math.sign(x) * -1.2, y0 + H - 0.05, 0.15], x < 0 ? "#2f7fd8" : "#e2472f");
    p.cast("line", x, 0, H, 0.08, 0.5);
  }
  const colors = ["#e2472f", "#f2c230", "#2f7fd8", "#2aa59a", "#ef7b2f", WHITE];
  const N = 40, sag = 1.1, span = ends[1]! - ends[0]!;
  const cord = (t: number): V3 => [ends[0]! + span * t, y0 + H - sag * 4 * t * (1 - t), 0];
  for (let k = 0; k < 16; k++) p.rod(cord(k / 16), cord((k + 1) / 16), 0.008, "#efe9dc", 3);
  for (let k = 1; k < N; k++) {
    const t0 = (k - 0.42) / N, t1 = (k + 0.42) / N, a = cord(t0), b = cord(t1), mid = cord(k / N);
    const tip: V3 = [mid[0], mid[1] - 0.38, mid[2] + 0.02];
    p.tris([...a, ...b, ...tip], colors[k % colors.length]!);
  }
}

/** By the water: umbrellas, loungers and towels, the lifeguard's tower, a kayak, a surfboard, driftwood. */
function shore(p: Parts, ground: Ground) {
  const umbrellas: Array<[number, number]> = [[-20, 18], [-12, 20], [12, 19], [19, 15.5], [-4, 21]];
  umbrellas.forEach(([x, z], i) => {
    const y = ground(x, z), tilt = (seeded(i, 7) - 0.5) * 0.25, h = 2.3;
    p.rod([x, y - 0.3, z], [x + tilt, y + h, z + tilt * 0.6], 0.025, WHITE, 5);
    const c: V3 = [x + tilt, y + h, z + tilt * 0.6], R = 1.45, N = 12, [a, b] = STRIPES[i % STRIPES.length]!;
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2;
      p.tris([c[0], c[1] + 0.32, c[2], c[0] + Math.cos(a1) * R, c[1] - 0.05, c[2] + Math.sin(a1) * R, c[0] + Math.cos(a0) * R, c[1] - 0.05, c[2] + Math.sin(a0) * R], k % 2 ? a : b);
      // A scalloped valance.
      p.tris([c[0] + Math.cos(a0) * R, c[1] - 0.05, c[2] + Math.sin(a0) * R, c[0] + Math.cos(a1) * R, c[1] - 0.05, c[2] + Math.sin(a1) * R, c[0] + Math.cos((a0 + a1) / 2) * R * 1.01, c[1] - 0.22, c[2] + Math.sin((a0 + a1) / 2) * R * 1.01], k % 2 ? b : a);
    }
    p.ball([c[0], c[1] + 0.34, c[2]], 0.05, WHITE, 6, 4);
    p.cast("blot", c[0], c[2], h, R * 1.05, 0.8);
    // Two loungers or two towels beneath it.
    for (const s of [-1, 1]) {
      const lx = x + s * 0.75, lz = z + 0.6, ly = ground(lx, lz);
      if (i % 2) p.box([lx, ly + 0.012, lz], [0.8, 0.02, 1.8], [a, b, "#f08aa8", "#8fd0e8"][(i + s + 2) % 4]!, 0.15 * s);
      else p.at([lx, ly, lz], Math.PI + 0.1 * s, () => {
        p.box([0, 0.3, 0.15], [0.62, 0.05, 1.35], WHITE);
        p.box([0, 0.55, -0.68], [0.62, 0.05, 0.62], WHITE, 0);
        p.rod([0, 0.3, -0.5], [0, 0.78, -0.95], 0.01, WHITE, 3);
        for (const sx of [-0.27, 0.27]) for (const sz of [-0.4, 0.75]) p.rod([sx, 0, sz], [sx, 0.3, sz], 0.02, "#9aa3ab", 4);
        p.box([0, 0.34, 0.2], [0.58, 0.03, 1.25], s > 0 ? "#2f7fd8" : "#f2c230");
      });
    }
    p.box([x + 1.6, y + 0.15, z - 0.4], [0.45, 0.3, 0.3], i % 2 ? "#e2472f" : "#2aa59a", 0.4);
  });
  // The lifeguard's tower near the water's edge, east of the courts.
  p.at([25, ground(25, 22) - 0.2, 22], Math.PI * 0.95, () => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) p.rod([sx * 0.9, 0, sz * 0.9], [sx * 0.7, 2.6, sz * 0.7], 0.07, WHITE, 6);
    p.rod([-0.9, 0.9, -0.9], [0.9, 1.7, -0.9], 0.04, WHITE, 5); p.rod([0.9, 0.9, -0.9], [-0.9, 1.7, -0.9], 0.04, WHITE, 5);
    p.box([0, 2.62, 0], [1.9, 0.08, 1.9], WOOD);
    p.box([0, 3.3, -0.85], [1.7, 1.3, 0.06], "#d6262b");
    for (const sx of [-1, 1]) p.box([sx * 0.85, 3.3, 0], [0.06, 1.3, 1.7], "#d6262b");
    p.box([0, 3.02, 0.85], [1.7, 0.7, 0.06], "#d6262b");
    p.box([0, 3.32, 0.86], [1.4, 0.12, 0.02], WHITE);
    p.tris([-1.15, 3.95, -1.15, 1.15, 3.95, -1.15, 0, 4.6, 0, 1.15, 3.95, -1.15, 1.15, 3.95, 1.15, 0, 4.6, 0, 1.15, 3.95, 1.15, -1.15, 3.95, 1.15, 0, 4.6, 0, -1.15, 3.95, 1.15, -1.15, 3.95, -1.15, 0, 4.6, 0], WHITE);
    for (let k = 0; k < 6; k++) p.rod([0.7, k * 0.45, 1.3 - k * 0.07], [-0.7, k * 0.45, 1.3 - k * 0.07], 0.03, WOOD_DARK, 4);
    for (const sx of [-0.7, 0.7]) p.rod([sx, 0, 1.4], [sx, 2.62, 0.95], 0.04, WOOD_DARK, 4);
    p.post([0.95, 2.66, 0.95], 2.4, 0.025, WHITE, 4);
    p.tris([0.95, 5.05, 0.95, 0.95, 4.6, 0.95, 1.7, 4.85, 1.0], "#d6262b");
    p.tris([0.95, 4.6, 0.95, 0.95, 4.15, 0.95, 1.7, 4.38, 1.0], "#f2c230");
    p.ball([-1.15, 2.1, 0], 0.32, "#ef7b2f", 10, 6);
    p.cast("blot", 0, 0, 3.4, 1.4, 0.8);
  });
  // A kayak drawn up on the sand, its paddle across it, and a surfboard leaning on a palm.
  p.at([-18, ground(-18, 24), 24], 0.35, () => {
    const hull = new Color("#ef7b2f"), N = 10, L = 3.6, tris: number[] = [];
    const ring = (t: number) => { const s = Math.sin(Math.PI * t) ** 0.7; return { z: -L / 2 + L * t, w: 0.36 * s, d: 0.22 * s }; };
    for (let k = 0; k < N; k++) {
      const a = ring(k / N), b = ring((k + 1) / N);
      for (let j = 0; j < 4; j++) {
        const an = (j / 4) * Math.PI, bn = ((j + 1) / 4) * Math.PI;
        const pt = (r: { z: number; w: number; d: number }, ang: number) => [Math.cos(ang) * r.w, 0.22 - Math.sin(ang) * r.d, r.z];
        tris.push(...pt(a, an), ...pt(b, an), ...pt(a, bn), ...pt(a, bn), ...pt(b, an), ...pt(b, bn));
      }
      tris.push(-a.w, 0.22, a.z, a.w, 0.22, a.z, b.w, 0.22, b.z, -a.w, 0.22, a.z, b.w, 0.22, b.z, -b.w, 0.22, b.z);
    }
    p.tris(tris, hull);
    p.blob([0, 0.23, 0.1], [0.24, 0.02, 0.4], "#2a2e33");
    p.rod([-1.1, 0.26, 0.3], [1.1, 0.26, -0.1], 0.016, "#2a2e33", 4);
    for (const s of [-1, 1]) p.blob([s * 1.15, 0.26, 0.1 - s * 0.2], [0.09, 0.015, 0.22], "#f2c230");
    p.cast("blot", 0, 0, 0.2, 0.7, 0.6);
  });
  p.at([PALMS[7]!.x - 0.3, ground(PALMS[7]!.x - 0.3, PALMS[7]!.z + 0.4), PALMS[7]!.z + 0.4], 0.5, () => {
    p.blob([0, 1.05, 0], [0.27, 1.1, 0.04], "#2aa59a", 1, -0.25);
    p.blob([0, 1.05, 0.02], [0.03, 1.08, 0.045], WHITE, 1, -0.25);
  });
  // Driftwood and a few pale stones along the tideline.
  for (let k = 0; k < 7; k++) {
    const x = -26 + k * 8.5 + seeded(k, 31) * 3, z = 25 + seeded(k, 32) * 3, y = ground(x, z);
    if (k % 3 === 0) { const a = seeded(k, 33) * Math.PI; p.rod([x - Math.cos(a) * 1.1, y + 0.08, z - Math.sin(a) * 1.1], [x + Math.cos(a) * 1.1, y + 0.1, z + Math.sin(a) * 1.1], 0.09, "#b9a68a", 6, 0.06); }
    else p.blob([x, y + 0.05, z], [0.18 + seeded(k, 34) * 0.15, 0.1, 0.15], "#d8d2c6");
  }
}

/** Tufts of dune grass on the bank behind the fence, thinning towards the sand. */
function grass(p: Parts, ground: Ground) {
  const tones = ["#8f9a4c", "#a5a35a", "#7d8c45"];
  for (let k = 0; k < 70; k++) {
    const x = -30 + seeded(k, 51) * 62, z = -21 - seeded(k, 52) * 12;
    if (x > -24 && x < -8 && z < -18 && z > -38 && Math.abs((x + 22) * 17.5 / 12 - (z + 36)) < 2.5) continue; // off the boardwalk
    const y = ground(x, z), tris: number[] = [];
    for (let b = 0; b < 7; b++) {
      const a = (b / 7) * Math.PI * 2 + seeded(k, b), lean = 0.25 + seeded(k, b + 9) * 0.35, h = 0.55 + seeded(k, b + 17) * 0.45;
      const bx = Math.cos(a) * 0.06, bz = Math.sin(a) * 0.06;
      tris.push(x + bx - bz * 0.5, y, z + bz + bx * 0.5, x + bx + bz * 0.5, y, z + bz - bx * 0.5, x + Math.cos(a) * lean, y + h, z + Math.sin(a) * lean);
    }
    p.tris(tris, tones[k % 3]!);
  }
}
