import { test } from "node:test";
import assert from "node:assert/strict";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { BASE, FALLS, INSIDE, REACH, START_LAST, skiSpot, skiableAt, spot, type Spot } from "../src/ui/world/regions/mountain/anywhere.ts";
import { descend, descendHere, pairAt, skiing, LAND_FAR } from "../src/ui/world/regions/mountain/descent.ts";
import { skiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { BOTTOM, OFF_CLOSE, OFF_OPEN, RUN_LENGTH, TOP, outerAt, snowMargin } from "../src/ui/world/regions/mountain/mountain.ts";
import { EAGLE_R, OBSTACLES, touching } from "../src/ui/world/regions/mountain/offPiste.ts";
import { obstaclesOf } from "../src/ui/world/regions/mountain/obstacles.ts";
import { LIMIT, U_STOP, U_TOP, fallLine, leftAt, rightAt, runFrom, runPoint, station, type Run } from "../src/ui/world/regions/mountain/steer.ts";
import { AREAS } from "../src/ui/world/areas.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { dropAlong, pilot } from "./ski-pilot.fixture.ts";

const plan = planBuilding([], [], []), office = plan.bounds;
const area = new SkiArea(office);
const T = 2345.25;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const at = (u: number, s: number) => { const p = runPoint(area, u, s); return { x: p.x, z: p.z }; };
/** On the snow: never past its own edge (the meadow below the snow line, bare rock), by more than a step's rounding. */
const FALL_LINE = { yaw: 0, slope: 0 };
const onSnow = (r: { x: number; z: number }) => snowMargin(r.x, r.z, area.groundAt(r.x, r.z), fallLine(area, r.x, r.z, FALL_LINE).slope) > -0.02;
/** Steered home as a skier would: down the run to the lower run's right (the lift's side), letting go at the bottom. */
const homeward = (r: Run | null) => (r && r.u > U_STOP - 12 ? 0 : pilot(area, r, (u) => (u > 200 ? 12 : 0)));

/** A descent from skis put on at `from`, with `steer(run)` held each frame at `fps`, until it ends or `most` seconds pass. */
function ride(from: Spot, steer: (r: Run | null, t: number) => number, most = 200, fps = 60, each: (r: Run) => void = () => {}) {
  const run = skiing(area, descendHere(area, T, from)), out = skiPose();
  for (let k = 1; k <= most * fps; k++) {
    run.pose(T + k / fps, out, steer(run.run(), k / fps));
    each(run.run()!);
    if (out.done) break;
  }
  return { run, out, last: run.run()! };
}

test("the run's frame finds any point on the run, the off-piste or above the start again", () => {
  const q = { u: 0, s: 0 };
  for (let u = U_TOP; u < RUN_LENGTH - 1; u += 2.3) for (let s = -LIMIT; s <= outerAt(u); s += 1.9) {
    const p = at(u, s);
    runFrom(area, p.x, p.z, q);
    assert.ok(Math.abs(q.u - u) < 1e-3 && Math.abs(q.s - s) < 1e-3, `(${u}, ${s}) came back as (${q.u}, ${q.s})`);
  }
});

test("on skiable snow the skis go on right there; off it, on the nearest skiable snow within reach", () => {
  // Skiable is any snow the skis run on (founder: "whenever skiing on snow"), clear of obstacles,
  // the top station and the base station: the groomed run, the off-piste, the open snow either side
  // and the run-out flat alike.
  const out = spot();
  let on = 0, moved = 0, beside = 0, flat = 0;
  for (let x = -330; x < -60; x += 4) for (let z = 140; z < 520; z += 4) {
    const r = skiSpot(area, x, z, 0, out);
    if (!r) continue;
    assert.ok(skiableAt(area, r.x, r.z), `the spot for (${x}, ${z}) is skiable`);
    assert.ok(onSnow(r) && obstaclesOf(area).touching(r.x, r.z) < 0 && Math.hypot(r.x - BOTTOM.x, r.z - BOTTOM.z) >= BASE);
    assert.ok(r.moved <= REACH && Math.abs(r.moved - Math.hypot(r.x - x, r.z - z)) < 1e-9);
    // Where the eagle already is over skiable snow, nothing moves it.
    if (skiableAt(area, x, z)) {
      on++;
      assert.ok(r.moved < 1e-9, `(${x}, ${z}) is skiable but moved ${r.moved} m`);
      if (Math.abs(r.s) > LIMIT && !(r.s > 0 && r.s <= rightAt(r.u))) beside++;
      if (r.u > START_LAST) flat++;
    } else {
      moved++;
      // The nearest: nothing skiable nearer by more than the search's rings leave between them (1 m out and 1 m round).
      for (let k = 0; k < 16; k++) {
        const a = (k * Math.PI) / 8, d = r.moved - 1.5;
        if (d > 0) assert.ok(!skiableAt(area, x + Math.sin(a) * d, z + Math.cos(a) * d), `(${x}, ${z}): skiable ${d.toFixed(1)} m off, on ${r.moved.toFixed(1)} m off`);
      }
    }
  }
  assert.ok(on > 1500 && moved > 300 && beside > 300 && flat > 30, `${on} on skiable snow (${beside} off the groomed run and off-piste, ${flat} on the run-out flat), ${moved} moved onto it`);
});

test("on the groomed run, beside it on open snow and on the run-out flat the skis go on below the eagle; off the snow, at its edge", () => {
  const out = spot();
  for (const [u, s] of [[120, -4], [120, -LIMIT - 10], [60, -14 - 12], [START_LAST + 5, 0], [START_LAST + 5, -10], [U_STOP + 5, -5]] as const) {
    const p = at(u, s);
    if (!skiableAt(area, p.x, p.z)) continue;
    const here = skiSpot(area, p.x, p.z, runPoint(area, u, s).yaw, out)!;
    assert.ok(here && here.moved < 1e-9 && Math.abs(here.u - u) < 1e-3 && Math.abs(here.s - s) < 1e-3, `(${u}, ${s})`);
  }
  assert.ok(skiableAt(area, at(120, -LIMIT - 10).x, at(120, -LIMIT - 10).z), "open snow beside the run is skiable");
  assert.ok([-10, -5, 0, 5, 10].some((s) => skiableAt(area, at(START_LAST + 5, s).x, at(START_LAST + 5, s).z)), "the run-out flat is skiable");
  // Off the snow (the meadow below the snow line, along the run's lower left): on at its edge.
  let edges = 0;
  for (let u = 150; u < U_STOP; u += 10) for (let s = -LIMIT; s > -110; s -= 2) {
    const p = at(u, s);
    if (onSnow(p)) continue;
    const r = skiSpot(area, p.x, p.z, 0, out);
    if (!r) break;
    edges++;
    assert.ok(snowMargin(r.x, r.z, area.groundAt(r.x, r.z), fallLine(area, r.x, r.z, FALL_LINE).slope) < INSIDE + 0.15, `on well into the snow from (${u}, ${s})`);
    break;
  }
  assert.ok(edges > 3, `${edges} edges found`);
  // Far off any snow: not on the mountain, no button.
  assert.equal(skiSpot(area, BOTTOM.x + 60, BOTTOM.z - 60, 0, out), null);
});

test("over an obstacle the skis go on just clear of it; into the station's keep-out, just out of it", () => {
  const out = spot();
  for (const o of OBSTACLES) {
    const r = skiSpot(area, o.x, o.z, 0, out)!;
    assert.ok(r, `beside obstacle at (${o.u.toFixed(1)}, ${o.s.toFixed(1)})`);
    assert.equal(touching(r.x, r.z), -1);
    assert.ok(r.moved <= o.r + EAGLE_R + 0.2, `moved ${r.moved} m off an obstacle of ${o.r} m`);
  }
  // The bull wheel, where the chairs swing round at knee height.
  const r = skiSpot(area, TOP.x, TOP.z, 0, out)!, q = { u: r.u, s: r.s };
  assert.ok(r && r.moved > 1 && r.moved < 6, `moved ${r.moved} m`);
  assert.equal(station(area, q), 0);
});

test("the eagle is on the mountain only near the ski area: not at the office, the lift base or the base station", () => {
  const out = spot();
  // (The lift-base view stands on the base's meadow, 8 m from the run-out's snow: kept clear, BASE_NEAR.)
  for (const id of ["office", "front-door", "lift-base"]) {
    const place = AREAS.find((a) => a.id === id)!.place(plan);
    assert.equal(skiSpot(area, place.pos[0], place.pos[1], place.yaw, out), null, id);
  }
  assert.equal(skiSpot(area, BOTTOM.x, BOTTOM.z, 0, out), null, "the base station");
  assert.equal(skiSpot(area, 0, 0, 0, out), null);
  // The mountain's own view, at the top station, is on it.
  const top = AREAS.find((a) => a.id === "mountain")!.place(plan);
  assert.ok(skiSpot(area, top.pos[0], top.pos[1], 0, out));
  // At the pair itself, the spot is the pair's.
  const pair = pairAt(area), r = skiSpot(area, pair.x, pair.z, 0, out)!;
  assert.ok(r.moved < 1e-6);
});

test("the skis point the way the eagle faces when the snow falls that way, else down the fall line", () => {
  const out = spot();
  for (let u = 20; u < START_LAST; u += 23) for (const s of [-10, 0, 10]) {
    const p = at(u, s), down = runPoint(area, u, s).yaw;
    // Facing down the run, a little to either side: kept exactly (no side turns it back in now).
    for (const off of [-0.4, 0, 0.4]) {
      const facing = wrap(down + off);
      const r = skiSpot(area, p.x, p.z, facing, out)!;
      if (dropAlong(area, r.x, r.z, facing) < FALLS) continue;
      assert.equal(r.yaw, facing);
    }
    // Facing back up the hill: down the fall line, the steepest way down.
    const r = skiSpot(area, p.x, p.z, wrap(down + Math.PI), out)!;
    const steepest = dropAlong(area, r.x, r.z, r.yaw);
    assert.ok(steepest > FALLS, `falls ${steepest} along it at (${u}, ${s})`);
    for (let k = 0; k < 24; k++) assert.ok(dropAlong(area, r.x, r.z, (k * Math.PI) / 12) <= steepest + 1e-9);
  }
});

test("put on mid-mountain, the eagle stands there, then skis on by the same rules: hands off the heading holds (but where the skis follow the snow's edge or an obstacle), it stays on the snow and ends stopped", () => {
  const out = spot();
  let starts = 0;
  for (let u = 15; u < START_LAST - 20; u += 37) for (const s of [-12, 3, 14]) {
    const p = at(u, s), facing = wrap(runPoint(area, u, s).yaw + 0.5);
    const from = skiSpot(area, p.x, p.z, facing, out)!;
    const run = skiing(area, descendHere(area, T, from)), pose = skiPose();
    run.pose(T, pose);
    const first = run.run()!;
    assert.ok(Math.abs(first.x - from.x) < 1e-9 && Math.abs(first.z - from.z) < 1e-9 && first.v === 0 && first.yaw === from.yaw);
    assert.ok(Math.hypot(pose.x - from.x, pose.z - from.z) < 1e-6, "standing where the skis went on");
    assert.equal(run.glide, LAND_FAR, "it glides down onto them from up to LAND_FAR");
    // Hands off: no key, so the heading never changes but where the skis follow the snow's edge (or slide round an obstacle); it stays on the snow and ends stopped (or in the lift line).
    let yaw = from.yaw;
    const { last, run: done } = ride(from, () => 0, 120, 120, (r) => {
      if (!r.rim && r.touch < 0 && r.fallen <= 0) assert.equal(r.yaw, yaw);
      yaw = r.yaw;
      assert.ok(onSnow(r), `on the snow (${r.u.toFixed(1)}, ${r.s.toFixed(1)})`);
    });
    assert.ok(last.done || last.v === 0 || done.line(), `stopped (${last.u.toFixed(1)}, ${last.s.toFixed(1)}) at ${last.v.toFixed(2)} m/s`);
    starts++;
  }
  assert.ok(starts >= 9);
});

test("steered on from mid-mountain or the off-piste, it reaches the bottom; random keys never take it into an obstacle or off the snow", () => {
  const out = spot();
  for (const [u, s] of [[40, 0], [100, -10], [96, 34], [150, 6], [200, 4]] as const) {
    const p = at(u, s), from = skiSpot(area, p.x, p.z, runPoint(area, u, s).yaw, out)!;
    const { out: pose, last } = ride(from, homeward, 240);
    assert.ok(pose.done && last.u > RUN_LENGTH - 30, `from (${u}, ${s}) it reached the bottom (${last.u.toFixed(1)})`);
  }
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let n = 0; n < 6; n++) {
    const u = OFF_OPEN + random() * (OFF_CLOSE - OFF_OPEN), s = random() * outerAt(u), p = at(u, s);
    const from = skiSpot(area, p.x, p.z, random() * Math.PI * 2, out)!;
    let key = 0;
    ride(from, () => (random() < 0.02 ? (key = Math.floor(random() * 3) - 1) : key), 40, 60, (r) => {
      const q = at(r.u, r.s);
      for (const o of OBSTACLES) assert.ok(Math.hypot(q.x - o.x, q.z - o.z) >= o.r + EAGLE_R - 0.005, "never into an obstacle");
      assert.ok(onSnow(r), "never off the snow");
    });
  }
});

test("put on in the off-piste and skied straight at a tree, rock or stump, it crashes, lies there and gets up", () => {
  const out = spot();
  let crashed = 0;
  for (const o of OBSTACLES) {
    // 12 m straight up the run from it, facing it, with nothing else in the way.
    const down = runPoint(area, o.u, o.s).yaw, x = o.x - Math.sin(down) * 12, z = o.z - Math.cos(down) * 12;
    const from = skiSpot(area, x, z, down, out);
    if (!from || from.moved > 1e-3 || from.yaw !== down) continue;
    let first: Run | null = null, gotUp = false;
    ride(from, () => 0, 12, 60, (r) => {
      if (r.crashes && !first) first = { ...r };
      if (first && r.fallen === 0) gotUp = true;
    });
    if (!first || (first as Run).hit !== OBSTACLES.indexOf(o)) continue;
    assert.ok(gotUp, "it got up");
    if (++crashed >= 3) break;
  }
  assert.ok(crashed >= 3, `${crashed} crashes from starts in the off-piste`);
});

test("the path from skis put on anywhere is the same at any frame rate, and the pair's start is unchanged", () => {
  const out = spot(), p = at(110, 20), from = skiSpot(area, p.x, p.z, runPoint(area, 110, 20).yaw - 0.3, out)!;
  const ends = [30, 60, 144].map((fps) => ride(from, (_r, t) => (t > 2 && t <= 3 ? -1 : 0), 14, fps).last);
  for (const e of ends) assert.ok(Math.abs(e.u - ends[0]!.u) < 1e-6 && Math.abs(e.s - ends[0]!.s) < 1e-6);
  assert.equal(descend(area, T).from, null);
  assert.equal(skiing(area, descend(area, T)).glide, undefined);
});
