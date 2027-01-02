// People lying on sun loungers: up to twelve figures on the athletes' skeleton (athlete.ts), each
// lying along its lounger, in one of a few ways (on the back, hands behind the head or arms by the
// sides or holding up a book; on the front, propped up reading or resting the head on the arms),
// with small idle motion: breathing, a raised knee swaying, feet idling, the head turning, a page
// turned now and then. Pure and allocation-free after module load; Players.tsx draws them.
//
// A lounger's frame (a spot): (x, y, z) and yaw in the parent's frame (three's rotation.y), the
// figure lying along local z with its head towards +z, the lying surface at y + LOUNGER_TOP.
import { BONE, BONES, P, POSE_LEN, poseBones, type Look } from "./athlete.ts";

export const SUN_MAX = 12;
/** The lying surface over a spot's y. */
export const LOUNGER_TOP = 0.4;
/**
 * Bones the sunbathers use for their own things: the sun hat (on the head, or over the face of
 * someone dozing), a bikini top (carried by the chest), and a book and its turning page (between
 * the hands). Their places are set after the skeleton's.
 */
export const SUN_BONE = { hat: BONE.cap, top: BONE.visor, book: BONE.number1, page: BONE.number2 } as const;

/** What twelve sunbathers cost to draw with every one of them near, at full size (test/people.test.ts). */
export const SUNBATHERS_BUDGET = { calls: 2, triangles: 250_000, instances: SUN_MAX * 2 };

/** How someone lies. */
export const STYLE = { hands: 0, arms: 1, reader: 2, propped: 3, front: 4 } as const;
type Style = (typeof STYLE)[keyof typeof STYLE];

export interface SunLook extends Look {
  style: Style;
  /** A bikini top. */
  top: boolean;
  /** 0 none, 1 a sun hat worn, 2 the hat over the face. */
  sunHat: 0 | 1 | 2;
  book: boolean;
  /** Which knee is raised, if any (−1 none, 0 left, 1 right). */
  knee: -1 | 0 | 1;
  skin: string;
  hairColor: string;
  /** The swimsuit. */
  suit: string;
  /** Swim trunks' legs, or the skin for briefs and bikinis. */
  legs: string;
  /** The book's cover, or the hat's band. */
  cover: string;
  /** Seconds, so no two move together. */
  phase: number;
}

const SKINS = ["#f1c9a5", "#e0ac83", "#c68a5e", "#a8693f", "#7d4a2a", "#5a3420", "#f5d3b8", "#b77a4c"];
const HAIRS = ["#1d1512", "#3b2516", "#6e4422", "#a8743a", "#d9b46a", "#2a1c14", "#8c3a1e", "#c9c3b8"];
const SUITS = ["#e8364a", "#1c63c9", "#f4b324", "#18a58e", "#ee6fa8", "#152238", "#ff7f2a", "#7b4bc2", "#f2f2ef", "#2c8c3c"];
const COVERS = ["#c0392b", "#2d5d8f", "#e7b13c", "#3e7c4a", "#6b3f8f", "#e06f2c"];

// The twelve figures, chosen once: styles spread so neighbours differ, the rest from a seeded draw.
const SEED_STYLES: readonly Style[] = [0, 3, 1, 2, 4, 0, 1, 3, 2, 0, 4, 1];
function makeLooks(): SunLook[] {
  let s = 0x5eed5 >>> 0;
  const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  return SEED_STYLES.map((style, i) => {
    const woman = rand() < 0.55, skin = pick(SKINS), suit = pick(SUITS);
    const reading = style === STYLE.reader || style === STYLE.propped;
    const onBack = style === STYLE.hands || style === STYLE.arms;
    return {
      scale: rnd(rand, 0.9, 1.0), hair: woman && rand() < 0.75 ? 1 : 0, hat: 0, glasses: reading ? rand() < 0.4 : rand() < 0.6, number: 1,
      style, top: woman, book: reading,
      // A hat over the face of someone dozing on the back; worn only by someone propped up to read.
      sunHat: onBack && rand() < 0.35 ? 2 : style === STYLE.propped && rand() < 0.5 ? 1 : 0,
      knee: style === STYLE.front ? -1 : onBack || style === STYLE.reader ? (rand() < 0.6 ? (rand() < 0.5 ? 0 : 1) : -1) : -1,
      skin, hairColor: pick(HAIRS), suit, legs: !woman && rand() < 0.7 ? suit : skin, cover: pick(COVERS),
      phase: i * 7.31 + rand() * 20,
    };
  });
}
const rnd = (rand: () => number, a: number, b: number) => a + (b - a) * rand();
/** The twelve figures' looks; figure i is drawn on spot i. */
export const SUN_LOOKS: readonly SunLook[] = makeLooks();

/** Which bones figure `look` shows (bit b: bone b). */
export function sunMask(look: SunLook): number {
  let m = 0;
  for (let b = 0; b < BONES; b++) m |= 1 << b;
  const hide = (b: number) => { m &= ~(1 << b); };
  if (look.hair !== 1) hide(BONE.ponytail);
  if (look.sunHat === 1 && look.hair === 0) hide(BONE.hair);
  if (!look.sunHat) hide(SUN_BONE.hat);
  if (!look.top) hide(SUN_BONE.top);
  if (!look.glasses) hide(BONE.glasses);
  if (!look.book) { hide(SUN_BONE.book); hide(SUN_BONE.page); }
  return m;
}

const pose = new Float64Array(POSE_LEN);
const set = (o: Record<string, number>) => { for (const k in o) pose[(P as Record<string, number>)[k]!] = o[k]!; };
const both = (o: Record<string, number>) => { for (const k in o) { pose[(P as Record<string, number>)[`L_${k}`]!] = o[k]!; pose[(P as Record<string, number>)[`R_${k}`]!] = o[k]!; } };
const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** A page turn's progress (0 lying right, 1 turned over to the left), one every 9 to 14 seconds. */
export function pageTurn(look: SunLook, t: number): number {
  const period = 9 + (look.phase % 5);
  const u = (((t + look.phase) % period) + period) % period;
  return smooth((u - (period - 1.4)) / 1.1);
}

/**
 * Pose figure `look` on lounger (x, y, z, yaw) at time t (seconds), writing BONES matrices into
 * `out` from `outAt` (the parent's frame).
 */
export function sunPose(look: SunLook, t: number, x: number, y: number, z: number, yaw: number, out: Float32Array, outAt: number): void {
  pose.fill(0);
  const tt = t + look.phase, onFront = look.style === STYLE.propped || look.style === STYLE.front;
  const breathe = Math.sin(tt * 1.5) * 0.02, sway = Math.sin(tt * 0.37), drift = Math.sin(tt * 0.21 + 1.3);
  // Lying: on the back, the body turned face up (yaw π, pitch −π/2); on the front, face down.
  set({ PITCH: onFront ? Math.PI / 2 : -Math.PI / 2, BEND: breathe, HEAD_YAW: drift * 0.25 });
  // Straight legs, a little apart, feet falling outwards; toes up on the back, down on the front.
  both({ HIP_ABD: 0.07, ANKLE: onFront ? 0.15 : -1.25 });
  pose[P.L_ANKLE] = pose[P.L_ANKLE]! + Math.sin(tt * 0.9) * 0.12;
  let turn = 0;
  switch (look.style) {
    case STYLE.hands: // hands behind the head
      set({ HEAD_PITCH: 0.18 });
      both({ FLEX: 3.1, ABD: 0.6, TWIST: -1.35, ELBOW: 1.8, WRIST: 0.2 });
      break;
    case STYLE.arms: // arms by the sides, palms down
      set({ HEAD_PITCH: -0.05 });
      both({ FLEX: 0.08, ABD: 0.18, ELBOW: 0.12 });
      break;
    case STYLE.reader: { // a book held up over the face
      set({ HEAD_PITCH: 0.55 });
      both({ FLEX: 1.2, ABD: 0.2, TWIST: -0.45, ELBOW: 1.7, WRIST: -0.2 });
      turn = pageTurn(look, t);
      pose[P.R_ELBOW] = pose[P.R_ELBOW]! + Math.sin(turn * Math.PI) * 0.25;
      break;
    }
    case STYLE.propped: { // on the front, up on the elbows, reading; lower legs idling in the air
      set({ BEND: -0.62 + breathe, HEAD_PITCH: 0.55 });
      both({ FLEX: 1.1, ABD: -0.1, TWIST: -0.3, ELBOW: 1.8, WRIST: -0.2 });
      const kick = Math.sin(tt * 0.8);
      set({ L_KNEE: 1.35 + kick * 0.45, R_KNEE: 1.35 - kick * 0.45, L_ANKLE: 0.5, R_ANKLE: 0.5 });
      turn = pageTurn(look, t);
      pose[P.R_ELBOW] = pose[P.R_ELBOW]! + Math.sin(turn * Math.PI) * 0.25;
      break;
    }
    case STYLE.front: // on the front, the head turned to rest on the crossed arms
      set({ HEAD_YAW: 1.25 + drift * 0.05, HEAD_PITCH: -0.15, BEND: -0.1 + breathe });
      both({ FLEX: 2.5, ABD: 0.3, TWIST: -1.35, ELBOW: 1.8 });
      pose[P.R_ABD] = 0.42; // one forearm over the other
      break;
  }
  // A knee raised, swaying slowly in and out.
  if (look.knee >= 0) {
    const L = look.knee === 0;
    pose[L ? P.L_HIP : P.R_HIP] = 0.95;
    pose[L ? P.L_KNEE : P.R_KNEE] = 1.75;
    pose[L ? P.L_HIP_ABD : P.R_HIP_ABD] = 0.12 + sway * 0.18;
    pose[L ? P.L_ANKLE : P.R_ANKLE] = 0;
  }
  // The pelvis on the lounger, at the middle of it.
  const bodyYaw = onFront ? yaw : yaw + Math.PI;
  poseBones(pose, 0, x, z, bodyYaw, look, out, outAt, y + LOUNGER_TOP + 0.1 * look.scale, sunMask(look));
  // Things carried by the skeleton.
  if (look.top) copy(out, outAt, BONE.chest, SUN_BONE.top);
  if (look.sunHat === 2) { copy(out, outAt, BONE.head, SUN_BONE.hat); local(out, outAt, SUN_BONE.hat, 0, 0.18, -0.07, Math.PI / 2); }
  if (look.book) book(out, outAt, look.scale, turn);
}

/** Bone `to` placed as bone `from`. */
function copy(m: Float32Array, at: number, from: number, to: number) {
  for (let k = 0; k < 16; k++) m[at + to * 16 + k] = m[at + from * 16 + k]!;
}
/** Bone b moved by (dx, dy, dz) and turned by a about its own x. */
function local(m: Float32Array, at: number, b: number, dx: number, dy: number, dz: number, a: number) {
  const o = at + b * 16, c = Math.cos(a), s = Math.sin(a);
  for (let r = 0; r < 3; r++) m[o + 12 + r] = m[o + 12 + r]! + m[o + r]! * dx + m[o + 4 + r]! * dy + m[o + 8 + r]! * dz;
  for (let r = 0; r < 3; r++) {
    const yv = m[o + 4 + r]!, zv = m[o + 8 + r]!;
    m[o + 4 + r] = yv * c + zv * s;
    m[o + 8 + r] = zv * c - yv * s;
  }
}

const v = new Float64Array(12);
/**
 * The book between the hands, its pages facing the eyes; its spine along the book's y, the pages
 * spread along x (left hand +x), facing +z. The page turns about the spine from the right (0) to
 * the left (1).
 */
function book(m: Float32Array, at: number, scale: number, turn: number) {
  const L = at + BONE.lHand * 16, R = at + BONE.rHand * 16, H = at + BONE.head * 16, b = at + SUN_BONE.book * 16;
  // The middle of the grips, and the eyes.
  for (let r = 0; r < 3; r++) {
    const l = m[L + 12 + r]! - m[L + 4 + r]! * 0.08, rr = m[R + 12 + r]! - m[R + 4 + r]! * 0.08;
    v[r] = (l + rr) / 2; v[3 + r] = l - rr;
    v[6 + r] = m[H + 12 + r]! + m[H + 4 + r]! * 0.19 + m[H + 8 + r]! * 0.1 - v[r]!;
  }
  // x across the hands, n towards the eyes (square to x), y = n × x.
  let lx = Math.hypot(v[3]!, v[4]!, v[5]!) || 1;
  for (let r = 3; r < 6; r++) v[r] = v[r]! / lx;
  const d = v[6]! * v[3]! + v[7]! * v[4]! + v[8]! * v[5]!;
  for (let r = 0; r < 3; r++) v[6 + r] = v[6 + r]! - v[3 + r]! * d;
  lx = Math.hypot(v[6]!, v[7]!, v[8]!) || 1;
  for (let r = 6; r < 9; r++) v[r] = v[r]! / lx;
  v[9] = v[7]! * v[5]! - v[8]! * v[4]!; v[10] = v[8]! * v[3]! - v[6]! * v[5]!; v[11] = v[6]! * v[4]! - v[7]! * v[3]!;
  for (let r = 0; r < 3; r++) {
    m[b + r] = v[3 + r]! * scale; m[b + 4 + r] = v[9 + r]! * scale; m[b + 8 + r] = v[6 + r]! * scale; m[b + 12 + r] = v[r]!;
  }
  m[b + 3] = m[b + 7] = m[b + 11] = 0; m[b + 15] = 1;
  // The page: the book turned about its spine (y) by the turn, from lying on the right half.
  const p = at + SUN_BONE.page * 16, a = turn * Math.PI, c = Math.cos(a), s = Math.sin(a);
  for (let r = 0; r < 3; r++) {
    const xv = m[b + r]!, zv = m[b + 8 + r]!;
    m[p + r] = xv * c - zv * s; m[p + 4 + r] = m[b + 4 + r]!; m[p + 8 + r] = xv * s + zv * c; m[p + 12 + r] = m[b + 12 + r]!;
    m[p + 3 + r * 4] = 0;
  }
  m[p + 15] = 1;
}
