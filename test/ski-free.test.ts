// Skiing free (December 2026): wherever there is snow and the ground falls away, gravity takes the
// eagle down; no invisible lanes or zones brake it; where the snow gives too little (the flat, the
// bottom) the legs dig in and skate it on, and with a key held it is never stuck. The founder:
// "Whenever skiing on snow it should be able to go down. And whenever it gets stuck the avatar
// should use legs more to pile up enough speed to get unstuck."
import { test } from "node:test";
import assert from "node:assert/strict";
import { GAUGE, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { snowMargin } from "../src/ui/world/regions/mountain/mountain.ts";
import { obstaclesOf, sceneryIn } from "../src/ui/world/regions/mountain/obstacles.ts";
import { intoLine, riding, type Ride } from "../src/ui/world/regions/mountain/ride.ts";
import { descendHere, skiing } from "../src/ui/world/regions/mountain/descent.ts";
import { seatPose, skiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { pilot } from "./ski-pilot.fixture.ts";
import { CLIMB, H, LIMIT, U_STOP, STILL, dropAlong, fallLine, runPoint, startAt, startOn, stepRun, type Run } from "../src/ui/world/regions/mountain/steer.ts";
import { chunkAt, generate, ground } from "../src/ui/world/wilds/land.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const FALL = { yaw: 0, slope: 0 };
const margin = (x: number, z: number) => snowMargin(x, z, area.groundAt(x, z), fallLine(area, x, z, FALL).slope);
/** Clear of every obstacle (and on the snow) for `reach` metres heading `yaw` from (x, z). */
function open(x: number, z: number, yaw: number, reach: number): boolean {
  const obstacles = obstaclesOf(area);
  for (let d = 0; d <= reach; d += 0.5) {
    const px = x + Math.sin(yaw) * d, pz = z + Math.cos(yaw) * d;
    if (obstacles.touching(px, pz) >= 0 || margin(px, pz) < 0.05) return false;
  }
  return true;
}
/** Snow points over the whole mountain (the run, the off-piste, the snow beyond either side), in the run's frame. */
function* snowGrid(step: number) {
  for (let u = 0; u <= 300; u += step) for (let s = -90; s <= 100; s += step) {
    const p = runPoint(area, u, s), x = p.x, z = p.z;
    if (margin(x, z) < 0.25) continue;
    yield { u, s, x, z };
  }
}
function hold(r: Run, key: number, seconds: number, each?: (r: Run) => void) {
  for (let i = 0; i < Math.round(seconds / H); i++) { stepRun(area, r, key, r); each?.(r); }
  return r;
}

test("on snow anywhere on the mountain, pointed down its fall line, gravity takes the eagle down: it gains speed", () => {
  const slow: string[] = [];
  let tried = 0;
  for (const { u, s, x, z } of snowGrid(9)) {
    const fall = fallLine(area, x, z, FALL);
    if (fall.slope < 0.08 || !open(x, z, fall.yaw, 6)) continue;
    const r = startAt(area, T, x, z, fall.yaw, 1, fall.yaw);
    hold(r, 0, 1);
    tried++;
    if (r.touch >= 0 || r.rim || r.crashes) continue;
    if (!(r.v > 1.5)) slow.push(`(${u}, ${s}) slope ${fall.slope.toFixed(2)}: ${r.v.toFixed(2)} m/s after 1 s`);
  }
  assert.ok(tried > 150, `${tried} snow points tried`);
  assert.deepEqual(slow, []);
});

test("no place on the snow brakes it: wherever the snow falls along the way it goes, it never slows (but skidding, at the snow's edge or against an obstacle)", () => {
  // (Until December 2026 an edge brake 2.5 m inside the groomed band's sides and a finish lane
  // herding it right on the lower run slowed it on open snow; the founder felt those as "suddenly
  // slow down in certain areas". Now only the hill itself, a skid, the snow's own edge and real
  // obstacles slow it.)
  const brakes: string[] = [];
  let tried = 0, steps = 0;
  for (const { u, s, x, z } of snowGrid(13)) {
    const fall = fallLine(area, x, z, FALL);
    if (fall.slope < 0.15) continue;
    for (const off of [-0.9, 0, 0.9]) {
      const yaw = wrap(fall.yaw + off);
      if (!open(x, z, yaw, 10)) continue;
      const r = startAt(area, T, x, z, yaw, 4, yaw);
      tried++;
      let worst = 0, where = "";
      for (let i = 0; i < 3 / H; i++) {
        const v = r.v, drop = dropAlong(area, r.x, r.z, wrap(r.yaw + r.skid)), was = r.skid;
        stepRun(area, r, 0, r);
        if (r.touch >= 0 || r.rim || r.crashes || r.fallen > 0 || was !== 0 || r.skid !== 0) break;
        // Falling along its way more steeply than friction and the air take back (below 8 m/s, 0.14).
        if (drop > 0.15 && v < 8) { steps++; if (r.v - v < worst) { worst = r.v - v; where = `u ${r.u.toFixed(1)} s ${r.s.toFixed(1)} at ${v.toFixed(2)} m/s, drop ${drop.toFixed(2)}`; } }
      }
      if (worst < -1e-9) brakes.push(`from (${u}, ${s}) ${off} off the fall line: slowed ${(-worst / H).toFixed(2)} m/s² at ${where}`);
    }
  }
  assert.ok(tried > 200 && steps > 20000, `${tried} starts, ${steps} steps falling along the way`);
  assert.deepEqual(brakes, []);
});

test("from the run-out's flat with a key held towards the lift, the eagle skates into the lift line within 25 s", () => {
  const g = area.gripAt(0, placement()), dx = Math.sin(g.yaw), dz = Math.cos(g.yaw);
  // The middle of the lift line's mouth, and up the line.
  const mx = g.x - dz * GAUGE + dx * -13 + dz * (GAUGE + 2), mz = g.z + dx * GAUGE + dz * -13 - dx * (GAUGE + 2);
  let tried = 0, slowest = 0;
  for (const u of [270, 285, 300]) for (const s of [-12, -4, 4, 12]) {
    const p = runPoint(area, u, s), r = startOn(area, T, u, s, p.yaw, 0, p.yaw);
    let t = 0;
    for (; t < 25 && !intoLine(area, r.x, r.z, r.yaw); t += H) {
      // Towards the mouth's middle, then up the line: the key that turns the skis that way.
      const near = Math.hypot(mx - r.x, mz - r.z) < 5, want = near ? g.yaw : Math.atan2(mx - r.x, mz - r.z);
      const off = wrap(want - (r.yaw - r.turn * 0.5));
      stepRun(area, r, Math.abs(off) < 0.05 ? 0 : off > 0 ? -1 : 1, r);
    }
    assert.ok(t < 25, `from (${u}, ${s}) into the lift line (still at u ${r.u.toFixed(1)} s ${r.s.toFixed(1)}, ${r.v.toFixed(2)} m/s after 25 s)`);
    tried++; slowest = Math.max(slowest, t);
  }
  assert.equal(tried, 12);
  assert.ok(slowest < 20, `the slowest took ${slowest.toFixed(1)} s`);
});

test("from anywhere on the snow, steered with the keys, it goes all the way into the lift line and rides up with its skis on", () => {
  // The founder: "it should be possible to go all the way to the ski lift". From a grid over the
  // whole mountain's snow (the groomed run, the off-piste, the open snow either side, the top and
  // the run-out), steered as a careful founder would with A and D (test/ski-pilot.fixture.ts: down,
  // or back over the snow to the run, round what stands on it), then at the lift line's mouth
  // towards it and up the line, as test/ski-lift.test.ts turns into it.
  const g = area.gripAt(0, placement()), dx = Math.sin(g.yaw), dz = Math.cos(g.yaw);
  const mx = g.x - dz * GAUGE + dx * -13 + dz * (GAUGE + 2), mz = g.z + dx * GAUGE + dz * -13 - dx * (GAUGE + 2);
  const lap = (ride: Ride) => riding(area, ride, { off: () => null });
  const missed: string[] = [];
  let tried = 0, beside = 0, slowest = 0;
  for (const p of snowGrid(23)) {
    const fall = fallLine(area, p.x, p.z, FALL), yaw = fall.slope > 0.02 ? fall.yaw : runPoint(area, p.u, 0).yaw;
    if (obstaclesOf(area).touching(p.x, p.z) >= 0 || !open(p.x, p.z, yaw, 1)) continue;
    tried++; if (Math.abs(p.s) > LIMIT) beside++;
    const start = T + tried * 3.7, run = skiing(area, descendHere(area, start, { u: p.u, s: p.s, x: p.x, z: p.z, yaw, moved: 0 }), lap), out = skiPose();
    let t = 0, holding = 0, held = 1, cx = p.x, cz = p.z, ct = 0;
    for (let k = 1; t < 150 && !out.done; k++) {
      t = k / 60;
      const r = run.run()!;
      let key = 0;
      // Gone nowhere for 1.5 s (wedged in a pocket, say), a person holds one key for 2 s: a held
      // key always frees it (the steering's own left-right flicker may not).
      let stuck = false;
      if (t - ct >= 1.5) { stuck = Math.hypot(r.x - cx, r.z - cz) < 1 && r.fallen <= 0 && !run.line(); cx = r.x; cz = r.z; ct = t; }
      if (holding > 0) { holding -= 1 / 60; key = held; }
      else if (stuck) { holding = 2; held = -held; key = held; }
      else if (!run.line()) {
        const d = Math.hypot(mx - r.x, mz - r.z);
        if ((d < 30 || (r.u > 255 && Math.abs(r.s) < LIMIT)) && r.fallen <= 0) {
          // Towards the mouth (and up the line); pointed at it up a slope the legs don't climb on
          // their own, A and D in turn: the herringbone.
          const want = d < 5 ? g.yaw : Math.atan2(mx - r.x, mz - r.z), off = wrap(want - (r.yaw - r.turn * 0.5));
          key = Math.abs(off) >= 0.05 ? (off > 0 ? -1 : 1) : r.v < 1.5 && dropAlong(area, r.x, r.z, r.yaw) < -CLIMB ? (Math.floor(t * 4) % 2 ? 1 : -1) : 0;
        } else key = pilot(area, r, (u) => (u > 200 ? 12 : 0));
      }
      run.pose(start + t, out, key);
    }
    const ride = out.done ? run.boarded!() : null;
    if (!ride) { const r = run.run()!; missed.push(`from (${p.u}, ${p.s}): ${out.done ? "stopped" : "still going"} at u ${r.u.toFixed(1)} s ${r.s.toFixed(1)}, ${r.v.toFixed(2)} m/s after ${t.toFixed(0)} s`); continue; }
    slowest = Math.max(slowest, t);
    // On its chair with the skis on, going up the line.
    const seat = seatPose(), boarded = start + t;
    assert.ok(ride.skis === true, `from (${p.u}, ${p.s}): riding with the skis on`);
    const low = ride.seat(boarded + 5, seat).along, high = ride.seat(boarded + 60, seat).along;
    assert.ok(!seat.done && high > low + 50, `from (${p.u}, ${p.s}): the chair takes it up (${low.toFixed(0)} → ${high.toFixed(0)} m along)`);
  }
  assert.ok(tried > 60 && beside > 15, `${tried} starts, ${beside} of them off the groomed run`);
  assert.deepEqual(missed, []);
  assert.ok(slowest < 150, `the furthest took ${slowest.toFixed(0)} s`);
});

test("stuck, a held key always gets it going: random keys over the mountain, and whenever it stands a second, one key held frees it within a few seconds", () => {
  let worst = 0, stucks = 0;
  const never: string[] = [];
  for (let seed = 0; seed < 12; seed++) {
    const o = runPoint(area, 0, 0), r = startOn(area, T + seed * 7, [0, 40, 120, 200, 260, 300][seed % 6]!, ((seed % 3) - 1) * 12, o.yaw, 0, o.yaw);
    let x = (seed * 2654435761) >>> 0, key = 0, still = 0, holding = 0, held = 0;
    for (let i = 0; i < 120 * 240 && !r.done; i++) {
      if (!holding && i % 60 === 0) { x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; key = [-1, 0, 1][x % 3]!; }
      stepRun(area, r, holding || key, r);
      if (!holding) {
        still = r.v < 0.05 && r.fallen <= 0 ? still + H : 0;
        if (still > 1) { holding = x & 1 ? 1 : -1; held = 0; stucks++; }
      } else {
        held += H;
        if (r.v > 1.5) { worst = Math.max(worst, held); holding = 0; still = 0; }
        else if (held > 10) { never.push(`seed ${seed} at u ${r.u.toFixed(1)} s ${r.s.toFixed(1)}`); holding = 0; still = 0; }
      }
    }
  }
  assert.ok(stucks > 50, `${stucks} times stuck`);
  assert.deepEqual(never, [], "a held key frees it every time");
  assert.ok(worst < 4, `freed within ${worst.toFixed(2)} s at worst`);
});

test("stuck on the flat, the legs dig in: a harder, quicker, deeper stroke at once, easing as the speed comes", () => {
  // At the run-out's foot, standing, pointed down the run (just short of where, let go, it stops).
  const u = U_STOP - STILL - 5, p = runPoint(area, u, 4), r = startOn(area, T, u, 4, p.yaw, 0, p.yaw);
  let dug = 0, at = Infinity, stride = 0, t = 0;
  hold(r, 0, 3, (q) => {
    t += H;
    if (q.dig > dug) { dug = q.dig; }
    if (at === Infinity && q.v > 1.5) at = t;
    if (t > 2.5) stride = q.stride;
  });
  assert.ok(dug > 0.5, `the legs dig in (${dug.toFixed(2)})`);
  assert.ok(at < 1, `going within a second (${at.toFixed(2)} s)`);
  assert.ok(r.push > 0.9 && stride !== 0, "skating on, stride under way");
  assert.ok(r.dig < dug * 0.7, `easing as the speed comes (${r.dig.toFixed(2)} at ${r.v.toFixed(1)} m/s)`);
});

test("the obstacles the skis meet are the trees and rocks the world draws, where it draws them", () => {
  const seen = new Set<string>();
  let compared = 0;
  for (let u = 0; u <= 300; u += 30) for (const s of [-60, -20, 0, 20, 60]) {
    const p = runPoint(area, u, s), [cx, cz] = chunkAt(p.x, p.z), key = `${cx},${cz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const drawn = generate(cx, cz, office).places.filter((q) => q.kind === "pine" || q.kind === "oak" || q.kind === "rock").map((q) => `${q.x.toFixed(4)},${q.z.toFixed(4)}`).sort();
    const posts = sceneryIn(cx, cz, office), met: string[] = [];
    for (let i = 0; i < posts.length; i += 3) met.push(`${posts[i]!.toFixed(4)},${posts[i + 1]!.toFixed(4)}`);
    assert.deepEqual(met.sort(), drawn, `chunk ${key}`);
    compared += drawn.length;
  }
  assert.ok(compared > 20, `${compared} trees and rocks compared`);
});

test("the snow's height the skis read is the drawn ground's, exactly; and the steps are deterministic", () => {
  for (let i = 0; i < 400; i++) {
    const p = runPoint(area, (i * 37) % 320, ((i * 53) % 180) - 90), x = p.x + (i % 7) * 0.13, z = p.z - (i % 5) * 0.29;
    assert.equal(area.groundAt(x, z), ground(x, z, office));
  }
  const other = new SkiArea(office), a = startOn(area, T, 100, 30, 2.5, 3, 2.5), b = startOn(other, T, 100, 30, 2.5, 3, 2.5);
  for (let i = 0; i < 120 * 20; i++) { const key = Math.floor(i / 97) % 3 - 1; stepRun(area, a, key, a); stepRun(other, b, key, b); }
  assert.deepEqual(a, b);
});
