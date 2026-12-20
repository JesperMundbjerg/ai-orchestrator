import { test } from "node:test";
import assert from "node:assert/strict";
import { POSE, SKIERS, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { generate, chunkAt } from "../src/ui/world/wilds/land.ts";
import { BAND, OFF_CLOSE, OFF_IN, OFF_OPEN, OFF_OUT, OFF_WIDE, liftDistance, offPisteWeight, outerAt, pisteWeight, snowMargin } from "../src/ui/world/regions/mountain/mountain.ts";
import { EAGLE_R, OBSTACLES, touching } from "../src/ui/world/regions/mountain/offPiste.ts";
import { CLIMB, CRASH_V, FALL, H, LIMIT, RESTING, U_STOP, V_MIN, fallLine, leftAt, rightAt, runPoint, startAt, stepRun, uphill, type Run } from "../src/ui/world/regions/mountain/steer.ts";
import { descend, over, runPose, skiing } from "../src/ui/world/regions/mountain/descent.ts";
import { skiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { clearAhead, dropAlong, pilot } from "./ski-pilot.fixture.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A steered state at (u, s), the skis heading `yaw` in the world, at speed v. */
function at(u: number, s: number, yaw: number, v: number): Run {
  const r = startAt(area, 1000, 0, 0, yaw, v, yaw);
  const q = runPoint(area, u, s); r.x = q.x; r.z = q.z; r.u = u; r.s = s; r.yaw = yaw; r.a = wrap(runPoint(area, u, s).yaw - yaw);
  return r;
}
const plan = (r: Run) => ({ x: r.x, z: r.z });
/** How far into the nearest obstacle the eagle is (positive is into it). */
function into(r: Run): number {
  const { x, z } = plan(r);
  let most = -Infinity;
  for (const o of OBSTACLES) most = Math.max(most, o.r + EAGLE_R - Math.hypot(x - o.x, z - o.z));
  return most;
}
/**
 * A clear line `back` metres long into obstacle `n`, passing `offset` metres to its side: the
 * heading nearest straight down the run whose run-up no other obstacle (or the band's sides)
 * comes near. Null if there is none.
 */
function approach(n: number, back: number, offset = 0): { u: number; s: number; yaw: number } | null {
  const o = OBSTACLES[n]!, down = runPoint(area, o.u, o.s).yaw, q = { u: 0, s: 0 };
  for (let k = 0; k <= 16; k++) for (const d of k === 0 ? [down] : [down + k * 0.06, down - k * 0.06]) {
    const fx = Math.sin(d), fz = Math.cos(d);
    // The skis' line through a point `offset` to the obstacle's side, starting `back` before it.
    const px = o.x - fz * offset, pz = o.z + fx * offset, sx = px - fx * back, sz = pz - fz * back;
    const clear = OBSTACLES.every((w, m) => {
      if (m === n) return true;
      const along = (w.x - sx) * fx + (w.z - sz) * fz, side = Math.abs((w.x - sx) * fz - (w.z - sz) * fx);
      return along < -1.5 || along > back + 2 || side > w.r + EAGLE_R + 0.6;
    });
    if (!clear) continue;
    frameOf(sx, sz, o.u, o.s, q);
    if (q.s < LIMIT + 1 || q.s > rightAt(q.u) - 3.5) continue;
    return { u: q.u, s: q.s, yaw: d };
  }
  return null;
}
/** (u, s) of plan point (x, z), from a guess near it: stepped along the run's frame until it lands there. */
function frameOf(x: number, z: number, u: number, s: number, out: { u: number; s: number }) {
  for (let i = 0; i < 40; i++) {
    const p = runPoint(area, u, s), tx = Math.sin(p.yaw), tz = Math.cos(p.yaw), ex = x - p.x, ez = z - p.z;
    u += ex * tx + ez * tz; s += ex * -tz + ez * tx;
  }
  out.u = u; out.s = s;
  return out;
}
function hold(r: Run, steer: number, seconds: number, each?: (r: Run) => void): Run {
  for (let i = 0; i < Math.round(seconds / H); i++) { stepRun(area, r, steer, r); each?.(r); }
  return r;
}
/** Starts on that line, at speed v; it must exist. */
function aimedAt(n: number, back: number, v: number, offset = 0): Run {
  const a = approach(n, back, offset)!;
  return at(a.u, a.s, a.yaw, v);
}
/** The obstacles past the gap's top with a clear 14 m line into them. */
const aimable = OBSTACLES.map((o, n) => ({ o, n })).filter(({ o, n }) => o.u > OFF_OPEN + 4 && approach(n, 14) !== null);

test("the off-piste is a gap in the run's right side, from 62 m down to 190 m, out to 40 m beyond the groomed band; elsewhere the edges are as they were", () => {
  assert.equal(BAND, LIMIT, "the band's right side is the groomed run's");
  for (let u = -13; u <= 330; u += 0.5) {
    if (u <= OFF_IN || u >= OFF_OUT) assert.equal(rightAt(u), LIMIT, `shut at ${u} m: the right side is the groomed edge`);
    else assert.ok(rightAt(u) >= LIMIT && rightAt(u) <= LIMIT + OFF_WIDE);
    if (u >= OFF_OPEN && u <= OFF_CLOSE) assert.equal(outerAt(u), LIMIT + OFF_WIDE, `wide open at ${u} m`);
  }
});

test("its snow is rough and ungroomed, and no skier, no lift and none of the world's own trees or rocks are in it", () => {
  // Skiers over a whole lift cycle, and the lift line: never on the off-piste.
  const p = placement();
  for (let t = 0; t < area.period; t += 0.5) for (let i = 0; i < SKIERS; i++) {
    area.skierAt(i, 1000 + t, p, true);
    if (p.kind !== POSE.sit) assert.equal(offPisteWeight(p.x, p.z), 0, `skier ${i} at ${t} s keeps off it`);
  }
  for (const o of OBSTACLES) assert.ok(liftDistance(o.x, o.z) > 30, "the lift is far from it");
  // The world's trees and rocks are kept out of it (and 4 m past its outer side): only the eagle's obstacles stand there.
  const seen = new Set<string>();
  let places = 0;
  for (const o of OBSTACLES) {
    const [cx, cz] = chunkAt(o.x, o.z);
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const key = `${cx + dx},${cz + dz}`;
      if (seen.has(key)) continue;
      seen.add(key);
      for (const q of generate(cx + dx, cz + dz, office).places) {
        if (q.kind !== "pine" && q.kind !== "oak" && q.kind !== "rock") continue;
        places++;
        assert.equal(offPisteWeight(q.x, q.z), 0, `no ${q.kind} of the world's at (${q.x.toFixed(0)}, ${q.z.toFixed(0)}) on the off-piste`);
      }
    }
  }
  assert.ok(places > 20, `the land beside it has its trees and rocks (${places})`);
  // Rougher than the groomed run beside it: the snow's bumps over a few metres.
  const bumps = (s: number) => {
    let sum = 0, n = 0;
    for (let u = OFF_OPEN; u < OFF_CLOSE; u += 1) {
      const y = (at: number) => { const q = runPoint(area, at, s); return area.groundAt(q.x, q.z); };
      const ya = y(u - 2), yb = y(u), yc = y(u + 2);
      sum += Math.abs(ya + yc - 2 * yb); n++;
    }
    return sum / n;
  };
  assert.ok(bumps(LIMIT + 15) > 2 * bumps(0), `bumpier than the groomed run (${bumps(LIMIT + 15).toFixed(3)} against ${bumps(0).toFixed(3)} m)`);
  const mid = runPoint(area, 100, LIMIT + 20);
  assert.ok(offPisteWeight(mid.x, mid.z) === 1 && pisteWeight(mid.x, mid.z) === 0, "ungroomed snow");
});

test("its trees, rocks and stumps stand inside it, clear of the groomed edge, never overlapping, with room for the eagle between any two", () => {
  assert.ok(OBSTACLES.length >= 60, `plenty of them (${OBSTACLES.length})`);
  for (const kind of [0, 1, 2]) assert.ok(OBSTACLES.some((o) => o.kind === kind), "trees, rocks and stumps");
  OBSTACLES.forEach((o, n) => {
    assert.ok(o.s - o.r >= LIMIT + 3.5 - 1e-9, `clear of the groomed edge (${(o.s - o.r).toFixed(1)} m out)`);
    assert.ok(o.s + o.r <= outerAt(o.u) - 1.5 + 1e-9, "inside the outer side");
    const p = runPoint(area, o.u, o.s);
    assert.ok(Math.hypot(p.x - o.x, p.z - o.z) < 1e-6, "where the run's frame puts it");
    for (let m = 0; m < n; m++) {
      const q = OBSTACLES[m]!, gap = Math.hypot(q.x - o.x, q.z - o.z) - q.r - o.r;
      assert.ok(gap > 2 * EAGLE_R, `obstacles ${m} and ${n} leave the eagle room (${gap.toFixed(2)} m)`);
    }
  });
});

test("touching finds the obstacle the eagle is in contact with, and only that", () => {
  OBSTACLES.forEach((o, n) => {
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      assert.equal(touching(o.x + Math.sin(a) * (o.r + EAGLE_R - 0.01), o.z + Math.cos(a) * (o.r + EAGLE_R - 0.01)), n);
      assert.equal(touching(o.x + Math.sin(a) * (o.r + EAGLE_R + 0.01), o.z + Math.cos(a) * (o.r + EAGLE_R + 0.01)), -1);
    }
  });
  // Anywhere: in contact exactly when some obstacle is within reach.
  let x = 0;
  for (let i = 0; i < 4000; i++) {
    x = (x * 9301 + 49297) % 233280;
    const u = OFF_IN + (x / 233280) * (OFF_OUT - OFF_IN), s = LIMIT + ((i * 7919) % 400) / 10, p = runPoint(area, u, s);
    const hit = OBSTACLES.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < o.r + EAGLE_R);
    assert.equal(touching(p.x, p.z) >= 0, hit);
  }
});

test("straight into an obstacle at speed the eagle crashes: it falls over, lies there, gets up where it fell with its heading, and A or D take it on", () => {
  let crashes = 0;
  for (const { n } of aimable.filter((_, i) => i % 3 === 0)) {
    const r = aimedAt(n, 14, 8), yaw = r.yaw;
    let deepest = -Infinity, fellAt = -1;
    hold(r, 0, 4, (s) => { deepest = Math.max(deepest, into(s)); if (fellAt < 0 && s.crashes) fellAt = s.clock; });
    assert.equal(r.crashes, 1, `obstacle ${n}: one crash`);
    assert.ok(r.hit === n && r.hitAt === fellAt, "into this one, and when");
    assert.ok(deepest < 0.005, `never into it (${deepest.toFixed(4)} m)`);
    crashes++;
    // Down: nothing moves, and no key turns the skis.
    const r2 = aimedAt(n, 14, 8), down: Run[] = [];
    hold(r2, 0, 4, (s) => { if (s.crashes && !down.length) down.push({ ...s }); });
    const lying = down[0]!;
    assert.ok(lying.fallen > FALL - 0.02 && lying.v === 0, "stopped dead, falling over");
    const still = { ...lying };
    hold(still, 1, FALL - 0.05, (s) => assert.ok(s.u === lying.u && s.s === lying.s && s.yaw === lying.yaw && s.v === 0, "lying there, D held, nothing moves"));
    hold(still, 0, 0.1);
    assert.equal(still.fallen, 0, `up after ${FALL} s`);
    assert.ok(Math.abs(wrap(still.yaw - yaw)) < 1e-9, "standing where it fell, its heading as it was");
    // Hands off it stands against the obstacle; it does not fall again.
    const stood = plan(still);
    hold(still, 0, 5);
    const after = plan(still);
    assert.ok(Math.hypot(after.x - stood.x, after.z - stood.z) < 0.05 && still.crashes === 1, "hands off, it stands there");
    // A or D, whichever turns it off the obstacle downhill, and it goes on (until the next tree, if careless).
    const from = plan(still);
    let went = 0;
    for (const key of [-1, 1]) {
      const r3 = { ...still };
      hold(r3, key, 0.6);
      hold(r3, 0, 3, (s) => { if (s.crashes === 1) { const to = plan(s); went = Math.max(went, Math.hypot(to.x - from.x, to.z - from.z)); } });
    }
    assert.ok(went > 3, `obstacle ${n}: turned off it, it goes on (${went.toFixed(1)} m)`);
  }
  assert.ok(crashes >= 5, `crashed into ${crashes} different obstacles`);
});

/** Where standing still hands off is the founder's choice: at an edge's stop, pointing out of the band; or against an obstacle it ran into. */
/** Held where it should be: against an obstacle, at the snow's own edge (the skis on it), or pointing up the snow's slope. */
function waiting(r: Run): boolean {
  return r.touch >= 0 || r.rim || uphill(area, r) || margin(r.x, r.z) < 0.05;
}
/** How far inside the skiable snow (x, z) is (negative off it: the meadow, bare rock). */
function margin(x: number, z: number): number {
  return snowMargin(x, z, area.groundAt(x, z), fallLine(area, x, z, FALL_LINE).slope);
}
const FALL_LINE = { yaw: 0, slope: 0 };

test("the minimum push off the piste: standing anywhere on its rough snow pointed down or across the hill, hands off, the eagle gets going", () => {
  let tried = 0, waited = 0;
  for (let u = OFF_OPEN; u < OFF_CLOSE + 30; u += 6.5) for (let s = LIMIT + 1; s < rightAt(u) - 1; s += 4.3) for (let k = -3; k <= 3; k++) {
    const p = runPoint(area, u, s), px = p.x, pz = p.z;
    if (touching(px, pz) >= 0 || margin(px, pz) < 0.05) continue;
    // Round the snow's own fall line there (down or across the slope).
    const down = fallLine(area, px, pz, FALL_LINE).yaw, a = (k / 3) * (Math.PI / 2 - 0.05), r = at(u, s, wrap(down - a), 0);
    let moved = 0;
    hold(r, 0, 3, (x) => { const q = plan(x); moved = Math.max(moved, Math.hypot(q.x - px, q.z - pz)); });
    tried++;
    if (waiting(r) || r.crashes) { waited++; continue; }
    assert.ok(moved > 1.5 && r.v > V_MIN * 0.6, `from (${u.toFixed(1)}, ${s.toFixed(1)}) pointed ${a.toFixed(2)} off the way down it got going (${moved.toFixed(2)} m, ${r.v.toFixed(2)} m/s)`);
  }
  assert.ok(tried > 400 && waited < tried / 2, `${tried} tried, ${waited} reached the snow's edge or an obstacle within 3 s`);
});

test("up after a crash: pointed squarely at the obstacle it stands against it; a little off its middle, where the snow falls on past it, the minimum push slides it round and on; A or D always take it off", () => {
  let tried = 0;
  for (const { n } of aimable.filter((_, i) => i % 3 === 0)) {
    for (const frac of [0, 0.15, 0.3]) {
      const o = OBSTACLES[n]!;
      if (!approach(n, 14, (o.r + EAGLE_R) * frac)) continue;
      const r = aimedAt(n, 14, 8, (o.r + EAGLE_R) * frac);
      hold(r, 0, 4, () => {});
      if (r.crashes !== 1 || r.hit !== n) continue;
      while (r.fallen > 0) stepRun(area, r, 0, r);
      const up = plan(r), copy = { ...r };
      let freed = Infinity, t = 0;
      hold(r, 0, 6, (x) => { t += H; if (freed === Infinity && x.touch !== n && (x.v > 1 || waiting(x))) freed = t; });
      if (frac === 0) {
        const now = plan(r);
        assert.ok(Math.hypot(now.x - up.x, now.z - up.z) < 0.3, `obstacle ${n}: squarely at it, it stands against it`);
        // Its legs don't push at the obstacle: it stands there on purpose, a shuffle now and then.
        if (r.v < RESTING) assert.ok(r.push < 0.01 && r.still > 0.9, `obstacle ${n}: standing against it, no push (${r.push.toFixed(3)}), still (${r.still.toFixed(2)})`);
      } else if (dropAlong(area, up.x, up.z, copy.yaw) > CLIMB) assert.ok(freed < 4, `obstacle ${n}, ${frac} off its middle: slid round and on (or to an edge's stop) after ${freed.toFixed(1)} s`);
      // (Where the snow doesn't fall on past it, hands off it stands there: the legs don't shuffle it round; A or D do, below.)
      else assert.ok(r.push < 0.01, `obstacle ${n}, ${frac} off its middle on the flat: no shuffling round it (${r.push.toFixed(2)}, ${dropAlong(area, up.x, up.z, copy.yaw).toFixed(3)})`);
      // A or D (whichever turns it off the obstacle): 0.6 s of it, and 2 s on it is going, round the obstacle or clear of it.
      let going = false;
      for (const key of [-1, 1]) {
        const k = { ...copy };
        let path = 0, last = plan(k);
        const way = (x: Run) => { const q = plan(x); path += Math.hypot(q.x - last.x, q.z - last.z); last = q; };
        hold(k, key, 0.6, way);
        hold(k, 0, 1.4, way);
        // (Into the next obstacle on, if careless, is going too.)
        if (k.v > 1 || (path > 1.5 && k.touch !== n)) going = true;
      }
      assert.ok(going, `obstacle ${n}, ${frac} off its middle: A or D took it on`);
      tried++;
    }
  }
  assert.ok(tried >= 8, `${tried} crashes tried`);
});

test("slowly into an obstacle the eagle only stops against it; a glancing touch at speed slides it past", () => {
  let glanced = 0;
  for (const { n } of aimable.filter((_, i) => i % 4 === 1)) {
    // Set off from standing just short of it: under CRASH_V at contact, it is held there without falling.
    const slow = aimedAt(n, 0.4 + EAGLE_R + OBSTACLES[n]!.r, 0);
    let met = -1;
    hold(slow, 0, 4, (s) => { if (met < 0 && s.touch === n) met = s.v; });
    if (met < 0) continue;
    assert.ok(met < CRASH_V, `slow at contact (${met.toFixed(2)} m/s)`);
    assert.equal(slow.crashes, 0, `obstacle ${n}: touched slowly, no fall`);
    assert.ok(slow.v < 0.3 && into(slow) < 0.005, `stopped against it (${slow.v.toFixed(2)} m/s)`);
    // Passing with its edge just in the way (CRASH_V/speed of a head-on), it slides round and on.
    const o = OBSTACLES[n]!, glance = aimedAt(n, 12, 8, (o.r + EAGLE_R) * 0.97);
    // Judged as it leaves it (the next obstacle on is another matter).
    let touched = false, left: Run | null = null, deepest = -Infinity;
    hold(glance, 0, 3, (s) => {
      if (left) return;
      if (s.touch === n) touched = true;
      else if (touched) left = { ...s };
      deepest = Math.max(deepest, into(s));
    });
    if (!touched) continue;
    glanced++;
    const off = left as Run | null;
    assert.ok(off, `obstacle ${n}: it slid off it`);
    assert.equal(off.crashes, 0, `obstacle ${n}: glancing, no fall`);
    assert.ok(off.v > 4 && deepest < 0.005, `slid past and on (${off.v.toFixed(1)} m/s)`);
  }
  assert.ok(glanced >= 2, `glanced off ${glanced}`);
});

test("the off-piste's outer side holds nothing back: pointing out across it the eagle carries on over the snow beyond, never slowed by the old side; steered down the funnel it comes back onto the run", () => {
  // (Until December 2026 an invisible line 2.5 m inside the side stopped it square to it; the founder
  // found such lines brakes: now only the snow's own edge and real obstacles hold it.)
  let tried = 0;
  for (const [from, to, inside, a] of [[OFF_OPEN + 2, OFF_CLOSE - 15, 9, 0.6], [OFF_CLOSE + 8, OFF_OUT - 15, 7, 0]] as const) {
    let u = from;
    for (; u < to; u += 1) {
      const p = runPoint(area, u, rightAt(u) - inside), yaw = p.yaw - a;
      if (clearAhead(p.x, p.z, yaw) && dropAlong(area, p.x, p.z, yaw) > 0.1) break;
    }
    assert.ok(u < to, "a clear way to the side");
    tried++;
    const s = rightAt(u) - inside, r = at(u, s, runPoint(area, u, s).yaw - a, 6);
    let least = Infinity, beyond = 0, slowest = Infinity;
    // (Out across it hands off; down the funnel steered as a skier would, back towards the run: the
    // snow there falls on past the funnel's old side into a dead end of snow, so hands off it would go there.)
    for (let i = 0; i < Math.round((a > 0 ? 3 : 12) / H); i++) {
      const q = stepRun(area, r, a > 0 ? 0 : pilot(area, r), r);
      least = Math.min(least, margin(q.x, q.z));
      if (q.s > rightAt(q.u) + 1) beyond++;
      if (q.touch < 0 && !q.rim && !q.crashes) slowest = Math.min(slowest, q.v);
    }
    assert.ok(least > -0.02, `never off the snow (${least.toFixed(3)} short of its edge)`);
    if (a > 0) assert.ok(beyond > 0 && slowest > 5, `out across the old side onto the snow beyond (${beyond} steps past it), never slower than ${slowest.toFixed(1)} m/s`);
    else {
      assert.ok(r.u > OFF_OUT, `down the funnel, back onto the run (${r.u.toFixed(0)} m down, ${r.v.toFixed(1)} m/s)`);
    }
  }
  assert.equal(tried, 2);
});
test("random keys through the off-piste: never into an obstacle or off the snow, every crash ends standing, and steered out it reaches the bottom", () => {
  let rand = 7, crashes = 0, slowest = 0, stuck = 0;
  const next = () => (rand = (rand * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 12; n++) {
    // In through the gap, at its top, heading out across it.
    const u = OFF_OPEN + next() * 20, s = LIMIT + 1, r = at(u, s, runPoint(area, u, s).yaw - (0.3 + next() * 0.6), 4 + next() * 4);
    const keys = Array.from({ length: 60 }, () => (next() < 0.4 ? 0 : next() < 0.5 ? -1 : 1));
    let t = 0, deepest = -Infinity, wide = Infinity, down = 0, still = 0;
    for (; t < 240 && !r.done; t += H) {
      const key = t < 20 ? keys[Math.floor(t / 0.5) % keys.length]! : r.u > U_STOP - 12 ? 0 : pilot(area, r, (u) => (u > 200 ? 12 : 0));
      stepRun(area, r, key, r);
      deepest = Math.max(deepest, into(r));
      wide = Math.min(wide, margin(r.x, r.z));
      if (r.fallen > 0) down += H;
      // Never stuck: standing, up and hands off, pointed down or across the hill, only ever at an edge's stop or against an obstacle.
      still = r.v < 0.05 && r.fallen === 0 && key === 0 && !waiting(r) ? still + H : 0;
      stuck = Math.max(stuck, still);
    }
    assert.ok(deepest < 0.005, `start ${n}: never into an obstacle (${deepest.toFixed(4)} m)`);
    assert.ok(wide > -0.02, `start ${n}: never off the snow (${wide.toFixed(3)} short of its edge)`);
    assert.ok(down <= r.crashes * (FALL + H) + 1e-6, "down only for its falls");
    assert.ok(r.done, `start ${n}: steered out, it reaches the bottom (${r.crashes} crashes, at u ${r.u.toFixed(0)} s ${r.s.toFixed(1)} after ${t.toFixed(0)} s)`);
    crashes += r.crashes; slowest = Math.max(slowest, t);
  }
  assert.ok(crashes > 0, `careless keys crash (${crashes} in all)`);
  assert.ok(slowest < 200, `the slowest took ${slowest.toFixed(0)} s`);
  assert.ok(stuck < 0.5, `never stuck hands off (stood ${stuck.toFixed(2)} s at most)`);
});

test("drawn, the eagle falls over onto its side away downhill, lies there and gets back up; where it lies does not move", () => {
  const { n } = aimable[0]!, r = aimedAt(n, 14, 8), out = skiPose(), was = { ...r };
  let most = 0, x = NaN, z = NaN, moved = 0;
  for (let i = 0; i < Math.round(6 / H); i++) {
    Object.assign(was, r);
    stepRun(area, was, 0, r);
    runPose(area, was, r, 0.5, out);
    if (was.fallen > 0) {
      most = Math.max(most, Math.abs(out.roll));
      if (x !== x) { x = out.x; z = out.z; }
      moved = Math.max(moved, Math.hypot(out.x - x, out.z - z));
    }
  }
  assert.ok(r.crashes === 1 && most > 1.2, `over on its side (${most.toFixed(2)} rad)`);
  assert.ok(moved < 1e-9, "lying where it fell");
  assert.ok(Math.abs(out.roll) < 0.05, "and back up, standing on its skis");
  assert.equal(over(0), 0);
  assert.equal(over(FALL / 2), 1);
});

test("from the skis, carelessly into the off-piste's trees: the same crashes, falls and path at 30, 60 or 144 fps", () => {
  // The 60 fps run picks its key each sixth of a second (heading 28 m out, whatever is in the way) and the others replay them.
  const keys: number[] = [], start = 2000;
  const target = (u: number) => (u < OFF_IN - 8 ? 0 : LIMIT + 28);
  const sample = (fps: number) => {
    const run = skiing(area, descend(area, start)), out = skiPose(), seen: number[] = [];
    for (let k = 1; k <= fps * 70; k++) {
      const was = (k - 1) / fps, sixth = Math.round(was * 6);
      if (fps === 60 && (k - 1) % 10 === 0) keys[sixth] = pilot(area, run.run(), target, true);
      run.pose(start + k / fps, out, keys[Math.floor(was * 6 + 1e-9)] ?? 0);
      if (k % (fps / 2) === 0) seen.push(out.x, out.z, out.yaw, out.roll);
    }
    const r = run.run()!;
    return { seen, crashes: r.crashes, hitAt: r.hitAt, hit: r.hit };
  };
  const base = sample(60);
  assert.ok(base.crashes >= 1, `it crashes (${base.crashes})`);
  for (const fps of [30, 144]) {
    const other = sample(fps);
    assert.deepEqual([other.crashes, other.hit, other.hitAt], [base.crashes, base.hit, base.hitAt], `${fps} fps: the same crashes`);
    const most = Math.max(...other.seen.map((v, i) => Math.abs(v - base.seen[i]!)));
    assert.ok(most < 1e-6, `${fps} fps: the same path and falls (${most})`);
  }
});
