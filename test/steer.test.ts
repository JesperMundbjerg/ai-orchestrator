import { test } from "node:test";
import { pilot } from "./ski-pilot.fixture.ts";
import assert from "node:assert/strict";
import { GAUGE, POSE, QUEUE, SKIERS, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { descend, pairAt, skiing, type Descent, type Steered } from "../src/ui/world/regions/mountain/descent.ts";
import { skiPose, type SkiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { BOTTOM, TOP, skiableSnow, snowMargin } from "../src/ui/world/regions/mountain/mountain.ts";
import { CLIMB, GAP, SKID_MOST, U_TOP, H, LIMIT, STATION_DOWN, STATION_R, STILL, U_STOP, V_MIN, copyRun, fallLine, runPoint, startAt, stepRun, uphill, type Run } from "../src/ui/world/regions/mountain/steer.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const p = placement();

/** A steered state at (u, s) on the run, the skis at angle a to the way down, at speed v. */
function at(u: number, s: number, a: number, v: number, clock: number): Run {
  const pair = pairAt(area), r = startAt(area, clock, pair.x, pair.z, 0, 0, 0);
  const q = runPoint(area, u, s); r.x = q.x; r.z = q.z; r.u = u; r.s = s; r.a = a; r.v = v;
  r.yaw = runPoint(area, u, s).yaw - a; r.view = r.yaw;
  return r;
}
/** The nearest skier on the snow to a plan point at a time. */
function nearest(x: number, z: number, seconds: number): number {
  let least = Infinity;
  for (let i = 0; i < SKIERS; i++) if (area.skierAt(i, seconds, p, true).kind !== POSE.sit) least = Math.min(least, Math.hypot(p.x - x, p.z - z));
  return least;
}
/** A moment when no skier on the snow comes within 25 m of (u, s) for the next `long` seconds, so nothing nudges the eagle. */
function quiet(u: number, s: number, long = 6): number {
  const q = runPoint(area, u, s), x = q.x, z = q.z;
  for (let c = T; c < T + area.period; c += 0.5) {
    let clear = true;
    for (let t = 0; t <= long && clear; t += 0.25) clear = nearest(x, z, c + t) > 25;
    if (clear) return c;
  }
  throw new Error("no quiet moment");
}
/** Steps held for `seconds` with a steer; calls `each` after every step. */
function hold(r: Run, steer: number, seconds: number, each?: (r: Run) => void): Run {
  for (let i = 0; i < Math.round(seconds / H); i++) { stepRun(area, r, steer, r); each?.(r); }
  return r;
}
const plan = (r: Run) => ({ x: r.x, z: r.z });
/** How far inside the snow's edge the eagle is (its margin: 0 at the edge). */
const nearEdge = (r: Run) => snowMargin(r.x, r.z, area.groundAt(r.x, r.z), fallLine(area, r.x, r.z, { yaw: 0, slope: 0 }).slope);

/**
 * The founder steering down the run: the careful test pilot (test/ski-pilot.fixture.ts), back
 * towards the centreline from anywhere on the snow, over to the right of the lift line on the lower
 * run (nothing herds it there any more: the founder chooses), and hands off in the run's last few
 * metres, to stop there.
 */
const homeward = (r: Run | null) => (r && r.u > U_STOP - 12 ? 0 : pilot(area, r, (u) => (u > 200 ? 10 : 0)));
/** A whole descent from skis on at `start`, drawn at `fps`, with `steer(t, run)` held at each frame (t seconds since skis on). */
function descent(start: number, steer: (t: number, r: Run | null) => number, fps = 60, frames: (t: number, pose: SkiPose, run: Steered, d: Descent) => void = () => {}) {
  const d = descend(area, start), run = skiing(area, d), out = skiPose();
  let t = 0, k = 0;
  for (; t < 300; k++) {
    t = (k + 1) / fps;
    run.pose(start + t, out, steer(t, run.run()));
    frames(t, out, run, d);
    if (out.done) break;
  }
  return { d, run, out, t };
}

test("A turns the skis left and D right, as the founder sees them from behind, and let go the turn eases out and the heading holds", () => {
  const c = quiet(60, 0, 8);
  for (const key of [-1, 1]) {
    const r = at(60, -key * 12, 0, 7, c), from = plan(r), yaw = r.yaw;
    // The ski camera faces the heading (Player's facing()); its right on screen is (cos, sin) of that view yaw.
    const view = Math.atan2(Math.sin(r.view), -Math.cos(r.view)), rx = Math.cos(view), rz = Math.sin(view);
    hold(r, key, 1);
    const to = plan(r), onScreen = (to.x - from.x) * rx + (to.z - from.z) * rz;
    assert.ok(Math.sign(onScreen) === key && Math.abs(onScreen) > 1, `${key < 0 ? "A" : "D"} moves ${key < 0 ? "left" : "right"} on screen (${onScreen.toFixed(2)} m)`);
    assert.ok(Math.sign(r.a) === key && Math.abs(r.a) > 0.6, `the skis turn ${key < 0 ? "left" : "right"} of the way down (${r.a.toFixed(2)} rad)`);
    assert.ok(Math.sign(wrap(r.yaw - yaw)) === -key, "the heading turns that way");
    assert.ok(Math.sign(r.lean) === key && Math.abs(r.lean) > 0.3, `leaning into the turn (${r.lean.toFixed(2)})`);
    // Let go: the turn eases out, no snap, and then the skis keep the heading they were left at; they
    // do not come back round to point down the run.
    const turned = wrap(r.yaw - yaw);
    let turnStep = 0, last = r.turn, yawStep = 0, lastYaw = r.yaw;
    hold(r, 0, 2.5, (s) => {
      turnStep = Math.max(turnStep, Math.abs(s.turn - last)); last = s.turn;
      yawStep = Math.max(yawStep, Math.abs(wrap(s.yaw - lastYaw))); lastYaw = s.yaw;
    });
    assert.ok(turnStep < 0.04, `the turn eases out (${turnStep.toFixed(3)} a step)`);
    assert.ok(yawStep < 1.5 * H, `the skis never snap round (${(yawStep / H).toFixed(2)} rad/s at most)`);
    assert.equal(r.turn, 0, "the turn has eased out");
    const left = wrap(r.yaw - yaw);
    assert.ok(Math.sign(left) === Math.sign(turned) && Math.abs(left) >= Math.abs(turned), `still turned the way the key took it (${left.toFixed(2)} rad, ${turned.toFixed(2)} when let go)`);
    assert.ok(!r.rim, `clear of the snow's edge (${r.s.toFixed(1)} m)`);
    const held = r.yaw;
    hold(r, 0, 1);
    assert.equal(r.yaw, held, "and hands off, the heading holds exactly");
  }
});

test("speed builds down the fall line, drops turning across it, and pointing back up stops the eagle", () => {
  const c = quiet(60, 0);
  const down = hold(at(60, 0, 0, 2, c), 0, 3);
  assert.ok(down.v > 6, `down the fall line it speeds up (${down.v.toFixed(1)} m/s after 3 s)`);
  const straight = hold(at(60, 0, 0, 7, c), 0, 1.5), across = hold(at(60, 0, 0, 7, c), 1, 1.5);
  assert.ok(across.v < 7 && across.v < straight.v - 1, `turning across slows it (${across.v.toFixed(1)} against ${straight.v.toFixed(1)} m/s)`);
  let stopped = Infinity;
  hold(at(60, 0, 0, 7, c), 1, 5, (r) => { stopped = Math.min(stopped, r.v); });
  assert.equal(stopped, 0, "held round to point back up, it stops");
  // Hands off from the pair it runs fast, the air setting its top speed (test/ski-real.test.ts has the numbers).
  for (const key of [0, -1, 1]) {
    let top = 0;
    descent(T, (t, r) => (t < 20 ? key : homeward(r)), 60, (_, __, run) => { const r = run.run(); if (r) top = Math.max(top, r.v); });
    assert.ok(top > (key === 0 ? 12 : 5) && top < 17, `top speed ${top.toFixed(1)} m/s with steer ${key} for 20 s, then steered down the run`);
  }
});

test("pointing up the hill the eagle never skis uphill on its own: hands off, pointed up steeper than CLIMB it stays put, and moving uphill it slows to a stop", () => {
  // (The rule was "more than UPHILL, 90°, from the run's way down"; now it is the snow's own slope
  // along the skis, so the legs skate up a gentle rise of up to CLIMB and stop at anything steeper.)
  const fall = { yaw: 0, slope: 0 };
  for (const u of [40, 120, 200]) {
    const c = quiet(u, 0), q = runPoint(area, u, 0);
    fallLine(area, q.x, q.z, fall);
    const square = Math.asin(Math.min(1, CLIMB / fall.slope));
    for (const off of [Math.PI, 2.5, -2.5, Math.PI / 2 + square + 0.15, -Math.PI / 2 - square - 0.15]) {
      const r = at(u, 0, 0, 0, c);
      r.yaw = r.view = wrap(fall.yaw + off); r.a = wrap(q.yaw - r.yaw);
      assert.ok(uphill(area, r), "pointed up steeper than CLIMB");
      const h0 = area.groundAt(r.x, r.z);
      let highest = -Infinity;
      hold(r, 0, 4, (s) => { highest = Math.max(highest, area.groundAt(s.x, s.z) - h0); });
      assert.ok(highest < 0.01, `from rest at u ${u}, ${off.toFixed(2)} off the fall line: never higher (${highest.toFixed(3)} m)`);
    }
    // Moving straight up the run with no key: while the snow rises along its skis it slows every step,
    // and it climbs no higher than its speed carries it.
    const r = at(u, 0, Math.PI, 6, c), h0 = area.groundAt(r.x, r.z);
    let last = r.v, faster = 0, highest = -Infinity;
    hold(r, 0, 2, (s) => {
      const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
      const rises = area.groundAt(s.x + fx * 2, s.z + fz * 2) - area.groundAt(s.x - fx * 2, s.z - fz * 2) > CLIMB * 4;
      if (rises && s.v > last + 1e-9) faster++;
      last = s.v; highest = Math.max(highest, area.groundAt(s.x, s.z) - h0);
    });
    assert.equal(faster, 0, "pointing up a real slope it never speeds up");
    assert.ok(highest <= (6 * 6) / (2 * 9.81) + 0.05, `it climbs no higher than its speed carries it (${highest.toFixed(2)} m)`);
  }
});

test("the minimum push: standing anywhere on the run pointed down it or across it, hands off, the eagle gets going and keeps going; no lane or side brakes it", () => {
  // (Before December 2026 it stopped "at an edge's stop" pointing out of the groomed band; there
  // is no such stop now: the snow beyond the band is skied like any other.)
  let tried = 0, edged = 0;
  for (let u = -8; u < U_STOP - 40; u += 29) for (let s = -LIMIT + 1; s < LIMIT - 1; s += 7) for (let k = -3; k <= 3; k++) {
    const r = at(u, s, 0, 0, quiet(u, s, 4)), q = runPoint(area, u, s), fall = fallLine(area, r.x, r.z, { yaw: 0, slope: 0 });
    // Down the fall line, and round to straight across it either way (a hundredth of a radian inside).
    r.yaw = r.view = wrap(fall.yaw + (k / 3) * (Math.PI / 2 - 0.01)); r.a = wrap(q.yaw - r.yaw);
    let slowest = Infinity, moved = 0, step = 0, lx = r.x, lz = r.z, rimmed = false;
    hold(r, 0, 4, (x) => { if (step * H > 2 && x.rim) rimmed = true; if (++step * H > 2 && !uphill(area, x) && fromStation(x.x, x.z) > STATION_R + 1 && x.u > U_TOP + 1) slowest = Math.min(slowest, x.v); moved += Math.hypot(x.x - lx, x.z - lz); lx = x.x; lz = x.z; });
    tried++;
    // Into an obstacle (a tree or a rock): test/offpiste.test.ts. (Round the top station, or along the
    // top of the run above it, where the skis meet the mountain's top, U_TOP, is going too.)
    if (r.crashes || r.touch >= 0) continue;
    // At the snow's own edge (the piste's side where the meadow begins below the snow line), square
    // on: it stops there until the skis come round along it (a held key always frees it: test/ski-free.test.ts).
    if (rimmed) { edged++; continue; }
    assert.ok(moved > 1.5, `from (${u}, ${s.toFixed(1)}) pointed ${(k / 3).toFixed(2)} of square off the fall line it got going (${moved.toFixed(2)} m)`);
    assert.ok(slowest >= V_MIN * 0.75, `from (${u}, ${s.toFixed(1)}) pointed ${(k / 3).toFixed(2)} of square off the fall line: kept going, at ${slowest.toFixed(2)} m/s at least over its last 2 s (ended at ${r.u.toFixed(1)}, ${r.s.toFixed(2)}, v ${r.v.toFixed(2)}, rim ${r.rim})`);
  }
  assert.ok(tried > 150 && edged < tried * 0.2, `${tried} tried, ${edged} met the snow's edge`);
});

test("past the groomed band's sides nothing brakes: pointed out of it on snow at speed, the eagle skis on onto the snow beyond, its heading its own", () => {
  for (const side of [-1, 1]) {
    const c = quiet(45, side * 10, 12), r = at(45, side * 10, side * 0.8, 8, c), yaw = r.yaw;
    let slowest = Infinity;
    hold(r, 0, 2.5, (s) => { if (!s.rim) assert.equal(s.yaw, yaw, "hands off, only the snow's edge turns the skis"); slowest = Math.min(slowest, s.v); });
    assert.ok(side * r.s > LIMIT + 1, `${side < 0 ? "left" : "right"}: out past the band's side (${r.s.toFixed(1)} m across)`);
    assert.ok(slowest > 5, `never braked (${slowest.toFixed(1)} m/s at its slowest)`);
  }
});

test("held hard left or hard right for a minute, the eagle stays on the snow and the skis never snap, and then steered down the run it finishes", () => {
  for (const key of [-1, 1]) {
    let off = 0, yawStep = 0, last: number | null = null;
    const { out: end, run } = descent(T, (t, r) => (t < 60 ? key : homeward(r)), 60, (_, pose, run) => {
      const r = run.run();
      if (r) {
        if (!skiableSnow(r.x, r.z, area.groundAt(r.x, r.z), 0)) off++;
        if (last !== null) yawStep = Math.max(yawStep, Math.abs(wrap(pose.yaw - last)));
        last = pose.yaw;
      }
    });
    assert.equal(off, 0, `${key < 0 ? "left" : "right"}: never off the snow`);
    assert.ok(yawStep < 0.07, `the skis turn, never snap (${(yawStep * 60).toFixed(2)} rad/s at most)`);
    assert.ok(end.done || run.line(), "and it reaches the bottom");
  }
});

/** A small seeded random: the same input every run of the test. */
function random(seed: number) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; x ^= x >>> 12; return x / 4294967296; };
}

test("hands off the skis start straight down the run's first heading and keep their heading in the world: only A and D turn them, and the snow's edge", () => {
  // (Before December 2026 only A and D ever turned them; now at the snow's edge the skis follow it round, the way a skier does where the snow ends.)
  const first = runPoint(area, 0, 0).yaw;
  let handsOff = 0, atEdges = 0, skiersNear = 0, stopped = 0;
  for (let n = 0; n < 16; n++) {
    const start = T + n * (area.period / 16) + 0.37, rand = random(n + 101), changes: [number, number][] = [];
    // Hands off from the skis going on (even n), or some keys first (A, D or none for 0.3 to 2 s, the
    // first 20 s), then steered down the run until 35 s, then hands off; 60 s in all.
    for (let t = 0; t < 20;) { changes.push([t, n % 2 ? [-1, 0, 1][Math.floor(rand() * 3)]! : 0]); t += 0.3 + rand() * 1.7; }
    let i = 0, started = false, was: Run | null = null, key = 0;
    const steer = (t: number, r: Run | null) => {
      while (i + 1 < changes.length && changes[i + 1]![0] <= t) i++;
      return t < 20 ? changes[i]![1] : n % 2 && t < 35 ? homeward(r) : 0;
    };
    descent(start, (t, r) => (key = t > 60 ? 0 : steer(t, r)), 60, (t, pose, run, d) => {
      const r = run.run();
      if (!r || t > 60) return;
      if (!started) {
        started = true;
        if (n % 2 === 0) assert.ok(Math.abs(wrap(r.yaw - first)) < 1e-9 && r.clock - d.since <= 1 / 60 + 1e-9, `hands off, start ${n} sets off from the pair pointing straight down the run's first heading`);
      }
      if (was && key === 0 && was.turn === 0 && !r.done) {
        handsOff++;
        if (Math.abs(r.s) > LIMIT) atEdges++;
        if (nearest(pose.x, pose.z, start + t) < 8) skiersNear++;
        // Several steps go by between frames; the heading still did not change, past the band's sides, by a skier or not (the snow's edge aside, and the skid it leaves dragging the skis round).
        if (!r.rim && !was.rim && nearEdge(r) > 0.1 && nearEdge(was) > 0.1 && r.touch < 0 && was.touch < 0 && r.crashes === was.crashes && Math.abs(was.skid) < SKID_MOST - 0.01 && Math.abs(r.skid) < SKID_MOST - 0.01) assert.equal(r.yaw, was.yaw, `start ${n} at ${t.toFixed(2)} s, ${r.s.toFixed(1)} m across: hands off the heading holds`);
      }
      was = { ...r };
    });
    if (n % 2 === 0) {
      // Hands off all the way: no side stopped it; it went on down past where the old band's edge would have (u 18).
      const w = was as Run | null;
      assert.ok(w && w.u > 40, `start ${n}: hands off, it went on down (to u ${w?.u.toFixed(1)})`);
      stopped++;
    }
  }
  assert.ok(handsOff > 10000 && atEdges > 1000 && skiersNear > 0, `checked over ${handsOff} frames hands off, ${atEdges} past the band's sides, ${skiersNear} with a skier within 8 m`);
  assert.equal(stopped, 8);
});

test("over a lift cycle of starts, with random steering, the eagle never overlaps a skier and always reaches the bottom", () => {
  let least = Infinity, shoved = 0, slowest = 0;
  const starts = 16;
  for (let n = 0; n < starts; n++) {
    const start = T + n * (area.period / starts) + 0.37, rand = random(n + 1), changes: [number, number][] = [];
    // Random keys for the first minute: A, D or none, each for 0.2 to 2.5 s; then back down the run.
    for (let t = 0; t < 60;) { changes.push([t, [-1, 0, 1][Math.floor(rand() * 3)]!]); t += 0.2 + rand() * 2.3; }
    let i = 0;
    const steer = (t: number, r: Run | null) => { while (i + 1 < changes.length && changes[i + 1]![0] <= t) i++; return t < 60 ? changes[i]![1] : homeward(r); };
    const { run, out, t } = descent(start, steer, 60, (t, pose, _, d) => { if (t >= d.steers - d.since) least = Math.min(least, nearest(pose.x, pose.z, start + t)); });
    assert.ok(out.done, `start ${n}: reaches the bottom (after ${t.toFixed(0)} s)`);
    shoved += run.run()!.shoved; slowest = Math.max(slowest, t);
  }
  // Held to GAP at every step; a drawn frame (between two steps, against the skiers at the frame's own time) may be a few cm closer.
  assert.ok(least >= GAP - 0.15, `never closer than ${GAP} m to a skier on the snow (${least.toFixed(2)} m)`);
  assert.ok(shoved / starts < 120 * 2, `pushed out of a skier's way only now and then (${(shoved / starts / 120).toFixed(2)} s a descent on average)`);
  assert.ok(slowest < 200, `the slowest took ${slowest.toFixed(0)} s`);
});

test("steered down the run and let go at the bottom, it comes to a stop beside the base station, clear of the queue, and stays stopped", () => {
  // (The stop was the run-out's brake within its last 45 m; now it is the eagle standing hands off anywhere in the bottom STILL metres and beyond.)
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  const down = (_: number, r: Run | null) => homeward(r);
  for (const [start, steer] of [[T, down], [T + 40, down], [T + 81.3, (t: number, r: Run | null) => (t > 7 && t < 50 ? -1 : homeward(r))], [T + 120, (t: number, r: Run | null) => (t > 7 && t < 50 ? 1 : homeward(r))]] as const) {
    const { run, out, t } = descent(start, steer);
    assert.ok(out.done && t < 150, `stops (after ${t.toFixed(0)} s)`);
    const r = run.run()!;
    assert.ok(r.u > U_STOP - STILL, `at the bottom of the run (u ${r.u.toFixed(1)}, from ${(U_STOP - STILL).toFixed(0)})`);
    assert.ok(Math.hypot(out.x - BOTTOM.x, out.z - BOTTOM.z) < 40, `beside the base station (${Math.hypot(out.x - BOTTOM.x, out.z - BOTTOM.z).toFixed(1)} m)`);
    for (let q = 0; q <= QUEUE; q++) assert.ok(Math.hypot(BOTTOM.x + dz * GAUGE - dx * q - out.x, BOTTOM.z - dx * GAUGE - dz * q - out.z) > 6, "clear of the queue");
    const later = run.pose(start + t + 600, skiPose(), 1);
    assert.ok(later.done && Math.hypot(later.x - out.x, later.z - out.z) < 1e-9, "and stays stopped, whatever is held");
  }
});

test("the frame rate doesn't change the path", () => {
  // Keys change on whole sixths of a second, where a frame lands at every rate below, and each frame
  // passes on the key held since the frame before: the same steps get the same key at any rate. The
  // first 35 s are fixed keys; after that the keys are the founder's, steering down the run, decided
  // every sixth of a second in the 60 fps run (which records them) and replayed at the other rates.
  const fixed = (t: number) => (t >= 8 && t < 10.5 ? -1 : t >= 13 && t < 16 ? 1 : t >= 20 && t < 21 ? -1 : t >= 30 && t < 34 ? 1 : 0);
  const later: number[] = [];
  const sample = (fps: number) => {
    const d = descend(area, T), run = skiing(area, d), out = skiPose(), at: { x: number; z: number; yaw: number }[] = [];
    for (let k = 1; k <= fps * 150; k++) {
      const t = k / fps, was = (k - 1) / fps, sixth = Math.round(was * 6);
      if (fps === 60 && was >= 35 && (k - 1) % 10 === 0) later[sixth] = homeward(run.run());
      run.pose(T + t, out, was < 35 ? fixed(was) : later[Math.floor(was * 6 + 1e-9)] ?? 0);
      if (k % (fps / 2) === 0) at.push({ x: out.x, z: out.z, yaw: out.yaw });
      if (out.done) return { at, t };
    }
    return { at, t: Infinity };
  };
  const base = sample(60);
  assert.ok(base.t < 150, "the steered descent finishes");
  for (const fps of [30, 120, 144]) {
    const r = sample(fps);
    let worst = 0, turned = 0;
    for (let i = 0; i < Math.min(r.at.length, base.at.length); i++) {
      worst = Math.max(worst, Math.hypot(base.at[i]!.x - r.at[i]!.x, base.at[i]!.z - r.at[i]!.z));
      turned = Math.max(turned, Math.abs(wrap(base.at[i]!.yaw - r.at[i]!.yaw)));
    }
    assert.ok(worst < 0.05 && turned < 0.01, `${fps} fps: the same path as 60 fps (${(worst * 100).toFixed(1)} cm, ${turned.toFixed(4)} rad apart at most)`);
    assert.ok(Math.abs(r.t - base.t) < 0.05, `${fps} fps: the same finish (${r.t.toFixed(2)} s against ${base.t.toFixed(2)} s)`);
  }
});

/** Plan distance from the top station: its bull wheel, and the line's first STATION_DOWN metres below it. */
function fromStation(x: number, z: number): number {
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  const down = Math.max(0, Math.min(STATION_DOWN, -((x - TOP.x) * dx + (z - TOP.z) * dz)));
  return Math.hypot(x - (TOP.x + -dx * down), z - (TOP.z + -dz * down));
}

test("the skis go on at the pair, standing, pointing straight down the run's first heading; A or D steers from that moment, with no jump, the turn its way", () => {
  const d = descend(area, T), step = 1 / 60, pair = pairAt(area), first = runPoint(area, 0, 0).yaw;
  assert.ok(d.steers === d.since && d.wait === 0, "no wait and no glide: steering starts as the skis go on");
  // Pressed at once, after half a second (gravity has it moving), and after a second and a half.
  for (const press of [0, 0.5, 1.5]) {
    for (const key of [-1, 1]) {
      const hands = skiing(area, d), steered = skiing(area, d), a = skiPose(), b = skiPose();
      hands.pose(T, a, 0); steered.pose(T, b, 0);
      assert.ok(Math.hypot(b.x - pair.x, b.z - pair.z) < 1e-6 && Math.abs(wrap(b.yaw - first)) < 1e-9 && steered.run()!.v === 0, "at the pair, standing, pointing down the run's first heading");
      let t = 0;
      for (; t < press - step / 2;) { t += step; hands.pose(T + t, a, 0); steered.pose(T + t, b, 0); }
      // The view's right on screen as the key goes down; a second later the eagle has turned and gone that way.
      const view = Math.atan2(Math.sin(b.heading), -Math.cos(b.heading)), rx = Math.cos(view), rz = Math.sin(view), yaw0 = b.yaw;
      let last = { ...b }, jump = 0;
      for (let k = 0; k < 60; k++) {
        t += step; hands.pose(T + t, a, 0); steered.pose(T + t, b, key);
        jump = Math.max(jump, Math.hypot(b.x - last.x, b.z - last.z) / step); last = { ...b };
      }
      assert.ok(jump < 12, `no jump (${jump.toFixed(1)} m/s at most)`);
      assert.ok(Math.sign(wrap(b.yaw - yaw0)) === -key && Math.abs(wrap(b.yaw - yaw0)) > 0.5, `${key < 0 ? "A" : "D"} at ${press} s: the skis turned ${key < 0 ? "left" : "right"} (${wrap(b.yaw - yaw0).toFixed(2)} rad)`);
      assert.ok(Math.abs(wrap(a.yaw - first)) < 1e-9, "hands off, the other kept its heading");
      const onScreen = (b.x - a.x) * rx + (b.z - a.z) * rz;
      assert.ok(Math.sign(onScreen) === key, `and it went ${key < 0 ? "left" : "right"} of where hands off would be (${onScreen.toFixed(2)} m on screen)`);
      // Then steered down the run, it skis on down to the stop.
      for (; t < 300 && !b.done; t += step) steered.pose(T + t, b, homeward(steered.run()));
      // (Hands off on the lower run it rolls on until the flat now, then ploughs: a little further on.)
      assert.ok(b.done && Math.hypot(b.x - BOTTOM.x, b.z - BOTTOM.z) < 40, "and still stops beside the base station");
    }
  }
});

test("steering from the pair, the eagle slides round the top station and the skiers, never into them, and reaches the bottom", () => {
  let station = Infinity, least = Infinity, slowest = 0;
  const next = random(11);
  // Half held A from the pair for 5 s (left, round towards the station), half random keys from a random moment; then back down the run.
  for (let i = 0; i < 16; i++) {
    const start = T + i * (area.period / 16) + 0.21, d = descend(area, start), run = skiing(area, d), out = skiPose(), towards = i % 2 === 0;
    const press = towards ? 0.1 : next() * 5, keys = Array.from({ length: 200 }, () => (next() < 0.3 ? 0 : next() < 0.5 ? -1 : 1));
    let t = 0;
    for (; t < 300 && !out.done; t += 1 / 60) {
      run.pose(start + t, out, t < press ? 0 : t > press + 40 ? homeward(run.run()) : towards ? (t < press + 5 ? -1 : homeward(run.run())) : keys[Math.floor((t - press) / 0.8) % keys.length]!);
      if (t < press) continue;
      station = Math.min(station, fromStation(out.x, out.z));
      least = Math.min(least, nearest(out.x, out.z, start + t));
    }
    assert.ok(out.done, `start ${i} reaches the bottom`);
    slowest = Math.max(slowest, t);
  }
  assert.ok(station >= STATION_R - 0.05, `never into the top station or the low chairs coming into it (${station.toFixed(2)} m from its line)`);
  assert.ok(least >= GAP - 0.15, `never closer than ${GAP} m to a skier on the snow (${least.toFixed(2)} m)`);
  assert.ok(slowest < 200, `the slowest took ${slowest.toFixed(0)} s`);
});

test("a hidden tab pauses the descent: it goes on from where it was", () => {
  const d = descend(area, T), run = skiing(area, d), out = skiPose();
  let t = 0;
  for (; t < 25; t += 1 / 60) run.pose(T + t, out, 0);
  const before = { x: out.x, z: out.z };
  // No frames for five minutes, then one.
  run.pose(T + t + 300, out, 0);
  assert.ok(!out.done, "not at the bottom");
  assert.ok(Math.hypot(out.x - before.x, out.z - before.z) < 1.5, "a frame's travel at most from where it was");
});

test("a step is a pure function of the state and the steer, and never touches the skiers", () => {
  const c = quiet(80, 5), r = at(80, 5, 0.3, 6.5, c), copy = { ...r };
  const a = stepRun(area, r, -1, { ...r }), b = stepRun(area, r, -1, { ...r });
  assert.deepEqual(a, b, "the same state and steer give the same next state");
  assert.deepEqual(r, copy, "the state stepped from is left as it was");
  assert.equal(a.clock, r.clock + H);
  const into = copyRun(r, { ...r });
  assert.deepEqual(stepRun(area, into, -1, into), a, "stepping in place gives the same");
});
