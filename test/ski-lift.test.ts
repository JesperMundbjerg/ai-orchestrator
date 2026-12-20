// The eagle's legs pushing it on when slow, and skiing into the lift line onto a chair with the
// skis on (docs/WILDS.md, "The legs push" and "Skiing onto the lift").
import { test } from "node:test";
import assert from "node:assert/strict";
import { GAUGE, LIFT_SPEED, POSE, QUEUE, SKIERS, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { descend, pairAt, skiing, type Steered } from "../src/ui/world/regions/mountain/descent.ts";
import { seatPose, skiPose, type SkiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { CLEAR, MOUTH_BACK, MOUTH_IN, MOUTH_OUT, SLIDE, TOWARD, inLine, intoLine, liftFrame, lineAt, riding, seatAt, takenSeats, type Ride } from "../src/ui/world/regions/mountain/ride.ts";
import { CLIMB, H, LIMIT, uphill, RESTING, STRIDE, U_STOP, V_LEGS, V_MIN, fallLine, runPoint, startAt, stepRun, type Run } from "../src/ui/world/regions/mountain/steer.ts";
import { seatedAt } from "../src/ui/world/owlPose.ts";
import { pilot } from "./ski-pilot.fixture.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const p = placement();
const up = area.gripAt(0, placement()).yaw;

/** A steered state at (u, s) on the run, the skis at angle a to the way down, at speed v. */
function at(u: number, s: number, a: number, v: number, clock: number): Run {
  const pair = pairAt(area), r = startAt(area, clock, pair.x, pair.z, 0, 0, 0);
  const q = runPoint(area, u, s); r.x = q.x; r.z = q.z; r.u = u; r.s = s; r.a = a; r.v = v;
  r.yaw = runPoint(area, u, s).yaw - a; r.view = r.yaw;
  return r;
}
function nearest(x: number, z: number, seconds: number): number {
  let least = Infinity;
  for (let i = 0; i < SKIERS; i++) if (area.skierAt(i, seconds, p, true).kind !== POSE.sit) least = Math.min(least, Math.hypot(p.x - x, p.z - z));
  return least;
}
/** A moment when no skier on the snow comes within 25 m of (u, s) for the next `long` seconds. */
function quiet(u: number, s: number, long = 6): number {
  const q = runPoint(area, u, s);
  for (let c = T; c < T + area.period; c += 0.5) {
    let clear = true;
    for (let t = 0; t <= long && clear; t += 0.25) clear = nearest(q.x, q.z, c + t) > 25;
    if (clear) return c;
  }
  throw new Error("no quiet moment");
}
function hold(r: Run, steer: number, seconds: number, each?: (r: Run) => void): Run {
  for (let i = 0; i < Math.round(seconds / H); i++) { stepRun(area, r, steer, r); each?.(r); }
  return r;
}

/**
 * Down the run as test/ski-pilot.fixture.ts steers it, over to the run's right on the lower run (the
 * lift line's side), and let go in its last metres; from `turn` metres down, A or D to `want` off the
 * way down (negative is left, towards the lift).
 */
function steered(start: number, turn = Infinity, want = -1.1, fps = 60, each: (t: number, pose: SkiPose, run: Steered) => void = () => {}, until = (_: Steered) => false) {
  const run = skiing(area, descend(area, start), (ride) => riding(area, ride, { off: (s) => skiing(area, descend(area, s)) })), out = skiPose();
  let t = 0;
  for (let k = 1; t < 300; k++) {
    t = k / fps;
    const r = run.run()!;
    const key = r.u > turn && !run.line() ? (Math.abs(r.a - want) < 0.05 ? 0 : r.a > want ? -1 : 1) : r.u > U_STOP - 12 ? 0 : pilot(area, r, (u) => (u > 200 ? 12 : 0));
    run.pose(start + t, out, key);
    each(t, out, run);
    if (out.done || until(run)) break;
  }
  return { run, out, t };
}

// --- The legs push -------------------------------------------------------------------------------

test("slow where the snow alone would stop it, the legs push in an alternating stride, and the speed comes in surges timed with each push", () => {
  let tried = 0;
  for (const u of [60, 90, 120, 150, 180]) for (const side of [1, -1]) {
    // Pointed across the hill from standing (just downhill of square to the snow's fall line): the minimum push is what gets it going.
    const r = at(u, 0, 0, 0, quiet(u, 0, 5)), fall = fallLine(area, r.x, r.z, { yaw: 0, slope: 0 });
    r.yaw = r.view = wrap(fall.yaw + side * (Math.PI / 2 - 0.05)); r.a = wrap(runPoint(area, u, 0).yaw - r.yaw);
    const a = side * (Math.PI / 2 - 0.05);
    let turned = 0, last = r.stride, v0 = r.v, most = 0;
    const surge: number[] = [], lull: number[] = [];
    hold(r, 0, 4, (x) => {
      turned += wrap(x.stride - last); last = x.stride; most = Math.max(most, x.push);
      const gained = (x.v - v0) / H; v0 = x.v;
      // Once the legs show their push: the speed gained with a leg mid-push, and between pushes.
      if (x.push > 0.8 && x.v < V_LEGS * 0.8 && x.touch < 0) (Math.cos(2 * x.stride) < -0.5 ? surge : Math.cos(2 * x.stride) > 0.5 ? lull : []).push(gained);
    });
    // Into an obstacle, or round to where the snow rises along the skis (the slope's own fall line turns across the hill): the hill holds it there, as it should.
    if (r.crashes || r.touch >= 0 || uphill(area, r)) continue;
    // Where the snow across the hill is steep enough to carry it, it needs no push.
    if (most < 0.5) { assert.ok(r.v > V_MIN, `at ${u}, ${a.toFixed(2)}: the snow carries it (${r.v.toFixed(2)} m/s)`); continue; }
    assert.ok(r.push > 0.3 || r.v > V_LEGS * 0.6, `at ${u}, ${a.toFixed(2)}: the legs push while it is slow (${r.push.toFixed(2)} at ${r.v.toFixed(2)} m/s)`);
    assert.ok(turned > STRIDE * 2, `at ${u}, ${a.toFixed(2)}: strides go on (${(turned / (2 * Math.PI)).toFixed(1)} strides in 4 s)`);
    assert.equal(r.still, 0, "not standing still");
    const mean = (l: number[]) => l.reduce((s, x) => s + x, 0) / l.length;
    if (surge.length > 20 && lull.length > 20) {
      assert.ok(mean(surge) > 1.4 * mean(lull), `at ${u}, ${a.toFixed(2)}: faster mid-push than between pushes (${mean(surge).toFixed(2)} against ${mean(lull).toFixed(2)} m/s²)`);
      tried++;
    }
  }
  assert.ok(tried >= 3, `${tried} pushes timed`);
});

test("fast down the run the legs rest: no push once the snow carries it", () => {
  const r = at(120, 0, 0, 8, quiet(120, 0, 4));
  hold(r, 0, 3);
  assert.ok(r.v > V_LEGS, `going (${r.v.toFixed(1)} m/s)`);
  assert.ok(r.push < 0.01 && r.still === 0, `no push (${r.push.toFixed(3)})`);
});

test("standing on purpose (pointed up the hill) the legs don't push, it only shuffles, and it does not move", () => {
  // (There was an edge's stop here too, pointing out of the groomed band; there is none now.)
  // Pointed back up the hill (steeper than CLIMB along the skis) there is no push: standing, it
  // stands; where the snow's own fall line slides it back, that is the snow, never the legs.
  let stood = 0;
  for (const u of [40, 120, 200]) {
    const q = runPoint(area, u, 0), fall = fallLine(area, q.x, q.z, { yaw: 0, slope: 0 }), square = Math.asin(Math.min(1, CLIMB / fall.slope));
    for (const off of [Math.PI, Math.PI / 2 + square + 0.2, -Math.PI / 2 - square - 0.2]) {
      const r = at(u, 0, 0, 0, quiet(u, 0, 8));
      r.yaw = r.view = wrap(fall.yaw + off); r.a = wrap(q.yaw - r.yaw);
      let most = 0;
      hold(r, 0, 6, (x) => { most = Math.max(most, x.push); });
      assert.ok(most < 0.01, `at ${u}, pointed ${off.toFixed(2)} off the fall line: no push (${most.toFixed(3)})`);
      if (r.v < RESTING) {
        assert.ok(r.still > 0.95, `standing still on purpose (${r.still.toFixed(2)})`);
        const x = r.x, z = r.z;
        hold(r, 0, 4);
        assert.ok(r.x === x && r.z === z, "the shuffle moves nothing: no new motion without A or D");
        stood++;
      }
    }
  }
  assert.ok(stood >= 3, `${stood} stood pointed up`);
});

test("A or D from standing on purpose turns it, and the legs push it off once it points where the push applies", () => {
  const r = at(120, 0, 0, 0, quiet(120, 0, 12)), fall = fallLine(area, r.x, r.z, { yaw: 0, slope: 0 });
  r.yaw = r.view = wrap(fall.yaw + Math.PI); r.a = wrap(runPoint(area, 120, 0).yaw - r.yaw);
  hold(r, 0, 4);
  assert.ok(r.still > 0.95 && r.v === 0, "pointed straight up the hill, standing");
  while (Math.abs(wrap(r.yaw - fall.yaw)) > 1.2) stepRun(area, r, -1, r);
  hold(r, 0, 1);
  assert.ok(r.still < 0.3 && (r.push > 0.5 || r.v > V_MIN * 2), `going again: still ${r.still.toFixed(2)}, push ${r.push.toFixed(2)}, ${r.v.toFixed(1)} m/s`);
});

// --- Into the lift line --------------------------------------------------------------------------

test("the lift line's mouth: the queue's lane back past its tail, the run's last metres beside it, entered pointing at the lift", () => {
  const g = area.gripAt(0, placement()), dx = Math.sin(g.yaw), dz = Math.cos(g.yaw);
  const ox = g.x - dz * GAUGE, oz = g.z + dx * GAUGE, point = (along: number, across: number) => ({ x: ox + dx * along + dz * across, z: oz + dz * along - dx * across });
  // Its frame: the loading point at along 0, the queue GAUGE out.
  const f = liftFrame(area, ox, oz, { along: 0, across: 0 });
  assert.ok(Math.abs(f.along) < 1e-9 && Math.abs(f.across) < 1e-9);
  for (const [along, across, inside] of [
    [-QUEUE - 2, GAUGE, true], [-QUEUE - MOUTH_BACK + 0.5, GAUGE + MOUTH_OUT - 0.5, true], [-1, GAUGE - MOUTH_IN + 0.5, true],
    [-QUEUE - MOUTH_BACK - 0.5, GAUGE, false], [0.5, GAUGE, false], [-QUEUE, GAUGE + MOUTH_OUT + 0.5, false], [-QUEUE, GAUGE - MOUTH_IN - 0.5, false],
  ] as const) {
    const q = point(along, across);
    assert.equal(intoLine(area, q.x, q.z, up), inside, `(${along}, ${across}) pointing up the line: ${inside ? "in" : "out"}`);
  }
  // Pointing at the lift: within TOWARD of straight up the line, either side; not down the run or back down the line.
  const q = point(-QUEUE - 4, GAUGE + 2);
  assert.ok(intoLine(area, q.x, q.z, up + TOWARD - 0.01) && intoLine(area, q.x, q.z, up - TOWARD + 0.01));
  assert.ok(!intoLine(area, q.x, q.z, up + TOWARD + 0.01) && !intoLine(area, q.x, q.z, up - TOWARD - 0.01) && !intoLine(area, q.x, q.z, up + Math.PI));
  // The run's last metres before its stop cross it, its left side included; straight down them points away.
  let crossing = 0;
  for (let u = U_STOP - 12; u <= U_STOP; u += 0.5) for (let s = -LIMIT + 0.5; s < LIMIT; s += 1) {
    const r = runPoint(area, u, s);
    if (intoLine(area, r.x, r.z, up)) crossing++;
    assert.ok(!intoLine(area, r.x, r.z, r.yaw), `straight down the run at (${u}, ${s.toFixed(1)}) is not into the line`);
    assert.ok(Math.abs(wrap(r.yaw - up)) > TOWARD + 0.5, "straight down the run is well clear of pointing at the lift");
  }
  assert.ok(crossing > 50, `the run's end crosses the mouth (${crossing} points)`);
});

test("steered down the run hands off to the bottom it never joins the line; a turn left towards the lift at the bottom does", () => {
  for (const start of [T, T + 40, T + 81.3, T + 120]) {
    const { run, out } = steered(start);
    assert.ok(out.done && run.line() === null, "down the run to its stop: not into the line");
  }
  for (const start of [T, T + 61.7, T + 133]) {
    const { run, out } = steered(start, U_STOP - 10);
    const line = run.line();
    assert.ok(line, `start ${start}: turned towards the lift, it joined the line`);
    assert.ok(out.done, "and its chair took it");
    const ride = run.boarded!();
    assert.ok(ride?.skis === true, "riding up with the skis on");
    assert.equal(run.boarded!(), ride, "the same ride, however often asked");
  }
});

test("up the lift line: smooth from joining, clear of the skiers waiting, its own seat on the first chair with it free, at the seat as the chair comes", () => {
  const taken = takenSeats(area);
  for (const start of [T, T + 61.7, T + 133, T + 200.2, T + 271.9]) {
    let was: SkiPose | null = null, joined = -1, jump = 0, spin = 0, look = 0, roll = 0, fast = 0;
    const { run, out } = steered(start, U_STOP - 10, -1.1, 60, (t, pose, run) => {
      if (was) {
        const dt = 1 / 60;
        if (joined >= 0) {
          jump = Math.max(jump, Math.hypot(pose.x - was.x, pose.z - was.z) / dt);
          spin = Math.max(spin, Math.abs(wrap(pose.yaw - was.yaw)) / dt);
          look = Math.max(look, Math.abs(wrap(pose.heading - was.heading)) / dt);
          roll = Math.max(roll, Math.abs(pose.roll - was.roll) / dt);
        }
      }
      if (joined < 0 && run.line()) { joined = t; fast = run.run()!.v; }
      was = { ...pose };
    });
    const line = run.line()!;
    assert.ok(line, `start ${start}: joined`);
    assert.ok(jump < Math.max(fast, 2.5) + 0.5, `start ${start}: never jumps, never faster than it came (${jump.toFixed(1)} m/s at most, joined at ${fast.toFixed(1)})`);
    assert.ok(spin < 3 && look < 3 && roll < 4, `start ${start}: the skis, the view and the lean turn, never snap (${spin.toFixed(2)}, ${look.toFixed(2)}, ${roll.toFixed(2)} rad/s)`);
    // Its chair: the outer seat, free of skiers, the first such to come round after it is at the top.
    const { chair, seat, since } = line.ride;
    assert.equal(seat, 1, "the outer seat, the lane's side: sliding into it crosses no queue");
    assert.ok(!taken[chair]!.has(seat), "a seat no skier takes");
    assert.ok(since >= line.top + SLIDE - 1e-6, "it is at the lane's top before its chair comes");
    // Clear of every skier on the snow by CLEAR until it slides into its seat; then beside its chair's other rider at most.
    const pose = inLine();
    let least = Infinity, sliding = Infinity;
    for (let s = line.since; s < since; s += 0.05) {
      lineAt(line, s, 0, pose);
      const d = nearest(pose.x, pose.z, s);
      if (s < since - SLIDE) least = Math.min(least, d); else sliding = Math.min(sliding, d);
      // In its lane beside the queue, never in the queue's.
      if (s > line.start + 3 && s < since - SLIDE) assert.ok(liftFrame(area, pose.x, pose.z, { along: 0, across: 0 }).across > GAUGE + 0.8, "beside the queue, not in it");
    }
    assert.ok(least >= CLEAR - 0.1, `start ${start}: clear of the skiers waiting (${least.toFixed(2)} m)`);
    assert.ok(sliding > 0.7, `start ${start}: into its seat beside the other rider, never into them (${sliding.toFixed(2)} m)`);
    // At its chair's arrival it is where it sits on the seat, and done; a moment before, not yet.
    const seated = seatedAt(seatAt(area, line.ride, since, seatPose(), placement()), { x: 0, y: 0, z: 0 });
    assert.ok(!lineAt(line, since - 0.01, 0, pose).done);
    lineAt(line, since, 0, pose);
    assert.ok(pose.done && Math.hypot(pose.x - seated.x, pose.z - seated.z) < 0.02, "on its seat as the chair comes");
    assert.ok(out.done);
  }
});

test("in the line it is a pure function of time: a hidden tab finds it on its chair, riding up with the skis on, and off at the top it skis on from the pair", () => {
  const { run } = steered(T + 61.7, U_STOP - 10, -1.1, 60, undefined, (r) => r.line() !== null);
  const line = run.line()!;
  assert.ok(line);
  // Asked out of order, the same answers.
  const a = inLine(), b = inLine();
  for (const s of [line.since + 3, line.since + 0.5, line.ride.since - 0.4, line.since + 7]) {
    lineAt(line, s, 0, a);
    lineAt(line, line.since + 1, 0, b);
    lineAt(line, s, 0, b);
    assert.deepEqual(a, b);
  }
  // Hidden from just after joining until long after its chair came: done, on its chair.
  const out = skiPose();
  run.pose(line.since + 0.1, out);
  run.pose(line.ride.since + 40, out);
  assert.ok(out.done, "on its chair");
  const riding = run.boarded!()!, seat = seatPose();
  assert.ok(riding.skis, "skis on");
  riding.seat(line.ride.since + 40, seat);
  assert.ok(!seat.done, "riding up");
  // The ride ends at the top whenever it is asked; skiing off starts at the pair, standing.
  const ride: Ride = line.ride, top = ride.since + area.line / LIFT_SPEED + 30;
  assert.ok(riding.seat(top, seat).done, "at the top it is done, however late it is asked");
  const off = riding.skiOff!(top)! as Steered, pair = pairAt(area), r = off.run()!, at = runPoint(area, r.u, r.s);
  assert.ok(Math.hypot(at.x - pair.x, at.z - pair.z) < 0.5 && r.v === 0, "skiing off from the pair at the top, standing");
});
