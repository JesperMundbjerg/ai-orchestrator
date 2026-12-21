// The mountain's moose (docs/WILDS.md, "Moose"): where they may stand, the few that live here, and
// what they move away from. Pure; Ski.tsx steps them with the wilds' cervid motion (animals.ts
// stepCervid) and draws them with the shared herd (wilds/herd.ts, models/moose.glb).
import type { Rect } from "../../building.ts";
import { lodOf, stepCervid, type Animal } from "../../wilds/animals.ts";
import { ground } from "../../wilds/land.ts";
import { WORLD } from "../index.ts";
import { BOTTOM, PISTE_HALF_WIDTH, TOP, apronWeight, offPisteWeight, rise, runDistance } from "./mountain.ts";
import { POSE, SPAN, type Placement } from "./ski.ts";

/** The forested lower slopes up to the tree line: this much above the meadow, and no higher. */
export const MOOSE_LOW = 4, MOOSE_HIGH = 62;
/** Clear of the groomed run's edge, the lift's towers and the bottom station's queue by these margins (m). */
export const RUN_CLEAR = PISTE_HALF_WIDTH + 6, TOWER_CLEAR = 4, QUEUE_CLEAR = 48;
/**
 * The homes lie this far from the lift line on the run's side: the strip a rider on a chair looks down on
 * (the chair's view spans about 20 m on the run's side to 5 m beyond the cable) and a skier on the run sees
 * beside the piste. The chairs pass over them at 4 m and more, above a bull's antlers.
 */
export const HOME_SIDE = 7, HOME_SIDE_MOST = 12;
/** How many live here, how many are drawn at once (the nearest), and how far off they are drawn. */
export const MOOSE_HOMES = 5, MOOSE_SHOWN = 4, MOOSE_SEEN = 190;
/**
 * Over how many metres short of MOOSE_SEEN a moose dissolves out, and over how many metres the last
 * of the shown dissolves out as the nearest of those not shown draws level with it (riding up the lift
 * the two trade places mid-ride, about 50 m off): so none pops in or out, at the edge or in the swap.
 */
export const MOOSE_FADE = 20, MOOSE_SWAP = 12;
/**
 * How much of each shown moose is drawn (0..1), for the indices shownMoose gave (nearest first),
 * written to `out`: all of it but within MOOSE_FADE of MOOSE_SEEN and, for the last of MOOSE_SHOWN,
 * within MOOSE_SWAP of the next nearest's distance (none of it when they are level).
 */
export function mooseShows(moose: readonly Animal[], shown: readonly number[], x: number, z: number, out: number[] = []): number[] {
  out.length = 0;
  const d = (a: Animal) => Math.hypot(a.x - x, a.z - z);
  let next = MOOSE_SEEN;
  if (shown.length === MOOSE_SHOWN) for (let i = 0; i < moose.length; i++) if (!shown.includes(i)) next = Math.min(next, d(moose[i]!));
  shown.forEach((i, k) => {
    const far = d(moose[i]!), edge = Math.max(0, Math.min(1, (MOOSE_SEEN - far) / MOOSE_FADE));
    out.push(k === MOOSE_SHOWN - 1 ? Math.min(edge, Math.max(0, Math.min(1, (next - far) / MOOSE_SWAP))) : edge);
  });
  return out;
}

/** Every region but this one: their grazer rules (the beach keeps all of them off) hold for moose too. */
const OTHERS = WORLD.regions.filter((r) => r.id !== "mountain");
/**
 * Where a moose may stand or step: the lower slopes and the tree line, never the run, the off-piste,
 * the lift's towers or the queue, nor anywhere another region keeps deer off (WORLD.grazers: the beach).
 * Under the cable is theirs, as on real ski hills: the chairs pass well above them.
 * The mountain's own rule, keeping deer off the massif for the moose, is left out here.
 */
export function mooseGround(x: number, z: number): boolean {
  const r = rise(x, z);
  return WORLD.grazers("deer", x, z, OTHERS) && r > MOOSE_LOW && r < MOOSE_HIGH && runDistance(x, z) >= RUN_CLEAR && towerDistance(x, z) >= TOWER_CLEAR
    && apronWeight(x, z) <= 0 && offPisteWeight(x, z) <= 0 && Math.hypot(x - BOTTOM.x, z - BOTTOM.z) >= QUEUE_CLEAR;
}

const LINE = Math.hypot(TOP.x - BOTTOM.x, TOP.z - BOTTOM.z), UX = (TOP.x - BOTTOM.x) / LINE, UZ = (TOP.z - BOTTOM.z) / LINE;
/** The towers' plan positions, as ski.ts spaces them (SkiArea.supports, stations included). */
const SPANS = Math.max(1, Math.round(LINE / SPAN));
const TOWERS = Array.from({ length: SPANS + 1 }, (_, i) => {
  const along = (LINE * i) / SPANS;
  return [BOTTOM.x + UX * along, BOTTOM.z + UZ * along] as const;
});
/** Plan distance to the nearest of the lift's towers or stations. */
export function towerDistance(x: number, z: number): number {
  let best = Infinity;
  for (const [tx, tz] of TOWERS) best = Math.min(best, Math.hypot(x - tx, z - tz));
  return best;
}
/** A plan point `up` metres along the lift line from the bottom station and `side` metres off it (+ towards the run). */
export function besideLift(up: number, side: number): { x: number; z: number } {
  return { x: BOTTOM.x + UX * up + UZ * side, z: BOTTOM.z + UZ * up - UX * side };
}
/** Metres off the lift line of a plan point, + towards the run (the inverse of besideLift's side). */
export function liftSide(x: number, z: number): number {
  return (x - BOTTOM.x) * UZ - (z - BOTTOM.z) * UX;
}
/**
 * The homes: up the lift line, between it and the run, every 26 m from 50 m up to the tree line, each
 * the spot on moose ground nearest HOME_SIDE off the line (within HOME_SIDE_MOST) and clear of the
 * towers; so a rider on a chair looks down on one or two at a time and a skier passes them beside the
 * piste. Bulls and cows alternate; sizes vary a little. The same every run.
 */
export function mooseHomes(): Animal[] {
  const out: Animal[] = [];
  for (let i = 0; i < MOOSE_HOMES; i++) {
    const up = 50 + i * 26;
    for (let k = 0; k <= (HOME_SIDE_MOST - 3) * 2; k++) {
      const side = HOME_SIDE + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 0.5;
      if (side < 3 || side > HOME_SIDE_MOST) continue;
      const { x, z } = besideLift(up, side);
      if (!mooseGround(x, z) || towerDistance(x, z) < TOWER_CLEAR + 3) continue;
      const male = i % 2 === 0, pick = ((Math.sin((i + 1) * 91.7) * 43758.5453) % 1 + 1) % 1;
      out.push({ id: `moose:${i}`, kind: "moose", x, z, y: 0, yaw: pick * 6.28, homeX: x, homeZ: z, phase: pick * 54, fleeing: false,
        male, scale: (male ? 1.04 : 0.92) + pick * 0.08, clip: "stand", t: 0 });
      break;
    }
  }
  return out;
}

/** The nearest of these (x, z pairs) to a point, written to `out`: what a moose watches (far off when there are none). */
export function nearest(x: number, z: number, threats: readonly number[], out: number[] = [0, 0]): number[] {
  let best = Infinity;
  out[0] = out[1] = 1e9;
  for (let i = 0; i < threats.length; i += 2) {
    const d = Math.hypot(threats[i]! - x, threats[i + 1]! - z);
    if (d < best) { best = d; out[0] = threats[i]!; out[1] = threats[i + 1]!; }
  }
  return out;
}

/**
 * What the moose move away from, as x, z pairs written to `out`: the eagle on foot or on skis, and
 * skiers on the snow. Not the eagle riding a chair, nor skiers on the chairs: they pass overhead.
 */
export function mooseThreats(eagle: { x: number; z: number }, eagleRiding: boolean, skiers: readonly Placement[], out: number[] = []): number[] {
  out.length = 0;
  if (!eagleRiding) out.push(eagle.x, eagle.z);
  for (const p of skiers) if (p.kind !== POSE.sit) out.push(p.x, p.z);
  return out;
}

const watched = [0, 0], onGround = (nx: number, nz: number) => mooseGround(nx, nz);
/** One step for every moose: each moves away from the nearest threat (the eagle, a skier), and stays on moose ground. */
export function stepMoose(moose: Animal[], threats: readonly number[], step: number, office: Rect): void {
  const dt = Math.min(step, 0.22);
  for (const a of moose) {
    nearest(a.x, a.z, threats, watched);
    stepCervid(a, "moose", watched[0]!, watched[1]!, dt, office, onGround);
  }
}

/** Indices of the moose to draw, nearest first, written to `out`: within MOOSE_SEEN of the view, at most MOOSE_SHOWN. */
export function shownMoose(moose: readonly Animal[], x: number, z: number, out: number[] = []): number[] {
  out.length = 0;
  const d = (i: number) => Math.hypot(moose[i]!.x - x, moose[i]!.z - z);
  for (let i = 0; i < moose.length; i++) {
    if (d(i) >= MOOSE_SEEN) continue;
    let k = out.length;
    while (k > 0 && d(out[k - 1]!) > d(i)) k--;
    if (k >= MOOSE_SHOWN) continue;
    for (let j = Math.min(out.length, MOOSE_SHOWN - 1); j > k; j--) out[j] = out[j - 1]!;
    out[k] = i;
  }
  return out;
}

/**
 * A moose nearer than this is drawn from the near model, the others from the far one; each keeps the
 * model it has across lodOf's band, and at most MOOSE_NEAR_MOST are near, those already near first
 * (nearMoose), so two never trade models as their order changes. With the homes 26 m apart up the
 * lift, a third is never this near while two are, so riding up each swaps to the near model once, at
 * about 23 m (at 40 m, the third waited for a place and swapped as close as 8 m).
 */
export const MOOSE_NEAR = 26, MOOSE_NEAR_MOST = 2;

/** Each shown moose's level of detail (indices into `moose`, nearest first, as shownMoose gives them), stored on it as `lod`. */
export function nearMoose(moose: readonly Animal[], shown: readonly number[], x: number, z: number): void {
  let near = 0;
  const want = shown.map((i) => { const a = moose[i]!; return lodOf(a.lod, Math.hypot(a.x - x, a.z - z), MOOSE_NEAR); });
  // Those already near keep their place; then the nearest of the rest, while there is room.
  for (const held of [true, false]) shown.forEach((i, k) => {
    const a = moose[i]!;
    if (want[k] !== 0 || (a.lod === 0) !== held) return;
    if (near < MOOSE_NEAR_MOST) { near++; want[k] = -1; }
  });
  shown.forEach((i, k) => { moose[i]!.lod = want[k] === -1 ? 0 : 1; });
}

/** Their heights on first placement (ground needs the office, which homes do not). */
export function settle(moose: Animal[], office: Rect): Animal[] {
  for (const a of moose) a.y = ground(a.x, a.z, office);
  return moose;
}
