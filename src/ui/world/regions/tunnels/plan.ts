// What stands, hangs and grows in the tunnels, and where: every passage has a character of its own, so
// that a swimmer knows which one this is; every mouth a rim that is easy to find; and every fork its
// signs. Pure and always the same: it reads the caves (deep/network.ts) and a seed, nothing else.
import { distance, gradient, LINES, MOUTHS, rim as heap, ROOMS, WORLD_IDS, type Line, type Mouth, type Point, type WorldId } from "../deep/network.ts";
import { nodesApart } from "../deep/route.ts";
import { ground } from "../../wilds/land.ts";

/** What a passage is like. */
export type Character = "roots" | "ruins" | "crystal" | "coral" | "lights" | "bones" | "iron";
/** Each passage's character, and what it turns into towards its far end where that is another. */
export const CHARACTER: Record<string, readonly [Character, Character?]> = {
  "pond-shaft": ["roots"], "east-shaft": ["roots"], "west-arm": ["roots"],
  balcony: ["roots", "ruins"], "north-gate": ["ruins"], "south-gate": ["roots", "ruins"],
  "glow-north": ["crystal"], "glow-south": ["lights"], gallery: ["coral"],
  descent: ["bones"], plunge: ["bones"], "west-gate": ["iron"], undercroft: ["iron", "ruins"],
};
/** Where a way leads, as its signs say it. */
export type Goal = WorldId | "day";
/** Each goal's colour, by number in the shader's list (stuff.ts TINTS). */
export const TINT = { none: 0, violet: 1, aqua: 2, rose: 3, day: 4, atlantis: 5, "glow-cavern": 6, "the-deep": 7, warm: 8 } as const;

export interface Piece {
  kind: string;
  at: [number, number, number];
  /** Its own y and z axes in the world (unit, square to each other). */
  up: [number, number, number];
  ahead: [number, number, number];
  size: number;
  seed: number;
  tint: number;
}
export interface Light { at: Point; color: [number, number, number]; reach: number }
/** Somewhere for fish: a middle with free water round it, the way the tunnel goes, and how far they may stray along and across. */
export interface Shoal { at: [number, number, number]; along: [number, number, number]; long: number; wide: number; kind: "fish-a" | "fish-b"; many: number; seed: number }
export interface Plan { pieces: Piece[]; rims: Piece[]; lights: Light[]; shoals: Shoal[] }

type V = [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mixed = (a: V, b: V, t: number): V => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const ease = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const WORLD_UP: V = [0, 1, 0];

/** Seeded random numbers, 0 to 1. */
export function dice(text: string): () => number {
  let s = 2166136261;
  for (let i = 0; i < text.length; i++) s = Math.imul(s ^ text.charCodeAt(i), 16777619);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A place on a passage's line: its middle, the way on, its radius. */
export function onWay(line: Line, s: number): { at: V; way: V; r: number } {
  const a = line.along, n = a.length;
  let i = 0, j = n - 1;
  while (j - i > 1) { const m = (i + j) >> 1; if (a[m]! <= s) i = m; else j = m; }
  const t = Math.max(0, Math.min(1, (s - a[i]!) / (a[i + 1]! - a[i]! || 1))), p = line.at, k = i * 4;
  const from: V = [p[k]!, p[k + 1]!, p[k + 2]!], to: V = [p[k + 4]!, p[k + 5]!, p[k + 6]!];
  // The way on, smoothed over its neighbours so that a ring does not stand askew at a joint.
  const b = Math.max(0, i - 1) * 4, c = Math.min(n - 1, i + 2) * 4;
  return { at: mixed(from, to, t), way: unit([p[c]! - p[b]!, p[c + 1]! - p[b + 1]!, p[c + 2]! - p[b + 2]!]), r: p[k + 3]! + (p[k + 7]! - p[k + 3]!) * t };
}

const n0: Point = { x: 0, y: 0, z: 0 };
/** From a point in the water straight on to the wall: where it is met and the way back into the water, or null. */
export function wallFrom(at: V, way: V, most = 14): { at: V; out: V } | null {
  let t = 0;
  for (let i = 0; i < 40 && t < most; i++) {
    const d = distance(at[0] + way[0] * t, at[1] + way[1] * t, at[2] + way[2] * t);
    if (d < 0.03) {
      const p: V = [at[0] + way[0] * t, at[1] + way[1] * t, at[2] + way[2] * t], n = gradient(...p, n0);
      return { at: p, out: [n.x, n.y, n.z] };
    }
    t += Math.max(0.04, d * 0.85);
  }
  return null;
}

/** The character at a place on a line, one of its two (a seeded choice where they meet). */
function characterAt(line: Line, s: number, roll: number): Character {
  const [first, second] = CHARACTER[line.id] ?? ["roots"];
  return second && roll < ease(0.3, 0.62, s / line.length) ? second : first;
}

/**
 * The way to each goal from a node, one line each: the shortest. A fork's signs are these, so that
 * following a goal's colour from sign to sign always arrives.
 */
export function signs(): { line: Line; end: 0 | 1; goal: Goal; metres: number }[] {
  const out: { line: Line; end: 0 | 1; goal: Goal; metres: number }[] = [];
  for (const node of new Set(LINES.flatMap((l) => [l.from, l.to]))) {
    const ways = LINES.flatMap((l) => [...(l.from === node ? [{ line: l, end: 0 as const, other: l.to }] : []), ...(l.to === node ? [{ line: l, end: 1 as const, other: l.from }] : [])]);
    const mouth = MOUTHS.some((m) => m.id === node);
    for (const goal of [...WORLD_IDS, "day"] as const) {
      if (goal === node || (goal === "day" && mouth)) continue;
      let best: (typeof out)[number] | null = null;
      for (const w of ways) {
        const beyond = goal === "day" ? Math.min(...MOUTHS.map((m) => nodesApart(w.other, m.id))) : nodesApart(w.other, goal), metres = w.line.length + beyond;
        if (!best || metres < best.metres) best = { line: w.line, end: w.end, goal, metres };
      }
      if (best) out.push(best);
    }
  }
  return out;
}

/** The plan, a passage at a time (a yield after each), so that a caller can spread the work. */
export function* planning(): Generator<void, Plan, void> {
  const plan: Plan = { pieces: [], rims: [], lights: [], shoals: [] };
  const all = signs();
  for (const line of LINES) {
    dress(plan, line, all.filter((s) => s.line === line));
    yield;
  }
  for (const room of ROOMS) grotto(plan, room.x, (room.floor + room.ceiling) / 2, room.z, room.reach);
  yield;
  for (const m of MOUTHS) { rim(plan, m, all); yield; }
  return plan;
}
export function planned(): Plan {
  const g = planning();
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

function dress(plan: Plan, line: Line, marks: ReturnType<typeof signs>): void {
  const roll = dice(line.id), { pieces, lights, shoals } = plan, L = line.length, mouth = MOUTHS.some((m) => m.id === line.from);
  const pick = <T>(...of: T[]): T => of[Math.floor(roll() * of.length)]!;
  const between = (a: number, b: number) => a + (b - a) * roll();
  /** The tunnel's own sides at s: what is up in its section, and right. */
  const section = (s: number) => {
    const o = onWay(line, s), steep = Math.abs(o.way[1]) > 0.93, side = steep ? unit(cross(o.way, [Math.sin(s), 0, Math.cos(s)])) : unit(cross(o.way, WORLD_UP));
    return { ...o, side, up: unit(cross(side, o.way)) };
  };
  const put = (kind: string, at: V, up: V, ahead: V, size: number, tint: number = TINT.none) => {
    const z = unit([ahead[0] - up[0] * dot(ahead, up), ahead[1] - up[1] * dot(ahead, up), ahead[2] - up[2] * dot(ahead, up)]);
    pieces.push({ kind, at, up, ahead: z, size, seed: roll(), tint });
  };
  const anyWay = (up: V): V => { const a = roll() * Math.PI * 2, u = unit(cross(up, Math.abs(up[1]) < 0.9 ? WORLD_UP : [1, 0, 0])), w = cross(up, u); return [u[0] * Math.cos(a) + w[0] * Math.sin(a), u[1] * Math.cos(a) + w[1] * Math.sin(a), u[2] * Math.cos(a) + w[2] * Math.sin(a)]; };
  /** The wall at s, `turn` radians round from the floor (half a turn is the roof). */
  const wall = (s: number, turn: number) => {
    const c = section(s), way: V = unit([-c.up[0] * Math.cos(turn) + c.side[0] * Math.sin(turn), -c.up[1] * Math.cos(turn) + c.side[1] * Math.sin(turn), -c.up[2] * Math.cos(turn) + c.side[2] * Math.sin(turn)]);
    return wallFrom(c.at, way);
  };
  const hang = (kind: string, s: number, turn: number, size: number, tint?: number) => { const w = wall(s, turn); if (w && w.out[1] < 0.1) put(kind, w.at, WORLD_UP, anyWay(WORLD_UP), size, tint); return w; };
  /** Out of the wall, leaning `upright` of the way to straight up. */
  const grow = (kind: string, s: number, turn: number, size: number, tint?: number, upright = 0.25, deep = 0) => {
    const w = wall(s, turn);
    if (!w) return null;
    const up = unit(mixed(w.out, WORLD_UP, upright * (w.out[1] > -0.5 ? 1 : 0)));
    put(kind, [w.at[0] - w.out[0] * deep, w.at[1] - w.out[1] * deep, w.at[2] - w.out[2] * deep], up, anyWay(up), size, tint);
    return w;
  };
  const stand = (kind: string, s: number, turn: number, size: number, ahead?: V, tint?: number) => {
    const w = wall(s, turn);
    if (!w || w.out[1] < 0.55) return null;
    const up = unit(mixed(w.out, WORLD_UP, 0.45));
    put(kind, w.at, up, ahead ?? anyWay(up), size, tint);
    return w;
  };
  const ring = (kind: string, s: number, over = 1, lean = 0) => {
    const c = section(s), up = unit([c.up[0] + c.side[0] * lean, c.up[1] + c.side[1] * lean, c.up[2] + c.side[2] * lean]);
    put(kind, c.at, up, c.way, (c.r / 4) * over);
    return c;
  };
  /** Whether the rock closes round the way here, so that a ring has something to stand in: not where a hall or a niche opens. */
  const closed = (s: number) => {
    const c = section(s);
    return [0, 0.9, -0.9, 1.9, -1.9, Math.PI].every((t) => { const w = wall(s, t); return w !== null && Math.hypot(w.at[0] - c.at[0], w.at[1] - c.at[1], w.at[2] - c.at[2]) < c.r * 1.22 + 0.4; });
  };
  const light = (at: V, out: V, off: number, color: [number, number, number], reach: number) => { lights.push({ at: { x: at[0] + out[0] * off, y: at[1] + out[1] * off, z: at[2] + out[2] * off }, color, reach }); };
  const level = (s: number) => Math.abs(onWay(line, s).way[1]) < 0.42;
  const free = (s: number, m = 4) => s > m && s < L - m;

  // --- By the mouth: what grows down from the lake, thinning out on the way in.
  const near = (s: number) => (mouth ? 1 - ease(14, 34, s) : 0);
  if (mouth) for (let s = 1.5; s < 34; s += 1.1) {
    if (roll() > near(s)) continue;
    if (s < 12) { grow(pick("moss", "grass", "grass"), s, roll() * 6.28, between(0.8, 1.3), undefined, 0.6); if (roll() < 0.4) grow("knot", s, roll() * 6.28, between(0.8, 1.1), undefined, 0); }
    else {
      hang(pick("moss", "moss", "roots-b"), s, Math.PI + between(-1, 1), between(0.8, 1.2));
      if (roll() < 0.5) stand("grass", s, between(-0.9, 0.9), between(0.7, 1.2));
    }
  }

  // --- Its character.
  let next = 0, run = 0;
  for (let s = mouth ? 9 : 3; s < L - 2; s += 0.55) {
    const c = characterAt(line, s, roll());
    if (c === "roots") {
      if (roll() < 0.24) hang(pick("roots-a", "roots-b", "roots-c"), s, Math.PI + between(-0.95, 0.95), between(0.75, 1.25));
      if (roll() < 0.09) grow("knot", s, between(1.1, 5.2), between(0.9, 1.5), undefined, 0);
      if (roll() < 0.13) hang("moss", s, Math.PI + between(-1.2, 1.2), between(0.7, 1.3));
      if (roll() < 0.12) stand("grass", s, between(-1, 1), between(0.6, 1.1));
      if (roll() < 0.03) { const w = grow("lights", s, between(1.2, 5), between(0.7, 1.1), TINT.aqua); if (w) light(w.at, w.out, 0.4, [0.05, 0.42, 0.36], 5); }
    } else if (c === "crystal") {
      // One seam that winds round the tunnel as it goes, thick in places.
      const turn = 2.2 + Math.sin(s / 9) * 1.3, rich = 0.5 + 0.5 * Math.sin(s / 4.3 + 1.7 * Math.sin(s / 11)), tint = Math.sin(s / 17) > 0.35 ? TINT.aqua : Math.sin(s / 7) > 0.8 ? TINT.rose : TINT.violet;
      const many = 1 + Math.round(rich * 2.2);
      for (let i = 0; i < many; i++) grow(roll() < 0.10 + rich * 0.22 ? "crystal-a" : roll() < 0.5 ? "crystal-b" : "crystal-c", s + between(-0.3, 0.3), turn + between(-0.5, 0.5) * (0.5 + rich), between(0.55, 1.25), tint, 0, 0.05);
      if (roll() < 0.16) grow(pick("crystal-b", "crystal-c"), s, turn + Math.PI + between(-0.8, 0.8), between(0.5, 1), tint, 0, 0.04);
      if (s > next) { const w = wall(s, turn); if (w) light(w.at, w.out, 0.8, tint === TINT.aqua ? [0.06, 0.62, 0.72] : tint === TINT.rose ? [0.8, 0.18, 0.42] : [0.42, 0.16, 0.95], 7 + rich * 3); next = s + 5; }
      if (roll() < 0.06) stand("stone-c", s, between(-1, 1), between(0.6, 1.3));
    } else if (c === "coral") {
      for (let i = 0; i < 2; i++) {
        const t = between(-2.1, 2.1), low = Math.abs(t) < 1.1;
        if (roll() < 0.5) grow(low ? pick("staghorn", "brain", "plates", "tubes", "staghorn") : pick("fan", "tubes", "plates", "brain"), s, t, between(0.75, 1.55), undefined, low ? 0.5 : 0.3, 0.04);
      }
      if (roll() < 0.10) { const w = grow("anemone", s, between(-1.6, 1.6), between(0.9, 1.4), TINT.rose); if (w) light(w.at, w.out, 0.45, [0.6, 0.14, 0.34], 4.5); }
      if (roll() < 0.08) hang("moss", s, Math.PI + between(-0.9, 0.9), between(0.6, 1));
    } else if (c === "lights") {
      if (roll() < 0.62) { const tint = Math.sin(s / 8) > -0.2 ? TINT.aqua : TINT.rose, w = grow(pick("lights", "lights", "anemone"), s, between(-2.7, 2.7), between(0.8, 1.9), tint, 0.3); if (w && s > next) { light(w.at, w.out, 0.6, tint === TINT.aqua ? [0.06, 0.62, 0.52] : [0.62, 0.15, 0.4], 6.5); next = s + 3.5; } }
      if (roll() < 0.10) hang("moss", s, Math.PI + between(-1, 1), between(0.7, 1.3));
      if (roll() < 0.07) grow("crystal-c", s, roll() * 6.28, between(0.8, 1.6), TINT.aqua, 0);
    } else if (c === "bones") {
      // A great skeleton the way goes through, then open silt, then the next.
      if (run === 0 && free(s, 9) && s > next && Math.abs(onWay(line, s).way[1]) < 0.75) {
        const many = 5 + Math.floor(roll() * 4);
        for (let i = 0; i < many && s + i * 1.55 < L - 6; i++) {
          const fade = 1 - 0.10 * Math.abs(i - many / 2);
          const c2 = ring("ribs", s + i * 1.55, 0.97 + 0.03 * fade, between(-0.05, 0.05)), top = wallFrom(c2.at, c2.up);
          if (top && top.out[1] < -0.3) put("vertebra", [top.at[0] - c2.up[0] * 0.42, top.at[1] - c2.up[1] * 0.42, top.at[2] - c2.up[2] * 0.42], [-c2.up[0], -c2.up[1], -c2.up[2]], c2.way, 0.85);
        }
        stand("skull", s + many * 1.55 + 1.2, between(-0.5, 0.5), between(0.9, 1.15), onWay(line, s + many * 1.55).way);
        next = s + many * 1.55 + between(14, 20);
      }
      if (roll() < 0.10) stand("bones", s, between(-0.9, 0.9), between(0.7, 1.3));
      if (roll() < 0.035) stand("vertebra", s, between(-1, 1), between(0.5, 0.9));
      if (roll() < 0.05) hang("roots-b", s, Math.PI + between(-0.8, 0.8), between(0.5, 0.8));
      if (roll() < 0.03) { const w = grow("lights", s, between(1, 5.2), between(0.6, 1), TINT["the-deep"]); if (w) light(w.at, w.out, 0.35, [0.5, 0.08, 0.06], 4.5); }
    } else if (c === "iron") {
      if (run === 0 && free(s, 7) && s > next) {
        const many = 3 + Math.floor(roll() * 3);
        for (let i = 0; i < many && s + i * 2.3 < L - 5; i++) if (closed(s + i * 2.3)) ring("frame", s + i * 2.3, 1.0, between(-0.12, 0.12));
        const w = hang("lantern", s + 1.1, Math.PI + between(-0.3, 0.3), 1);
        if (w) light(w.at, WORLD_UP, -0.75, [0.85, 0.4, 0.12], 6);
        next = s + many * 2.3 + between(8, 13);
      }
      if (roll() < 0.06) hang("chain", s, Math.PI + between(-0.9, 0.9), between(0.8, 1.15));
      if (roll() < 0.035) stand("barrel", s, between(-0.9, 0.9), between(0.9, 1.1));
      if (roll() < 0.02) stand("anchor", s, between(-0.6, 0.6), between(0.8, 1.1));
      if (roll() < 0.07) grow(pick("tubes", "anemone", "fan"), s, between(-2, 2), between(0.6, 1), TINT["the-deep"]);
    } else {
      if (s > next && free(s, 5) && closed(s)) {
        const broken = roll() < 0.34, c2 = ring(broken ? "arch-broken" : "arch", s, 0.985, 0);
        for (const hand of [-1, 1]) {
          if (broken && hand > 0) continue;
          // A lamp on each side, one before the arch and one behind it, its arm out of the wall and its flame up.
          const w = wall(s + 1.35 * hand, hand * 1.8);
          if (!w) continue;
          const x = unit([WORLD_UP[0] - w.out[0] * w.out[1], 1 - w.out[1] * w.out[1], -w.out[2] * w.out[1]]);
          put("lamp", w.at, w.out, cross(x, w.out), 1.15, TINT.warm);
          light(w.at, w.out, 0.55, [0.5, 0.25, 0.085], 7);
        }
        next = s + Math.max(8, c2.r * 2.3);
        run = 1 - run;
      }
      if (level(s) && roll() < 0.24) stand("paving", s, between(-0.12, 0.12), between(0.95, 1.1), onWay(line, s).way);
      if (roll() < 0.035) stand("column", s, between(-0.5, 0.5), between(0.7, 0.95));
      if (roll() < 0.10) grow(pick("fan", "staghorn", "moss", "tubes"), s, between(-2, 2), between(0.5, 1), undefined, 0.4);
      if (roll() < 0.07) stand("grass", s, between(-1, 1), between(0.5, 0.9));
    }
    if (roll() < 0.05) stand(pick("stone-a", "stone-b", "stone-c", "stone-c"), s, between(-1.1, 1.1), between(0.35, 0.75));
  }

  // --- Which way leads where: a sign for each goal on the wall, and beads in its colour leading in.
  for (const end of [0, 1] as const) {
    const mine = marks.filter((m) => m.end === end).sort((a, b) => a.metres - b.metres);
    if (!mine.length || (end === 0 && mouth)) continue;
    const from = end ? line.to : line.from, start = (WORLD_IDS as string[]).includes(from) ? 9 : 5.5, at = (d: number) => (end ? L - d : d), hand = roll() < 0.5 ? -1 : 1;
    mine.forEach((m, i) => {
      // (A niche or a hall just there has no wall near by: the next place on that does.)
      let w = null;
      for (let d = start + 0.6 + i * 1.7; d < start + 9 && !w; d += 0.9) {
        const c = section(at(d)).at, met = wall(at(d), hand * (1.5 - i * 0.12));
        if (met && Math.hypot(met.at[0] - c[0], met.at[1] - c[1], met.at[2] - c[2]) < 7) w = met;
      }
      if (!w) return;
      // Turned towards who comes from the fork, standing a little out of the rock.
      const back = onWay(line, at(start)).way, to = end ? 1 : -1, face = unit([w.out[0] + back[0] * to * 1.25, w.out[1] * 0.6 + back[1] * to, w.out[2] + back[2] * to * 1.25]);
      put(`mark-${m.goal}`, [w.at[0] + w.out[0] * 0.5, w.at[1] + w.out[1] * 0.5, w.at[2] + w.out[2] * 0.5], face, [face[0] * face[1], face[1] * face[1] - 1, face[2] * face[1]], 1.25, TINT[m.goal]);
      light(w.at, face, 0.9, GOAL_LIGHT[m.goal], 4.2);
    });
    for (let i = 0; i < 9; i++) { const w = wall(at(start - 2 + i * 1.1 + mine.length * 0.6), hand * 1.25); if (w) put("bead", w.at, w.out, anyWay(w.out), 1.1, TINT[mine[i % mine.length]!.goal]); }
  }

  // --- The niches: an eel at home in some, shrimps, a find's glow.
  line.pockets.forEach((p, i) => {
    if (p[4] - p[1] > 3) return;
    const back = unit([p[3] - p[0], p[4] - p[1], p[5] - p[2]]), w = wallFrom([p[3], p[4], p[5]], back);
    if (!w) return;
    if (i % 2 === 0) { const hand = roll() < 0.5 ? -1 : 1; put("eel", w.at, w.out, [w.out[2] * hand, -0.15, -w.out[0] * hand], between(1, 1.35)); }
    const f = wallFrom([p[3], p[4], p[5]], [0, -1, 0]);
    if (f) for (let k = 0; k < 4; k++) { const q = wallFrom([p[3] + between(-1, 1), p[4], p[5] + between(-1, 1)], [0, -1, 0]); if (q) put("shrimp", q.at, q.out, anyWay(q.out), between(1.4, 2)); }
    const g = wallFrom([p[3], p[4], p[5]], unit([back[2], 0.1, -back[0]]));
    if (g) { put("lights", g.at, g.out, anyWay(g.out), 1.2, TINT.aqua); light(g.at, g.out, 0.5, [0.05, 0.5, 0.45], 5.5); }
  });

  // --- Fish, in the lit and the lively parts.
  for (let s = mouth ? 16 : 10; s < L - 9; s += 17 + roll() * 9) {
    const c = section(s), clear = (d: number) => Math.min(distance(c.at[0] + c.way[0] * d, c.at[1] + c.way[1] * d, c.at[2] + c.way[2] * d), distance(c.at[0] - c.way[0] * d, c.at[1] - c.way[1] * d, c.at[2] - c.way[2] * d));
    let long = 5;
    while (long > 1.5 && clear(long) < 2.1) long -= 0.5;
    const kind = characterAt(line, s, 0.5);
    shoals.push({ at: c.at, along: c.way, long, wide: Math.max(0.8, Math.min(2.2, c.r - 2)), kind: kind === "coral" || kind === "lights" ? "fish-b" : "fish-a", many: kind === "bones" || kind === "iron" ? 5 : 14, seed: roll() });
  }
}
const GOAL_LIGHT: Record<Goal, [number, number, number]> = { day: [0.26, 0.22, 0.14], atlantis: [0.3, 0.14, 0.03], "glow-cavern": [0.02, 0.26, 0.2], "the-deep": [0.3, 0.03, 0.03] };

/** The room where three ways meet: living colour on its floor and roots from its roof. */
function grotto(plan: Plan, x: number, y: number, z: number, reach: number): void {
  const roll = dice("grotto"), put = (kind: string, w: { at: V; out: V } | null, size: number, upright: number, tint: number = TINT.none) => {
    if (!w) return;
    const up = unit(mixed(w.out, WORLD_UP, upright)), a = roll() * 6.28;
    const ahead = unit(cross(up, Math.abs(up[1]) < 0.9 ? [Math.sin(a), 0.6, Math.cos(a)] : [Math.sin(a), 0, Math.cos(a)]));
    plan.pieces.push({ kind, at: w.at, up, ahead, size, seed: roll(), tint });
  };
  for (let i = 0; i < 46; i++) {
    const a = roll() * 6.28, r = Math.sqrt(roll()) * reach * 0.82, at: V = [x + Math.cos(a) * r, y, z + Math.sin(a) * r];
    put(["staghorn", "brain", "grass", "anemone", "plates", "stone-c", "stone-a", "tubes"][i % 8]!, wallFrom(at, [0, -1, 0]), 0.6 + roll() * 0.9, 0.5, i % 8 === 3 ? TINT.rose : 0);
    if (i < 15) put(["roots-a", "roots-c", "moss"][i % 3]!, wallFrom(at, WORLD_UP), 0.9 + roll() * 0.5, 1);
  }
  plan.shoals.push({ at: [x, y, z], along: [1, 0, 0], long: 7, wide: 4.5, kind: "fish-a", many: 34, seed: 0.3 });
}

const NO_OFFICE = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
/** What something by a mouth stands on: the rock heaped round it (deep/network.ts `rim`), or the lake's bed where that is higher. */
export function footing(m: Mouth, x: number, z: number): number {
  const bed = ground(x, z, NO_OFFICE);
  let y = m.bed + 3.5;
  while (y > bed && heap(m, x, y, z) > 0.02) y -= 0.06;
  return Math.max(bed, y);
}
/** How far to each side of its middle a grove of tall weed reaches, seen from the mouth (radians). */
export const GROVE = 0.3;
/** Which way a swimmer comes to a mouth: from where its lake reaches furthest. */
export function openWay(m: Mouth): number {
  let x = 0, z = 0;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * 2 * Math.PI;
    let far = 6;
    while (far < 60 && ground(m.x + Math.cos(a) * far, m.z + Math.sin(a) * far, NO_OFFICE) < -4) far += 2;
    x += Math.cos(a) * far * far; z += Math.sin(a) * far * far;
  }
  // (In a round lake no way is further, and any will do.)
  return Math.hypot(x, z) < 1500 ? 2.25 : Math.atan2(z, x);
}
/** A mouth's rim in the lake's bed: loose stones on the heaped rock with weed between them, tall weed that shows from afar, and lit signs for where it leads. */
function rim(plan: Plan, m: Mouth, all: ReturnType<typeof signs>): void {
  const roll = dice(`mouth ${m.id}`), between = (a: number, b: number) => a + (b - a) * roll();
  const put = (kind: string, r: number, a: number, size: number, tint: number = TINT.none, lean = 0, deep = 0, turn = roll() * 6.28) => {
    const up = unit([Math.cos(a) * lean, 1, Math.sin(a) * lean]), f: V = [Math.cos(turn), 0, Math.sin(turn)], d = dot(f, up);
    plan.rims.push({ kind, at: [m.x + Math.cos(a) * r, footing(m, m.x + Math.cos(a) * r, m.z + Math.sin(a) * r) - deep, m.z + Math.sin(a) * r], up, ahead: unit([f[0] - up[0] * d, f[1] - up[1] * d, f[2] - up[2] * d]), size, seed: roll(), tint });
  };
  for (let i = 0; i < 7; i++) { const a = (i / 7) * 6.283 + between(-0.4, 0.4), size = between(0.6, 1.1); put(roll() < 0.5 ? "stone-a" : "stone-b", m.r + 1.6 + size + between(0, 1.6), a, size, 0, between(-0.25, 0.1), 0.25); }
  for (let i = 0; i < 18; i++) put(roll() < 0.3 ? "stone-b" : "stone-c", m.r + between(0.6, 6), roll() * 6.283, between(0.5, 1.2), 0, 0, 0.05);
  // Tall weed in four groves, like gateposts: seen from afar, with open water between them on the way in.
  const open = openWay(m);
  for (let i = 0; i < 16; i++) put(i % 8 < 4 ? "kelp-a" : "kelp-b", m.r + between(2.6, 6.2), open + Math.PI / 4 + (i % 4) * Math.PI / 2 + between(-GROVE, GROVE), between(0.75, 1.04), 0, 0.09);
  for (let i = 0; i < 46; i++) put("grass", m.r + between(0.3, 6.5), roll() * 6.283, between(0.7, 1.35), 0, between(-0.3, 0.3));
  // Weed that leans over the edge.
  for (let i = 0; i < 18; i++) put("grass", m.r + 0.55, roll() * 6.283, between(0.9, 1.3), 0, -1.1);
  const ways = all.filter((s) => s.line.from === m.id && s.end === 0).sort((a, b) => a.metres - b.metres).slice(0, 2), a0 = roll() * 6.283;
  ways.forEach((w, i) => {
    // Among the rim's own stones, leaning back a little, read from the lake above the hole.
    const a = a0 + i * 2.2, face: V = [-Math.cos(a), 0, -Math.sin(a)], up = unit([face[0] * 0.55, 0.83, face[2] * 0.55]);
    const ahead = unit([face[0] * 0.83, -0.55, face[2] * 0.83]);
    plan.rims.push({ kind: `mark-${w.goal}`, at: [m.x + Math.cos(a) * (m.r + 1.1), footing(m, m.x + Math.cos(a) * (m.r + 1.1), m.z + Math.sin(a) * (m.r + 1.1)) + 0.45, m.z + Math.sin(a) * (m.r + 1.1)], up, ahead, size: 1.3, seed: roll(), tint: TINT[w.goal] });
    plan.lights.push({ at: { x: m.x + Math.cos(a) * (m.r + 0.4), y: m.bed + 1.5, z: m.z + Math.sin(a) * (m.r + 0.4) }, color: GOAL_LIGHT[w.goal], reach: 5 });
  });
  // Light from within: living lamps down the shaft's wall, wider apart the deeper they are.
  for (let i = 0; i < 16; i++) {
    const a = i * 2.4 + roll(), y = m.bed - 1.6 - i * 0.62, w = wallFrom([m.x, y, m.z], [Math.cos(a), 0, Math.sin(a)]);
    if (!w) continue;
    plan.pieces.push({ kind: i % 3 ? "lights" : "anemone", at: w.at, up: w.out, ahead: unit(cross(w.out, WORLD_UP)), size: between(1, 1.7), seed: roll(), tint: i % 3 ? TINT.aqua : TINT.warm });
    if (i % 4 === 1) plan.lights.push({ at: { x: w.at[0] + w.out[0] * 0.7, y, z: w.at[2] + w.out[2] * 0.7 }, color: [0.10, 0.42, 0.34], reach: 6 });
  }
  for (let i = 0; i < 22; i++) put("bead", m.r + 0.6, (i / 22) * 6.283, 1.3, ways.length ? TINT[ways[i % ways.length]!.goal] : TINT.aqua, -0.5);
}
