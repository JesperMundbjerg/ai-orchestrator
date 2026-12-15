// More realistic skiing (docs/WILDS.md, "Speed, turns that brake and legs that push"): real speed
// straight down, the air setting the top speed, turns that brake by how hard and how fast they are
// (a carve loses little, a skid brakes hard), the legs pushing it out of wherever the snow alone
// would hold it, and crashes only for big impacts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { pairAt } from "../src/ui/world/regions/mountain/descent.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { EAGLE_R, OBSTACLES } from "../src/ui/world/regions/mountain/offPiste.ts";
import { CRASH_V, FALL, H, LIMIT, UPHILL, V_LEGS, leftAt, rightAt, runFrom, runPoint, startAt, stepRun, type Run } from "../src/ui/world/regions/mountain/steer.ts";
import { RUNS, STYLES, runDown } from "./ski-person.fixture.ts";

const area = new SkiArea(planBuilding([], [], []).bounds);
const T = 4321.5;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A steered state at (u, s), the skis heading `yaw` in the world (or `a` off the way down when yaw is null), at speed v, at `clock` (which sets where the area's skiers are). */
function at(u: number, s: number, a: number, v: number, yaw: number | null = null, clock = T): Run {
  const pair = pairAt(area), r = startAt(area, clock, pair.x, pair.z, 0, 0, 0), down = runPoint(area, u, s).yaw;
  r.u = u; r.s = s; r.v = v;
  r.yaw = yaw ?? down - a; r.a = wrap(down - r.yaw); r.view = r.yaw;
  return r;
}
/** The fall line at (u, s): the heading straight down the snow, read as steer.ts reads it. */
function fallLine(u: number, s: number): number {
  const p = runPoint(area, u, s), e = 2;
  const gx = (area.groundAt(p.x + e, p.z) - area.groundAt(p.x - e, p.z)) / (2 * e), gz = (area.groundAt(p.x, p.z + e) - area.groundAt(p.x, p.z - e)) / (2 * e);
  return Math.atan2(-gx, -gz);
}
/** Steps held for `seconds` with `steer` (a number, or by time), calling `each` after every step. */
function hold(r: Run, steer: number | ((t: number) => number), seconds: number, each?: (r: Run) => void): Run {
  for (let i = 0; i < Math.round(seconds / H); i++) { stepRun(area, r, typeof steer === "number" ? steer : steer(i * H), r); each?.(r); }
  return r;
}
/** How fast the speed changes, m/s², on the skis' first step at speed v straight down the fall line at (u, s). */
const gain = (u: number, s: number, v: number) => { const r = at(u, s, 0, v, fallLine(u, s)); stepRun(area, r, 0, r); return (r.v - v) / H; };

test("pointed straight down the run without turning, it gains real speed: well beyond the old 9.7 m/s on the steep upper run", () => {
  let top = 0;
  // (At a moment with no skier close by to slide aside from.)
  const r = hold(at(0, 0, 0, 0, null, 1), 0, 6, (x) => { top = Math.max(top, x.v); });
  assert.ok(top > 13, `hands off from standing at the top: ${top.toFixed(1)} m/s within 6 s`);
  assert.ok(r.u > 40, `and it went ${r.u.toFixed(0)} m down`);
});

test("the air's drag sets a believable top speed: about 16 m/s on the steep upper run, 12 lower down, under 8 on the gentle finish", () => {
  // Where gravity, less friction, equals drag: speeding up below it, slowing above it.
  const balance = (u: number, s: number) => {
    let lo = 0.5, hi = 40;
    for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (gain(u, s, mid) > 0) lo = mid; else hi = mid; }
    return lo;
  };
  const upper = balance(20, 0), lower = balance(215, 6), finish = balance(268, 14);
  assert.ok(upper > 14 && upper < 18, `upper run ${upper.toFixed(1)} m/s`);
  assert.ok(lower > 10 && lower < 14, `lower run ${lower.toFixed(1)} m/s`);
  assert.ok(finish > 3 && finish < 8, `gentle finish ${finish.toFixed(1)} m/s`);
  assert.ok(gain(20, 0, 25) < -2, "faster than that, the air slows it");
});

test("turns brake by how hard and how fast: a tap carves and loses little, a held turn skids and brakes hard", () => {
  const straight = hold(at(60, 0, 0, 12), 0, 1.6);
  let tapSkid = 0, heldSkid = 0;
  const tap = hold(at(60, 0, 0, 12), (t) => (t < 0.15 ? 1 : 0), 1.6, (x) => { tapSkid = Math.max(tapSkid, Math.abs(x.skid)); });
  const held = hold(at(60, 0, 0, 12), 1, 1.6, (x) => { heldSkid = Math.max(heldSkid, Math.abs(x.skid)); });
  assert.ok(straight.v - tap.v < 0.6, `a tap carves: ${tap.v.toFixed(2)} against ${straight.v.toFixed(2)} m/s hands off`);
  assert.ok(tapSkid < 0.05, `carving, the skis go where they point (skid ${tapSkid.toFixed(3)} rad)`);
  assert.ok(straight.v - held.v > 4, `held, it brakes: ${held.v.toFixed(2)} against ${straight.v.toFixed(2)} m/s`);
  assert.ok(heldSkid > 0.6, `held at speed, the skis skid (${heldSkid.toFixed(2)} rad)`);
  // Harder (held longer) brakes more; faster, a held turn skids more and brakes more.
  const short = hold(at(60, 0, 0, 12), (t) => (t < 0.4 ? 1 : 0), 1.6), long = hold(at(60, 0, 0, 12), (t) => (t < 0.9 ? 1 : 0), 1.6);
  assert.ok(tap.v > short.v && short.v > long.v && long.v > held.v, `longer held, slower: ${[tap, short, long, held].map((x) => x.v.toFixed(2)).join(" > ")}`);
  // Faster, the same held turn skids further across and costs more speed.
  const held1 = (v: number) => { let most = 0; const x = hold(at(60, 0, 0, v), 1, 1, (y) => { most = Math.max(most, y.skid); }); return { lost: hold(at(60, 0, 0, v), 0, 1).v - x.v, most }; };
  const fast = held1(14), slow = held1(7);
  assert.ok(fast.lost > slow.lost && fast.most > slow.most + 0.2, `held 1 s at 14 m/s: loses ${fast.lost.toFixed(2)}, skids ${fast.most.toFixed(2)}; at 7: ${slow.lost.toFixed(2)}, ${slow.most.toFixed(2)}`);
});

test("holding a turn across the slope checks the speed to a stop", () => {
  for (const key of [-1, 1]) {
    let stopped = Infinity;
    hold(at(60, -key * 8, 0, 13), key, 5, (x) => { if (x.v < 0.05 && stopped === Infinity) stopped = x.clock - T; });
    assert.ok(stopped < 4, `${key < 0 ? "A" : "D"} held from 13 m/s: stopped after ${stopped.toFixed(2)} s`);
  }
});

test("skidding, the eagle leans into the turn against the snow, its skis turned across the way it goes, and the legs don't push", () => {
  for (const key of [-1, 1]) {
    let lean = 0, skid = 0, push = 0;
    hold(at(60, -key * 8, 0, 12), key, 1.4, (x) => { lean = Math.max(lean, key * x.lean); skid = Math.max(skid, key * x.skid); push = Math.max(push, x.push); });
    assert.ok(lean > 0.4, `leaning into the turn (${lean.toFixed(2)} rad)`);
    assert.ok(skid > 0.5, `the skis turned ${key < 0 ? "left" : "right"} of the way it goes (${skid.toFixed(2)} rad)`);
    assert.ok(push < 0.05, `no push while braking (${push.toFixed(3)})`);
  }
});

test("the legs push harder and more readily: from standing anywhere pointed down the run or across it, it is going within a second", () => {
  let slowest = 0, tried = 0;
  for (let u = 0; u < 300; u += 12) for (let s = leftAt(u) + 4; s < Math.min(LIMIT, rightAt(u)) - 4; s += 6) for (const a of [-1.2, -0.5, 0, 0.5, 1.2]) {
    const r = at(u, s, a, 0);
    let going = Infinity;
    hold(r, 0, 2, (x) => { if (going === Infinity && x.v > 1) going = x.clock - T; });
    if (r.touch >= 0 || r.done || r.u > 300) continue;
    slowest = Math.max(slowest, going); tried++;
  }
  assert.ok(tried > 100, `${tried} starts`);
  assert.ok(slowest < 1, `slowest past 1 m/s after ${slowest.toFixed(2)} s`);
  // Where the snow gives little (the foot of the gentle finish), the legs carry it to V_LEGS.
  let top = 0;
  hold(at(274, 12, 0, 0), 0, 3, (x) => { top = Math.max(top, x.v); });
  assert.ok(top > V_LEGS - 0.4, `on the flat, pushing on to ${top.toFixed(2)} m/s`);
  // Pointed back up the hill there is still no push.
  const up = hold(at(150, 0, UPHILL + 0.4, 0), 0, 2);
  assert.ok(up.v === 0 && up.push < 0.01, "pointed back up the hill it stands, no push");
});

test("a side that moves in carries the eagle along: going down the run beside it, it is never stopped, never past it, and the skis keep their heading", () => {
  // The finish's left side moves right from 175 m to 255 m down; down the run (and between that and the side's line) it carries the eagle.
  for (const a of [0, 0.1, 0.2]) for (const u0 of [180, 200, 220, 235]) {
    // (At a moment no skier slides by to nudge it.)
    const r = at(u0, leftAt(u0) + 0.3, a, 6, null, 222), yaw = r.yaw;
    let slowest = Infinity, past = -Infinity, carried = 0;
    hold(r, 0, 6, (x) => {
      if (x.u < 250) slowest = Math.min(slowest, x.v);
      past = Math.max(past, leftAt(x.u) - x.s);
      if (x.s - leftAt(x.u) < 0.01) carried++;
      assert.equal(x.yaw, yaw, "the side never turns the skis");
    });
    assert.ok(slowest > 3, `from ${u0} m, ${a} right of the way down: never slower than ${slowest.toFixed(2)} m/s beside it`);
    assert.ok(past <= 1e-9, `never past the side (${past.toFixed(3)} m)`);
    if (a === 0) assert.ok(carried > 100, `pressed along by the side (${carried} steps)`);
  }
  // Pointing out of the way down (left of it) beside it is out: it stops there, as at any edge.
  const out = hold(at(220, leftAt(220) + 2, -0.3, 6, null, 222), 0, 6);
  assert.ok(out.v === 0 && out.s - leftAt(out.u) > 0.2, `pointing left of the way down, it stopped ${(out.s - leftAt(out.u)).toFixed(2)} m inside the side`);
});

/** A state `back` metres before touching obstacle `n`, heading at it so its line passes `off` (share of the contact distance) from the middle; null if another obstacle is in the way. */
function runUp(n: number, back: number, off: number, v: number): Run | null {
  const o = OBSTACLES[n]!, down = runPoint(area, o.u, o.s).yaw, reach = o.r + EAGLE_R, fx = Math.sin(down), fz = Math.cos(down);
  const px = o.x - fz * off * reach, pz = o.z + fx * off * reach, along = Math.sqrt(Math.max(0, 1 - off * off)) * reach + back;
  const sx = px - fx * along, sz = pz - fz * along;
  for (const [m, w] of OBSTACLES.entries()) {
    if (m === n) continue;
    const a = (w.x - sx) * fx + (w.z - sz) * fz, side = Math.abs((w.x - sx) * fz - (w.z - sz) * fx);
    if (a > -1.5 && a < along + 1 && side < w.r + EAGLE_R + 0.4) return null;
  }
  const q = runFrom(area, sx, sz, { u: 0, s: 0 });
  if (q.s < LIMIT + 1 || q.s > rightAt(q.u) - 4) return null;
  return at(q.u, q.s, 0, v, down);
}

test("crashes only for big impacts: square into an obstacle above CRASH_V falls, slower is held; a brush at top speed slides past", () => {
  let tried = 0, brushed = 0;
  for (let n = 0; n < OBSTACLES.length && tried < 6; n++) {
    // Square on, 0.05 m before contact: just under and well over the threshold.
    const slow = runUp(n, 0.05, 0, CRASH_V - 0.4), fast = runUp(n, 0.05, 0, CRASH_V + 1);
    if (!slow || !fast) continue;
    hold(slow, 0, 0.3); hold(fast, 0, 0.3);
    assert.equal(slow.crashes, 0, `obstacle ${n}: at ${(CRASH_V - 0.4).toFixed(1)} m/s square on, held, no fall`);
    assert.equal(fast.crashes, 1, `obstacle ${n}: at ${(CRASH_V + 1).toFixed(1)} m/s square on, a crash`);
    assert.ok(fast.fallen > FALL - 0.4, "and down in the snow");
    tried++;
    // A brush (its line 97% of the contact distance off the middle) at 15 m/s: into it under CRASH_V, it slides past.
    const brush = runUp(n, 0.3, 0.97, 15);
    if (brush) { hold(brush, 0, 0.5); assert.equal(brush.crashes, 0, `obstacle ${n}: brushed at 15 m/s, no fall`); brushed++; }
  }
  assert.ok(tried >= 4 && brushed >= 2, `${tried} obstacles tried, ${brushed} brushed`);
});

test("people skiing with keys are never stuck by accident: every stop is an edge's, an obstacle's dead ahead or pointing up the hill", () => {
  const accidents: string[] = [];
  RUNS.forEach(([name, start, style], i) => {
    const o = runDown(area, name, start, STYLES[style]!, 1000 + 37.3 * i, 120);
    for (const s of o.stuck) if ((s.why === "accident" && s.long > 2) || (s.why === "crash" && s.long > 2.5)) accidents.push(`${name}: ${JSON.stringify(s)}`);
  });
  assert.deepEqual(accidents, []);
});
