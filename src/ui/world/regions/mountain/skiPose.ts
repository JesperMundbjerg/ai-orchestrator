// How a skier's body stands on the skis, sits on the chair or waits, as a pose for the world's people (people/figure.ts).
// Pure functions of where ski.ts has them: it alone decides where everybody is and how they travel; nothing here moves
// anyone. The frame is the skier's own: on the snow under the boots, +z the way the skis point, y up from the snow.
import { Vector3 } from "three";
import { clamp, ease, mix } from "../../people/maths.ts";
import { newPose, type Figure, type Pose } from "../../people/figure.ts";
import type { Stance } from "./ski.ts";

/** The boot's sole stands this high over the snow, on the ski and its binding. */
export const ON_SKIS = 0.052;
/** Ankle joint over the sole. */
const ANKLE = 0.0889;
/** How far the ankles are apart from the middle, carving and standing. */
const GAUGE = 0.115;

/** One skier's own way: how low they stand, how wide their hands are, and where in their rhythm they are. */
export interface Manner { low: number; wide: number; phase: number; scale: number }

/**
 * Carving: `edge` is the lean into the turn (radians, + to the skier's left), `beat` how far the turn has come (−1 to 1 through
 * it, 0 at its apex) and `pole` which hand plants (+1 left, −1 right, fading to 0). Hips drop and move inside the turn, the
 * upper body stays upright and faces down the hill, the outer leg is long and the inner one bent.
 */
export function carving(p: Pose, m: Manner, edge: number, across: number, plant: number, speed: number): Pose {
  const hard = clamp(Math.abs(edge) / 0.7), s = Math.sign(edge) || 1;
  const low = 0.13 + m.low * 0.05 + 0.12 * hard + 0.02 * speed;
  // The whole body leans by `edge` at the snow; here only what the joints add: hips further in, the trunk back over the skis.
  p.hips.set(s * 0.085 * hard, 0.99 - low + ON_SKIS, -0.10 - 0.10 * low);
  p.yaw = clamp(-across * 0.30, -0.32, 0.32);
  p.tilt = -0.30;
  p.bend = 0.52 + 0.14 * hard;
  p.twist = clamp(-across * 0.28, -0.3, 0.3);
  p.side = -edge * 0.52;
  p.look.set(-across * 5, 1.25, 9);
  for (const n of ["L", "R"] as const) {
    const k = n === "L" ? 1 : -1, inner = k === s ? hard : 0;
    const foot = p.feet[n];
    // The inner ski a little ahead.
    const x = k * (GAUGE + 0.035 * hard);
    // Both skis on the snow though the body leans over them: the inner leg bends, the outer one is long.
    foot.at.set(x, ON_SKIS + ANKLE + x * Math.tan(edge) + 0.03 * Math.abs(Math.sin(edge)), 0.05 * inner - 0.03 * (1 - inner) * hard);
    foot.yaw = 0; foot.pitch = 0;
    const hand = p.hands[n], planting = clamp(plant * k);
    hand.at.set(k * (0.34 + m.wide * 0.05 + 0.05 * hard), 1.02 - low * 0.75 + 0.05 * planting + 0.05 * inner, 0.36 + 0.13 * planting);
    // The pole trails from the fist, and swings forward to touch the snow before the turn.
    hand.axis.set(k * -0.16, 1, mix(0.95, -0.10, ease(planting)));
    hand.curl = 1;
  }
  return p;
}

/** Gliding off the chair, or waiting in the line: nearly upright, knees soft, poles at the sides; `push` pushes along on them. */
export function standing(p: Pose, m: Manner, seconds: number, push: number): Pose {
  const t = seconds + m.phase, shift = Math.sin(t * 0.45) * 0.022 * (1 - push), swing = Math.sin(t * 3.4);
  p.hips.set(shift, 0.945 - 0.02 * m.low + ON_SKIS + 0.006 * Math.sin(t * 1.3) - 0.03 * push, -0.045 - 0.03 * push);
  p.yaw = 0; p.tilt = -0.10 - 0.16 * push;
  p.bend = 0.14 + 0.24 * push + 0.10 * push * swing; p.twist = 0.05 * Math.sin(t * 0.31); p.side = -shift * 1.5;
  p.look.set(Math.sin(t * 0.23) * 3.2, 1.45, 6);
  for (const n of ["L", "R"] as const) {
    const k = n === "L" ? 1 : -1, hand = p.hands[n];
    p.feet[n].at.set(k * GAUGE, ON_SKIS + ANKLE, 0); p.feet[n].yaw = p.feet[n].pitch = 0;
    hand.at.set(k * (0.33 + m.wide * 0.04), 1.06 - 0.04 * push, 0.27 + 0.10 * push * swing);
    hand.axis.set(k * -0.06, 1, mix(0.05, 0.55 - 0.3 * swing, push));
    hand.curl = 1;
  }
  return p;
}

/** The chair's seat, as its riders sit on it: their frame has its origin on the seat (ski.ts), +z the way it travels. */
export const SEATED = { hips: new Vector3(0, 0.115, 0.13), knee: 0.60, drop: 0.46 };
/** On the chair: back against it, thighs along the seat, the skis hanging level under the knees and swinging a little. */
export function sitting(p: Pose, m: Manner, seconds: number, side: number): Pose {
  const t = seconds + m.phase, swing = Math.sin(t * 1.15) * 0.035, other = Math.sin(t * 1.15 + 0.7) * 0.035;
  p.hips.copy(SEATED.hips);
  p.yaw = 0; p.tilt = 0.16; p.bend = 0.10 + 0.012 * Math.sin(t * 1.4); p.twist = 0.10 * side * ease(0.5 + 0.9 * Math.sin(t * 0.17)); p.side = 0;
  // Now and then to their neighbour, else up the hill.
  p.look.set(side * 6 * ease(Math.sin(t * 0.17) * 2 - 0.6), 0.75 + 0.5 * Math.sin(t * 0.11), 5);
  for (const n of ["L", "R"] as const) {
    const k = n === "L" ? 1 : -1, w = n === "L" ? swing : other, foot = p.feet[n], hand = p.hands[n];
    foot.at.set(k * 0.165, SEATED.hips.y - SEATED.drop, SEATED.knee + 0.03 + w * 1.4);
    foot.yaw = 0; foot.pitch = -0.10 + w * 1.6;
    // Both poles are held upright in the lap, hanging down between the knees and clear of the skis.
    hand.at.set(k * 0.050, 0.330 + (k > 0 ? 0.02 : 0), 0.44);
    hand.axis.set(k * 0.03, 0.88, -0.36);
    hand.curl = 1;
  }
  return p;
}

/** `a` the share `k` of the way to `b`, into `a`: a skier between two ways of holding themselves. */
export function between(a: Pose, b: Pose, k: number): Pose {
  a.hips.lerp(b.hips, k); a.look.lerp(b.look, k);
  for (const at of ["yaw", "tilt", "bend", "twist", "side"] as const) a[at] = mix(a[at], b[at], k);
  for (const n of ["L", "R"] as const) {
    const f = a.feet[n], g = b.feet[n], h = a.hands[n], i = b.hands[n];
    f.at.lerp(g.at, k); f.yaw = mix(f.yaw, g.yaw, k); f.pitch = mix(f.pitch, g.pitch, k);
    h.at.lerp(i.at, k); h.axis.lerp(i.axis, k); h.curl = mix(h.curl, i.curl, k);
  }
  return a;
}

const OTHER = newPose();
/**
 * Skier of manner `m` as `s` (ski.ts) says they hold themselves, `lean` being their lean into the turn (+ to their left) and
 * `seat` the seat's height over the snow where they get on and off. Their frame is the chair's seat while `s.sits` is 1 and
 * the snow under their skis otherwise.
 */
export function held(p: Pose, m: Manner, s: Stance, lean: number, seconds: number, side: number, seat: number): Pose {
  if (s.sits >= 1) return sitting(p, m, seconds, side);
  if (s.carves >= 1) return carving(p, m, lean, s.across, s.plant, s.speed);
  standing(p, m, seconds, s.push);
  if (s.carves > 0) between(p, carving(OTHER, m, lean, s.across, s.plant, s.speed), s.carves);
  if (s.sits > 0) {
    sitting(OTHER, m, seconds, side);
    for (const at of [OTHER.hips, OTHER.look, OTHER.feet.L.at, OTHER.feet.R.at, OTHER.hands.L.at, OTHER.hands.R.at]) at.y += seat;
    between(p, OTHER, s.sits);
  }
  return p;
}

/** The skis lie flat under a carving skier whatever the legs do: feet turned by the body's own lean are the skis' edge. */
export function poles(f: Figure): void { f.hold("L"); f.hold("R"); }
