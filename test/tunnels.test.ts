// The tunnels' dressing (src/ui/world/regions/tunnels): where things stand, and that the signs lead where they say.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { distance, LINES, MOUTHS, rim, WORLD_IDS } from "../src/ui/world/regions/deep/network.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { CHARACTER, onWay, openWay, planned, signs, TINT } from "../src/ui/world/regions/tunnels/plan.ts";

const plan = planned(), office = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
const glb = readFileSync(new URL("../src/ui/world/models/tunnels.glb", import.meta.url));
const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString()) as { meshes: { extras: { models: Record<string, number[]> } }[] };
const models = json.meshes[0]!.extras.models;

test("every passage has a character of its own", () => {
  for (const l of LINES) assert.ok(CHARACTER[l.id], l.id);
});

test("the plan is the same every time, and every piece in it is in the model", () => {
  assert.deepEqual(planned(), plan);
  for (const p of [...plan.pieces, ...plan.rims]) assert.ok(models[p.kind], p.kind);
  for (const s of plan.shoals) assert.ok(models[s.kind], s.kind);
});

test("what grows in the tunnels starts at a wall, and its axes are square", () => {
  const ring = new Set(["arch", "arch-broken", "ribs", "frame"]);
  for (const p of plan.pieces) {
    const dot = p.up[0] * p.ahead[0] + p.up[1] * p.ahead[1] + p.up[2] * p.ahead[2];
    assert.ok(Math.abs(Math.hypot(...p.up) - 1) < 1e-6 && Math.abs(Math.hypot(...p.ahead) - 1) < 1e-6 && Math.abs(dot) < 1e-6, `${p.kind} ${dot}`);
    const d = distance(...p.at);
    if (ring.has(p.kind)) assert.ok(d > 2, `${p.kind} stands round the way: ${d}`);
    else assert.ok(Math.abs(d) < 0.9, `${p.kind} is ${d} m from the rock`);
  }
});

test("an arch or a ship's frame stands only where the rock closes round it", () => {
  for (const p of plan.pieces) if (p.kind.startsWith("arch") || p.kind === "frame") {
    const down = [0, 1, 2, 3, 4, 5, 6].findIndex((m) => distance(p.at[0] - p.up[0] * m, p.at[1] - p.up[1] * m, p.at[2] - p.up[2] * m) < 0.2);
    assert.ok(down > 0, `${p.kind} at ${p.at.map(Math.round)} stands over nothing`);
  }
});

test("nothing large stands in the middle of the way", () => {
  // What is taller than the free room beside a swimmer: none of it reaches within a metre of the line.
  const tall: Record<string, number> = { "crystal-a": 1.75, skull: 1, anchor: 0.9, column: 1, barrel: 0.9, staghorn: 0.8 };
  for (const p of plan.pieces) {
    const high = tall[p.kind];
    if (!high) continue;
    const tip = p.at.map((v, k) => v + p.up[k]! * high * p.size) as [number, number, number];
    let near = Infinity;
    for (const l of LINES) for (let i = 0; i < l.at.length; i += 4) near = Math.min(near, Math.hypot(tip[0] - l.at[i]!, tip[1] - l.at[i + 1]!, tip[2] - l.at[i + 2]!));
    assert.ok(near > 0.9, `${p.kind} of ${p.size.toFixed(2)} reaches within ${near.toFixed(2)} m of the line at ${p.at.map(Math.round)}`);
  }
});

test("following one goal's sign from fork to fork always arrives", () => {
  const all = signs();
  for (const start of new Set(LINES.flatMap((l) => [l.from, l.to]))) for (const goal of [...WORLD_IDS, "day"] as const) {
    let at = start, steps = 0;
    while (at !== goal && !(goal === "day" && MOUTHS.some((m) => m.id === at))) {
      const s = all.find((q) => (q.end ? q.line.to : q.line.from) === at && q.goal === goal);
      assert.ok(s, `no sign to ${goal} at ${at}`);
      at = s.end ? s.line.from : s.line.to;
      assert.ok(++steps < 12, `${start} to ${goal} goes round`);
    }
  }
});

test("every fork shows a sign for each goal, on a passage that leads there", () => {
  for (const s of signs()) {
    const from = s.end ? s.line.to : s.line.from;
    if (MOUTHS.some((m) => m.id === from)) continue;
    const at = onWay(s.line, s.end ? s.line.length - 12 : 12).at;
    const near = plan.pieces.some((p) => p.kind === `mark-${s.goal}` && Math.hypot(p.at[0] - at[0], p.at[1] - at[1], p.at[2] - at[2]) < 14);
    assert.ok(near, `${from}: no sign to ${s.goal} in ${s.line.id}`);
  }
});

test("every mouth has its stones, tall weed and a lit sign round the hole, none of them over it", () => {
  for (const m of MOUTHS) {
    const mine = plan.rims.filter((p) => Math.hypot(p.at[0] - m.x, p.at[2] - m.z) < 14), has = (k: string) => mine.filter((p) => p.kind.startsWith(k)).length;
    assert.ok(has("stone") > 6 && has("kelp") > 8 && has("mark") >= 1, m.id);
    // And each of them stands on the rock or the bed, not in the water.
    for (const p of mine) if (!p.kind.startsWith("mark")) assert.ok(rim(m, ...p.at) < 0.1 || p.at[1] <= ground(p.at[0], p.at[2], office) + 1e-6, `${p.kind} floats at ${m.id}`);
    for (const p of mine) assert.ok(Math.hypot(p.at[0] - m.x, p.at[2] - m.z) > m.r, `${p.kind} over the hole of ${m.id}`);
    // No tall weed in the way of who comes in from the lake.
    const open = openWay(m);
    for (const p of mine) if (p.kind.startsWith("kelp")) assert.ok(Math.cos(Math.atan2(p.at[2] - m.z, p.at[0] - m.x) - open) < Math.cos(0.45), `weed before ${m.id}`);
  }
});

test("fish keep to the water, and the goals' colours differ", () => {
  for (const s of plan.shoals) for (const k of [-1, 0, 1]) assert.ok(distance(s.at[0] + s.along[0] * s.long * k, s.at[1] + s.along[1] * s.long * k, s.at[2] + s.along[2] * s.long * k) > 0.8, JSON.stringify(s.at));
  assert.equal(new Set([TINT.day, TINT.atlantis, TINT["glow-cavern"], TINT["the-deep"]]).size, 4);
});

test("the model stays within two megabytes", () => assert.ok(glb.length < 2 * 1024 * 1024));
