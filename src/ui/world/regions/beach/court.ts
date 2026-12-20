// One beach-volleyball court, in its own frame (docs: the Rally contract): origin at the court's
// centre on the sand, the net along local x at z = 0, the court 16 m long along z (±8) and 8 m wide
// along x (±4), the net's top 2.43 m up. Its solids go into the region's merged Parts; its net's
// see-through mesh is a separate geometry (courtNet below), textured by netTexture.
import { BufferGeometry, CanvasTexture, Float32BufferAttribute, RepeatWrapping, SRGBColorSpace } from "three";
import { COURT } from "./region.ts";
import type { Parts, V3 } from "./sceneryParts.ts";

/** Posts stand this far out from the sidelines; the net's mesh spans ±NET_HALF along x. */
export const POST_X = COURT.halfWidth + 0.75, NET_HALF = 4.25;
/** The net's mesh: its bottom and top bands (the top band's top is the net's height). */
export const NET_BOTTOM = COURT.net - 1, NET_TOP = COURT.net;
/** One square of the net's mesh, in metres. */
export const MESH = 0.1;

export interface CourtLook {
  /** The boundary tapes and the posts' padding. */
  tape: string;
  pad: string;
  /** Which side (local x sign) faces away from the other court: the referee and scorer's side. */
  outer: 1 | -1;
}

const WHITE = "#f4f4f0", ALU = "#c4cad1", DARK = "#2a2e33", WOOD = "#a77a4c", WOOD_DARK = "#7c5634";

/** The court's solids, in its frame (the caller has moved `p.frame` to the court's centre). */
export function courtSolids(p: Parts, look: CourtLook) {
  const { half, halfWidth } = COURT, o = look.outer;
  // Boundary tapes, 8 cm wide, lying on the sand, with their buried anchors' knots at the corners.
  const tape = (a: V3, b: V3) => {
    const dx = b[0] - a[0], dz = b[2] - a[2], length = Math.hypot(dx, dz);
    p.box([(a[0] + b[0]) / 2, 0.02, (a[2] + b[2]) / 2], [0.08, 0.024, length + 0.08], look.tape, Math.atan2(dx, dz));
  };
  tape([-halfWidth, 0, -half], [-halfWidth, 0, half]);
  tape([halfWidth, 0, -half], [halfWidth, 0, half]);
  tape([-halfWidth, 0, -half], [halfWidth, 0, -half]);
  tape([-halfWidth, 0, half], [halfWidth, 0, half]);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    p.blob([sx * halfWidth, 0.012, sz * half], [0.07, 0.02, 0.07], DARK);
    // A short corner flag on a flexible rod outside each corner.
    const fx = sx * (halfWidth + 0.6), fz = sz * (half + 0.6);
    p.post([fx, 0, fz], 0.9, 0.012, WHITE, 4);
    p.tris([fx, 0.9, fz, fx, 0.66, fz, fx + 0.001, 0.78, fz + sz * 0.34], look.tape);
    p.tris([fx, 0.66, fz, fx, 0.9, fz, fx - 0.001, 0.78, fz + sz * 0.34], look.tape);
  }
  // The posts, padded, with caps and the net's winch on the referee's side.
  for (const s of [-1, 1]) {
    const x = s * POST_X;
    p.post([x, -0.2, 0], 2.75, 0.055, ALU, 10);
    p.post([x, 2.55, 0], 0.03, 0.075, DARK, 10);
    p.post([x, 0, 0], 1.95, 0.17, look.pad, 12);
    p.post([x, 1.62, 0], 0.16, 0.172, WHITE, 12);
    p.post([x, 0.28, 0], 0.08, 0.172, WHITE, 12);
    p.post([x, 1.95, 0], 0.03, 0.16, DARK, 12);
    if (s === o) { p.box([x, 1.15, 0.12], [0.08, 0.14, 0.1], DARK); p.rod([x, 1.15, 0.18], [x + s * 0.12, 1.08, 0.24], 0.012, ALU, 4); }
    // Guy ropes out to sand anchors, keeping the posts against the net's tension.
    for (const sz of [-1, 1]) {
      p.rod([x, 2.5, 0], [x + s * 1.6, 0.02, sz * 1.1], 0.007, "#d8d2c4", 4);
      p.blob([x + s * 1.6, 0.02, sz * 1.1], [0.09, 0.03, 0.09], DARK);
    }
    p.cast("line", x, 0, 2.75, 0.12, 0.9);
    p.cast("blot", x, 0, 0.6, 0.35, 0.6);
  }
  // The net's bands and cables: a 7 cm white top band, a 5 cm bottom band, and side bands over the
  // sidelines with their red-and-white antennas.
  p.box([0, NET_TOP - 0.035, 0], [2 * NET_HALF + 0.04, 0.07, 0.014], WHITE);
  p.box([0, NET_BOTTOM + 0.025, 0], [2 * NET_HALF + 0.04, 0.05, 0.01], WHITE);
  p.rod([-POST_X, NET_TOP - 0.02, 0], [POST_X, NET_TOP - 0.02, 0], 0.006, DARK, 4);
  p.rod([-POST_X, NET_BOTTOM + 0.02, 0], [POST_X, NET_BOTTOM + 0.02, 0], 0.005, DARK, 4);
  for (const s of [-1, 1]) {
    p.box([s * halfWidth, (NET_TOP + NET_BOTTOM) / 2, 0], [0.05, 1, 0.016], WHITE);
    // The net's ends laced to the posts.
    for (let k = 0; k < 5; k++) { const y = NET_BOTTOM + 0.1 + k * 0.2; p.rod([s * NET_HALF, y, 0], [s * (POST_X - 0.05), y + 0.05, 0], 0.004, DARK, 3); }
    const ax = s * (halfWidth + 0.03);
    for (let k = 0; k < 18; k++) p.rod([ax, NET_BOTTOM + k * 0.1, 0.012], [ax, NET_BOTTOM + (k + 1) * 0.1, 0.012], 0.011, k % 2 ? WHITE : "#d6262b", 5);
  }
  // The referee's stand beside the post on the outer side: a platform at 1.5 m, a ladder, rails.
  const rx = o * (POST_X + 0.75);
  p.at([rx, 0, 0], 0, () => {
    const W = "#e8ecef";
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) p.rod([sx * 0.32, 0, sz * 0.32], [sx * 0.27, 1.5, sz * 0.27], 0.03, W, 6);
    p.box([0, 1.5, 0], [0.7, 0.05, 0.7], "#5d6a75");
    for (let k = 1; k <= 4; k++) p.rod([o * 0.36, k * 0.3, -0.2], [o * 0.36, k * 0.3, 0.2], 0.018, W, 5);
    for (const sz of [-1, 1]) p.rod([o * 0.36, 0, sz * 0.2], [o * 0.36, 1.5, sz * 0.2], 0.022, W, 5);
    for (const sz of [-1, 1]) p.rod([-o * 0.3, 1.52, sz * 0.3], [-o * 0.3, 2.45, sz * 0.3], 0.02, W, 5);
    p.rod([-o * 0.3, 2.45, -0.3], [-o * 0.3, 2.45, 0.3], 0.025, look.pad, 6);
    for (const sz of [-1, 1]) p.rod([-o * 0.3, 2.45, sz * 0.3], [o * 0.3, 2.2, sz * 0.3], 0.02, W, 5);
    p.cast("blot", 0, 0, 1.5, 0.55, 0.8);
  });
  // The scorer's table and the flip scoreboard, further out on the referee's side.
  p.at([o * 8, 0, -1.6], o > 0 ? -Math.PI / 2 : Math.PI / 2, () => {
    p.box([0, 0.72, 0], [1.4, 0.05, 0.6], WHITE);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) p.rod([sx * 0.62, 0, sz * 0.24], [sx * 0.62, 0.72, sz * 0.24], 0.02, ALU, 4);
    p.box([0, 0.45, 0.29], [1.4, 0.5, 0.02], look.pad);
    p.box([0.3, 0.77, 0.05], [0.3, 0.02, 0.22], WHITE);
    for (const sx of [-0.35, 0.35]) chair(p, [sx, 0, -0.6], 0);
    p.cast("blot", 0, 0, 0.7, 0.85, 0.7);
  });
  p.at([o * 8, 0, 2.4], o > 0 ? -Math.PI / 2 : Math.PI / 2, () => {
    for (const sx of [-1, 1]) p.rod([sx * 0.55, 0, -0.25], [sx * 0.55, 1.6, 0], 0.025, DARK, 5);
    for (const sx of [-1, 1]) p.rod([sx * 0.55, 0, 0.3], [sx * 0.55, 1.5, 0.02], 0.02, DARK, 4);
    p.box([0, 1.25, 0.03], [1.25, 0.65, 0.06], "#20262d");
    // Two pairs of white digits on blue and red cards: 14 to 12.
    const card = (x: number, hex: string) => p.box([x, 1.22, 0.065], [0.24, 0.42, 0.01], hex);
    card(-0.42, "#1f5fbf"); card(-0.16, "#1f5fbf"); card(0.16, "#cf3a2c"); card(0.42, "#cf3a2c");
    for (const [x, segs] of [[-0.42, [1]], [-0.16, [4]], [0.16, [1]], [0.42, [2]]] as const) digit(p, x, segs[0]!);
    p.box([0, 1.62, 0.03], [1.25, 0.12, 0.05], look.pad);
    p.cast("blot", 0, 0, 1.3, 0.7, 0.6);
  });
  // The teams' benches, either side of the scorer, under small shades; a cooler and towels.
  for (const sz of [-1, 1]) p.at([o * 8.2, 0, sz * 5.4], o > 0 ? -Math.PI / 2 : Math.PI / 2, () => {
    for (const sx of [-0.8, 0.8]) { p.box([sx, 0.22, 0], [0.06, 0.44, 0.4], ALU); }
    p.box([0, 0.46, 0], [1.9, 0.04, 0.38], WOOD);
    p.box([0, 0.46, 0.12], [1.9, 0.041, 0.08], WOOD_DARK);
    p.box([0.6, 0.5, 0], [0.6, 0.02, 0.36], sz > 0 ? "#f2c230" : "#33b3a6");
    p.box([-1.3, 0.2, 0.05], [0.5, 0.4, 0.34], sz > 0 ? "#2f7fd8" : "#e0462f");
    p.box([-1.3, 0.42, 0.05], [0.52, 0.05, 0.36], WHITE);
    // The shade: a square canopy on four poles.
    for (const sx of [-1, 1]) for (const s2 of [-1, 1]) p.rod([sx * 1.1, 0, s2 * 0.75], [sx * 1.1, 2.1, s2 * 0.75], 0.02, ALU, 4);
    p.tris([-1.2, 2.1, -0.85, 1.2, 2.1, -0.85, 0, 2.45, 0, 1.2, 2.1, -0.85, 1.2, 2.1, 0.85, 0, 2.45, 0, 1.2, 2.1, 0.85, -1.2, 2.1, 0.85, 0, 2.45, 0, -1.2, 2.1, 0.85, -1.2, 2.1, -0.85, 0, 2.45, 0], look.pad);
    p.box([0, 2.05, -0.85], [2.4, 0.12, 0.01], WHITE);
    p.box([0, 2.05, 0.85], [2.4, 0.12, 0.01], WHITE);
    p.cast("blot", 0, 0, 2.2, 1.35, 0.75);
    p.cast("blot", 0, 0, 0.4, 0.95, 0.5);
  });
}

/** A folding chair facing +z turned by yaw. */
function chair(p: Parts, at: V3, yaw: number) {
  p.at(at, yaw, () => {
    for (const sx of [-1, 1]) { p.rod([sx * 0.2, 0, -0.2], [sx * 0.2, 0.45, 0.18], 0.012, ALU, 4); p.rod([sx * 0.2, 0, 0.2], [sx * 0.2, 0.85, -0.18], 0.012, ALU, 4); }
    p.box([0, 0.45, 0], [0.42, 0.03, 0.38], "#3b4652");
    p.box([0, 0.72, -0.17], [0.42, 0.25, 0.02], "#3b4652");
  });
}

/** A seven-segment digit in white on a card at x; only 1, 2 and 4 are needed. */
function digit(p: Parts, x: number, n: number) {
  const y = 1.22, z = 0.072, w = 0.13, h = 0.15, t = 0.026;
  const seg = { a: [0, h, w, t], b: [w / 2, h / 2, t, h], c: [w / 2, -h / 2, t, h], d: [0, -h, w, t], e: [-w / 2, -h / 2, t, h], f: [-w / 2, h / 2, t, h], g: [0, 0, w, t] } as const;
  const on: Record<number, (keyof typeof seg)[]> = { 1: ["b", "c"], 2: ["a", "b", "g", "e", "d"], 4: ["f", "g", "b", "c"] };
  for (const k of on[n]!) { const [sx, sy, sw, sh] = seg[k]; p.box([x + sx, y + sy, z], [sw, sh, 0.006], "#ffffff"); }
}

/** The see-through mesh of one net in its court's frame: a quad whose UVs count mesh squares. */
export function courtNet(): BufferGeometry {
  const x0 = -NET_HALF, x1 = NET_HALF, y0 = NET_BOTTOM + 0.05, y1 = NET_TOP - 0.07;
  const u1 = (x1 - x0) / MESH, v1 = (y1 - y0) / MESH;
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0], 3));
  g.setAttribute("uv", new Float32BufferAttribute([0, 0, u1, 0, u1, v1, 0, 0, u1, v1, 0, v1], 2));
  g.setAttribute("normal", new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return g;
}

/** One square of the net's knotted cord, repeated over the net: dark cord, clear holes. */
export function netTexture(): CanvasTexture {
  const S = 64, canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, S, S);
  g.strokeStyle = "rgba(24, 26, 30, 1)";
  g.lineWidth = 5;
  g.strokeRect(0, 0, S, S);
  // Knots at the corners.
  g.fillStyle = "rgba(16, 18, 22, 1)";
  for (const [x, y] of [[0, 0], [S, 0], [0, S], [S, S]] as const) { g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2); g.fill(); }
  const t = new CanvasTexture(canvas);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
