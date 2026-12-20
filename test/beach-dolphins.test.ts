import test from "node:test";
import assert from "node:assert/strict";
import { BLOWHOLE, buildDolphin, flexAt, HALF_DEPTH, LENGTH, lift, NOSE_X, TRIANGLES } from "../src/ui/world/regions/beach/dolphinShape.ts";
import {
  airtime, breaks, createPod, DEEPEST, effectsAt, emptyEffects, eventAt, heightAt, LOOP, newPose, nose, POD, poseAt, RINGS, SPRAY, SPRAY_STRIDE, type Pose,
} from "../src/ui/world/regions/beach/dolphinPod.ts";

const SEA = { centre: { x: 12, z: -180 }, water: -0.8, radius: 45 };
const pose = (): Pose => newPose();
const STEP = 0.05;

test("the dolphin is one closed, outward-facing body with its fins, about a bottlenose's size and bulk", () => {
  const m = buildDolphin();
  assert.equal(m.indices.length / 3, TRIANGLES);
  assert.ok(m.positions.length / 3 < 65536);
  for (const i of m.indices) assert.ok(i < m.positions.length / 3);
  // Signed volume of the body alone (closed): positive means its triangles face outwards.
  const p = m.positions, vol = (start: number, count: number) => {
    let v = 0;
    for (let t = start; t < start + count; t += 3) {
      const a = m.indices[t]! * 3, b = m.indices[t + 1]! * 3, c = m.indices[t + 2]! * 3;
      v += (p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) / 6;
    }
    return v;
  };
  const body = m.parts.find((q) => q.name === "body")!;
  const v = vol(body.start, body.count);
  // A 2.6 m bottlenose weighs about 200-300 kg, near water's density.
  assert.ok(v > 0.15 && v < 0.35, `body volume ${v.toFixed(3)} m³`);
  // Every part faces away from its own middle.
  for (const part of m.parts) {
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (let t = part.start; t < part.start + part.count; t++) { const k = m.indices[t]! * 3; cx += p[k]!; cy += p[k + 1]!; cz += p[k + 2]!; n++; }
    cx /= n; cy /= n; cz /= n;
    let out = 0;
    for (let t = part.start; t < part.start + part.count; t += 3) {
      const a = m.indices[t]! * 3, b = m.indices[t + 1]! * 3, c = m.indices[t + 2]! * 3;
      const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!, wx = p[c]! - p[a]!, wy = p[c + 1]! - p[a + 1]!, wz = p[c + 2]! - p[a + 2]!;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      out += nx * ((p[a]! + p[b]! + p[c]!) / 3 - cx) + ny * ((p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3 - cy) + nz * ((p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3 - cz);
    }
    assert.ok(out > 0, `${part.name} faces inwards`);
  }
  // Proportions: nose to fluke tips, the flukes' span, the dorsal fin standing above the back, flippers below the midline.
  const bounds = (name: string) => {
    const q = m.parts.find((r) => r.name === name)!, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let t = q.start; t < q.start + q.count; t++) for (let k = 0; k < 3; k++) { const x = p[m.indices[t]! * 3 + k]!; lo[k] = Math.min(lo[k]!, x); hi[k] = Math.max(hi[k]!, x); }
    return { lo, hi };
  };
  const b = bounds("body"), dorsal = bounds("dorsal"), flukes = [bounds("fluke right"), bounds("fluke left")], flipper = bounds("flipper right");
  assert.ok(Math.abs(b.hi[0]! - NOSE_X) < 0.01 && Math.abs(b.hi[0]! - b.lo[0]! - LENGTH) < 0.02);
  assert.ok(flukes[0]!.hi[2]! - flukes[1]!.lo[2]! > 0.6 && flukes[0]!.hi[2]! - flukes[1]!.lo[2]! < 0.75, "fluke span about a quarter of the length");
  assert.ok(Math.min(flukes[0]!.lo[0]!, flukes[1]!.lo[0]!) < b.lo[0]!, "the fluke tips sweep back past the notch");
  assert.ok(dorsal.hi[1]! - b.hi[1]! > 0.22, "dorsal fin stands above the back");
  assert.ok(dorsal.hi[0]! < 0 && dorsal.lo[0]! > -0.7, "dorsal fin a little behind the middle");
  assert.ok(flipper.lo[1]! < -0.2 && flipper.hi[2]! > 0.3, "flippers reach out and down");
  assert.ok(BLOWHOLE.x < NOSE_X - 0.3 && BLOWHOLE.x > 0);
});

test("the tail beat bends the rear and leaves the head nearly still, keeping the body's length", () => {
  const out = [0, 0, 0];
  flexAt(0.3, 0.1, 0.05, 1.3, 0, out);
  assert.deepEqual(out.map((v) => +v.toFixed(9)), [0.3, 0.1, 0.05]);
  let head = 0, tail = 0;
  for (let ph = 0; ph < Math.PI * 2; ph += 0.1) {
    head = Math.max(head, Math.abs(flexAt(NOSE_X - 0.1, 0, 0, ph, 0.13, out)[1]!));
    tail = Math.max(tail, Math.abs(flexAt(NOSE_X - LENGTH, 0, 0, ph, 0.13, out)[1]!));
  }
  assert.ok(head < 0.012 && tail > 0.11, `head ${head}, tail ${tail}`);
  // The centreline's length changes by under 2% through the beat.
  for (let ph = 0; ph < Math.PI * 2; ph += 0.5) {
    let len = 0, px = 0, py = 0;
    for (let k = 0; k <= 100; k++) {
      const [x, y] = flexAt(NOSE_X - (k / 100) * LENGTH, 0, 0, ph, 0.13, out);
      if (k) len += Math.hypot(x! - px, y! - py);
      px = x!; py = y!;
    }
    assert.ok(Math.abs(len - LENGTH) / LENGTH < 0.02, `length ${len}`);
  }
});

test("the pod keeps within its radius, under the surface except when it breathes or leaps, and loops seamlessly", () => {
  const pod = createPod(SEA);
  assert.equal(pod.dolphins.length, POD);
  const a = pose(), b = pose(), n = { x: 0, z: 0 };
  let deepest = 0;
  for (let i = 0; i < pod.dolphins.length; i++) {
    const d = pod.dolphins[i]!;
    let last: Pose | null = null;
    for (let t = 0; t <= LOOP; t += STEP) {
      poseAt(pod, i, t, a);
      // The whole body (nose and flukes) inside the radius.
      for (const r of [1, -1.6]) {
        nose({ ...a, scale: a.scale * r }, n);
        assert.ok(Math.hypot(n.x - SEA.centre.x, n.z - SEA.centre.z) <= SEA.radius, `dolphin ${i} at ${t.toFixed(2)} s leaves the radius`);
      }
      deepest = Math.min(deepest, a.y - SEA.water);
      const e = eventAt(d, t);
      if (!e) assert.ok(a.y + HALF_DEPTH * a.scale < SEA.water, `dolphin ${i} shows at ${t.toFixed(2)} s between breaths`);
      else if (e.kind === "breath") assert.ok(a.y - SEA.water < 0.2, "a breath only rolls the back through the surface");
      const speed = last ? Math.hypot(a.x - last.x, a.z - last.z) / STEP : 4;
      assert.ok(speed > 2 && speed < 6.5, `dolphin ${i} at ${speed.toFixed(2)} m/s`);
      if (last) {
        assert.ok(Math.abs(a.y - last.y) < 8 * STEP, "no jump in height");
        const turn = Math.abs(((a.yaw - last.yaw + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
        assert.ok(turn < 0.6 * STEP * 10, `dolphin ${i} turns ${turn} rad in a step at ${t.toFixed(2)}`);
      }
      last = { ...a };
    }
    // Seamless: the end of the loop is its start, pose for pose.
    for (const t of [0, 0.01, 17.3, 61.2]) {
      poseAt(pod, i, t, a); poseAt(pod, i, t + LOOP, b);
      for (const k of ["x", "y", "z", "yaw", "pitch", "roll", "amp"] as const) assert.ok(Math.abs(a[k] - b[k]) < 1e-6, `${k} at ${t}`);
      assert.ok(Math.abs(Math.sin(a.beat) - Math.sin(b.beat)) < 1e-6, "tail beat");
    }
    poseAt(pod, i, LOOP - 0.001, a); poseAt(pod, i, 0.001, b);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.02, "no jump across the seam");
    assert.ok(Math.abs(Math.sin(a.beat) - Math.sin(b.beat)) < 0.05, "no jump in the beat across the seam");
  }
  assert.ok(deepest >= -DEEPEST && deepest < -1.5, `deepest ${deepest}`);
});

test("leaps clear the water in an arc nose up then nose down, the swim up never breaks the surface early", () => {
  const pod = createPod(SEA), p = pose();
  let leaps = 0;
  pod.dolphins.forEach((d, i) => {
    const mine = d.events.filter((e) => e.kind === "leap");
    if (d.scale < 0.8) assert.equal(mine.length, 0, "the calf does not leap");
    else assert.ok(mine.length >= 1, `adult ${i} leaps`);
    for (const e of mine) {
      leaps++;
      for (let tau = -1.4; tau < 0; tau += 0.02) assert.ok(heightAt(d, e.at + tau) < 0, "under until it leaves");
      poseAt(pod, i, e.at + 0.05, p); assert.ok(p.pitch > 0.6, "nose up leaving the water");
      poseAt(pod, i, e.at + airtime(e) / 2, p);
      assert.ok(Math.abs(p.pitch) < 0.1 && p.y - SEA.water > 1.1, "level at the top, clear of the water");
      assert.ok(!breaks({ ...p, y: p.y - 1.0 }, SEA.water) || p.y - HALF_DEPTH > SEA.water, "the whole body is out");
      poseAt(pod, i, e.at + airtime(e) - 0.05, p); assert.ok(p.pitch < -0.6, "nose down going back in");
    }
  });
  // Frequent: a leap somewhere in the pod every few seconds, never a quiet spell of more than 22 s.
  assert.ok(leaps >= LOOP / 8, `${leaps} leaps a loop`);
  const starts = pod.dolphins.flatMap((d) => d.events.filter((e) => e.kind === "leap").map((e) => e.at)).sort((a, b) => a - b);
  for (let k = 0; k < starts.length; k++) assert.ok((starts[(k + 1) % starts.length]! - starts[k]! + LOOP) % LOOP < 22);
  // Striking: high, and not all the same height.
  const tops = pod.dolphins.flatMap((d) => d.events.filter((e) => e.kind === "leap").map((e) => (e.speed * e.speed) / (2 * 9.81)));
  assert.ok(Math.min(...tops) > 1.4 && Math.max(...tops) > 2.1, `tops ${Math.min(...tops).toFixed(2)}..${Math.max(...tops).toFixed(2)} m`);
});

test("a breath rolls the back through the surface, the head and flukes staying under, arched over the crest", () => {
  const pod = createPod(SEA), p = pose();
  pod.dolphins.forEach((d, i) => {
    for (const e of d.events.filter((x) => x.kind === "breath")) {
      poseAt(pod, i, e.at, p);
      const at = (u: number) => p.y + (lift(u, p.beat, p.amp / p.scale, p.arch / p.scale) + Math.sin(p.pitch) * (NOSE_X - u)) * p.scale;
      assert.ok(p.arch > 0.1 * p.scale, `arched ${p.arch}`);
      assert.ok(at(NOSE_X) + HALF_DEPTH * p.scale > SEA.water, "the back breaks the surface");
      assert.ok(at(0.1) < SEA.water && at(LENGTH) < SEA.water, `dolphin ${i}: rostrum ${at(0.1) - SEA.water}, flukes ${at(LENGTH) - SEA.water}`);
      // Through the roll the flukes never lift clear: they follow the back under.
      for (let tau = -1; tau <= 1; tau += 0.05) {
        poseAt(pod, i, e.at + tau, p);
        assert.ok(at(LENGTH) - SEA.water < 0.08 * p.scale, `dolphin ${i} flukes ${(at(LENGTH) - SEA.water).toFixed(2)} m up at ${tau.toFixed(2)} s`);
      }
      // Nose up coming up, nose down going under.
      poseAt(pod, i, e.at - 0.4, p); assert.ok(p.pitch > 0.1);
      poseAt(pod, i, e.at + 0.4, p); assert.ok(p.pitch < -0.1);
    }
  });
});

test("each dolphin keeps its own timetable and its own space", () => {
  const pod = createPod(SEA), a = pose(), b = pose();
  const times = pod.dolphins.map((d) => d.events.filter((e) => e.kind === "breath").map((e) => e.at.toFixed(1)).join());
  assert.equal(new Set(times).size, times.length);
  // Breathing regularly: no dolphin goes more than 20 s without coming up.
  for (const d of pod.dolphins) {
    const at = d.events.map((e) => e.at).sort((x, y) => x - y);
    for (let k = 0; k < at.length; k++) assert.ok(((at[(k + 1) % at.length]! - at[k]! + LOOP) % LOOP) < 20);
  }
  let closest = Infinity;
  for (let t = 0; t < LOOP; t += 0.1)
    for (let i = 0; i < pod.dolphins.length; i++) for (let j = i + 1; j < pod.dolphins.length; j++) {
      poseAt(pod, i, t, a); poseAt(pod, j, t, b);
      closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  assert.ok(closest > 0.9, `closest ${closest.toFixed(2)} m`);
});

test("spray, blows and rings come from breaths and leaps, within capacity, and loop with the pod", () => {
  const pod = createPod(SEA), fx = emptyEffects(), buffer = fx.spray;
  let sprayed = 0, ringed = 0;
  for (let t = 0; t < LOOP; t += 0.02) {
    effectsAt(pod, t, fx);
    assert.equal(fx.spray, buffer, "buffers are reused");
    // Never full, so nothing is dropped.
    assert.ok(fx.sprayCount < SPRAY && fx.ringCount < RINGS);
    sprayed = Math.max(sprayed, fx.sprayCount); ringed = Math.max(ringed, fx.ringCount);
    for (let k = 0; k < fx.sprayCount; k++) assert.ok(fx.spray[k * SPRAY_STRIDE + 1]! >= SEA.water - 0.05, "spray above the water");
  }
  assert.ok(sprayed > 20 && ringed >= 2, `${sprayed} spray, ${ringed} rings at most`);
  const leap = pod.dolphins[0]!.events.find((e) => e.kind === "leap")!;
  const entry = leap.at + airtime(leap) + 0.3;
  const one = Array.from(effectsAt(pod, entry, fx).spray.slice(0, fx.sprayCount * SPRAY_STRIDE));
  const count = fx.sprayCount;
  effectsAt(pod, entry + LOOP, fx);
  assert.equal(fx.sprayCount, count);
  assert.deepEqual(Array.from(fx.spray.slice(0, count * SPRAY_STRIDE)), one);
  assert.ok(count >= 15, "a big splash where it goes back in");
});

test("a small sea still holds the pod", () => {
  const sea = { centre: { x: 0, z: 0 }, water: 0, radius: 14 }, pod = createPod(sea, 3), p = pose(), n = { x: 0, z: 0 };
  assert.equal(pod.dolphins.length, 3);
  for (let t = 0; t < LOOP; t += 0.2) for (let i = 0; i < 3; i++) {
    poseAt(pod, i, t, p);
    for (const r of [1, -1.6]) { nose({ ...p, scale: p.scale * r }, n); assert.ok(Math.hypot(n.x, n.z) <= sea.radius); }
  }
});
