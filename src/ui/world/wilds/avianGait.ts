// How the wilds' birds move: the lakes' mallards (models/duck.glb) and the woods' small birds
// (models/woodbirds.glb), both from scripts/blender/avian.py on one skeleton. Pure: no React, no
// loading, no clock. Given the rig's rest joints it poses every bone for a clip and a phase;
// avianRig.ts bakes those poses once into a texture, as the deer's are (cervidGait.ts, herd.ts).
//
// A pose is each bone's turn about its own joint, in the bird's axes at rest (X towards the `_R` side, the bird's own left; Y up;
// Z forward), relative to its parent, and optionally a squash along the bone's span (X) and chord (Z)
// in its own rest frame: folding a wing stacks its feathers by squashing them, as the real ones
// slide over each other. `delta` composes them into one matrix per bone, from rest to posed.
import { Matrix4, Quaternion, Vector3 } from "three";

export type Model = "duck" | "woodbird";
export type DuckClip = "swim" | "float" | "dabble" | "preen" | "takeoff" | "fly" | "land";
export type WoodClip = "flap" | "bound" | "glide" | "hop" | "peck" | "perch";
export type AvianClip = DuckClip | WoodClip;
export const CLIPS: Readonly<{ duck: readonly DuckClip[]; woodbird: readonly WoodClip[] }> = {
  duck: ["swim", "float", "dabble", "preen", "takeoff", "fly", "land"],
  woodbird: ["flap", "bound", "glide", "hop", "peck", "perch"],
};
/** Frames baked per clip (one cycle or loop of it). */
export const FRAMES: Readonly<Record<AvianClip, number>> = {
  swim: 24, float: 48, dabble: 64, preen: 48, takeoff: 12, fly: 12, land: 24,
  flap: 10, bound: 4, glide: 4, hop: 12, peck: 32, perch: 48,
};
/** Seconds per loop of the clips the runtime drives by time (wingbeats: per beat). */
export const LOOP_SECONDS: Readonly<Record<AvianClip, number>> = {
  swim: 0.9, float: 7, dabble: 7, preen: 6, takeoff: 0.16, fly: 0.18, land: 0.3,
  flap: 0.085, bound: 1, glide: 1, hop: 0.3, peck: 2.2, perch: 5,
};

const SIDES = ["R", "L"] as const;
/** Every bone the runtime drives, by name: what each model must have (test/duck-model.test.ts). */
export const BONES: readonly string[] = [
  "body", "tail", "curl", "neck1", "neck2", "head",
  ...SIDES.flatMap((s) => ["arm", "forearm", "hand", "thigh", "shank", "foot"].map((b) => `${b}_${s}`)),
];
/** Each bone's parent. */
export const PARENT: Readonly<Record<string, string | null>> = Object.fromEntries(BONES.map((b) => {
  const [name, side] = b.split("_");
  const p: Record<string, string | null> = { body: null, tail: "body", curl: "tail", neck1: "body", neck2: "neck1", head: "neck2", arm: "body", forearm: "arm", hand: "forearm", thigh: "body", shank: "thigh", foot: "shank" };
  const parent = p[name!]!;
  return [b, parent && side && !["body"].includes(parent) ? `${parent}_${side}` : parent];
}));
/** The drake's curl: folded away for a hen, as a hind's antlers are. */
export const CURL = "curl";

/** The rig at rest, in the bird's frame: each bone's joint and where it points to (its tail). */
export interface Rest { head: Record<string, Vector3>; tip: Record<string, Vector3> }

/** One bone's turn (Euler angles about the rest axes, applied X then Z then Y: twist, lift, sweep) and squash. */
export interface Turn { x?: number; y?: number; z?: number; span?: number; chord?: number }
export interface Pose { turn: Map<string, Turn>; shift: Vector3; pivot?: Vector3 }

const ease = (u: number) => u * u * (3 - 2 * u);
const wrap = (x: number) => x - Math.floor(x);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** 0..1..0 over [a, b], eased in over `ramp` of it and out again. */
const hold = (u: number, a: number, b: number, ramp: number) => ease(clamp01((u - a) / ramp)) * ease(clamp01((b - u) / ramp));

/** Mirrors an `_R`-side turn to the `_L` side: lift and sweep change sign, the twist does not. */
const mirror = (t: Turn): Turn => ({ ...t, y: t.y === undefined ? undefined : -t.y, z: t.z === undefined ? undefined : -t.z });

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const qx = new Quaternion(), qy = new Quaternion(), qz = new Quaternion();
/** A turn's rotation (twist about X, then lift about Z, then sweep about Y). */
export function rotation(t: Turn, out = new Quaternion()): Quaternion {
  qx.setFromAxisAngle(X, t.x ?? 0); qz.setFromAxisAngle(Z, t.z ?? 0); qy.setFromAxisAngle(Y, t.y ?? 0);
  return out.copy(qy).multiply(qz).multiply(qx);
}

const tmpM = new Matrix4(), tmpS = new Matrix4(), tmpT = new Matrix4(), tmpV = new Vector3();
/**
 * Every bone's matrix from rest to the pose, in the bird's frame: D = T(p)·R·S·T(-j), p the joint
 * carried by its parent's matrix, R the parent's rotation times the bone's turn, S the bone's own
 * squash (a child does not inherit it, only its joint's displacement). Writes into `out`.
 */
export function delta(rest: Rest, p: Pose, out: Map<string, Matrix4>): Map<string, Matrix4> {
  const rot = new Map<string, Quaternion>();
  for (const name of BONES) {
    const parent = PARENT[name] ?? null;
    const t = p.turn.get(name) ?? {};
    const j = rest.head[name]!;
    const r = rotation(t, new Quaternion());
    if (parent) r.premultiply(rot.get(parent)!);
    rot.set(name, r);
    const at = tmpV.copy(j);
    if (parent) at.applyMatrix4(out.get(parent)!);
    else if (p.pivot) {
      // The body turns about `pivot` (a duck upending turns about the water line), then shifts.
      at.sub(p.pivot).applyQuaternion(r).add(p.pivot);
    }
    if (!parent) at.add(p.shift);
    const m = out.get(name) ?? new Matrix4();
    tmpS.makeScale(t.span ?? 1, 1, t.chord ?? 1);
    m.makeTranslation(at.x, at.y, at.z).multiply(tmpM.makeRotationFromQuaternion(r)).multiply(tmpS).multiply(tmpT.makeTranslation(-j.x, -j.y, -j.z));
    out.set(name, m);
  }
  return out;
}

// ------------------------------------------------------------------ wings

/** A wing's three segments (the `_R` side; mirrored for `_L`). */
interface Wing { arm: Turn; forearm: Turn; hand: Turn }
/** Folded against the body: the segments laid back along the upper flank and squashed, the hand over the rump. */
function folded(m: Model): Wing {
  return m === "duck"
    ? { arm: { y: 1.62, z: -0.2, x: 0.05, chord: 0.32 }, forearm: { y: -0.08, span: 0.3, chord: 0.3, z: 0.05 }, hand: { y: 0.1, z: 0.08, span: 0.66, chord: 0.3, x: -0.1 } }
    : { arm: { y: 1.55, z: -0.35, x: 0.1, chord: 0.35 }, forearm: { y: -0.05, span: 0.32, chord: 0.35, z: 0.08 }, hand: { y: 0.12, z: 0.12, span: 0.8, chord: 0.36, x: -0.15 } };
}
/**
 * A wingbeat at phase u (0..1, the downstroke first): the wing high and spread at 0, sweeping down
 * through the stroke and back up, flexed at the wrist on the way up (small birds fold the hand right
 * in), the hand lagging the arm, the leading edge pitched down on the downstroke.
 */
function beat(u: number, up: number, down: number, flex: number): Wing {
  const T = 2 * Math.PI * u;
  const lift = (up + down) / 2 * Math.cos(T) + (up - down) / 2;
  const lag = (up + down) / 2 * 0.35 * Math.cos(T - 0.9);
  const upstroke = Math.max(0, -Math.sin(T)); // 0 on the downstroke, 1 mid-upstroke
  const f = flex * upstroke;
  return {
    arm: { z: lift, y: 0.08 + 0.25 * f, x: 0.18 * Math.sin(T) },
    forearm: { z: lag * 0.4, y: -0.6 * f, x: 0.1 * Math.sin(T) },
    hand: { z: lag, y: 1.15 * f, span: 1 - 0.35 * f, x: 0.25 * Math.sin(T) },
  };
}
const spread = (lift: number, sweep: number, twist: number): Wing => ({ arm: { z: lift, y: sweep, x: twist }, forearm: { z: lift * 0.2, y: -sweep * 0.3 }, hand: { z: -lift * 0.3, y: sweep * 0.8, x: twist * 0.5 } });

function setWings(out: Map<string, Turn>, w: Wing) {
  for (const s of SIDES) for (const k of ["arm", "forearm", "hand"] as const) out.set(`${k}_${s}`, s === "R" ? w[k] : mirror(w[k]));
}

// ------------------------------------------------------------------ legs

/** Two-bone IK in the side plane (z, y): the middle joint for a root, a target and two lengths, bent forward (+1) or back (-1). */
export function reach(root: [number, number], target: [number, number], a: number, b: number, bend: number): [number, number] {
  const dz = target[0] - root[0], dy = target[1] - root[1];
  const d = Math.min(Math.max(Math.hypot(dz, dy), Math.abs(a - b) + 1e-6), a + b - 1e-6);
  const base = Math.atan2(dy, dz);
  const inner = Math.acos(Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d))));
  return [root[0] + Math.cos(base + bend * inner) * a, root[1] + Math.sin(base + bend * inner) * a];
}
const pitchOf = (v: Vector3) => Math.atan2(v.y, v.z);

/**
 * The legs reaching for the ground: each toe base kept at `foot` (z, y) in the bird's frame while
 * the body turns by `bodyPitch` about its joint (and shifts by `shift`), so a perched or hopping
 * bird's feet stay on its perch. Writes the thigh's and shank's turns (about X) and keeps the toes level.
 */
function plant(rest: Rest, out: Map<string, Turn>, bodyPitch: number, shift: Vector3, foot: [number, number], spread = 0) {
  for (const s of SIDES) {
    const hip = rest.head[`thigh_${s}`]!, ankle = rest.head[`shank_${s}`]!, toe = rest.head[`foot_${s}`]!;
    const body = rest.head.body!;
    // The hip, carried by the body's turn (about X: nose up is negative x-rotation here).
    const c = Math.cos(bodyPitch), sn = Math.sin(bodyPitch);
    const hz = body.z + (hip.z - body.z) * c - (hip.y - body.y) * sn + shift.z;
    const hy = body.y + (hip.z - body.z) * sn + (hip.y - body.y) * c + shift.y;
    const a = Math.hypot(ankle.z - hip.z, ankle.y - hip.y), b = Math.hypot(toe.z - ankle.z, toe.y - ankle.y);
    const k = reach([hz, hy], foot, a, b, -1);
    const thighRest = pitchOf(new Vector3(0, ankle.y - hip.y, ankle.z - hip.z));
    const shankRest = pitchOf(new Vector3(0, toe.y - ankle.y, toe.z - ankle.z));
    const thigh = Math.atan2(k[1] - hy, k[0] - hz) - thighRest;
    const shank = Math.atan2(foot[1] - k[1], foot[0] - k[0]) - shankRest;
    // Turns about X are nose-down positive (z towards -y); side-plane angles here are nose-up positive.
    const sign = s === "R" ? 1 : -1;
    out.set(`thigh_${s}`, { x: -(thigh - bodyPitch), z: sign * spread });
    out.set(`shank_${s}`, { x: -(shank - thigh) });
    out.set(`foot_${s}`, { x: shank });
  }
}

// ------------------------------------------------------------------ poses

export const restPose = (): Pose => ({ turn: new Map(), shift: new Vector3() });

/** A bird's height for its model at scale 1: what the gait's offsets are measured in (the body joint's height above the feet). */
export const size = (rest: Rest) => Math.max(0.01, rest.head.body!.y - rest.head.foot_R!.y);

/**
 * The pose of a clip at `t` (the share of its cycle or loop, 0..1). Writes into `out` and returns it.
 */
export function pose(model: Model, rest: Rest, clip: AvianClip, t: number, out: Pose = restPose()): Pose {
  const u = wrap(t), T = 2 * Math.PI * u, h = size(rest);
  const turn = out.turn;
  turn.clear();
  out.shift.set(0, 0, 0);
  out.pivot = undefined;
  const fold = folded(model);
  const set = (name: string, v: Turn) => turn.set(name, v);
  if (model === "duck") {
    switch (clip as DuckClip) {
      case "swim": {
        // Paddling: the feet push back in turn under the water, the web folded on the way forward;
        // a gentle bob and the head's nod with each stroke.
        setWings(turn, fold);
        out.shift.set(0, 0.004 * Math.cos(2 * T), 0);
        set("body", { x: 0.012 * Math.sin(2 * T) });
        set("neck1", { x: 0.05 * Math.sin(2 * T + 0.5) });
        set("neck2", { x: -0.04 * Math.sin(2 * T + 0.5) });
        set("tail", { y: 0.05 * Math.sin(T) });
        for (const s of SIDES) {
          const p = Math.sin(T + (s === "R" ? 0 : Math.PI));
          set(`thigh_${s}`, { x: 0.25 + 0.55 * p });
          set(`shank_${s}`, { x: 0.15 + 0.35 * p });
          set(`foot_${s}`, { x: 0.4 + 0.5 * Math.max(0, Math.cos(T + (s === "R" ? 0 : Math.PI))) });
        }
        break;
      }
      case "float": {
        // Afloat, still: looking about, a wag of the tail, the slow lift of the water.
        setWings(turn, fold);
        out.shift.set(0, 0.003 * Math.sin(T * 2), 0);
        const look = 0.55 * Math.sin(T) + 0.25 * Math.sin(3 * T + 1);
        set("neck1", { y: look * 0.3, x: 0.06 * Math.sin(2 * T) });
        set("neck2", { y: look * 0.3 });
        set("head", { y: look * 0.4, x: 0.08 * Math.sin(5 * T) * Math.max(0, Math.sin(T * 2)) });
        set("tail", { y: 0.3 * Math.sin(40 * T) * hold(u, 0.6, 0.66, 0.02) });
        for (const s of SIDES) { set(`thigh_${s}`, { x: 0.3 }); set(`shank_${s}`, { x: 0.3 }); set(`foot_${s}`, { x: 0.6 }); }
        break;
      }
      case "dabble": {
        // Upending: tipping forward about the water line until the tail points at the sky and the
        // head is under the water, paddling to stay down, then righting again.
        setWings(turn, fold);
        const up = hold(u, 0.08, 0.82, 0.12);
        out.pivot = new Vector3(0, 0.01, 0.07);
        set("body", { x: 1.02 * up + 0.04 * up * Math.sin(9 * T) });
        set("neck1", { x: 0.55 * up });
        set("neck2", { x: 0.25 * up });
        set("head", { x: 0.2 * up + 0.08 * up * Math.sin(24 * T) });
        set("tail", { x: -0.25 * up, y: 0.15 * up * Math.sin(11 * T) });
        out.shift.set(0, -0.025 * up, 0);
        for (const s of SIDES) {
          const p = Math.sin(8 * T + (s === "R" ? 0 : Math.PI)) * up;
          set(`thigh_${s}`, { x: 0.3 + 0.6 * up + 0.5 * p, z: (s === "R" ? 1 : -1) * 0.25 * up });
          set(`shank_${s}`, { x: 0.2 + 0.4 * p });
          set(`foot_${s}`, { x: 0.5 + 0.4 * Math.max(0, p) });
        }
        break;
      }
      case "preen": {
        // Preening: the neck turned right round, the bill working through the back's and the wing's feathers.
        setWings(turn, fold);
        const r = hold(u, 0.05, 0.9, 0.12);
        const nib = Math.sin(18 * T) * 0.08 * r;
        const swap = hold(u, 0.05, 0.5, 0.08) - hold(u, 0.5, 0.9, 0.08);
        set("neck1", { y: 1.1 * swap, x: -0.15 * r });
        set("neck2", { y: 1.0 * swap, x: 0.5 * r });
        set("head", { y: 0.6 * swap, x: 0.75 * r + nib });
        const lift = { ...fold.arm, z: (fold.arm.z ?? 0) + 0.18 * Math.abs(swap) };
        setWings(turn, { ...fold, arm: lift });
        set("tail", { y: 0.1 * Math.sin(3 * T) * r });
        for (const s of SIDES) { set(`thigh_${s}`, { x: 0.3 }); set(`shank_${s}`, { x: 0.3 }); set(`foot_${s}`, { x: 0.6 }); }
        break;
      }
      case "takeoff": {
        // Springing off the water: the body steep, big full strokes, the feet pattering.
        setWings(turn, beat(u, 1.35, 0.85, 0.25));
        set("body", { x: -0.62 });
        set("neck1", { x: 0.35 });
        set("neck2", { x: 0.12 });
        set("head", { x: 0.15 });
        set("tail", { x: 0.25 });
        for (const s of SIDES) {
          const p = Math.sin(2 * T + (s === "R" ? 0 : Math.PI));
          set(`thigh_${s}`, { x: -0.2 + 0.5 * p });
          set(`shank_${s}`, { x: 0.35 - 0.3 * p });
          set(`foot_${s}`, { x: 0.3 });
        }
        break;
      }
      case "fly": {
        // Level flight: the neck stretched forward, the feet tucked back under the tail, a fast deep beat.
        setWings(turn, beat(u, 0.95, 0.65, 0.18));
        out.shift.set(0, -0.006 * Math.cos(T), 0);
        set("body", { x: -0.05 + 0.03 * Math.cos(T) });
        set("neck1", { x: 0.95 });
        set("neck2", { x: 0.2 });
        set("head", { x: -1.0 });
        set("tail", { x: -0.05 });
        for (const s of SIDES) { set(`thigh_${s}`, { x: 1.45 }); set(`shank_${s}`, { x: 0.5 }); set(`foot_${s}`, { x: 1.2 }); }
        break;
      }
      case "land": {
        // Coming in: wings cupped high to brake, beating short, the body tilted up, the feet thrust forward.
        const w = beat(u, 0.9, 0.25, 0.1);
        w.arm.x = (w.arm.x ?? 0) - 0.55;
        w.arm.y = (w.arm.y ?? 0) - 0.3;
        setWings(turn, w);
        set("body", { x: -0.55 });
        set("neck1", { x: 0.55 });
        set("neck2", { x: 0.15 });
        set("head", { x: -0.15 });
        set("tail", { x: 0.35 });
        for (const s of SIDES) { set(`thigh_${s}`, { x: -0.9, z: (s === "R" ? 1 : -1) * 0.15 }); set(`shank_${s}`, { x: 0.25 }); set(`foot_${s}`, { x: -0.3 }); }
        break;
      }
      default: throw new Error(`no duck clip ${clip}`);
    }
    return out;
  }
  const flatFoot = (): [number, number] => [rest.head.foot_R!.z, rest.head.foot_R!.y];
  switch (clip as WoodClip) {
    case "flap": {
      // A small bird's beat: the wings swept high, down through a full stroke, the hand folded right in on the way up.
      setWings(turn, beat(u, 1.25, 0.95, 0.85));
      out.shift.set(0, 0.04 * h * Math.cos(T), 0);
      set("body", { x: -0.12 });
      tuck(turn);
      set("tail", { x: -0.05, chord: 1 });
      break;
    }
    case "bound": {
      // Between bursts: wings shut tight to the body, a missile.
      setWings(turn, fold);
      set("body", { x: -0.05 });
      tuck(turn);
      set("tail", { span: 0.7 });
      break;
    }
    case "glide": {
      setWings(turn, spread(0.08, 0.12, 0.05));
      set("body", { x: -0.04 });
      tuck(turn);
      set("tail", { span: 1.25 });
      break;
    }
    case "hop": {
      // A two-footed hop: crouch, spring, the body rising over the feet, a flick of the wings and tail.
      setWings(turn, fold);
      const lift = Math.max(0, Math.sin(T));
      const crouch = Math.max(0, -Math.sin(T));
      const pitch = -0.45 + 0.1 * lift;
      out.shift.set(0, 0.12 * h * lift - 0.08 * h * crouch, 0.05 * h * Math.sin(T));
      set("body", { x: pitch });
      set("neck1", { x: 0.25 }); set("neck2", { x: -0.05 }); set("head", { x: 0.2 - 0.1 * lift });
      set("tail", { x: 0.2 - 0.4 * lift, span: 0.6 + 0.3 * lift });
      const f = flatFoot();
      plant(rest, turn, -pitch, out.shift, [f[0] - 0.03 * h * Math.sin(T) * lift * 0, f[1] + 0.12 * h * lift], 0.05);
      break;
    }
    case "peck": {
      // Foraging on the ground: a lean forward and two quick pecks, then up to look about.
      setWings(turn, fold);
      const down = hold(u, 0.05, 0.6, 0.08);
      const jab = Math.max(0, Math.sin(2 * Math.PI * clamp01((u - 0.12) / 0.4) * 2)) ** 2 * down;
      const pitch = -0.45 + 0.55 * down;
      set("body", { x: pitch });
      out.shift.set(0, -0.06 * h * down, 0);
      set("neck1", { x: 0.35 + 0.45 * down + 0.25 * jab });
      set("neck2", { x: 0.15 * down + 0.2 * jab });
      set("head", { x: 0.3 * down + 0.2 * jab, y: 0.4 * Math.sin(3 * T) * (1 - down) });
      set("tail", { x: -0.25 * down + 0.15, span: 0.6 });
      plant(rest, turn, -pitch, out.shift, flatFoot());
      break;
    }
    case "perch": {
      // Sitting up on a branch: upright, the head turning in jerks, the tail flicking.
      setWings(turn, fold);
      const pitch = -0.55;
      set("body", { x: pitch });
      out.shift.set(0, -0.05 * h, 0);
      const look = Math.round(Math.sin(T * 3) * 2) / 2 * 0.55 + Math.sin(T * 7) * 0.05;
      set("neck1", { x: 0.35 }); set("neck2", { x: 0.1, y: look * 0.4 }); set("head", { x: 0.3, y: look * 0.6 });
      set("tail", { x: 0.15 + 0.35 * hold(u, 0.42, 0.5, 0.03), span: 0.6 });
      plant(rest, turn, -pitch, out.shift, flatFoot());
      break;
    }
    default: throw new Error(`no woodbird clip ${clip}`);
  }
  return out;
}

/** In flight a small bird's feet are drawn up under the belly. */
function tuck(turn: Map<string, Turn>) {
  for (const s of SIDES) { turn.set(`thigh_${s}`, { x: -0.5 }); turn.set(`shank_${s}`, { x: 1.9 }); turn.set(`foot_${s}`, { x: 1.4 }); }
}
