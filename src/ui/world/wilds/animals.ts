import type { Rect } from "../building.ts";
import { WORLD } from "../regions/index.ts";
import { away, CHUNK, chunkAt, ground, hash, walkingHeight, WATER } from "./land.ts";
import type { Clip, Kind } from "./cervidGait.ts";
import { loopOf, strideOf } from "./cervidRig.ts";

export const MAX_ANIMALS = 12;
export const ANIMAL_RADIUS = 36;
/**
 * An animal joining the drawn few dissolves in over this many seconds, and one past ANIMAL_RADIUS
 * dissolves out as long before it is dropped (herd.ts draws the dissolve): the population's edge,
 * which a moving view (a chair on the lift, a walk) keeps passing, never pops an animal in or out.
 */
export const APPEAR = 0.8;
/** However it is fading, an animal this far from the view is dropped at once (a teleport). */
export const ANIMAL_KEEP = ANIMAL_RADIUS + 24;
export type Species = "deer" | "rabbit" | "duck" | "bird";
export interface Animal {
  /** "moose" only on the mountain (regions/mountain/moose.ts), which places, steps and draws its own. */
  id: string; kind: Species | "moose"; x: number; z: number; y: number; yaw: number; homeX: number; homeZ: number; phase: number; fleeing: boolean; speed?: number; gait?: number; alt?: number; roll?: number;
  /** Deer, moose and rabbits (herd.ts draws them): the clip, its phase (0..1), the clip fading out and how much of it is left. */
  clip?: Clip; t?: number; from?: Clip; fromT?: number; fade?: number;
  /** Deer, moose and rabbits: nose-up pitch to the ground's slope, a stag (antlers) or not, and its size. */
  pitch?: number; male?: boolean; scale?: number;
  /** How much of it is drawn (0..1): dissolving in as it joins the population, out as it leaves (APPEAR). Unset is all of it. */
  show?: number;
  /** The level of detail it was last drawn with (lodOf), so it swaps model once, not back and forth at the boundary. */
  lod?: number;
}

/** Shoulder heights of the models at scale 1 (test/cervid-model.test.ts holds the GLBs to them). */
/**
 * Rabbits are drawn this many times their model's life size (models/rabbit.glb, a 0.37 m European rabbit):
 * about the low-poly stand-in's body (0.5 m tall, ears 0.9 m), which the founder saw from the chase camera.
 * At life size they read as dots from there. Proportions stay the model's; stride and pitch scale with it.
 */
export const RABBIT_SIZE = 1.8;
export const SHOULDER: Readonly<Record<Kind, number>> = { deer: 1.13, moose: 1.86, rabbit: 0.175 };
/** Per species: walking and fleeing speeds (m/s), how close a walker may come before it flees and how far it then runs, turn rate (rad/s), body length (m, for the slope). */
export const CERVID: Readonly<Record<Kind, { walk: number; run: number; near: number; far: number; turn: number; length: number }>> = {
  deer: { walk: 0.9, run: 6.5, near: 8, far: 15, turn: 2.4, length: 1.0 },
  moose: { walk: 1.1, run: 4.5, near: 10, far: 18, turn: 1.6, length: 1.6 },
  rabbit: { walk: 0.55, run: 6, near: 5, far: 14, turn: 4, length: 0.3 },
};
/** An idle cervid's bouts, a cycle of BOUT seconds: walking, then grazing, then standing alert. */
export const BOUT = 18, BOUT_WALK = 6, BOUT_GRAZE = 14;
/** A rabbit's: a few hops, a long nibble, then sitting up to look about and wash (rabbitGait.ts's 8 s). */
export const RABBIT_BOUT = 20, RABBIT_BOUT_HOP = 3, RABBIT_BOUT_NIBBLE = 12;
/** A fleeing rabbit zigzags: so far either side of straight away (rad), switching this often (s). */
export const ZIGZAG = 0.5, ZIGZAG_EVERY = 0.7;
/** The turns a fleeing cervid tries, in order, when straight on leaves its ground. */
const VEER = [0.7, -0.7, 1.4, -1.4, 2.1, -2.1];
/** Seconds a clip takes to fade into the next. */
export const FADE = 0.35;
/**
 * Local candidates only. No global animal history; revisiting regenerates the same population.
 * Animals already here keep their place (and their state) ahead of newcomers, the nearest first:
 * those within ANIMAL_RADIUS, and those still dissolving out beyond it (fade). A newcomer starts
 * unseen and dissolves in, unless the view has none yet (just arrived, or a teleport).
 */
export function populate(previous: Animal[], x: number, z: number, office: Rect): Animal[] {
  const [cx, cz] = chunkAt(x, z), candidates: Animal[] = [];
  const far = (a: Animal) => Math.hypot(a.x - x, a.z - z);
  const kept = previous.filter((a) => far(a) < ANIMAL_RADIUS || ((a.show ?? 0) > 0 && far(a) < ANIMAL_KEEP)).sort((a, b) => far(a) - far(b)).slice(0, MAX_ANIMALS);
  const fresh = kept.length === 0;
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) for (let i = 0; i < 4; i++) {
    const gx = cx + dx, gz = cz + dz, id = `${gx},${gz}:${i}`;
    const px = (gx + hash(gx, gz, 400 + i * 3)) * CHUNK, pz = (gz + hash(gx, gz, 401 + i * 3)) * CHUNK;
    if (Math.hypot(px - x, pz - z) > ANIMAL_RADIUS - 5 || away(office, px, pz) < 8) continue;
    const y = ground(px, pz, office);
    const kind: Species = i === 3 ? "bird" : y < WATER - 0.15 ? "duck" : i % 2 ? "rabbit" : "deer";
    // A region may keep deer and rabbits out (Terrain.grazers): none is placed there.
    if ((kind === "deer" || kind === "rabbit") && !WORLD.grazers(kind, px, pz)) continue;
    if (kept.some((a) => a.id === id)) continue;
    const a: Animal = { id, kind, x: px, z: pz, y, yaw: hash(gx, gz, 403 + i * 3) * 6.28, homeX: px, homeZ: pz, phase: hash(gx, gz, 402 + i * 3) * BOUT * 3, fleeing: false, show: fresh ? 1 : 0 };
    if (kind === "deer") { const m = hash(gx, gz, 404 + i * 3); a.male = m < 0.35; a.scale = (a.male ? 1.1 : 0.96) + m * 0.1; a.clip = "stand"; a.t = 0; }
    if (kind === "rabbit") { a.scale = RABBIT_SIZE * (0.95 + hash(gx, gz, 404 + i * 3) * 0.2); a.clip = "graze"; a.t = 0; }
    candidates.push(a);
  }
  candidates.sort((a, b) => far(a) - far(b));
  return [...kept, ...candidates.slice(0, MAX_ANIMALS - kept.length)].sort((a, b) => far(a) - far(b));
}

/**
 * The population over `dt` seconds of the view at (x, z): each animal within ANIMAL_RADIUS dissolves
 * in (APPEAR), each beyond it dissolves out and is dropped once gone (or at once past ANIMAL_KEEP).
 * Returns those left, nearest first.
 */
export function fade(animals: Animal[], x: number, z: number, dt: number): Animal[] {
  const out: Animal[] = [];
  for (const a of animals) {
    const d = Math.hypot(a.x - x, a.z - z), show = a.show ?? 1;
    a.show = d < ANIMAL_RADIUS ? Math.min(1, show + dt / APPEAR) : Math.max(0, show - dt / APPEAR);
    if (d < ANIMAL_KEEP && (d < ANIMAL_RADIUS || a.show > 0)) out.push(a);
  }
  return out.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
}

/** Metres past a level of detail's boundary an animal must go before it swaps model back. */
export const LOD_BAND = 3;
/** The level of detail (0 near, 1 far) for an animal `d` metres off that was last drawn with `last`: near within `near`, far beyond it, held across a LOD_BAND either side. */
export function lodOf(last: number | undefined, d: number, near: number): number {
  if (last === 0) return d < near + LOD_BAND ? 0 : 1;
  if (last === 1) return d < near - LOD_BAND ? 0 : 1;
  return d < near ? 0 : 1;
}
/** A few animals alone move at the still rate. Deer and rabbits step as cervids (stepCervid). Never calls the pacer's moved/ambled hooks. */
export function stepAnimals(animals: Animal[], x: number, z: number, dt: number, office: Rect): void {
  const step = Math.min(dt, 0.22);
  for (const a of animals) {
    if (a.kind === "deer" || a.kind === "moose" || a.kind === "rabbit") { stepCervid(a, a.kind, x, z, step, office); continue; }
    a.phase += step;
    if (a.kind === "bird") { flyBird(a, x, z, step, office); continue; }
    // Ducks: paddling round home, away from a walker who comes near.
    const distance = Math.hypot(a.x - x, a.z - z);
    a.fleeing = distance < 4;
    const angle = a.fleeing ? Math.atan2(a.x - x, a.z - z) : Math.atan2(a.homeX + Math.sin(a.phase * 0.3) * 4 - a.x, a.homeZ + Math.cos(a.phase * 0.3) * 4 - a.z);
    const speed = a.fleeing ? 1.3 : 0.45;
    const nx = a.x + Math.sin(angle) * speed * step, nz = a.z + Math.cos(angle) * speed * step, h = ground(nx, nz, office);
    a.speed = h < WATER - 0.08 && away(office, nx, nz) > 6 ? speed : 0;
    if (a.speed) { a.x = nx; a.z = nz; }
    // Distance, not wall-clock time: blocked animals plant their feet; fleeing speeds the cycle.
    a.gait = ((a.gait ?? a.phase) + step * Math.min(a.speed * 9, 24)) % (Math.PI * 2);
    a.yaw = angle;
    a.y = WATER;
  }
}

/** Birds fly: a heading that turns at a limited rate (a bird moves along it, it never snaps to a bearing), a
 * loiter target led a few seconds ahead round the home circle (the old target moved at 1.2 m/s and the bird at
 * 1.8, so it caught the target and its bearing flipped every frame), flight that stops fleeing only well
 * beyond where it began, a roll into the turn, and a height that eases. */
/** The least a flying bird keeps above the ground or the water's surface (m). */
export const BIRD_CLEAR = 0.5;
export const BIRD_TURN = 1.2, BIRD_FLEE_TURN = 2.6, BIRD_LEAD = 3.5, BIRD_ALARM = 4, BIRD_CALM = 9, BIRD_CLIMB = 1.5, BIRD_BANK = 0.4, BIRD_BANK_MAX = 0.6;
function flyBird(a: Animal, x: number, z: number, step: number, office: Rect): void {
  a.fleeing = Math.hypot(a.x - x, a.z - z) < (a.fleeing ? BIRD_CALM : BIRD_ALARM);
  const lead = (a.phase + BIRD_LEAD) * 0.3;
  const want = a.fleeing ? Math.atan2(a.x - x, a.z - z) : Math.atan2(a.homeX + Math.sin(lead) * 4 - a.x, a.homeZ + Math.cos(lead) * 4 - a.z);
  const gap = Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw)), limit = (a.fleeing ? BIRD_FLEE_TURN : BIRD_TURN) * step;
  const turn = Math.max(-limit, Math.min(limit, gap));
  a.yaw += turn;
  // Bank into the turn (yaw grows turning left, the left wing, +x, goes down: negative roll about the heading), eased.
  const bank = -Math.max(-BIRD_BANK_MAX, Math.min(BIRD_BANK_MAX, (turn / step) * BIRD_BANK));
  a.roll = (a.roll ?? 0) + (bank - (a.roll ?? 0)) * Math.min(1, step * 2.5);
  const speed = a.fleeing ? 3.8 : 1.8;
  const nx = a.x + Math.sin(a.yaw) * speed * step, nz = a.z + Math.cos(a.yaw) * speed * step;
  a.speed = away(office, nx, nz) > 6 ? speed : 0;
  if (a.speed) { a.x = nx; a.z = nz; }
  a.gait = ((a.gait ?? a.phase) + step * Math.min(a.speed * 9, 24)) % (Math.PI * 2);
  // Above the ground or the water's surface, whichever is higher: lake beds and the beach sea's
  // seabed lie far below the one surface (WATER), and a height taken from the bed flew the bird
  // under the water (4.4 m under, over the reef). Never below the surface, whatever the easing does.
  const below = walkingHeight(a.x, a.z, office);
  const height = below + 5 + Math.sin(a.phase) * 0.6;
  a.alt = a.alt === undefined ? height : a.alt + Math.max(-BIRD_CLIMB * step, Math.min(BIRD_CLIMB * step, (height - a.alt) * Math.min(1, step * 2)));
  a.alt = Math.max(a.alt, below + BIRD_CLEAR);
  a.y = a.alt;
}

const turnToward = (from: number, to: number, most: number) => {
  const d = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + Math.max(-most, Math.min(most, d));
};
/** Which idle bout a cervid (or a rabbit) is in at its own time `phase`. */
export const bout = (phase: number, kind: Kind = "deer"): "walk" | "graze" | "stand" => {
  const [cycle, walk, graze] = kind === "rabbit" ? [RABBIT_BOUT, RABBIT_BOUT_HOP, RABBIT_BOUT_NIBBLE] : [BOUT, BOUT_WALK, BOUT_GRAZE];
  const b = ((phase % cycle) + cycle) % cycle;
  return b < walk ? "walk" : b < graze ? "graze" : "stand";
};
/** How much the ground rises (nose up, rad) along a heading over a body length. */
export function slopeAt(x: number, z: number, yaw: number, length: number, office: Rect): number {
  const dx = Math.sin(yaw) * length / 2, dz = Math.cos(yaw) * length / 2;
  return Math.atan2(ground(x + dx, z + dz, office) - ground(x - dx, z - dz, office), length);
}

/**
 * A deer (or moose, or rabbit): wanders in bouts (walk, graze head down, stand alert), turns at a
 * bounded rate, flees a walker who comes within `near` at a gallop (a moose at its trot, a rabbit
 * bounding in a zigzag) until `far` away, and stands its ground, feet planted, where its habitat
 * ends. Its clip's phase advances by distance walked (by time when still), and a changed clip fades
 * in over FADE seconds. A rabbit hops for its walk, nibbles for its graze and sits up for its stand.
 */
export function stepCervid(a: Animal, kind: Kind, x: number, z: number, step: number, office: Rect, habitat = (nx: number, nz: number, h: number) => h > WATER + 0.12 && away(office, nx, nz) > 6 && WORLD.grazers(kind === "moose" ? "deer" : kind, nx, nz)): void {
  const c = CERVID[kind], scale = a.scale ?? 1;
  a.phase += step;
  const distance = Math.hypot(a.x - x, a.z - z);
  a.fleeing = distance < c.near || (a.fleeing && distance < c.far);
  const idle = bout(a.phase, kind);
  const zigzag = kind === "rabbit" && a.fleeing ? ZIGZAG * (Math.floor(a.phase / ZIGZAG_EVERY) % 2 ? 1 : -1) : 0;
  const wanted = a.fleeing ? Math.atan2(a.x - x, a.z - z) + zigzag
    : Math.atan2(a.homeX + Math.sin(a.phase * 0.21) * 5 - a.x, a.homeZ + Math.cos(a.phase * 0.21) * 5 - a.z);
  const pace = a.fleeing ? c.run : idle === "walk" ? c.walk : 0;
  a.yaw = turnToward(a.yaw, wanted, c.turn * (a.fleeing ? 1.6 : 1) * step);
  let nx = a.x + Math.sin(a.yaw) * pace * step, nz = a.z + Math.cos(a.yaw) * pace * step;
  a.speed = pace > 0 && habitat(nx, nz, ground(nx, nz, office)) ? pace : 0;
  // Fleeing into the edge of its ground, it veers along the edge rather than standing there.
  for (let i = 0; a.fleeing && pace > 0 && !a.speed && i < VEER.length; i++) {
    const yaw = a.yaw + VEER[i]!, vx = a.x + Math.sin(yaw) * pace * step, vz = a.z + Math.cos(yaw) * pace * step;
    if (habitat(vx, vz, ground(vx, vz, office))) { a.yaw = turnToward(a.yaw, yaw, c.turn * 1.6 * step); nx = vx; nz = vz; a.speed = pace; }
  }
  // Walking into the edge, it turns along it, stepping round on the spot, and walks on once it faces
  // a way that stays on its ground (never sliding sideways), rather than stopping and starting at the
  // edge from frame to frame.
  let pivot = false;
  for (let i = 0; !a.fleeing && pace > 0 && !a.speed && i < VEER.length; i++) {
    const yaw = a.yaw + VEER[i]!, tx = a.x + Math.sin(yaw) * pace * step, tz = a.z + Math.cos(yaw) * pace * step;
    if (!habitat(tx, tz, ground(tx, tz, office))) continue;
    a.yaw = turnToward(a.yaw, yaw, c.turn * step);
    const vx = a.x + Math.sin(a.yaw) * pace * step, vz = a.z + Math.cos(a.yaw) * pace * step;
    if (habitat(vx, vz, ground(vx, vz, office))) { nx = vx; nz = vz; a.speed = pace; } else pivot = true;
    break;
  }
  // Pivoting, its legs step at its walking pace.
  const moved = (pivot ? pace : a.speed) * step;
  if (a.speed) { a.x = nx; a.z = nz; }
  let clip: Clip = a.speed || pivot ? (a.fleeing ? "run" : "walk") : idle === "graze" && !a.fleeing ? "graze" : "stand";
  // Stopped by its ground's edge (not by its bout ending), it keeps the clip just begun until that has
  // faded in: a walk blocked for a frame never restarts its legs over and over. Moving off never waits.
  if (clip !== a.clip && a.clip && (a.fade ?? 0) > 0 && pace > 0 && !a.speed && !pivot) clip = a.clip;
  if (clip !== a.clip) { a.from = a.clip ?? clip; a.fromT = a.t ?? 0; a.fade = 1; a.clip = clip; a.t = 0; }
  a.fade = Math.max(0, (a.fade ?? 0) - step / FADE);
  const h = SHOULDER[kind] * scale;
  const advance = clip === "walk" || clip === "run" ? moved / strideOf(kind, clip, h) : step / loopOf(kind, clip);
  a.t = ((a.t ?? 0) + advance) % 1;
  // The stand-in (shapes.tsx) swings its legs by `gait` until the model is in.
  a.gait = clip === "walk" || clip === "run" ? a.t * Math.PI * 2 : 0;
  a.y = ground(a.x, a.z, office);
  a.pitch = slopeAt(a.x, a.z, a.yaw, c.length * scale, office);
}
