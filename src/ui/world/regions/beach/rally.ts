// A 2 vs 2 beach-volleyball rally, as a pure function of time. `makeRally(seed)` writes a looping
// script once: a few points, each a serve, passes, sets and attacks with blocks, digs and dives,
// ending in a kill or a ball hit out, then the ball picked up and tossed to the next server. The
// loop's end is its start, so it runs forever without a seam. `rallyAt(script, t, frame)` fills a
// frame (every athlete's bone matrices, the ball and its spin, the sand puffs) and allocates
// nothing. No three.js, no React: Players.tsx draws a frame; test/beach-rally.test.ts checks it.
//
// The court's frame (Players.tsx places it): origin at the court's centre on the sand, the net
// along x at z = 0, the court 16 m long in z (±8) and 8 m wide in x (±4). Team 0 (athletes 0 and 1)
// plays on −z, team 1 (2 and 3) on +z. Athletes face +z at yaw 0 (athlete.ts).
import { BONE, BONES, P, POSE_LEN, bonePoint, poseBones, type Look } from "./athlete.ts";

export const COURT = { half: 8, halfWidth: 4, net: 2.43 } as const;
export const BALL_R = 0.105;
export const PLAYERS = 4;
export const GRAVITY = 9.81;
/** Sand puffs at once, each CLODS clods (Players.tsx draws them instanced). */
export const PUFFS = 3;
export const CLODS = 8;
/** How long a puff lasts, seconds. */
export const PUFF_LIFE = 0.9;
/** The ball always clears the net's top by at least this (its centre: radius plus a margin). */
export const NET_CLEAR = BALL_R + 0.12;

/**
 * What one Rally costs at most to draw (Players.tsx): the four athletes (one instanced mesh), the
 * ball, the blob shadows and the sand puffs. Here, not in Players.tsx, so a region's pure
 * definition can add it in without importing three.js; Players.tsx re-exports it, and
 * test/beach-rally.test.ts holds it to the built geometry.
 */
export const RALLY_BUDGET = { calls: 4, triangles: 14_500, instances: PLAYERS + (PLAYERS + 1) + PUFFS * CLODS };

export const KIND = {
  serve: 0, pass: 1, set: 2, attack: 3, block: 4, dig: 5, dive: 6, watch: 7, celebrate: 8, pickup: 9, carry: 10, toss: 11, catch: 12,
} as const;
type Kind = (typeof KIND)[keyof typeof KIND];
export const KIND_NAMES = Object.keys(KIND) as (keyof typeof KIND)[];

// ---------------------------------------------------------------------------------------------
// Poses and action tracks.

type Overrides = Partial<Record<keyof typeof P, number>>;
const pose = (o: Overrides, from?: Float32Array): Float32Array => {
  const out = from ? from.slice() : new Float32Array(POSE_LEN);
  for (const [k, v] of Object.entries(o)) out[P[k as keyof typeof P]] = v!;
  return out;
};
const both = (o: { FLEX?: number; ABD?: number; TWIST?: number; ELBOW?: number; WRIST?: number; HIP?: number; HIP_ABD?: number; KNEE?: number; ANKLE?: number }): Overrides => {
  const out: Overrides = {};
  for (const [k, v] of Object.entries(o)) {
    if (["HIP", "HIP_ABD", "KNEE", "ANKLE"].includes(k)) { out[`L_${k}` as keyof typeof P] = v; out[`R_${k}` as keyof typeof P] = v; }
    else { out[`L_${k}` as keyof typeof P] = v; out[`R_${k}` as keyof typeof P] = v; }
  }
  return out;
};

/** Relaxed, standing between points. */
export const STAND = pose({ PITCH: 0.03, BEND: 0.03, PONY: 0.25, ...both({ FLEX: 0.08, ABD: 0.14, ELBOW: 0.3, HIP: 0.06, HIP_ABD: 0.06, KNEE: 0.1 }) });
/** The ready stance in play: low, weight forward, hands loose in front. */
export const READY = pose({ PITCH: 0.32, BEND: 0.2, HEAD_PITCH: 0.45, PONY: 0.3, ...both({ FLEX: 0.5, ABD: 0.28, ELBOW: 1.2, WRIST: 0.2, HIP: 0.9, HIP_ABD: 0.16, KNEE: 1.2 }) });
/** Holding the ball in both hands at the waist. */
export const HOLD = pose({ PITCH: 0.05, BEND: 0.08, HEAD_PITCH: 0.1, PONY: 0.25, ...both({ FLEX: 0.25, ABD: -0.34, ELBOW: 1.0, WRIST: 0.1, TWIST: 0.3, HIP: 0.08, HIP_ABD: 0.06, KNEE: 0.14 }) });

const SPIKE_LOAD = pose({ PITCH: 0.55, BEND: 0.25, HEAD_PITCH: 0.6, ...both({ FLEX: -0.9, ABD: 0.2, ELBOW: 0.25, HIP: 1.15, HIP_ABD: 0.12, KNEE: 1.65, ANKLE: -0.1 }) });
const SPIKE_TAKEOFF = pose({ PITCH: 0.12, BEND: -0.15, HEAD_PITCH: 0.7, TWIST: -0.25, L_FLEX: 2.3, L_ABD: 0.25, L_ELBOW: 0.4, R_FLEX: 2.1, R_ABD: 0.9, R_ELBOW: 1.6, R_TWIST: 0.6, ...both({ HIP: 0.25, HIP_ABD: 0.08, KNEE: 0.35, ANKLE: 0.7 }) });
const SPIKE_COCKED = pose({ PITCH: 0.05, BEND: -0.35, HEAD_PITCH: 0.8, TWIST: -0.45, L_FLEX: 2.7, L_ABD: 0.2, L_ELBOW: 0.25, R_FLEX: 2.5, R_ABD: 1.15, R_ELBOW: 2.3, R_TWIST: 0.9, R_WRIST: -0.4, L_HIP: 0.5, R_HIP: 0.2, L_KNEE: 1.1, R_KNEE: 0.9, L_ANKLE: 0.6, R_ANKLE: 0.6, L_HIP_ABD: 0.1, R_HIP_ABD: 0.1 });
const SPIKE_HIT = pose({ PITCH: 0.15, BEND: 0.25, HEAD_PITCH: 0.55, TWIST: 0.3, L_FLEX: 1.2, L_ABD: 0.25, L_ELBOW: 0.9, R_FLEX: 3.0, R_ABD: 0.12, R_ELBOW: 0.08, R_WRIST: 0.4, L_HIP: 0.6, R_HIP: 0.45, L_KNEE: 1.0, R_KNEE: 0.8, L_ANKLE: 0.5, R_ANKLE: 0.5, L_HIP_ABD: 0.1, R_HIP_ABD: 0.1 });
const SPIKE_FOLLOW = pose({ PITCH: 0.25, BEND: 0.45, HEAD_PITCH: 0.4, TWIST: 0.45, L_FLEX: 0.6, L_ABD: 0.3, L_ELBOW: 0.8, R_FLEX: 0.9, R_ABD: -0.35, R_ELBOW: 0.4, R_WRIST: 0.5, ...both({ HIP: 0.75, HIP_ABD: 0.12, KNEE: 1.1, ANKLE: 0.3 }) });
const LANDING = pose({ PITCH: 0.5, BEND: 0.3, HEAD_PITCH: 0.5, ...both({ FLEX: 0.7, ABD: 0.45, ELBOW: 0.6, HIP: 1.15, HIP_ABD: 0.18, KNEE: 1.7 }) });

interface Key { u: number; pose: Float32Array; lock: number }
interface Track {
  keys: Key[];
  /** A jump: airborne from u0 to u1, its lowest point clearing the sand by h at the middle. */
  jump?: readonly [number, number, number];
  /** Where on the body the ball is at u = 0, if anywhere. */
  contact: "platform" | "hands" | "right" | "hold" | "none";
  /** The ball's centre above that point, metres. */
  above: number;
}
const k = (u: number, p: Float32Array, lock = 1): Key => ({ u, pose: p, lock });

const TRACKS: Record<Kind, Track> = {
  [KIND.serve]: {
    keys: [
      k(-2.2, HOLD, 0), k(-1.0, HOLD), k(-0.85, pose({ ...both({ FLEX: 1.0, ELBOW: 0.8 }) }, HOLD)),
      k(-0.6, pose({ HEAD_PITCH: 0.8, L_FLEX: 2.6, L_ABD: 0.2, L_ELBOW: 0.2, R_FLEX: 2.0, R_ABD: 1.0, R_ELBOW: 1.9, R_TWIST: 0.8 }, HOLD)),
      k(-0.4, pose({ HEAD_PITCH: 0.8, L_FLEX: 2.4, L_ABD: 0.2, L_ELBOW: 0.3, R_FLEX: 1.6, R_ABD: 0.8, R_ELBOW: 1.5, PITCH: 0.2, L_HIP: 0.7, L_KNEE: 0.8, R_HIP: 0.1, R_KNEE: 0.5 }, HOLD), 0.4),
      k(-0.3, pose({ L_FLEX: 1.7, L_ABD: 0.25, L_ELBOW: 0.5, R_FLEX: 1.9, R_ABD: 1.0, R_ELBOW: 1.8, R_TWIST: 0.7 }, SPIKE_LOAD)),
      k(-0.14, SPIKE_COCKED), k(0, SPIKE_HIT), k(0.2, SPIKE_FOLLOW), k(0.38, LANDING), k(0.9, READY),
    ],
    jump: [-0.2, 0.3, 0.28], contact: "right", above: 0.09,
  },
  [KIND.pass]: {
    keys: [
      k(-0.6, READY),
      k(-0.25, pose({ PITCH: 0.38, BEND: 0.12, HEAD_PITCH: 0.55, ...both({ FLEX: 0.55, ABD: -0.3, ELBOW: 0.15, TWIST: 0.5, HIP: 1.05, KNEE: 1.4 }) }, READY)),
      k(0, pose({ PITCH: 0.32, BEND: 0.1, HEAD_PITCH: 0.45, ...both({ FLEX: 0.95, ABD: -0.32, ELBOW: 0, WRIST: -0.15, TWIST: 0.55, HIP: 0.8, KNEE: 1.0 }) }, READY)),
      k(0.25, pose({ PITCH: 0.2, BEND: 0.05, HEAD_PITCH: 0.5, ...both({ FLEX: 1.2, ABD: -0.3, ELBOW: 0, TWIST: 0.55, HIP: 0.5, KNEE: 0.6 }) }, READY)),
      k(0.65, READY),
    ],
    contact: "platform", above: 0.135,
  },
  [KIND.set]: {
    keys: [
      k(-0.6, READY),
      k(-0.3, pose({ PITCH: 0.14, BEND: 0, HEAD_PITCH: 0.6, ...both({ FLEX: 2.1, ABD: -0.2, ELBOW: 1.9, WRIST: -0.8, HIP: 0.6, KNEE: 0.9 }) }, READY)),
      k(0, pose({ PITCH: 0.1, BEND: -0.02, HEAD_PITCH: 0.6, ...both({ FLEX: 2.3, ABD: -0.2, ELBOW: 1.5, WRIST: -0.7, HIP: 0.35, KNEE: 0.5 }) }, READY)),
      k(0.2, pose({ PITCH: 0.04, BEND: -0.06, HEAD_PITCH: 0.55, ...both({ FLEX: 2.85, ABD: -0.05, ELBOW: 0.3, WRIST: -0.2, HIP: 0.12, KNEE: 0.2, ANKLE: 0.35 }) }, READY)),
      k(0.6, READY),
    ],
    contact: "hands", above: 0.11,
  },
  [KIND.attack]: {
    keys: [k(-1.1, READY, 0.3), k(-0.5, SPIKE_LOAD), k(-0.36, SPIKE_TAKEOFF), k(-0.12, SPIKE_COCKED), k(0, SPIKE_HIT), k(0.18, SPIKE_FOLLOW), k(0.36, LANDING), k(0.75, LANDING), k(1.1, READY)],
    jump: [-0.36, 0.36, 0.62], contact: "right", above: 0.09,
  },
  [KIND.block]: {
    keys: [
      k(-0.8, READY, 0.4),
      k(-0.45, pose({ PITCH: 0.05, BEND: 0.02, HEAD_PITCH: 0.2, ...both({ FLEX: 2.15, ABD: 0.3, ELBOW: 1.7, HIP: 0.55, KNEE: 0.85 }) }, READY)),
      k(-0.28, pose({ PITCH: 0.15, BEND: 0.05, HEAD_PITCH: 0.25, ...both({ FLEX: 1.95, ABD: 0.3, ELBOW: 1.9, HIP: 1.0, KNEE: 1.45 }) }, READY)),
      k(0.05, pose({ PITCH: 0.02, BEND: 0.12, HEAD_PITCH: 0.3, ...both({ FLEX: 2.85, ABD: 0.12, ELBOW: 0.05, WRIST: 0.3, HIP: 0.15, KNEE: 0.3, ANKLE: 0.5 }) }, READY)),
      k(0.25, pose({ PITCH: 0.05, BEND: 0.1, HEAD_PITCH: 0.1, ...both({ FLEX: 2.7, ABD: 0.15, ELBOW: 0.2, WRIST: 0.2, HIP: 0.3, KNEE: 0.5, ANKLE: 0.4 }) }, READY)),
      k(0.5, pose({ PITCH: 0.2, BEND: 0.1, ...both({ FLEX: 1.9, ABD: 0.35, ELBOW: 1.4, HIP: 0.95, KNEE: 1.35 }) }, READY)),
      k(0.95, READY),
    ],
    jump: [-0.25, 0.45, 0.55], contact: "none", above: 0,
  },
  [KIND.dig]: {
    keys: [
      k(-0.55, READY, 0.5),
      k(-0.2, pose({ PITCH: 0.5, BEND: 0.15, HEAD_PITCH: 0.75, ...both({ FLEX: 0.55, ABD: -0.3, ELBOW: 0.1, TWIST: 0.5, HIP: 1.25, HIP_ABD: 0.3, KNEE: 1.8 }) }, READY)),
      k(0, pose({ PITCH: 0.5, BEND: 0.12, HEAD_PITCH: 0.75, ...both({ FLEX: 0.8, ABD: -0.32, ELBOW: 0, WRIST: -0.15, TWIST: 0.55, HIP: 1.2, HIP_ABD: 0.3, KNEE: 1.7 }) }, READY)),
      k(0.3, pose({ PITCH: 0.4, BEND: 0.1, HEAD_PITCH: 0.6, ...both({ FLEX: 1.05, ABD: -0.3, ELBOW: 0, TWIST: 0.55, HIP: 0.9, HIP_ABD: 0.2, KNEE: 1.2 }) }, READY)),
      k(0.75, READY),
    ],
    contact: "platform", above: 0.135,
  },
  [KIND.dive]: {
    keys: [
      k(-0.7, READY, 0.3),
      k(-0.35, pose({ PITCH: 0.75, BEND: 0.2, HEAD_PITCH: 0.9, ...both({ FLEX: 1.5, ABD: 0.1, ELBOW: 0.3 }), L_HIP: 1.2, L_KNEE: 1.5, R_HIP: 0.25, R_KNEE: 0.35, R_ANKLE: 0.6 }, READY)),
      k(0, pose({ PITCH: 1.3, BEND: 0.1, HEAD_PITCH: 1.15, ...both({ FLEX: 2.85, ABD: -0.12, ELBOW: 0.05, WRIST: -0.5, ANKLE: 0.9 }), L_HIP: -0.15, L_KNEE: 0.5, R_HIP: 0.3, R_KNEE: 0.2 }, READY)),
      k(0.25, pose({ PITCH: 1.52, BEND: 0.05, HEAD_PITCH: 1.1, ...both({ FLEX: 2.95, ABD: 0.05, ELBOW: 0.1, WRIST: -0.3, HIP: 0.05, KNEE: 0.25, ANKLE: 0.9 }) }, READY)),
      k(0.8, pose({ PITCH: 1.55, BEND: 0.0, HEAD_PITCH: 0.9, ...both({ FLEX: 2.9, ABD: 0.15, ELBOW: 0.3, WRIST: 0, HIP: 0.05, KNEE: 0.4, ANKLE: 0.9 }) }, READY)),
      k(1.2, pose({ PITCH: 0.95, BEND: 0.2, HEAD_PITCH: 0.6, ...both({ FLEX: 1.1, ABD: 0.2, ELBOW: 0.4, HIP: 1.45, KNEE: 2.25, ANKLE: 0.4 }) }, READY)),
      k(1.75, READY),
    ],
    jump: [-0.35, 0.12, 0.3], contact: "hands", above: 0.1,
  },
  [KIND.watch]: {
    keys: [
      k(-0.8, READY, 0.4),
      k(-0.3, pose({ PITCH: 0.15, BEND: -0.12, HEAD_PITCH: 0.3, ...both({ FLEX: 1.0, ABD: 0.95, ELBOW: 2.1, HIP: 0.45, KNEE: 0.6 }) }, READY)),
      k(0.7, pose({ PITCH: 0.1, BEND: -0.1, HEAD_PITCH: 0.1, ...both({ FLEX: 0.9, ABD: 0.9, ELBOW: 2.0, HIP: 0.3, KNEE: 0.4 }) }, READY)),
      k(1.3, STAND),
    ],
    contact: "none", above: 0,
  },
  [KIND.celebrate]: {
    keys: [
      k(0, STAND, 0.6),
      k(0.22, pose({ PITCH: 0.15, ...both({ FLEX: 0.5, ABD: 0.3, ELBOW: 1.5, HIP: 0.6, KNEE: 0.9 }) }, STAND)),
      k(0.45, pose({ HEAD_PITCH: 0.5, BEND: -0.15, ...both({ FLEX: 2.7, ABD: 0.75, ELBOW: 0.25, ANKLE: 0.5 }) }, STAND)),
      k(0.9, pose({ HEAD_PITCH: 0.3, BEND: -0.1, ...both({ FLEX: 2.5, ABD: 0.85, ELBOW: 0.5 }) }, STAND)),
      k(1.35, STAND, 0.6),
    ],
    jump: [0.3, 0.68, 0.22], contact: "none", above: 0,
  },
  [KIND.pickup]: {
    keys: [
      k(-0.8, STAND, 0),
      k(-0.3, pose({ PITCH: 0.8, BEND: 0.45, HEAD_PITCH: 0.4, ...both({ FLEX: 1.1, ABD: -0.1, ELBOW: 0.2, HIP: 1.2, KNEE: 1.4 }) }, STAND)),
      k(0, pose({ PITCH: 0.95, BEND: 0.5, HEAD_PITCH: 0.5, ...both({ FLEX: 0.95, ABD: -0.3, ELBOW: 0.25, TWIST: 0.3, HIP: 1.4, KNEE: 1.75 }) }, STAND)),
      k(0.5, HOLD),
    ],
    contact: "hold", above: 0,
  },
  [KIND.carry]: { keys: [k(0, HOLD, 0)], contact: "hold", above: 0 },
  [KIND.toss]: {
    keys: [
      k(-0.5, HOLD),
      k(-0.22, pose({ PITCH: 0.25, BEND: 0.15, HEAD_PITCH: 0.3, ...both({ FLEX: 0.15, ABD: -0.3, ELBOW: 0.3, TWIST: 0.3, HIP: 0.45, KNEE: 0.55 }) }, STAND)),
      k(0, pose({ PITCH: 0.05, HEAD_PITCH: 0.35, ...both({ FLEX: 1.25, ABD: -0.32, ELBOW: 0.15, TWIST: 0.3, HIP: 0.15, KNEE: 0.2 }) }, STAND)),
      k(0.35, pose({ PITCH: 0.0, HEAD_PITCH: 0.4, ...both({ FLEX: 1.7, ABD: -0.1, ELBOW: 0.2 }) }, STAND)),
      k(0.7, STAND),
    ],
    contact: "hold", above: 0,
  },
  [KIND.catch]: {
    keys: [
      k(-0.7, STAND, 0.4),
      k(-0.25, pose({ PITCH: 0.1, HEAD_PITCH: 0.5, ...both({ FLEX: 1.5, ABD: -0.15, ELBOW: 0.45, TWIST: 0.3, HIP: 0.2, KNEE: 0.3 }) }, STAND)),
      k(0, pose({ PITCH: 0.08, HEAD_PITCH: 0.35, ...both({ FLEX: 1.25, ABD: -0.3, ELBOW: 0.7, TWIST: 0.3, HIP: 0.2, KNEE: 0.3 }) }, STAND)),
      k(0.5, HOLD),
    ],
    contact: "hold", above: 0,
  },
};

const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Sample `track` at u (seconds from its contact) into `out`; returns the legs' lock (0 free to stride, 1 held by the action). */
function sampleTrack(track: Track, u: number, out: Float32Array): number {
  const keys = track.keys;
  let lock: number;
  if (u <= keys[0]!.u || keys.length === 1) { out.set(keys[0]!.pose); lock = keys[0]!.lock; }
  else if (u >= keys[keys.length - 1]!.u) { const last = keys[keys.length - 1]!; out.set(last.pose); lock = last.lock; }
  else {
    let i = 1;
    while (keys[i]!.u < u) i++;
    const a = keys[i - 1]!, b = keys[i]!, s = smooth((u - a.u) / (b.u - a.u));
    for (let j = 0; j < POSE_LEN; j++) out[j] = a.pose[j]! + (b.pose[j]! - a.pose[j]!) * s;
    lock = a.lock + (b.lock - a.lock) * s;
  }
  if (track.jump) {
    const [u0, u1, h] = track.jump;
    if (u > u0 && u < u1) { const s = (u - u0) / (u1 - u0); out[P.AIR] = out[P.AIR]! + 4 * h * s * (1 - s); }
  }
  return lock;
}

// ---------------------------------------------------------------------------------------------
// The script.

/** The ease of a move between two keys: 0 smooth (still at both), 1 linear, 2 speeding up, 3 slowing down. */
type Ease = 0 | 1 | 2 | 3;
interface PlaceKey { t: number; x: number; z: number; ease: Ease; /** Distance walked before this key (stride phase). */ walked: number }
interface Action { kind: Kind; tc: number; t0: number; t1: number; yaw0: number; yaw1: number; rampIn: boolean; rampOut: boolean }
/** A ball segment: 0 in flight (from p, velocity v), 1 held by `holder`, 2 lying still at p. */
interface Segment { type: 0 | 1 | 2; t0: number; t1: number; p: [number, number, number]; v: [number, number, number]; holder: number; spin: number; axis: [number, number, number] }
export interface Contact { t: number; kind: Kind; player: number; x: number; y: number; z: number }
export interface Landing { t: number; x: number; z: number; out: boolean; final: boolean }
interface Puff { t: number; x: number; z: number; size: number }

export interface AthleteLook extends Look { skin: string; hairColor: string; kit: string; trim: string }
export interface RallyScript {
  seed: number;
  /** The loop's length, seconds. */
  duration: number;
  looks: AthleteLook[];
  keys: PlaceKey[][];
  actions: Action[][];
  ball: Segment[];
  puffs: Puff[];
  contacts: Contact[];
  landings: Landing[];
  /** When each point is in play (from the serve's toss to just after the ball lands), for the stances. */
  live: [number, number][];
  /** Each point's server and winning team, in order. */
  points: { server: number; winner: number; tServe: number }[];
}

export const teamOf = (p: number) => p >> 1;
/** The side of the net a team plays on: −1 (−z) for team 0, +1 for team 1. */
export const sideOf = (p: number) => (p < 2 ? -1 : 1);
const netYaw = (p: number) => (p < 2 ? 0 : Math.PI);

function rng(seed: number) {
  let a = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Jersey and trim (shorts, cap, bands): two families, warm and cool; a match is one of each. */
const WARM_KITS: readonly (readonly [string, string])[] = [["#e23b2e", "#f4f1ea"], ["#ff7b1c", "#1d2836"], ["#f5c22b", "#1c1c1c"], ["#e8317a", "#ffffff"]];
const COOL_KITS: readonly (readonly [string, string])[] = [["#1d6fd1", "#f4f1ea"], ["#18a58e", "#0e3631"], ["#13203f", "#7fd3ff"], ["#f4f4f2", "#1d4fa3"]];
const SKINS = ["#f3cfb3", "#e6b38f", "#cf9670", "#b07552", "#8a553a", "#5e3a28"];
const HAIRS = ["#2a1b12", "#4b2f1d", "#8b5a2b", "#d7b46a", "#151515", "#a23d1c"];

// Where the ball is on the body at each action's contact, for an athlete of scale 1 at the origin facing +z.
const contactOffset = new Map<Kind, [number, number, number]>();
const tmpPose = new Float32Array(POSE_LEN);
const tmpBones = new Float32Array(BONES * 16);
const tmpP = new Float64Array(6);
function contactPoint(track: Track, bones: Float32Array, at: number, out: Float64Array) {
  switch (track.contact) {
    case "platform":
      bonePoint(bones, at, BONE.lFore, 0, -0.18, 0.045, tmpP, 0); bonePoint(bones, at, BONE.rFore, 0, -0.18, 0.045, tmpP, 3); break;
    case "hands": case "hold":
      bonePoint(bones, at, BONE.lHand, 0, -0.085, 0.02, tmpP, 0); bonePoint(bones, at, BONE.rHand, 0, -0.085, 0.02, tmpP, 3); break;
    case "right":
      bonePoint(bones, at, BONE.rHand, 0, -0.085, 0.03, tmpP, 0); bonePoint(bones, at, BONE.rHand, 0, -0.085, 0.03, tmpP, 3); break;
    default: tmpP.fill(0);
  }
  out[0] = (tmpP[0]! + tmpP[3]!) / 2; out[1] = (tmpP[1]! + tmpP[4]!) / 2 + track.above; out[2] = (tmpP[2]! + tmpP[5]!) / 2;
}
const UNIT: Look = { scale: 1, hair: 0, hat: 0, glasses: false, number: 1 };
{
  const o = new Float64Array(3);
  for (const kind of Object.values(KIND)) {
    const track = TRACKS[kind];
    if (track.contact === "none") continue;
    sampleTrack(track, 0, tmpPose);
    poseBones(tmpPose, 0, 0, 0, 0, UNIT, tmpBones, 0);
    contactPoint(track, tmpBones, 0, o);
    contactOffset.set(kind, [o[0]!, o[1]!, o[2]!]);
  }
}
/** The ball's height at `kind`'s contact for an athlete of `scale`. */
export const reach = (kind: Kind, scale: number) => contactOffset.get(kind)![1] * scale;

/** Generate a looping rally. Deterministic: the same seed always gives the same script. */
export function makeRally(seed: number): RallyScript {
  const rand = rng(seed);
  const rnd = (a: number, b: number) => a + (b - a) * rand();
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;

  // Who plays: two kits, four athletes.
  const warm = pick(WARM_KITS), cool = pick(COOL_KITS), warmFirst = rand() < 0.5;
  const skins = SKINS.slice();
  const looks: AthleteLook[] = [0, 1, 2, 3].map((p) => {
    const kit = (p < 2) === warmFirst ? warm : cool;
    const skin = skins.splice(Math.floor(rand() * skins.length), 1)[0]!;
    return {
      scale: rnd(0.93, 1.02), hair: rand() < 0.45 ? 1 : 0, hat: pick([0, 1, 1, 2] as const), glasses: rand() < 0.55, number: ((p & 1) + 1) as 1 | 2,
      skin, hairColor: pick(HAIRS), kit: kit[0]!, trim: kit[1]!,
    };
  });

  const keys: PlaceKey[][] = [[], [], [], []];
  const actions: Action[][] = [[], [], [], []];
  const ball: Segment[] = [];
  const puffs: Puff[] = [];
  const contacts: Contact[] = [];
  const landings: Landing[] = [];
  const live: [number, number][] = [];
  const points: RallyScript["points"] = [];
  const script: RallyScript = { seed, duration: 0, looks, keys, actions, ball, puffs, contacts, landings, live, points };

  const last = (p: number) => keys[p]![keys[p]!.length - 1]!;
  const key = (p: number, t: number, x: number, z: number, ease: Ease = 0) => {
    const list = keys[p]!, prev = list[list.length - 1];
    if (prev && t <= prev.t + 1e-6) throw new Error(`rally ${seed}: athlete ${p} key at ${t.toFixed(3)} not after ${prev.t.toFixed(3)}`);
    // Keep each athlete on its own side of the net and on the beach.
    const s = sideOf(p);
    z = s < 0 ? Math.min(z, -0.42) : Math.max(z, 0.42);
    // A move at speed into a contact starts from a standstill speeding up, never with a jolt.
    if (ease === 1) {
      const before = list[list.length - 2];
      const still = !prev || !before || prev.ease === 0 || prev.ease === 3 || Math.hypot(prev.x - before.x, prev.z - before.z) < 1e-6;
      if (still) ease = 2;
    }
    list.push({ t, x, z, ease, walked: prev ? prev.walked + Math.hypot(x - prev.x, z - prev.z) : 0 });
  };
  /** Stay where you are until `leave` (if later than your last key), then move to (x, z) by `arrive`. */
  const moveTo = (p: number, leave: number, arrive: number, x: number, z: number, ease: Ease = 0) => {
    const l = last(p);
    if (leave > l.t + 0.02 && leave < arrive - 0.05) key(p, leave, l.x, l.z);
    key(p, Math.max(arrive, last(p).t + 0.05), x, z, ease);
  };
  const actionEnd = (p: number) => actions[p]!.length ? actions[p]![actions[p]!.length - 1]!.t1 : -Infinity;
  const act = (p: number, kind: Kind, tc: number, yaw: number, o: Partial<Action> = {}) => {
    const keysOf = TRACKS[kind].keys;
    const a: Action = { kind, tc, t0: tc + keysOf[0]!.u, t1: tc + keysOf[keysOf.length - 1]!.u, yaw0: yaw, yaw1: yaw, rampIn: true, rampOut: true, ...o };
    const before = actions[p]![actions[p]!.length - 1];
    if (before && a.t0 < before.t1 - 1e-6) {
      // Cut the earlier action short where this one begins (both blend through the base pose).
      if (a.t0 <= before.tc + 0.2) throw new Error(`rally ${seed}: athlete ${p} ${KIND_NAMES[kind]} at ${tc.toFixed(2)} overlaps ${KIND_NAMES[before.kind]} at ${before.tc.toFixed(2)}`);
      before.t1 = a.t0;
    }
    actions[p]!.push(a);
    return a;
  };
  /** Where athlete p's root must be for the ball to be at (x, y, z) at `kind`'s contact, facing `yaw`. */
  const rootFor = (p: number, kind: Kind, x: number, z: number, yaw: number): [number, number] => {
    const o = contactOffset.get(kind)!, s = looks[p]!.scale, c = Math.cos(yaw), n = Math.sin(yaw);
    return [x - (o[0] * c + o[2] * n) * s, z - (-o[0] * n + o[2] * c) * s];
  };
  const yawTo = (fx: number, fz: number, tx: number, tz: number) => Math.atan2(tx - fx, tz - fz);
  const contact = (p: number, kind: Kind, t: number, x: number, y: number, z: number) => contacts.push({ t, kind, player: p, x, y, z });
  /** Where the ball is at `kind`'s contact for athlete p with its root at (x, z) facing `yaw`. */
  const ballFor = (p: number, kind: Kind, x: number, z: number, yaw: number): [number, number, number] => {
    const o = contactOffset.get(kind)!, s = looks[p]!.scale, c = Math.cos(yaw), n = Math.sin(yaw);
    return [x + (o[0] * c + o[2] * n) * s, o[1] * s, z + (-o[0] * n + o[2] * c) * s];
  };

  /** A flight from a to b over `time` seconds; returns its segment. */
  const fly = (t0: number, time: number, a: readonly number[], b: readonly number[], spin = 0) => {
    const v: [number, number, number] = [(b[0]! - a[0]!) / time, (b[1]! - a[1]!) / time + 0.5 * GRAVITY * time, (b[2]! - a[2]!) / time];
    const h = Math.hypot(v[0], v[2]) || 1;
    const seg: Segment = { type: 0, t0, t1: t0 + time, p: [a[0]!, a[1]!, a[2]!], v, holder: -1, spin, axis: [v[2] / h, 0, -v[0] / h] };
    ball.push(seg);
    return seg;
  };
  /** The flight time from a to b at about `speed` m/s that clears the net if it crosses it (and stays under `ceiling`). */
  const flightTime = (a: readonly number[], b: readonly number[], speed: number, min: number, max: number) => {
    let time = clamp(Math.hypot(b[0]! - a[0]!, b[2]! - a[2]!) / speed, min, max);
    for (let i = 0; i < 60 && !clears(a, b, time); i++) time += 0.03;
    return time;
  };
  const clears = (a: readonly number[], b: readonly number[], time: number) => {
    if (Math.sign(a[2]!) === Math.sign(b[2]!)) return true;
    const u = a[2]! / (a[2]! - b[2]!), t = u * time;
    const vy = (b[1]! - a[1]!) / time + 0.5 * GRAVITY * time;
    return a[1]! + vy * t - 0.5 * GRAVITY * t * t >= COURT.net + NET_CLEAR + 0.08;
  };
  const hold = (t0: number, t1: number, holder: number) => ball.push({ type: 1, t0, t1, p: [0, 0, 0], v: [0, 0, 0], holder, spin: 0, axis: [1, 0, 0] });
  const rest = (t0: number, t1: number, x: number, z: number) => ball.push({ type: 2, t0, t1, p: [x, BALL_R, z], v: [0, 0, 0], holder: -1, spin: 0, axis: [1, 0, 0] });
  /** Where athlete p's hands hold the ball at time t (its keys and actions up to t must be written). */
  const handsAt = (p: number, t: number): [number, number, number] => {
    evaluate(script, p, t, tmpBones, 0, null);
    const o = new Float64Array(3);
    contactPoint(TRACKS[KIND.carry], tmpBones, 0, o);
    return [o[0]!, o[1]!, o[2]!];
  };

  // The points: who serves each, and so who wins each (the next point's serving team). The last
  // point is won by the first server's team, whose first server serves again: the loop's seam.
  const count = rand() < 0.5 ? 3 : 4;
  const servers: number[] = [];
  for (let i = 0; i < count; i++) {
    let s = Math.floor(rand() * 4);
    if (i > 0 && s === servers[i - 1]) s = (s + 2) % 4;
    servers.push(s);
  }
  if (servers[count - 1] === servers[0]) servers[count - 1] = (servers[0]! + 2) % 4;
  servers.push(servers[0]!);

  /** Where everyone stands before a serve by `server`: the server behind its line, its partner near the net, the receivers deep. */
  const formation = (server: number) => {
    const out: [number, number][] = [];
    const sx = rnd(0.6, 2.6) * (rand() < 0.5 ? -1 : 1);
    for (let p = 0; p < 4; p++) {
      const s = sideOf(p);
      if (p === server) out.push([sx, s * 8.85]);
      else if (teamOf(p) === teamOf(server)) out.push([rnd(-0.8, 0.8) - Math.sign(sx) * 0.6, s * rnd(1.6, 2.4)]);
      else out.push([(p & 1 ? 1 : -1) * rnd(1.6, 2.3), s * rnd(5.0, 6.0)]);
    }
    return out;
  };
  const firstFormation = formation(servers[0]!);
  for (let p = 0; p < 4; p++) key(p, 0, firstFormation[p]![0], firstFormation[p]![1]);

  let tc = 1.6; // the first serve's contact; its window opens at tc − 2.2, 0.6 s before the loop starts
  let firstServe: Action | null = null, firstHoldEnd = 0;
  for (let i = 0; i < count; i++) {
    const server = servers[i]!, winner = teamOf(servers[i + 1]!);
    const S = sideOf(server), recvTeam = 1 - teamOf(server), R = recvTeam === 0 ? -1 : 1;
    points.push({ server, winner, tServe: tc });
    const spot = last(server); // the reset put the server on its spot
    // The receiver and where it takes the serve.
    const receiver = recvTeam * 2 + (rand() < 0.5 ? 0 : 1);
    const rh = reach(KIND.pass, looks[receiver]!.scale);
    const recvBase = keys[receiver]![keys[receiver]!.length - 1]!;
    const rp = [clamp(recvBase.x + rnd(-1.4, 1.4), -3.3, 3.3), rh, R * clamp(Math.abs(recvBase.z) + rnd(-1.2, 0.8), 3.6, 7.2)] as const;
    // The serve: toss, a short run and a jump-float, from behind the line.
    const yaw = yawTo(spot.x, spot.z, rp[0], rp[2]);
    const dir = [Math.sin(yaw), Math.cos(yaw)] as const;
    const serve = act(server, KIND.serve, tc, yaw, { rampIn: false });
    if (i === 0) firstServe = serve;
    key(server, tc - 0.85, spot.x, spot.z);
    const [scx, scz] = rootFor(server, KIND.serve, spot.x + dir[0] * 0.9, spot.z + dir[1] * 0.9, yaw);
    const sc = ballFor(server, KIND.serve, scx, scz, yaw);
    key(server, tc - 0.2, scx - dir[0] * 0.3, scz - dir[1] * 0.3, 2);
    key(server, tc, scx, scz, 1);
    key(server, tc + 0.3, scx + dir[0] * 0.3, scz + dir[1] * 0.3, 3);
    contact(server, KIND.serve, tc, sc[0]!, sc[1]!, sc[2]!);
    // The ball: held until the toss, tossed, served.
    const tossFrom = handsAt(server, tc - 0.85);
    if (i === 0) firstHoldEnd = tc - 0.85; // otherwise the hold from the catch (or pickup) runs to here
    fly(tc - 0.85, 0.85, tossFrom, sc, 1.5);
    live.push([tc - 0.85, 0]);
    const serveTime = flightTime(sc, rp, rnd(13, 16), 1.05, 1.7);
    fly(tc, serveTime, sc, rp, rand() < 0.5 ? 0 : 9);

    // Roles for the point: each team's blocker and defender.
    const blocker = [0, 0], defender = [0, 0];
    blocker[recvTeam] = receiver ^ 1; defender[recvTeam] = receiver;
    blocker[1 - recvTeam] = server ^ 1; defender[1 - recvTeam] = server;

    let team = recvTeam, first = receiver, firstKind: Kind = KIND.pass, tFirst = tc + serveTime, firstYaw: number | null = null;
    let at: readonly number[] = rp;
    let prevContact = tc; // the ball's last touch before `tFirst`
    const attacks = 1 + Math.floor(rand() * 3);
    for (let n = 0; ; n++) {
      const side = team === 0 ? -1 : 1, setter = first ^ 1, attacker = first;
      const D = 1 - team, dside = -side, bl = blocker[D]!, df = defender[D]!;
      // First touch.
      const setPoint = [clamp(rnd(-1.0, 1.0), -3, 3), reach(KIND.set, looks[setter]!.scale), side * rnd(1.4, 2.1)] as const;
      // A dive was already sent on its way, its keys written with the attack.
      const fyaw = firstYaw ?? yawTo(at[0]!, at[2]!, setPoint[0], setPoint[2]);
      if (firstKind !== KIND.dive) {
        const [fx, fz] = rootFor(first, firstKind, at[0]!, at[2]!, fyaw);
        moveTo(first, prevContact + 0.15, tFirst - (firstKind === KIND.pass ? 0.32 : 0.14), fx, fz);
        key(first, tFirst, fx, fz);
      }
      act(first, firstKind, tFirst, fyaw);
      contact(first, firstKind, tFirst, at[0]!, at[1]!, at[2]!);
      // The set.
      const passTime = firstKind === KIND.pass ? rnd(1.35, 1.6) : firstKind === KIND.dive ? rnd(1.55, 1.75) : rnd(1.3, 1.5);
      const tSet = tFirst + passTime;
      fly(tFirst, passTime, at, setPoint, rnd(-3, 3));
      // The attack a little apart from the set, never on top of the setter, and towards where the
      // attacker is (it may be getting up from a dive).
      let ax = clamp(last(attacker).x * 0.6 + rnd(-1.6, 1.6), -2.6, 2.6);
      if (Math.abs(ax - setPoint[0]) < 1.2) ax = setPoint[0] + (ax < setPoint[0] ? -1.2 : 1.2);
      if (Math.abs(ax) > 3.2) ax = setPoint[0] - Math.sign(ax) * 1.2;
      const attackPoint = [ax, reach(KIND.attack, looks[attacker]!.scale), side * rnd(0.95, 1.4)] as const;
      const syaw = yawTo(setPoint[0], setPoint[2], attackPoint[0], attackPoint[2]);
      const [sx, sz] = rootFor(setter, KIND.set, setPoint[0], setPoint[2], syaw);
      moveTo(setter, Math.max(prevContact + 0.1, actionEnd(setter) - 0.3), tSet - 0.35, sx, sz);
      key(setter, tSet, sx, sz);
      act(setter, KIND.set, tSet, syaw);
      contact(setter, KIND.set, tSet, setPoint[0], setPoint[1], setPoint[2]);
      let setTime = firstKind === KIND.dive ? rnd(1.15, 1.3) : rnd(1.0, 1.2);
      const setSpin = rnd(-1, 1);

      // Where the attack goes.
      const finalAttack = n === attacks - 1;
      const kill = finalAttack && winner === team;
      const out = finalAttack && !kill;
      const dfBase = [clamp(-ax * 0.35 + rnd(-0.6, 0.6), -2.4, 2.4), dside * rnd(4.6, 5.6)] as const;
      let target: number[];
      let landsAt: number;
      let digKind: Kind = KIND.dig;
      if (!finalAttack) {
        const ang = rnd(0, Math.PI * 2), d = rnd(0.3, 2.3);
        target = [clamp(dfBase[0] + Math.cos(ang) * d, -3.5, 3.5), 0, dside * clamp(Math.abs(dfBase[1] + Math.sin(ang) * d), 2.8, 7.4)];
        digKind = Math.hypot(target[0]! - dfBase[0], target[2]! - dfBase[1]) > 1.1 ? KIND.dive : KIND.dig;
        target[1] = reach(digKind, looks[df]!.scale);
      } else if (kill) {
        const tx = clamp(-Math.sign(dfBase[0] || 1) * rnd(1.4, 3.4), -3.6, 3.6);
        target = [tx, BALL_R, dside * rnd(2.6, 7.4)];
      } else if (rand() < 0.55) {
        target = [clamp(rnd(-3, 3), -3.5, 3.5), BALL_R, dside * (COURT.half + rnd(0.4, 1.0))];
      } else {
        target = [(rand() < 0.5 ? -1 : 1) * (COURT.halfWidth + rnd(0.4, 1.0)), BALL_R, dside * rnd(2.5, 6.8)];
      }
      const ayaw = yawTo(attackPoint[0], attackPoint[2], target[0]!, target[2]!);
      const adir = [Math.sin(ayaw), Math.cos(ayaw)] as const;
      const [acx, acz] = rootFor(attacker, KIND.attack, attackPoint[0], attackPoint[2], ayaw);
      // The approach: two steps in, a jump, and the landing just in front. The set goes higher when
      // the attacker needs longer to get to its run-up (at most 3 m/s on average).
      const apx = acx - adir[0] * 2.1, apz = acz - adir[1] * 2.1, free = Math.max(tFirst + 0.35, actionEnd(attacker) - 0.6);
      const runUp = Math.hypot(apx - last(attacker).x, apz - last(attacker).z) / 3 + 0.1;
      setTime = clamp(free + runUp + 1.05 - tSet, setTime, 1.75);
      const tAtt = tSet + setTime;
      fly(tSet, setTime, setPoint, attackPoint, setSpin);
      moveTo(attacker, free, tAtt - 1.05, apx, apz);
      key(attacker, tAtt - 0.36, acx - adir[0] * 0.4, acz - adir[1] * 0.4, 2);
      key(attacker, tAtt, acx, acz, 1);
      key(attacker, tAtt + 0.36, acx + adir[0] * 0.3, acz + adir[1] * 0.3, 3);
      act(attacker, KIND.attack, tAtt, ayaw);
      contact(attacker, KIND.attack, tAtt, attackPoint[0], attackPoint[1], attackPoint[2]);
      puffs.push({ t: tAtt + 0.36, x: acx + adir[0] * 0.3, z: side * Math.max(Math.abs(acz + adir[1] * 0.3), 0.42), size: 0.5 });
      const speed = finalAttack && rand() < 0.3 ? rnd(8, 10) : rnd(15, 19); // now and then a soft shot over the block
      const attackTime = flightTime(attackPoint, target, speed, 0.45, 1.6);
      landsAt = tAtt + attackTime;
      fly(tAtt, attackTime, attackPoint, target, speed > 12 ? 22 : -6);

      // The block, on the far side of the line the ball takes.
      const crossX = attackPoint[0] + (target[0]! - attackPoint[0]) * (Math.abs(attackPoint[2]) / (Math.abs(attackPoint[2]) + Math.abs(target[2]!)));
      const bx = clamp(crossX + (target[0]! > attackPoint[0] ? -0.85 : 0.85), -3.6, 3.6);
      const byaw = netYaw(bl);
      moveTo(bl, Math.max(tSet - 0.6, actionEnd(bl) - 0.5), tAtt - 0.5, bx, dside * 0.5);
      key(bl, tAtt + 0.05, bx, dside * 0.5);
      act(bl, KIND.block, tAtt, byaw);
      puffs.push({ t: tAtt + 0.45, x: bx, z: dside * 0.5, size: 0.45 });

      // The defender.
      moveTo(df, Math.max(tSet - 0.5, actionEnd(df) - 0.5), tAtt - 0.15, dfBase[0], dfBase[1]);
      if (!finalAttack) {
        firstYaw = null;
        if (digKind === KIND.dive) {
          // Launched now: the dive faces where it flies, and its keys are written here.
          const dyaw = yawTo(dfBase[0], dfBase[1], target[0]!, target[2]!), ddir = [Math.sin(dyaw), Math.cos(dyaw)];
          const [dx, dz] = rootFor(df, KIND.dive, target[0]!, target[2]!, dyaw);
          key(df, landsAt, dx, dz, 1);
          key(df, landsAt + 0.3, dx + ddir[0]! * 0.45, dz + ddir[1]! * 0.45, 3);
          puffs.push({ t: landsAt + 0.22, x: dx + ddir[0]! * 0.5, z: dz + ddir[1]! * 0.5, size: 1 });
          firstYaw = dyaw;
        }
        prevContact = tAtt;
        team = D; first = df; firstKind = digKind; tFirst = landsAt; at = target;
        continue;
      }

      // The last attack lands: a kill the defender dives for and misses, or a ball hit out it lets go.
      if (kill) {
        const dist = Math.hypot(target[0]! - dfBase[0], target[2]! - dfBase[1]);
        if (dist < 3.4 && dist > 1.0) {
          const dyaw = yawTo(dfBase[0], dfBase[1], target[0]!, target[2]!), ddir = [Math.sin(dyaw), Math.cos(dyaw)];
          const short = Math.min(0.75, dist * 0.4);
          const [dx, dz] = rootFor(df, KIND.dive, target[0]! - ddir[0]! * short, target[2]! - ddir[1]! * short, dyaw);
          key(df, landsAt + 0.06, dx, dz, 1);
          key(df, landsAt + 0.36, dx + ddir[0]! * 0.45, dz + ddir[1]! * 0.45, 3);
          act(df, KIND.dive, landsAt + 0.06, dyaw);
          puffs.push({ t: landsAt + 0.28, x: dx + ddir[0]! * 0.5, z: dz + ddir[1]! * 0.5, size: 1 });
        } else act(df, KIND.watch, landsAt, netYaw(df));
      } else act(df, KIND.watch, landsAt - 0.1, netYaw(df));
      landings.push({ t: landsAt, x: target[0]!, z: target[2]!, out, final: true });
      // Two small bounces on the sand, a short roll, then it lies still.
      const seg = ball[ball.length - 1]!;
      const vIn = [seg.v[0], seg.v[1] - GRAVITY * (seg.t1 - seg.t0), seg.v[2]];
      puffs.push({ t: landsAt, x: target[0]!, z: target[2]!, size: clamp(Math.abs(vIn[1]!) / 10, 0.4, 1) });
      // Sand swallows most of it: a low hop, hardly any roll.
      let bt = landsAt, bp = [target[0]!, BALL_R, target[2]!], vy = Math.abs(vIn[1]!) * 0.25, vx = vIn[0]! * 0.14, vz = vIn[2]! * 0.14;
      for (let b = 0; b < 2; b++) {
        const time = (2 * vy) / GRAVITY;
        const to = [bp[0]! + vx * time, BALL_R, bp[2]! + vz * time];
        fly(bt, time, bp, to, 4);
        bt += time; bp = to; vy *= 0.3; vx *= 0.45; vz *= 0.45;
      }
      const restAt = [bp[0]!, BALL_R, bp[2]!];
      live.push([live.pop()![0], landsAt + 0.5]);

      // The point is over: the winners celebrate, someone fetches the ball for the next server.
      const nextServer = servers[i + 1]!;
      const nextForm = i + 1 === count ? firstFormation : formation(nextServer);
      for (const p of [winner * 2, winner * 2 + 1]) {
        const tCel = Math.max(landsAt + 0.3, actionEnd(p) - 0.2);
        if (tCel < landsAt + 1.2) act(p, KIND.celebrate, tCel, netYaw(p));
      }
      let picker = 0, best = Infinity;
      for (let p = 0; p < 4; p++) {
        const l = last(p), d = Math.hypot(l.x - restAt[0]!, l.z - restAt[2]!);
        const sideOk = Math.sign(restAt[2]!) === sideOf(p) || Math.abs(restAt[2]!) < 0.6;
        if (sideOk && d < best) { best = d; picker = p; }
      }
      const pl = last(picker);
      const pyaw = yawTo(pl.x, pl.z, restAt[0]!, restAt[2]!);
      const [pkx, pkz] = rootFor(picker, KIND.pickup, restAt[0]!, restAt[2]!, pyaw);
      // A jog to the ball (2.4 m/s on average), setting off once it is free to.
      const walk = Math.hypot(pkx - pl.x, pkz - pl.z) / 2.4, pfree = Math.max(pl.t, actionEnd(picker) - 0.3);
      const tPick = Math.max(landsAt + 2.6, actionEnd(picker) + 0.9, pfree + walk + 0.4);
      moveTo(picker, Math.max(pfree, tPick - walk - 0.4), tPick - 0.35, pkx, pkz);
      key(picker, tPick, pkx, pkz);
      act(picker, KIND.pickup, tPick, pyaw, { rampOut: false });
      rest(bt, tPick - 0.18, restAt[0]!, restAt[2]!);
      fly(tPick - 0.18, 0.18, restAt, handsAt(picker, tPick), 0);
      hold(tPick, tPick, picker); // runs on to the ball's next flight (see the end)
      const spotN = nextForm[nextServer]!;
      let tServeNext: number, serverCarry: Action, tossed = -Infinity;
      if (picker === nextServer) {
        // It walks the ball to its spot.
        const tArrive = tPick + 0.7 + Math.hypot(spotN[0] - pkx, spotN[1] - pkz) / 1.8;
        moveTo(picker, tPick + 0.5, tArrive, spotN[0], spotN[1]);
        tServeNext = tArrive + 2.2;
        serverCarry = act(picker, KIND.carry, tPick + 0.5, pyaw, { t1: tServeNext - 2.2, rampIn: false, rampOut: false, yaw1: NaN });
      } else {
        // It tosses the ball to the next server, once that one waits on its spot facing it.
        const sl = last(nextServer);
        const tReady = Math.max(sl.t, actionEnd(nextServer) - 0.3) + Math.hypot(spotN[0] - sl.x, spotN[1] - sl.z) / 2.0 + 0.45;
        const tyaw = yawTo(pkx, pkz, spotN[0], spotN[1]), cyaw = yawTo(spotN[0], spotN[1], pkx, pkz);
        const to = ballFor(nextServer, KIND.catch, spotN[0], spotN[1], cyaw);
        // The toss's time from a first guess at where it leaves the hands.
        const guess = ballFor(picker, KIND.toss, pkx, pkz, tyaw);
        const tossTime = flightTime(guess, to, 6.5, 0.9, 2.2);
        const tToss = Math.max(tPick + 1.1, tReady + 0.5 - tossTime);
        const tCatch = tToss + tossTime;
        act(picker, KIND.carry, tPick + 0.5, pyaw, { t1: tToss - 0.5, rampIn: false, rampOut: false, yaw1: tyaw });
        act(picker, KIND.toss, tToss, tyaw, { rampIn: false });
        fly(tToss, tossTime, handsAt(picker, tToss), to, -3);
        moveTo(nextServer, Math.max(sl.t, actionEnd(nextServer) - 0.3), tCatch - 0.45, spotN[0], spotN[1]);
        act(nextServer, KIND.catch, tCatch, cyaw, { rampOut: false });
        hold(tCatch, tCatch, nextServer);
        tServeNext = tCatch + 0.5 + 2.4;
        serverCarry = act(nextServer, KIND.carry, tCatch + 0.5, cyaw, { t1: tServeNext - 2.2, rampIn: false, rampOut: false, yaw1: NaN });
        tossed = tToss;
      }
      // Everyone else to the next formation, the serve waiting until they are there.
      const departs = [0, 1, 2, 3].map((p) => (p === nextServer ? 0 : p === picker ? tossed + 0.7 : Math.max(last(p).t + 0.1, actionEnd(p) - 0.2, landsAt + 1.4)));
      for (let p = 0; p < 4; p++) {
        if (p === nextServer) continue;
        const l = last(p), f = nextForm[p]!;
        tServeNext = Math.max(tServeNext, departs[p]! + Math.hypot(f[0] - l.x, f[1] - l.z) / 2.2 + 0.4 + 2.6);
      }
      serverCarry.t1 = tServeNext - 2.2;
      for (let p = 0; p < 4; p++) {
        if (p === nextServer) continue;
        const f = nextForm[p]!;
        moveTo(p, departs[p]!, tServeNext - 2.6, f[0], f[1]);
      }
      tc = tServeNext;
      break;
    }
  }

  // The seam: the loop ends 1.6 s before the next serve would be hit, where it began. The first
  // serve's action and its hold come round again: its window opens 0.6 s before the end.
  const duration = tc - 1.6;
  script.duration = duration;
  const fs = firstServe!;
  // Fix the last carry's turn to the first serve's facing, and its end to the seam.
  const server0 = servers[0]!;
  const carry = actions[server0]![actions[server0]!.length - 1]!;
  carry.t1 = duration - 0.6;
  actions[server0]!.push({ ...fs, tc: fs.tc + duration, t0: fs.t0 + duration, t1: fs.t1 + duration });
  // Each carry to a serve turns, over its walk, to face where that serve goes.
  for (let p = 0; p < 4; p++) {
    const list = actions[p]!;
    for (let j = 0; j < list.length - 1; j++) if (list[j]!.kind === KIND.carry && Number.isNaN(list[j]!.yaw1)) list[j]!.yaw1 = list[j + 1]!.yaw0;
  }
  // The ball's last hold runs to the end; the first hold starts the loop.
  const lastHold = ball[ball.length - 1]!;
  if (lastHold.type !== 1) throw new Error(`rally ${seed}: the loop must end with the ball held`);
  lastHold.t1 = duration;
  ball.unshift({ type: 1, t0: 0, t1: firstHoldEnd, p: [0, 0, 0], v: [0, 0, 0], holder: server0, spin: 0, axis: [1, 0, 0] });
  // Everyone back on the first formation at the end.
  for (let p = 0; p < 4; p++) {
    const l = last(p), f = firstFormation[p]!;
    if (l.t > duration - 0.3) throw new Error(`rally ${seed}: athlete ${p} still moving at the seam`);
    if (l.x !== f[0] || l.z !== f[1]) key(p, duration - 0.3, f[0], f[1]);
    key(p, duration, f[0], f[1]);
  }
  ball.sort((a, b) => a.t0 - b.t0);
  // The holds written as markers above: each runs from the catch to the next toss.
  for (let j = 0; j < ball.length - 1; j++) if (ball[j]!.type === 1 && ball[j]!.t1 < ball[j + 1]!.t0) ball[j]!.t1 = ball[j + 1]!.t0;
  return script;
}

// ---------------------------------------------------------------------------------------------
// Evaluation.

/** One evaluated moment: every athlete's bones, the ball and its spin, and the sand puffs. */
export interface RallyFrame {
  bones: Float32Array;
  ball: Float64Array;
  /** The ball's spin: axis (x, y, z) and angle. */
  spin: Float64Array;
  /** PUFFS × (x, z, age in seconds, size); age < 0 for none. */
  puffs: Float32Array;
  /** Each athlete's plan position and yaw (x, z, yaw). */
  places: Float64Array;
}
export const newFrame = (): RallyFrame => ({ bones: new Float32Array(PLAYERS * BONES * 16), ball: new Float64Array(3), spin: new Float64Array(4), puffs: new Float32Array(PUFFS * 4), places: new Float64Array(PLAYERS * 3) });

const STRIDE = 1.25;
const evalPose = new Float32Array(POSE_LEN), trackPose = new Float32Array(POSE_LEN);
const angleLerp = (a: number, b: number, s: number) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return a + d * s; };
/** An angle in (−π, π]. */
const wrapAngle = (a: number) => { a %= Math.PI * 2; return a > Math.PI ? a - Math.PI * 2 : a <= -Math.PI ? a + Math.PI * 2 : a; };
const ballNow = new Float64Array(3);
const ease = (e: Ease, u: number) => (e === 0 ? smooth(u) : e === 1 ? u : e === 2 ? u * u : 1 - (1 - u) * (1 - u));
const easeRate = (e: Ease, u: number) => (e === 0 ? 6 * u * (1 - u) : e === 1 ? 1 : e === 2 ? 2 * u : 2 * (1 - u));

function liveAt(script: RallyScript, t: number) {
  let w = 0;
  for (const [a, b] of script.live) w = Math.max(w, smooth((t - a + 0.5) / 0.6) * (1 - smooth((t - b) / 0.8)));
  return w;
}

/** Where the ball is at t (not held): into ballNow; returns the holder, or −1. */
function ballAt(script: RallyScript, t: number, spin: Float64Array | null): number {
  const segs = script.ball;
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m]!.t0 <= t) lo = m; else hi = m - 1; }
  const s = segs[lo]!;
  if (spin) { spin[0] = s.axis[0]; spin[1] = s.axis[1]; spin[2] = s.axis[2]; spin[3] = s.spin * Math.max(0, t - s.t0); }
  if (s.type === 1) return s.holder;
  if (s.type === 2) { ballNow[0] = s.p[0]; ballNow[1] = s.p[1]; ballNow[2] = s.p[2]; return -1; }
  const u = Math.min(t, s.t1) - s.t0;
  ballNow[0] = s.p[0] + s.v[0] * u; ballNow[1] = s.p[1] + s.v[1] * u - 0.5 * GRAVITY * u * u; ballNow[2] = s.p[2] + s.v[2] * u;
  return -1;
}

/**
 * Pose athlete p at time t (within [0, duration]) into `bones` from `at`; its plan place into
 * `places` if given. The ball must already be in ballNow for the athlete to look at it.
 */
function evaluate(script: RallyScript, p: number, t: number, bones: Float32Array, at: number, places: Float64Array | null) {
  // Where it stands.
  const list = script.keys[p]!;
  let x: number, z: number, speed = 0, walked: number;
  if (t <= list[0]!.t) { x = list[0]!.x; z = list[0]!.z; walked = 0; }
  else if (t >= list[list.length - 1]!.t) { const l = list[list.length - 1]!; x = l.x; z = l.z; walked = l.walked; }
  else {
    let lo = 0, hi = list.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (list[m]!.t <= t) lo = m; else hi = m; }
    const a = list[lo]!, b = list[hi]!, dt = b.t - a.t, u = (t - a.t) / dt, e = ease(b.ease, u);
    x = a.x + (b.x - a.x) * e; z = a.z + (b.z - a.z) * e;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    speed = (d * easeRate(b.ease, u)) / dt;
    walked = a.walked + d * e;
  }
  // The stance: standing between points, ready in play.
  const w0 = liveAt(script, t);
  for (let j = 0; j < POSE_LEN; j++) evalPose[j] = STAND[j]! + (READY[j]! - STAND[j]!) * w0;
  // Facing: the net, turned towards the ball (bounded, so it never spins round).
  const ny = netYaw(p), c = Math.cos(ny), s = Math.sin(ny);
  const bx = ballNow[0]! - x, bz = ballNow[2]! - z;
  const lx = bx * c - bz * s, lz = bx * s + bz * c;
  const look = Math.atan2(lx, Math.abs(lz) + 2) * 0.9;
  let yaw = ny + look;
  // The action under way, if any.
  let w = 0, lock = 0;
  const acts = script.actions[p]!;
  for (let i = acts.length - 1; i >= 0; i--) {
    const a = acts[i]!;
    if (t < a.t0 || t > a.t1) continue;
    const track = TRACKS[a.kind];
    lock = sampleTrack(track, t - a.tc, trackPose);
    w = Math.min(a.rampIn ? smooth((t - a.t0) / 0.25) : 1, a.rampOut ? smooth((a.t1 - t) / 0.3) : 1);
    for (let j = 0; j < POSE_LEN; j++) evalPose[j] = evalPose[j]! + (trackPose[j]! - evalPose[j]!) * w;
    const ay = a.yaw0 === a.yaw1 ? a.yaw0 : angleLerp(a.yaw0, a.yaw1, smooth((t - a.t0) / Math.max(0.01, a.t1 - a.t0)));
    // Turning into it and out of it takes a little longer than the pose, and always goes round the
    // same way (measured from the net), so a turn of about half a circle never flips mid-turn.
    const wy = Math.min(a.rampIn ? smooth((t - a.t0) / Math.max(0.25, Math.min(0.5, a.tc - a.t0))) : 1, a.rampOut ? smooth((a.t1 - t) / Math.max(0.3, Math.min(0.5, a.t1 - a.tc))) : 1);
    yaw = ny + look + (wrapAngle(ay - ny) - look) * wy;
    break;
  }
  // Striding: legs swing with the distance walked, as much as the action lets them.
  const amp = clamp(speed / 2.6, 0, 1) * (1 - w * lock);
  if (amp > 0) {
    const ph = (walked / STRIDE) * Math.PI * 2, sn = Math.sin(ph);
    evalPose[P.L_HIP] = evalPose[P.L_HIP]! + amp * 0.6 * sn;
    evalPose[P.R_HIP] = evalPose[P.R_HIP]! - amp * 0.6 * sn;
    evalPose[P.L_KNEE] = evalPose[P.L_KNEE]! + amp * 0.9 * Math.max(0, Math.sin(ph + 1.2));
    evalPose[P.R_KNEE] = evalPose[P.R_KNEE]! + amp * 0.9 * Math.max(0, -Math.sin(ph + 1.2));
    evalPose[P.L_FLEX] = evalPose[P.L_FLEX]! - amp * 0.35 * sn * (1 - w);
    evalPose[P.R_FLEX] = evalPose[P.R_FLEX]! + amp * 0.35 * sn * (1 - w);
    evalPose[P.AIR] = evalPose[P.AIR]! + amp * 0.05 * Math.abs(Math.cos(ph));
    evalPose[P.PONY] = evalPose[P.PONY]! + amp * 0.35 * Math.abs(sn);
  }
  // Breathing, a whole number of breaths a loop so the seam holds.
  if (script.duration > 0) {
    const breaths = Math.max(1, Math.round(script.duration / 3.6));
    evalPose[P.BEND] = evalPose[P.BEND]! + 0.018 * Math.sin((t / script.duration) * Math.PI * 2 * breaths + p * 1.7) * (1 - w);
  }
  evalPose[P.PONY] = evalPose[P.PONY]! + evalPose[P.AIR]! * 0.8;
  poseBones(evalPose, 0, x, z, yaw, script.looks[p]!, bones, at);
  if (places) { places[p * 3] = x; places[p * 3 + 1] = z; places[p * 3 + 2] = yaw; }
}

const held = new Float64Array(3);
/** Fill `frame` with the rally at time t (seconds, any value: the loop repeats). Allocates nothing. */
export function rallyAt(script: RallyScript, t: number, frame: RallyFrame): void {
  const d = script.duration;
  t = ((t % d) + d) % d;
  const holder = ballAt(script, t, frame.spin);
  if (holder >= 0) {
    // Held: pose the holder first (its action fully decides its facing) and read the ball from its hands.
    ballNow.fill(0);
    evaluate(script, holder, t, frame.bones, holder * BONES * 16, frame.places);
    contactPoint(TRACKS[KIND.carry], frame.bones, holder * BONES * 16, held);
    ballNow[0] = held[0]!; ballNow[1] = held[1]!; ballNow[2] = held[2]!;
  }
  for (let p = 0; p < PLAYERS; p++) if (p !== holder) evaluate(script, p, t, frame.bones, p * BONES * 16, frame.places);
  frame.ball[0] = ballNow[0]!; frame.ball[1] = ballNow[1]!; frame.ball[2] = ballNow[2]!;
  // The puffs: the latest few still in the air.
  frame.puffs.fill(-1);
  let n = 0;
  const puffs = script.puffs;
  for (let i = puffs.length - 1; i >= 0 && n < PUFFS; i--) {
    const age = t - puffs[i]!.t;
    if (age < 0 || age > PUFF_LIFE) continue;
    frame.puffs[n * 4] = puffs[i]!.x; frame.puffs[n * 4 + 1] = puffs[i]!.z; frame.puffs[n * 4 + 2] = age; frame.puffs[n * 4 + 3] = puffs[i]!.size;
    n++;
  }
}

/** Where the ball is at t, without posing anyone unless it is held (for tests and probes). */
export function ballPosition(script: RallyScript, t: number, frame: RallyFrame): Float64Array {
  rallyAt(script, t, frame);
  return frame.ball;
}

/** The track names and contact offsets, for tests. */
export const contactOffsetOf = (kind: Kind) => contactOffset.get(kind) ?? null;
