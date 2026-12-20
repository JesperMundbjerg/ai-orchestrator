import type { Rect } from "../building.ts";
import { WORLD } from "../regions/index.ts";
import { away, CHUNK, chunkAt, ground, hash, WATER } from "./land.ts";

export const MAX_ANIMALS = 12;
export const ANIMAL_RADIUS = 36;
export type Species = "deer" | "rabbit" | "duck" | "bird";
export interface Animal { id: string; kind: Species; x: number; z: number; y: number; yaw: number; homeX: number; homeZ: number; phase: number; fleeing: boolean; speed?: number; gait?: number; alt?: number; roll?: number }
/** Local candidates only. No global animal history; revisiting regenerates the same population. */
export function populate(previous: Animal[], x: number, z: number, office: Rect): Animal[] {
  const [cx, cz] = chunkAt(x, z), candidates: Animal[] = [];
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) for (let i = 0; i < 4; i++) {
    const gx = cx + dx, gz = cz + dz, id = `${gx},${gz}:${i}`;
    const px = (gx + hash(gx, gz, 400 + i * 3)) * CHUNK, pz = (gz + hash(gx, gz, 401 + i * 3)) * CHUNK;
    if (Math.hypot(px - x, pz - z) > ANIMAL_RADIUS - 5 || away(office, px, pz) < 8) continue;
    const y = ground(px, pz, office);
    const kind: Species = i === 3 ? "bird" : y < WATER - 0.15 ? "duck" : i % 2 ? "rabbit" : "deer";
    // A region may keep deer and rabbits out (Terrain.grazers): none is placed there.
    if ((kind === "deer" || kind === "rabbit") && !WORLD.grazers(kind, px, pz)) continue;
    const old = previous.find((a) => a.id === id);
    const a = old ?? { id, kind, x: px, z: pz, y, yaw: 0, homeX: px, homeZ: pz, phase: hash(gx, gz, 402 + i * 3) * 6.28, fleeing: false };
    if (Math.hypot(a.x - x, a.z - z) < ANIMAL_RADIUS) candidates.push(a);
  }
  return candidates.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z)).slice(0, MAX_ANIMALS);
}
/** A few animals alone move at the still rate. Never calls the pacer's moved/ambled hooks. */
export function stepAnimals(animals: Animal[], x: number, z: number, dt: number, office: Rect): void {
  const step = Math.min(dt, 0.22);
  for (const a of animals) {
    a.phase += step;
    if (a.kind === "bird") { flyBird(a, x, z, step, office); continue; }
    const distance = Math.hypot(a.x - x, a.z - z);
    a.fleeing = distance < (a.kind === "deer" ? 7 : 4);
    const angle = a.fleeing ? Math.atan2(a.x - x, a.z - z) : Math.atan2(a.homeX + Math.sin(a.phase * 0.3) * 4 - a.x, a.homeZ + Math.cos(a.phase * 0.3) * 4 - a.z);
    const speed = a.fleeing ? (a.kind === "duck" ? 1.3 : 3.8) : 0.45;
    const nx = a.x + Math.sin(angle) * speed * step, nz = a.z + Math.cos(angle) * speed * step, h = ground(nx, nz, office);
    const habitat = a.kind === "duck" ? h < WATER - 0.08 : h > WATER + 0.12 && WORLD.grazers(a.kind, nx, nz);
    a.speed = habitat && away(office, nx, nz) > 6 ? speed : 0;
    if (a.speed) { a.x = nx; a.z = nz; }
    // Distance, not wall-clock time: blocked animals plant their feet; fleeing speeds the cycle.
    const cadence = Math.min(a.speed * (a.kind === "deer" ? 5 : a.kind === "rabbit" ? 14 : 9), a.kind === "rabbit" ? 28 : 24);
    a.gait = ((a.gait ?? a.phase) + step * cadence) % (Math.PI * 2);
    a.yaw = angle;
    a.y = a.kind === "duck" ? WATER : ground(a.x, a.z, office);
  }
}

/** Birds fly: a heading that turns at a limited rate (a bird moves along it, it never snaps to a bearing), a
 * loiter target led a few seconds ahead round the home circle (the old target moved at 1.2 m/s and the bird at
 * 1.8, so it caught the target and its bearing flipped every frame), flight that stops fleeing only well
 * beyond where it began, a roll into the turn, and a height that eases. */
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
  const height = ground(a.x, a.z, office) + 5 + Math.sin(a.phase) * 0.6;
  a.alt = a.alt === undefined ? height : a.alt + Math.max(-BIRD_CLIMB * step, Math.min(BIRD_CLIMB * step, (height - a.alt) * Math.min(1, step * 2)));
  a.y = a.alt;
}
