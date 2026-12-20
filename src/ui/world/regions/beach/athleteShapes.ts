// The athletes' shapes and the ball, built once and shared by every rally. An athlete is one
// merged geometry: each part modelled in its bone's own frame (athlete.ts) and tagged with that
// bone and a paint (skin, kit, trim or hair, read per athlete from the bone texture in
// Players.tsx, or the vertex colour as it is). Lengths are an athlete of scale 1 (athlete.ts BODY).
import { BoxGeometry, BufferAttribute, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, IcosahedronGeometry, LatheGeometry, SphereGeometry, TorusGeometry, Vector2 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { BODY, BONE } from "./athlete.ts";
import { SUN_BONE } from "./athleteSun.ts";
import { BALL_R } from "./rally.ts";

/** Paints: the vertex colour as it is, or multiplied by the athlete's own colour. */
export const PAINT = { fixed: 0, skin: 1, kit: 2, trim: 3, hair: 4, extra: 5 } as const;
/** Paints read from a figure's row in the bone texture (all but fixed). */
export const PAINTS = 5;
type Paint = (typeof PAINT)[keyof typeof PAINT];
type V3 = [number, number, number];
interface Place { at?: V3; scale?: V3; turn?: V3 }

class Body {
  parts: BufferGeometry[] = [];
  /** Add `g` to bone `bone`, scaled, turned (x, y, z) and moved, in `paint` (white unless fixed). */
  add(bone: number, g: BufferGeometry, paint: Paint, { at = [0, 0, 0], scale = [1, 1, 1], turn = [0, 0, 0] }: Place = {}, hex = "#ffffff") {
    g.scale(...scale);
    if (turn[0]) g.rotateX(turn[0]);
    if (turn[1]) g.rotateY(turn[1]);
    if (turn[2]) g.rotateZ(turn[2]);
    g.translate(...at);
    const flat = g.index ? g.toNonIndexed() : g;
    if (flat !== g) g.dispose();
    flat.deleteAttribute("uv");
    const n = flat.getAttribute("position").count, c = new Color(hex);
    const color = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(color, i * 3);
    flat.setAttribute("color", new BufferAttribute(color, 3));
    flat.setAttribute("paint", new BufferAttribute(new Float32Array(n).fill(paint), 1));
    flat.setAttribute("bone", new BufferAttribute(new Float32Array(n).fill(bone), 1));
    this.parts.push(flat);
  }
  ball(bone: number, paint: Paint, place: Place, w = 10, h = 8, hex?: string) { this.add(bone, new SphereGeometry(1, w, h), paint, place, hex); }
  box(bone: number, paint: Paint, at: V3, size: V3, hex?: string, turn?: V3) { this.add(bone, new BoxGeometry(...size), paint, { at, turn }, hex); }
  lathe(bone: number, paint: Paint, points: [number, number][], segments = 10, place: Place = {}, hex?: string) {
    this.add(bone, new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), segments), paint, place, hex);
  }
  finish(): BufferGeometry {
    const g = mergeGeometries(this.parts, false)!;
    for (const p of this.parts) p.dispose();
    g.computeBoundingSphere();
    return g;
  }
}

/** A limb's outline from the joint it hangs from (y 0) down to the next (−length), as for the office's avatars but coarser. */
interface LimbShape { length: number; top: number; bottom: number; bulges?: [number, number][] }
function limbOutline({ length, top, bottom, bulges = [] }: LimbShape): [number, number][] {
  const marks: [number, number][] = [[0, bottom], ...bulges, [1, top]];
  const radiusAt = (u: number) => {
    let i = 0;
    while (i < marks.length - 2 && u > marks[i + 1]![0]) i++;
    const [u0, r0] = marks[i]!, [u1, r1] = marks[i + 1]!, f = (u - u0) / (u1 - u0);
    return r0 + (r1 - r0) * f * f * (3 - 2 * f);
  };
  // Rounded about both joints, so a bent knee or elbow stays closed.
  const out: [number, number][] = [[1e-4, -length - bottom], [bottom * 0.72, -length - bottom * 0.7]];
  for (let i = 0; i <= 4; i++) out.push([radiusAt(i / 4), -length + (i / 4) * length]);
  out.push([top * 0.72, top * 0.7], [1e-4, top]);
  return out;
}

const UPPER: LimbShape = { length: BODY.upper, top: 0.05, bottom: 0.037, bulges: [[0.45, 0.045], [0.75, 0.052]] };
const FORE: LimbShape = { length: BODY.fore, top: 0.04, bottom: 0.027, bulges: [[0.72, 0.043]] };
const THIGH: LimbShape = { length: BODY.thigh, top: 0.078, bottom: 0.05, bulges: [[0.3, 0.06], [0.72, 0.08]] };
const SHIN: LimbShape = { length: BODY.shin, top: 0.05, bottom: 0.03, bulges: [[0.3, 0.036], [0.72, 0.054]] };
const { hat: SUN_HAT, top: SUN_TOP, book: SUN_BOOK, page: SUN_PAGE } = SUN_BONE;
const WHITE = "#f4f4f0", LENS = "#16181c", LIP = "#b9785f";

/** A glyph of the jersey's number, of boxes, centred at (0, y) on a face at z (facing the sign of `face`). */
function glyph(b: Body, bone: number, digit: 1 | 2, y: number, z: number, face: number, size: number) {
  const w = size * 0.55, t = size * 0.16, d = 0.006, x = (v: number) => v * face;
  if (digit === 1) {
    b.box(bone, PAINT.fixed, [0, y, z], [t, size, d], WHITE);
    b.box(bone, PAINT.fixed, [x(-t * 0.9), y + size * 0.36, z], [t * 1.6, t, d], WHITE, [0, 0, -0.6 * face]);
  } else {
    for (const yy of [0.5, 0, -0.5]) b.box(bone, PAINT.fixed, [0, y + yy * size - (yy === 0.5 ? t / 2 : yy === -0.5 ? -t / 2 : 0), z], [w, t, d], WHITE);
    // Seen from the front (face +1) the athlete's +x is the viewer's right.
    b.box(bone, PAINT.fixed, [x((w - t) / 2), y + size * 0.25, z], [t, size * 0.5, d], WHITE);
    b.box(bone, PAINT.fixed, [x(-(w - t) / 2), y - size * 0.25, z], [t, size * 0.5, d], WHITE);
  }
}

/** One athlete, every part on its bone (BONE), facing +z. */
export function athleteGeometry(): BufferGeometry {
  const b = new Body();
  // Pelvis: the shorts' seat and a waistband.
  b.ball(BONE.pelvis, PAINT.trim, { at: [0, -0.02, -0.005], scale: [0.165, 0.12, 0.118] }, 10, 6);
  b.add(BONE.pelvis, new CylinderGeometry(0.152, 0.158, 0.05, 12, 1, true), PAINT.kit, { at: [0, 0.075, 0], scale: [1, 1, 0.74] });
  // The chest: a tank top over the torso, wider at the shoulders, flatter front to back.
  b.lathe(BONE.chest, PAINT.kit, [[1e-4, -0.02], [0.142, -0.02], [0.148, 0.06], [0.152, 0.16], [0.17, 0.27], [0.18, 0.36], [0.17, 0.43], [0.13, 0.48], [0.07, 0.5], [1e-4, 0.505]], 12, { scale: [1, 1, 0.7] });
  // Trim down the sides and round the arm holes and neck.
  for (const s of [-1, 1]) b.box(BONE.chest, PAINT.trim, [s * 0.165, 0.2, 0], [0.025, 0.36, 0.13], undefined, [0, 0, -s * 0.06]);
  b.add(BONE.chest, new TorusGeometry(0.075, 0.012, 4, 10), PAINT.trim, { at: [0, 0.49, 0.005], turn: [Math.PI / 2, 0, 0], scale: [1, 1, 0.8] });
  // The skin of the upper chest and shoulders the tank top leaves bare.
  b.ball(BONE.chest, PAINT.skin, { at: [0, 0.43, 0.01], scale: [0.15, 0.07, 0.1] }, 10, 5);
  for (const s of [-1, 1]) b.ball(BONE.chest, PAINT.skin, { at: [s * 0.17, 0.43, 0], scale: [0.07, 0.06, 0.075] }, 6, 4);
  // The numbers, front and back (each athlete shows one of the two bones).
  for (const [bone, digit] of [[BONE.number1, 1], [BONE.number2, 2]] as const) {
    glyph(b, bone, digit, 0.27, 0.128, 1, 0.1);
    glyph(b, bone, digit, 0.27, -0.128, -1, 0.15);
  }
  head(b);
  // A cap: crown and brim; a visor: band and brim.
  b.add(BONE.cap, new SphereGeometry(1, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2), PAINT.kit, { at: [0, 0.2, -0.004], scale: [0.11, 0.085, 0.118] });
  b.add(BONE.cap, new CylinderGeometry(0.11, 0.11, 0.008, 8, 1, false, -Math.PI / 2, Math.PI), PAINT.trim, { at: [0, 0.205, 0.035], scale: [0.95, 1, 1.25], turn: [0.12, 0, 0] });
  b.add(BONE.visor, new CylinderGeometry(0.108, 0.108, 0.032, 12, 1, true), PAINT.kit, { at: [0, 0.215, -0.004], scale: [1, 1, 1.08] });
  b.add(BONE.visor, new CylinderGeometry(0.11, 0.11, 0.007, 8, 1, false, -Math.PI / 2, Math.PI), PAINT.trim, { at: [0, 0.2, 0.04], scale: [0.95, 1, 1.25], turn: [0.15, 0, 0] });
  limbs(b, true);
  return b.finish();
}

/** Head and neck, face, hair (short and a ponytail) and sunglasses. */
function head(b: Body, fine = true) {
  b.add(BONE.head, new CylinderGeometry(0.05, 0.058, 0.12, 8, 1, true), PAINT.skin, { at: [0, 0.04, 0] });
  b.ball(BONE.head, PAINT.skin, { at: [0, 0.18, 0], scale: [0.098, 0.115, 0.108] }, fine ? 12 : 10, fine ? 8 : 6);
  b.ball(BONE.head, PAINT.skin, { at: [0, 0.115, 0.035], scale: [0.072, 0.06, 0.07] }, 8, 5);
  b.add(BONE.head, new ConeGeometry(0.018, 0.05, 6), PAINT.skin, { at: [0, 0.165, 0.112], turn: [Math.PI / 2 + 0.35, 0, 0] });
  for (const s of [-1, 1]) {
    b.ball(BONE.head, PAINT.skin, { at: [s * 0.098, 0.17, -0.005], scale: [0.016, 0.028, 0.02] }, 5, 3);
    b.ball(BONE.head, PAINT.fixed, { at: [s * 0.036, 0.19, 0.098], scale: [0.012, 0.01, 0.008] }, 5, 3, "#1d1a18");
    b.box(BONE.head, PAINT.hair, [s * 0.036, 0.212, 0.1], [0.032, 0.007, 0.01]);
  }
  b.box(BONE.head, PAINT.fixed, [0, 0.122, 0.098], [0.035, 0.008, 0.01], LIP);
  // Short hair: a cap of hair over the crown and the back of the head.
  b.add(BONE.hair, new SphereGeometry(1, fine ? 12 : 10, fine ? 6 : 5, 0, Math.PI * 2, 0, Math.PI * 0.56), PAINT.hair, { at: [0, 0.188, -0.008], scale: [0.104, 0.12, 0.115], turn: [-0.25, 0, 0] });
  // A ponytail from the back of the head (the bone's origin), swinging about the tie.
  b.add(BONE.ponytail, new TorusGeometry(0.022, 0.009, 3, 6), PAINT.trim, { turn: [0.3, 0, 0] });
  b.lathe(BONE.ponytail, PAINT.hair, [[1e-4, -0.2], [0.018, -0.17], [0.036, -0.1], [0.032, -0.03], [0.022, 0.01], [1e-4, 0.02]], 6, { at: [0, -0.005, -0.03], turn: [0.25, 0, 0] });
  // Wraparound sunglasses.
  b.box(BONE.glasses, PAINT.fixed, [0, 0.19, 0.103], [0.11, 0.028, 0.012], LENS);
  for (const s of [-1, 1]) b.box(BONE.glasses, PAINT.fixed, [s * 0.075, 0.192, 0.07], [0.008, 0.012, 0.07], LENS, [0, s * 0.3, 0]);
}

/**
 * Arms (shoulder, upper arm, forearm, a hand with fingers and thumb) and legs (the shorts' or
 * trunks' leg in trim over the thigh, knee, calf and a bare foot); an athlete wears sweatbands.
 */
function limbs(b: Body, bands: boolean, seg = 8) {
  for (const [upper, fore, hand, s] of [[BONE.lUpper, BONE.lFore, BONE.lHand, 1], [BONE.rUpper, BONE.rFore, BONE.rHand, -1]] as const) {
    b.ball(upper, PAINT.skin, { at: [s * 0.008, -0.01, 0], scale: [0.058, 0.06, 0.06] }, 8, 5);
    b.lathe(upper, PAINT.skin, limbOutline(UPPER), seg);
    b.lathe(fore, PAINT.skin, limbOutline(FORE), seg);
    if (bands) b.add(fore, new CylinderGeometry(0.032, 0.032, 0.045, 8, 1, true), PAINT.trim, { at: [0, -0.215, 0] });
    b.ball(hand, PAINT.skin, { at: [0, -0.05, 0], scale: [0.026, 0.05, 0.045] }, 6, 4);
    b.ball(hand, PAINT.skin, { at: [0, -0.115, 0.002], scale: [0.02, 0.048, 0.04] }, 6, 4);
    b.ball(hand, PAINT.skin, { at: [-s * 0.004, -0.06, 0.042], scale: [0.014, 0.034, 0.014] }, 4, 3);
  }
  for (const [thigh, shin, foot] of [[BONE.lThigh, BONE.lShin, BONE.lFoot], [BONE.rThigh, BONE.rShin, BONE.rFoot]] as const) {
    b.lathe(thigh, PAINT.trim, [[0.087, -0.16], [0.09, -0.15], [0.093, -0.06], [0.09, 0.02], [0.06, 0.07], [1e-4, 0.08]], seg);
    b.lathe(thigh, PAINT.skin, limbOutline(THIGH), seg);
    b.lathe(shin, PAINT.skin, limbOutline(SHIN), seg);
    b.ball(foot, PAINT.skin, { at: [0, -0.042, 0.05], scale: [0.04, 0.03, 0.095] }, 8, 4);
    b.ball(foot, PAINT.skin, { at: [0, -0.048, -0.012], scale: [0.034, 0.026, 0.045] }, 6, 3);
  }
}

const STRAW = "#e2c68c", PAPER = "#f3efe2";
/**
 * Someone sunbathing (athleteSun.ts): bare torso, a swimsuit's briefs in kit (and trunks' legs in
 * trim, the skin's colour for briefs), a bikini top on SUN_BONE.top, a sun hat on the cap's bone
 * with its band in extra, and a book (cover in extra) and its turning page on the numbers' bones.
 */
export function sunbatherGeometry(): BufferGeometry {
  const b = new Body();
  // Briefs and a waistband; the torso bare.
  b.ball(BONE.pelvis, PAINT.kit, { at: [0, -0.03, -0.005], scale: [0.158, 0.105, 0.115] }, 10, 6);
  b.add(BONE.pelvis, new CylinderGeometry(0.148, 0.152, 0.03, 12, 1, true), PAINT.kit, { at: [0, 0.05, 0], scale: [1, 1, 0.74] });
  b.add(BONE.pelvis, new CylinderGeometry(0.14, 0.148, 0.1, 12, 1, true), PAINT.skin, { at: [0, 0.11, 0], scale: [1, 1, 0.72] });
  b.lathe(BONE.chest, PAINT.skin, [[1e-4, -0.02], [0.138, -0.02], [0.142, 0.06], [0.148, 0.16], [0.165, 0.27], [0.175, 0.36], [0.17, 0.43], [0.13, 0.48], [0.07, 0.5], [1e-4, 0.505]], 12, { scale: [1, 1, 0.7] });
  for (const s of [-1, 1]) b.ball(BONE.chest, PAINT.skin, { at: [s * 0.17, 0.43, 0], scale: [0.07, 0.06, 0.075] }, 6, 4);
  // A bikini top: two cups, a band round the back and straps over the shoulders.
  for (const s of [-1, 1]) {
    b.ball(SUN_TOP, PAINT.kit, { at: [s * 0.068, 0.315, 0.1], scale: [0.064, 0.055, 0.04] }, 6, 4);
    b.box(SUN_TOP, PAINT.kit, [s * 0.1, 0.41, 0.065], [0.012, 0.15, 0.01], undefined, [-0.35, 0, s * 0.25]);
  }
  b.add(SUN_TOP, new CylinderGeometry(0.163, 0.163, 0.022, 12, 1, true), PAINT.kit, { at: [0, 0.27, -0.004], scale: [1, 1, 0.72] });
  head(b, false);
  // A wide-brimmed straw hat with a band.
  b.add(SUN_HAT, new CylinderGeometry(0.085, 0.105, 0.11, 10, 1, false), PAINT.fixed, { at: [0, 0.26, -0.01] }, STRAW);
  b.add(SUN_HAT, new CylinderGeometry(0.106, 0.106, 0.025, 10, 1, true), PAINT.extra, { at: [0, 0.225, -0.01] });
  b.add(SUN_HAT, new CylinderGeometry(0.23, 0.24, 0.008, 14, 1, false), PAINT.fixed, { at: [0, 0.205, -0.01], turn: [0.08, 0, 0] }, STRAW);
  // The book: a cover and a block of pages on each half, a little open; and one page to turn.
  for (const s of [-1, 1]) {
    const half = { turn: [0, -s * 0.22, 0] as V3 };
    b.add(SUN_BOOK, new BoxGeometry(0.13, 0.2, 0.006).translate(s * 0.065, 0, 0), PAINT.extra, half);
    b.add(SUN_BOOK, new BoxGeometry(0.122, 0.19, 0.012).translate(s * 0.063, 0, 0.009), PAINT.fixed, half, PAPER);
  }
  b.add(SUN_PAGE, new BoxGeometry(0.12, 0.188, 0.002).translate(-0.061, 0, 0.0165), PAINT.fixed, { turn: [0, 0.22, 0] }, PAPER);
  limbs(b, false, 6);
  return b.finish();
}

const BALL_COLORS = ["#f2c12e", "#1d4fa3", "#f6f4ee"].map((h) => new Color(h));
/**
 * The ball: three-colour curved panels, like the beach balls in play: each of the six faces of a
 * cube projected on the sphere carries three stripes, each face turned against its neighbours.
 */
export function ballGeometry(): BufferGeometry {
  const g = new SphereGeometry(BALL_R, 18, 12).toNonIndexed();
  g.deleteAttribute("uv");
  const pos = g.getAttribute("position"), n = pos.count, color = new Float32Array(n * 3);
  for (let t = 0; t < n; t += 3) {
    // Colour each triangle by its centre.
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 3; k++) { x += pos.getX(t + k); y += pos.getY(t + k); z += pos.getZ(t + k); }
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    const [major, a, c] = ax >= ay && ax >= az ? [x, y, z] : ay >= az ? [y, z, x] : [z, x, y];
    // Alternate the stripes' direction from face to face, so the panels interlock.
    const across = (major > 0) === (ax >= ay && ax >= az ? true : ay >= az) ? a : c;
    const stripe = Math.min(2, Math.floor(((across / Math.abs(major)) + 1) * 1.5));
    const col = BALL_COLORS[stripe === 1 ? 2 : stripe === 0 ? 0 : 1]!;
    for (let k = 0; k < 3; k++) col.toArray(color, (t + k) * 3);
  }
  g.setAttribute("color", new BufferAttribute(color, 3));
  return g;
}

/** A flat disc on the sand (a unit across, facing up), for the blob shadows. */
export function shadowGeometry(): BufferGeometry {
  const g = new CircleGeometry(1, 18).rotateX(-Math.PI / 2);
  g.deleteAttribute("normal");
  return g;
}

/** One clod of sand in a puff, a unit across. */
export function clodGeometry(): BufferGeometry {
  const g = new IcosahedronGeometry(0.5, 0);
  g.deleteAttribute("uv");
  return g;
}

/** Triangles in a geometry. */
export const triangles = (g: BufferGeometry) => Math.floor((g.index ? g.index.count : g.getAttribute("position").count) / 3);
