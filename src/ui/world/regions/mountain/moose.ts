// The mountain's moose (docs/WILDS.md, "Moose"): where they may stand, the few that live here, and
// what they move away from. Pure; Ski.tsx steps them with the wilds' cervid motion (animals.ts
// stepCervid) and draws them with the shared herd (wilds/herd.ts, models/moose.glb).
import type { Rect } from "../../building.ts";
import { stepCervid, type Animal } from "../../wilds/animals.ts";
import { ground } from "../../wilds/land.ts";
import { WORLD } from "../index.ts";
import { BOTTOM, PISTE_HALF_WIDTH, TOP, apronWeight, liftDistance, offPisteWeight, rise, runDistance } from "./mountain.ts";

/** The forested lower slopes up to the tree line: this much above the meadow, and no higher. */
export const MOOSE_LOW = 4, MOOSE_HIGH = 62;
/** Clear of the groomed run's edge, the lift line and the bottom station's queue by these margins (m). */
export const RUN_CLEAR = PISTE_HALF_WIDTH + 6, LIFT_CLEAR = 13, QUEUE_CLEAR = 48;
/** How many live here, how many are drawn at once (the nearest), and how far off they are drawn. */
export const MOOSE_HOMES = 6, MOOSE_SHOWN = 4, MOOSE_SEEN = 190;

/** Every region but this one: their grazer rules (the beach keeps all of them off) hold for moose too. */
const OTHERS = WORLD.regions.filter((r) => r.id !== "mountain");
/**
 * Where a moose may stand or step: the lower slopes and the tree line, never the run, the off-piste,
 * the lift line or the queue, nor anywhere another region keeps deer off (WORLD.grazers: the beach).
 * The mountain's own rule, keeping deer off the massif for the moose, is left out here.
 */
export function mooseGround(x: number, z: number): boolean {
  const r = rise(x, z);
  return WORLD.grazers("deer", x, z, OTHERS) && r > MOOSE_LOW && r < MOOSE_HIGH && runDistance(x, z) >= RUN_CLEAR && liftDistance(x, z) >= LIFT_CLEAR
    && apronWeight(x, z) <= 0 && offPisteWeight(x, z) <= 0 && Math.hypot(x - BOTTOM.x, z - BOTTOM.z) >= QUEUE_CLEAR;
}

const LINE = Math.hypot(TOP.x - BOTTOM.x, TOP.z - BOTTOM.z), UX = (TOP.x - BOTTOM.x) / LINE, UZ = (TOP.z - BOTTOM.z) / LINE;
/**
 * The homes: up the lift line on its far side from the run (the run's side is off-piste, and beyond it
 * the fog), nearer and farther in turn, each the first spot on moose ground stepping out from 20 m;
 * so riders on the lift and skiers on the run see one or two at a time, inside the 112 m fog.
 * Bulls and cows alternate; sizes vary a little. The same every run.
 */
export function mooseHomes(): Animal[] {
  const out: Animal[] = [];
  for (let i = 0; i < MOOSE_HOMES; i++) {
    const up = 50 + i * 36, side = -1, from = i % 2 ? 34 : 20;
    for (let o = from; o <= from + 40; o += 2) {
      const x = BOTTOM.x + UX * up + UZ * o * side, z = BOTTOM.z + UZ * up - UX * o * side;
      if (!mooseGround(x, z)) continue;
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

/** Their heights on first placement (ground needs the office, which homes do not). */
export function settle(moose: Animal[], office: Rect): Animal[] {
  for (const a of moose) a.y = ground(a.x, a.z, office);
  return moose;
}
