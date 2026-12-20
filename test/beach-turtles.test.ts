// The beach's green sea turtles (src/ui/world/regions/beach/turtle*.ts): the mesh is one closed,
// outward-facing shell with a head, eyes, four flippers and a tail, about a green turtle's size;
// in the real sea round the reef (as Draw.tsx mounts them) every turtle stays within its radius, at or
// below the surface and above the world's seabed, one rests on the sand, one comes up to breathe where
// the beach can see it, and everything loops seamlessly.
import test from "node:test";
import assert from "node:assert/strict";
import { planBuilding } from "../src/ui/world/building.ts";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";
import { beach, CENTRE, PAD, REEF } from "../src/ui/world/regions/beach/region.ts";
import { BOTTOM, buildTurtle, facing, FLIPPER_SPAN, LIMB, PART, PIVOTS, TOP, TRIANGLES, TURTLES, TURTLES_BUDGET } from "../src/ui/world/regions/beach/turtleShape.ts";
import { breathAt, createTurtles, LOOP, nearSurface, newPose, poseAt, type Pose } from "../src/ui/world/regions/beach/turtleSwim.ts";

const office = planBuilding([], [], []).bounds;
/** The sea as Draw.tsx gives it: round the reef, 14 m past its corals, the world's ground as the seabed. */
const SEA = { centre: { x: REEF.x, z: REEF.z }, radius: REEF.radius + 14, water: WATER, floor: (x: number, z: number) => ground(x, z, office) };
const bale = createTurtles(SEA);
const at = (i: number, t: number, out: Pose = newPose()) => poseAt(bale, i, t, out);
const kinds = bale.turtles.map((t) => t.swim.kind);
const STEP = 0.1;

test("the turtle is a closed, outward-facing shell with its head, eyes, flippers and tail, the size of a green turtle", () => {
  const m = buildTurtle();
  assert.equal(m.indices.length / 3, TRIANGLES);
  assert.ok(m.positions.length / 3 < 65536);
  for (const i of m.indices) assert.ok(i < m.positions.length / 3);
  const p = m.positions;
  const bounds = (name: string) => {
    const q = m.parts.find((r) => r.name === name)!, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let t = q.start; t < q.start + q.count; t++) for (let k = 0; k < 3; k++) { const x = p[m.indices[t]! * 3 + k]!; lo[k] = Math.min(lo[k]!, x); hi[k] = Math.max(hi[k]!, x); }
    return { lo, hi, centre: lo.map((v, k) => (v + hi[k]!) / 2) };
  };
  for (const part of m.parts) {
    const b = bounds(part.name);
    assert.ok(facing(p, m.indices, part.start, part.count, b.centre[0]!, b.centre[1]!, b.centre[2]!) > 0, `${part.name} faces outwards`);
  }
  // Every part is closed and wound one way: each edge runs once each way, in two of its triangles.
  for (const part of m.parts) {
    const edges = new Set<string>();
    for (let t = part.start; t < part.start + part.count; t += 3) for (let k = 0; k < 3; k++) {
      const key = `${m.indices[t + k]},${m.indices[t + ((k + 1) % 3)]}`;
      assert.ok(!edges.has(key), `${part.name}: an edge wound twice the same way`);
      edges.add(key);
    }
    for (const e of edges) { const [a, b] = e.split(","); assert.ok(edges.has(`${b},${a}`), `${part.name} is closed`); }
  }
  const shell = m.parts.find((q) => q.name === "shell")!;
  // About a metre of carapace, wider than deep; the head ahead of it; the front flippers long, past the shell's sides.
  const s = bounds("shell"), h = bounds("head"), fr = bounds("front flipper right"), rr = bounds("rear flipper right");
  assert.ok(Math.abs(s.hi[0]! - s.lo[0]! - 1) < 0.02, `carapace length ${s.hi[0]! - s.lo[0]!}`);
  assert.ok(s.hi[2]! - s.lo[2]! > 0.72 && s.hi[2]! - s.lo[2]! < 0.86, "carapace width");
  assert.ok(s.hi[1]! <= TOP + 1e-6 && s.lo[1]! >= -BOTTOM - 1e-6 && s.hi[1]! - s.lo[1]! < 0.42, "low and streamlined");
  assert.ok(h.hi[0]! > s.hi[0]! + 0.15 && h.hi[0]! < s.hi[0]! + 0.25, "the head out ahead of the shell");
  assert.ok(fr.hi[2]! > s.hi[2]! + 0.3 && fr.hi[2]! - PIVOTS[LIMB.frontRight]![2] > FLIPPER_SPAN * 0.9, "long front flippers");
  assert.ok(fr.lo[0]! < PIVOTS[LIMB.frontRight]![0] - 0.2, "swept back");
  assert.ok(rr.hi[2]! - rr.lo[2]! < 0.26 && rr.hi[0]! < -0.25, "short rear flippers behind");
  // Eyes on the head's sides, a beak at its front, the plastron under the carapace.
  for (const name of ["eye right", "eye left"]) { const e = bounds(name); assert.ok(e.centre[0]! > h.lo[0]! + 0.1 && e.centre[0]! < h.hi[0]! && Math.abs(e.centre[2]!) > 0.04); }
  let beakX = Infinity, plastronY = -Infinity, carapaceY = Infinity;
  for (let v = 0; v < m.part.length; v++) {
    if (m.part[v] === PART.beak) beakX = Math.min(beakX, p[v * 3]!);
    if (m.part[v] === PART.plastron) plastronY = Math.max(plastronY, p[v * 3 + 1]!);
    if (m.part[v] === PART.carapace && m.plan[v * 3 + 2]! < 0.9) carapaceY = Math.min(carapaceY, p[v * 3 + 1]!);
  }
  assert.ok(beakX > 0.6, "the beak is the snout's tip");
  assert.ok(plastronY < carapaceY, "the plastron lies under the carapace");
  // The stroke turns only the limbs: the shell's vertices take no limb.
  for (let t = shell.start; t < shell.start + shell.count; t++) assert.equal(m.limb[m.indices[t]! * 2], LIMB.none);
});

test("the budget is one instanced mesh holding every turtle, counted in the beach's budget", () => {
  assert.equal(bale.turtles.length, TURTLES);
  assert.deepEqual(TURTLES_BUDGET, { calls: 1, triangles: TURTLES * TRIANGLES, instances: TURTLES });
  assert.ok(beach.budget.calls >= TURTLES_BUDGET.calls && beach.budget.triangles >= TURTLES_BUDGET.triangles);
});

test("three to five turtles: swimming near the reef, one resting on the seabed, one coming up to breathe", () => {
  assert.ok(TURTLES >= 3 && TURTLES <= 5);
  assert.equal(kinds.filter((k) => k === "rest").length, 1);
  assert.equal(kinds.filter((k) => k === "breathe").length, 1);
  const p = newPose();
  for (let i = 0; i < TURTLES; i++) {
    if (kinds[i] !== "cruise") continue;
    let near = 0;
    for (let t = 0; t < LOOP; t += 1) if (Math.hypot(at(i, t, p).x - REEF.x, p.z - REEF.z) < REEF.radius + 4) near++;
    assert.ok(near > LOOP * 0.5, `turtle ${i} swims near the reef most of the time`);
  }
});

test("every turtle stays within the radius, at or below the surface and above the seabed", () => {
  const p = newPose();
  for (let i = 0; i < TURTLES; i++) {
    for (let t = 0; t < LOOP; t += STEP) {
      at(i, t, p);
      assert.ok(Math.hypot(p.x - SEA.centre.x, p.z - SEA.centre.z) + FLIPPER_SPAN * p.scale < SEA.radius, `turtle ${i} within the radius at ${t}`);
      assert.ok(p.y < SEA.water, `turtle ${i}'s middle below the surface at ${t.toFixed(1)}: ${p.y}`);
      assert.ok(p.y + TOP * p.scale < SEA.water + 0.15, `turtle ${i}'s shell no more than awash at ${t.toFixed(1)}`);
      const under = Math.max(ground(p.x, p.z, office), ...[0, 1, 2, 3].map((k) => ground(p.x + Math.cos(k * 1.57) * 0.4 * p.scale, p.z + Math.sin(k * 1.57) * 0.4 * p.scale, office)));
      if (kinds[i] === "rest") assert.ok(p.y - BOTTOM * p.scale > under - 0.12 && p.y - BOTTOM * p.scale < under + 0.06, `the resting turtle lies on the seabed (${(p.y - BOTTOM * p.scale - under).toFixed(3)})`);
      else assert.ok(p.y - BOTTOM * p.scale > under + 1, `turtle ${i} swims well above the seabed at ${t.toFixed(1)}`);
    }
  }
});

test("the loop is seamless: every pose at t + LOOP is the pose at t, and moves smoothly across the seam", () => {
  const a = newPose(), b = newPose();
  for (let i = 0; i < TURTLES; i++) {
    for (const t of [0, 13.7, 91.2, LOOP - 0.01]) {
      at(i, t, a); at(i, t + LOOP, b);
      for (const k of ["x", "y", "z", "yaw", "pitch", "roll", "amp", "steer", "tuck", "headYaw", "headPitch"] as const) assert.ok(Math.abs(a[k] - b[k]) < 1e-6, `${i} ${k} at ${t}`);
      assert.ok(Math.abs(Math.sin(a.phase - b.phase)) < 1e-6 && Math.cos(a.phase - b.phase) > 0, `${i} stroke phase at ${t}`);
    }
    // No jumps anywhere, the seam included: small steps move a little.
    let worst = 0, turn = 0;
    for (let t = -2; t < LOOP + 2; t += STEP) {
      at(i, t, a); at(i, t + STEP, b);
      worst = Math.max(worst, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
      turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw))));
    }
    assert.ok(worst < 0.15, `turtle ${i} moves at most ${worst.toFixed(3)} m in ${STEP} s`);
    assert.ok(turn < 0.06, `turtle ${i} turns smoothly (${turn.toFixed(3)} rad in ${STEP} s)`);
  }
});

test("the breathing turtle comes up to the surface where the beach sees it, and is drawn from above only then", () => {
  const i = kinds.indexOf("breathe"), p = newPose();
  let up = 0, deep = 0, nearest = Infinity;
  for (let t = 0; t < LOOP; t += STEP) {
    at(i, t, p);
    if (nearSurface(p, SEA.water)) {
      up += STEP;
      // From the beach's waterline (south of the pad), not far out.
      nearest = Math.min(nearest, Math.hypot(p.x - CENTRE.x, p.z - (CENTRE.z - PAD.x - 10)));
    } else deep += STEP;
  }
  assert.ok(up > 3 * 10 && up < LOOP / 2, `at the surface ${up.toFixed(0)} s a loop`);
  assert.ok(deep > LOOP / 2, "and under it the rest of the time");
  assert.ok(nearest < 30, `breathing within ${nearest.toFixed(1)} m of the beach`);
  assert.ok(breathAt(0) === 0 && Math.max(...Array.from({ length: 60 }, (_, k) => breathAt(k))) === 1);
  // At the top of a breath the head is lifted and the stroke gentle.
  const top = Array.from({ length: LOOP * 10 }, (_, k) => k / 10).find((t) => breathAt(t) === 1)!;
  at(i, top, p);
  assert.ok(p.headPitch > 0.3 && p.amp < 0.5 && p.y > SEA.water - 0.2);
  // The others are never drawn from above.
  for (let j = 0; j < TURTLES; j++) if (j !== i) for (let t = 0; t < LOOP; t += 0.5) assert.ok(!nearSurface(at(j, t, p), SEA.water), `turtle ${j} stays under`);
});

test("the resting turtle is still between its shifts, and the swimmers stroke with their front flippers", () => {
  const r = kinds.indexOf("rest"), p = newPose();
  let still = 0;
  for (let t = 0; t < LOOP; t += 0.5) if (!at(r, t, p).moving) { still++; assert.equal(p.amp, 0); }
  assert.ok(still > LOOP, "still most of the time");
  for (let i = 0; i < TURTLES; i++) {
    if (kinds[i] === "rest") continue;
    let most = 0;
    for (let t = 0; t < LOOP; t += 0.5) { at(i, t, p); most = Math.max(most, p.amp); assert.ok(p.moving && p.amp >= 0 && p.amp < 1); }
    assert.ok(most > 0.5, `turtle ${i} strokes`);
  }
});
