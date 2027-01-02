// Things that give light of their own: a plant, a crystal, a jellyfish, a lure. Each lights the rock
// and the water round it a little. The shader takes the few that matter to the eye; which ones is
// worked out here, so that one never appears or vanishes: the weakest kept is always already at
// nothing when another takes its place. Pure.
import type { P3 } from "./state.ts";

/** A soft light: its middle, its colour (linear, 1 a strong plant) and how far it reaches (metres). Move it or dim it in place. */
export interface Glow { at: P3; color: readonly [number, number, number] | number[]; reach: number }

/** Glow points the shader lights with at once. */
export const GLOWS = 8;

/** One chosen glow and how much of it is let through (1, easing to 0 as it is about to be replaced). */
export interface Chosen { glow: Glow; weight: number; score: number }

const all = new Set<Glow>();
/** The glows in the water now. A world adds its own as it comes in and takes them out as it leaves. */
export const glows = {
  add(g: Glow): Glow { all.add(g); return g; },
  remove(g: Glow): void { all.delete(g); },
  get size() { return all.size; },
  all: all as ReadonlySet<Glow>,
};

const strength = (g: Glow) => Math.max(g.color[0]!, g.color[1]!, g.color[2]!) * g.reach;
/** How much a glow matters to this eye: its strength over its distance. */
export const scoreOf = (g: Glow, eye: P3) => strength(g) / (2 + Math.hypot(g.at.x - eye.x, g.at.y - eye.y, g.at.z - eye.z));

const pool: Chosen[] = [];
/** The glows to light with from `eye`, strongest first, into `out` (at most GLOWS, reused objects). */
export function chooseGlows(eye: P3, out: Chosen[], from: Iterable<Glow> = all): Chosen[] {
  let n = 0;
  const top = pool;
  for (const g of from) {
    const score = scoreOf(g, eye);
    if (score <= 0) continue;
    if (n > GLOWS && score <= top[GLOWS]!.score) continue;
    let i = Math.min(n, GLOWS);
    const spare = top[i] ?? { glow: g, weight: 0, score: 0 };
    while (i > 0 && top[i - 1]!.score < score) { top[i] = top[i - 1]!; i--; }
    top[i] = spare; spare.glow = g; spare.score = score;
    if (n <= GLOWS) n++;
  }
  // The first one left out sets the floor: anything close above it is on its way out.
  const floor = n > GLOWS ? top[GLOWS]!.score : 0;
  out.length = 0;
  for (let i = 0; i < Math.min(n, GLOWS); i++) {
    const c = top[i]!;
    c.weight = floor > 0 ? Math.min(1, (c.score / floor - 1) / 0.35) : 1;
    out.push(c);
  }
  return out;
}
