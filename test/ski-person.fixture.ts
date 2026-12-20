// People skiing the eagle down the mountain with keys only, as the founder would: each decides
// which key to hold ten times a second from what the screen shows (the steered state), straight
// runs, lazy turns, hard turns, taps, into the sides, into the trees, and turning to get going when it
// stops. Every run logs its speed, turn rate and each time it is stuck: slower than STUCK_V for more
// than STUCK_FOR seconds, and why (at the snow's edge, against an obstacle, pointed up the hill,
// arrived at the bottom, lying after a crash, or none of those: stuck by accident). Shared by test/ski-real.test.ts and the
// manual-runs evidence (FINDINGS.md).
import type { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { descend, descendHere, skiing } from "../src/ui/world/regions/mountain/descent.ts";
import { skiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { skiSpot, spot } from "../src/ui/world/regions/mountain/anywhere.ts";
import { LIMIT, STILL, U_STOP, fallLine, leftAt, rightAt, runPoint, uphill, type Run } from "../src/ui/world/regions/mountain/steer.ts";
import { skiableSnow } from "../src/ui/world/regions/mountain/mountain.ts";
/** Where a person skiing into the side turns back: this far inside the groomed band's side. */
const SIDE = 3;
import { pilot } from "./ski-pilot.fixture.ts";

export const STUCK_V = 0.5, STUCK_FOR = 1;
const DECIDE = 0.1;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** What the person sees and remembers: the state, seconds since the skis went on, seconds it has been slow. */
export interface Seen { r: Run; t: number; slow: number; memo: Record<string, number> }
export type Style = (area: SkiArea, seen: Seen) => number;

export interface Stuck { t: number; u: number; s: number; a: number; long: number; why: string }
export interface Sample { t: number; u: number; s: number; a: number; v: number; key: number; turn: number; spin: number }
export interface Outcome {
  name: string; seconds: number; ended: string; top: number; meanV: number; maxSpin: number; crashes: number;
  stuck: Stuck[]; samples: Sample[];
}

/** The key that brings the skis to `want` radians off the way down (D positive), within `within`. */
export const toward = (r: Run, want: number, within = 0.08) => (Math.abs(wrap(r.a - want)) < within ? 0 : wrap(r.a - want) > 0 ? -1 : 1);

/** Why the eagle is slow here: one of the founder's stops, a crash, or none (by accident). */
export function why(area: SkiArea, r: Run, since: number): string {
  if (r.touch >= 0) return "obstacle";
  if (r.fallen > 0 || since < 2.5) return "crash";
  if (uphill(area, r)) return "uphill";
  // At the snow's own edge (the meadow below the snow line, bare rock), pointing off it.
  if (pointingOut(area, r) > 0) return "edge";
  // Arrived: let go at the bottom, it stops there.
  if (r.u >= U_STOP - STILL && r.idle > 1) return "bottom";
  return "accident";
}

/** Whether the skis point off the snow at its edge (> 0), from what the screen shows: the white ends a step ahead. */
export function pointingOut(area: SkiArea, r: Run): number {
  const ahead = 1.5, x = r.x + Math.sin(r.yaw) * ahead, z = r.z + Math.cos(r.yaw) * ahead;
  return r.rim || !skiableSnow(x, z, area.groundAt(x, z), fallLine(area, x, z, FALL).slope) ? 1 : 0;
}
const FALL = { yaw: 0, slope: 0 };

/**
 * A person who, slow for more than a second, turns to get going and holds the key until it moves:
 * round towards the snow's fall line (off an edge, an obstacle, pointing up the hill: the nearer way
 * round), never round past across the hill from it.
 */
export function unstick(area: SkiArea, r: Run, slow: number, memo: Record<string, number>): number | null {
  if (r.fallen > 0 || r.v > 0.8 || (slow < 1.2 && !memo.unstick)) { memo.unstick = 0; return null; }
  const off = wrap(fallLine(area, r.x, r.z, FALL).yaw - r.yaw);
  // A turns the heading up (left), D down.
  if (!memo.unstick) memo.unstick = off > 0 ? -1 : 1;
  if (Math.abs(off) < 0.3) return 0;
  return memo.unstick;
}
/** Down the middle of the groomed band as a careful person: toward it 8 m on. */
const middle = (u: number) => (leftAt(u + 8) + LIMIT) / 2;

export const STYLES: Record<string, Style> = {
  /** Hands off; when it stops, turns towards the way down and lets go. */
  straight: (area, { r, slow, memo }) => unstick(area, r, slow, memo) ?? 0,
  /** Steers lazily towards a line, only when well off it, reacting slowly. */
  lazy: (area, { r, slow, t, memo }) => {
    const u = unstick(area, r, slow, memo); if (u !== null) return u;
    if (t < (memo.next ?? 0)) return memo.key ?? 0;
    memo.next = t + 0.3;
    const want = Math.max(-0.6, Math.min(0.6, Math.atan2(middle(r.u) - r.s, 10)));
    return (memo.key = Math.abs(r.a - want) < 0.3 ? 0 : r.a > want ? -1 : 1);
  },
  /** Hard turns: holds D until the skis point well right of down, then A until well left. */
  hard: (area, { r, slow, memo }) => {
    const u = unstick(area, r, slow, memo); if (u !== null) return u;
    const hi = rightAt(r.u), lo = leftAt(r.u);
    memo.dir ??= 1;
    if (memo.dir > 0 && (r.a > 1.1 || (r.s > hi - 7 && r.a > 0))) memo.dir = -1;
    else if (memo.dir < 0 && (r.a < -1.1 || (r.s < lo + 7 && r.a < 0))) memo.dir = 1;
    return memo.dir;
  },
  /** Lazy wide turns: holds a key until the skis point 0.6 rad off down the run, then the other. */
  wide: (area, { r, slow, memo }) => {
    const u = unstick(area, r, slow, memo); if (u !== null) return u;
    const hi = rightAt(r.u), lo = leftAt(r.u);
    memo.dir ??= -1;
    if (memo.dir > 0 && (r.a > 0.6 || (r.s > hi - 8 && r.a > 0))) memo.dir = -1;
    else if (memo.dir < 0 && (r.a < -0.6 || (r.s < lo + 8 && r.a < 0))) memo.dir = 1;
    return Math.abs(r.a - memo.dir * 0.6) < 0.1 ? 0 : memo.dir;
  },
  /** Taps: a short press towards the middle every 0.6 s, otherwise hands off. */
  tap: (area, { r, slow, t, memo }) => {
    const u = unstick(area, r, slow, memo); if (u !== null) return u;
    if (t < (memo.until ?? 0)) return memo.key ?? 0;
    if (t < (memo.next ?? 0)) return 0;
    memo.next = t + 0.6; memo.until = t + 0.15;
    const want = Math.max(-0.5, Math.min(0.5, Math.atan2(middle(r.u) - r.s, 8)));
    return (memo.key = Math.abs(r.a - want) < 0.1 ? 0 : r.a > want ? -1 : 1);
  },
  /** Into the sides: points the skis 1 rad towards a side of the groomed band and, there, turns back the other way (no side stops it now). */
  edges: (_a, { r, t, memo }) => {
    memo.side ??= 1;
    const hi = rightAt(r.u), lo = leftAt(r.u), at = memo.side > 0 ? r.s > hi - SIDE : r.s < lo + SIDE;
    if (at && t >= (memo.back ?? 0)) { memo.side = -memo.side; memo.back = t + 1.2; }
    if (t < (memo.back ?? 0)) return toward(r, memo.side * -0.3);
    return toward(r, memo.side);
  },
  /** Down the middle with the careful test pilot. */
  careful: (area, { r }) => pilot(area, r),
  /** Through the off-piste, careless: straight at its line whatever stands there; turns off what it stands against. */
  trees: (area, { r, slow, memo }) => {
    const u = unstick(area, r, slow, memo); if (u !== null) return u;
    return pilot(area, r, (u) => (u > 70 && u < 175 ? 28 : 0), true);
  },
  /** Through the off-piste, carefully, round the obstacles. */
  offpiste: (area, { r }) => pilot(area, r, (u) => (u > 70 && u < 175 ? 26 : 0)),
  /** Holds a turn across the slope at speed to check it, then points down again. */
  check: (area, { r, slow, t, memo }) => {
    const u = unstick(area, r, slow, memo); if (u !== null) return u;
    const from = memo.from ?? 0;
    if (r.v > 7 && from === 0) memo.from = t;
    if (from > 0 && t - from < 1.6) return r.s > 0 ? -1 : 1;
    if (from > 0 && r.v < 2) memo.from = 0;
    return toward(r, Math.max(-0.4, Math.min(0.4, Math.atan2(middle(r.u) - r.s, 8))), 0.15);
  },
  /** Down the run, and in its last 10 m turned left towards the lift into its line. */
  lift: (area, { r }) => (r.u > U_STOP - 10 ? toward(r, -1.1, 0.05) : pilot(area, r)),
};

/** Where a run starts: the pair (also the lift's top), or K at (u, s) facing `facing` radians right of down the run. */
export type Start = { at: "pair" } | { at: "k"; u: number; s: number; facing?: number };

/** One run: skis on at `start`, `clock` on the skiers' clock, `style` deciding the key ten times a second, until it ends or `most` seconds. */
export function runDown(area: SkiArea, name: string, start: Start, style: Style, clock: number, most = 150, fps = 60): Outcome {
  let d;
  if (start.at === "pair") d = descend(area, clock);
  else {
    const p = runPoint(area, start.u, start.s), facing = p.yaw - (start.facing ?? 0);
    const sp = skiSpot(area, p.x, p.z, facing, spot());
    if (!sp) throw new Error(`no skis at ${start.u}, ${start.s}`);
    d = descendHere(area, clock, sp);
  }
  const run = skiing(area, d), out = skiPose();
  const memo: Record<string, number> = {}, stuck: Stuck[] = [], samples: Sample[] = [];
  let key = 0, nextDecide = 0, slow = 0, since = 99, top = 0, sumV = 0, n = 0, maxSpin = 0, ended = "time", yaw0 = 0;
  for (let k = 1; k <= most * fps; k++) {
    const t = k / fps, r = run.run()!;
    if (t >= nextDecide) { nextDecide = t + DECIDE; key = style(area, { r, t, slow, memo }); }
    yaw0 = r.yaw;
    run.pose(clock + t, out, key);
    if (run.line()) { ended = "lift line"; break; }
    const q = run.run()!;
    since = q.fallen > 0 ? 0 : since + 1 / fps;
    const spin = Math.abs(wrap(q.yaw - yaw0)) * fps;
    maxSpin = Math.max(maxSpin, spin);
    top = Math.max(top, q.v); sumV += q.v; n++;
    if (k % 6 === 0) samples.push({ t: +t.toFixed(2), u: +q.u.toFixed(2), s: +q.s.toFixed(2), a: +q.a.toFixed(3), v: +q.v.toFixed(2), key, turn: +q.turn.toFixed(2), spin: +spin.toFixed(2) });
    if (q.v < STUCK_V && !q.done && q.fallen <= 0) slow += 1 / fps;
    else {
      if (slow > STUCK_FOR) stuck[stuck.length - 1]!.long = +slow.toFixed(2);
      slow = 0;
    }
    if (slow > STUCK_FOR && slow - 1 / fps <= STUCK_FOR) stuck.push({ t: +t.toFixed(2), u: +q.u.toFixed(1), s: +q.s.toFixed(1), a: +q.a.toFixed(2), long: 0, why: why(area, q, since) });
    if (q.done) { ended = q.u >= U_STOP - 1 ? "bottom" : "stopped"; break; }
  }
  if (slow > STUCK_FOR) stuck[stuck.length - 1]!.long = +slow.toFixed(2);
  const last = run.run()!;
  return { name, seconds: +(samples.at(-1)?.t ?? 0), ended, top: +top.toFixed(2), meanV: +(sumV / Math.max(1, n)).toFixed(2), maxSpin: +maxSpin.toFixed(2), crashes: last.crashes, stuck, samples };
}

/** The manual runs: at least 20, from the pair (the lift's top too), from mid-mountain via K, the off-piste, the gentle finish and the lift line. */
export const RUNS: Array<[string, Start, string]> = [
  ["pair, hands off (straight)", { at: "pair" }, "straight"],
  ["pair, lazy turns", { at: "pair" }, "lazy"],
  ["pair, hard turns", { at: "pair" }, "hard"],
  ["pair, wide turns", { at: "pair" }, "wide"],
  ["pair, taps", { at: "pair" }, "tap"],
  ["pair, into the edges", { at: "pair" }, "edges"],
  ["pair, careful", { at: "pair" }, "careful"],
  ["pair, checking speed", { at: "pair" }, "check"],
  ["pair, through the trees carelessly", { at: "pair" }, "trees"],
  ["pair, through the off-piste carefully", { at: "pair" }, "offpiste"],
  ["pair, into the lift line", { at: "pair" }, "lift"],
  ["K 40 m, straight down the fall line", { at: "k", u: 40, s: 0 }, "straight"],
  ["K 90 m off-piste, careless", { at: "k", u: 90, s: 30 }, "trees"],
  ["K 110 m off-piste, hands off", { at: "k", u: 110, s: 40 }, "straight"],
  ["K 150 m, hard turns", { at: "k", u: 150, s: -5 }, "hard"],
  ["K 150 m, into the edges", { at: "k", u: 150, s: 0 }, "edges"],
  ["K 200 m, lazy", { at: "k", u: 200, s: 0 }, "lazy"],
  ["K 230 m, taps", { at: "k", u: 230, s: 5 }, "tap"],
  ["K 250 m gentle, straight", { at: "k", u: 250, s: 10 }, "straight"],
  ["K 262 m gentle finish, careful", { at: "k", u: 262, s: 13.5 }, "careful"],
  ["K 262 m gentle finish, hard turns", { at: "k", u: 262, s: 13 }, "hard"],
  ["K 270 m, across the hill", { at: "k", u: 270, s: 14, facing: 1.2 }, "straight"],
  ["K 262 m, into the lift line", { at: "k", u: 262, s: 13 }, "lift"],
  ["K 120 m, wide turns", { at: "k", u: 120, s: 0 }, "wide"],
];
