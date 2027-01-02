import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { DOWN_S, lit, OFF_AT, ON_AT, stepTorch, torch, TORCH_BUDGET, UP_S } from "../src/ui/world/avatars/torch.ts";
import { deep } from "../src/ui/world/regions/deep/look/state.ts";
import { readGlb } from "./eagle.fixture.ts";

/** Lives through `seconds` at a frame rate, in this darkness. */
const live = (t: ReturnType<typeof torch>, darkness: number, seconds: number, { fps = 60, presses = t.presses, worn = true } = {}) => {
  for (let i = 0; i < Math.round(seconds * fps); i++) stepTorch(t, darkness, presses, worn, 1 / fps);
  return t;
};

test("the torch comes on by itself in the dark and goes off in the light", () => {
  const t = live(torch(), 0, 2);
  assert.equal(t.power, 0);
  live(t, 1, 3);
  assert.equal(t.power, 1);
  live(t, 0, 4);
  assert.equal(t.power, 0);
});

test("at the edge of the dark it never flickers: between the two thresholds it stays as it is", () => {
  const t = live(torch(), 1, 3);
  let changes = 0, was = lit(t);
  for (let i = 0; i < 1200; i++) {
    stepTorch(t, (ON_AT + OFF_AT) / 2 + 0.11 * Math.sin(i * 0.05) + 0.1 * Math.sin(i * 1.7), 0, true, 1 / 60);
    if (lit(t) !== was) { changes++; was = lit(t); }
  }
  assert.equal(changes, 0);
  assert.equal(t.power, 1);
});

test("a shadow passing in the light does not light it", () => {
  const t = live(torch(), 0, 1);
  live(t, 1, 0.3);
  live(t, 0, 1);
  assert.equal(t.power, 0);
  assert.equal(lit(t), false);
});

test("it comes up and dies down over its own time, the same at any frame rate", () => {
  for (const fps of [20, 60, 144]) {
    const t = live(torch(), 0, 1, { fps });
    live(t, 0, UP_S / 2, { fps, presses: 1 });
    assert.ok(Math.abs(t.power - 0.5) < 0.12, `${fps} fps, up: ${t.power}`);
    live(t, 0, UP_S, { fps });
    assert.equal(t.power, 1);
    live(t, 0, DOWN_S / 2, { fps, presses: 2 });
    assert.ok(Math.abs(t.power - 0.5) < 0.12, `${fps} fps, down: ${t.power}`);
  }
});

test("F turns it the other way, in the light and in the dark", () => {
  const t = live(torch(), 0, 1);
  live(t, 0, 1, { presses: 1 });
  assert.equal(t.power, 1, "on in the light");
  live(t, 0, 2, { presses: 2 });
  assert.equal(t.power, 0, "and off again");
  live(t, 1, 3);
  assert.equal(t.power, 1, "by itself in the dark");
  live(t, 1, 2, { presses: 3 });
  assert.equal(t.power, 0, "off in the dark");
});

test("once the water agrees with F, the torch minds itself again", () => {
  const t = live(torch(), 1, 3);
  live(t, 1, 2, { presses: 1 });
  assert.equal(t.power, 0);
  live(t, 0, 4);
  assert.equal(t.power, 0, "still off in the light");
  live(t, 1, 3);
  assert.equal(t.power, 1, "and on by itself in the next dark");
});

test("off the animal it is out, and F's word is forgotten", () => {
  const t = live(torch(), 0, 1);
  live(t, 0, 1, { presses: 1 });
  live(t, 0, 2, { worn: false });
  assert.equal(t.power, 0);
  live(t, 0, 2);
  assert.equal(t.power, 0);
});

test("F is counted on the shared handle", () => {
  const before = deep.torch.presses;
  deep.torch.press();
  assert.equal(deep.torch.presses, before + 1);
});

const GLB = new URL("../src/ui/world/models/torch.glb", import.meta.url), glb = readGlb(readFileSync(GLB));
const nodes = glb.json.nodes as { name?: string; mesh?: number; translation?: number[] }[];

test("the model: within its budget, a torch for each animal, its window apart from its barrel, pointing ahead", () => {
  assert.ok(statSync(GLB).size <= TORCH_BUDGET.glbBytes, `${statSync(GLB).size} bytes`);
  for (const animal of ["eagle", "butterfly"]) {
    const at = (name: string) => nodes.find((n) => n.name === `${animal}_${name}`);
    const mesh = glb.json.meshes[at("torch")!.mesh!]!;
    assert.deepEqual(mesh.primitives.map((p) => glb.json.materials[p.material]!.name).sort(), ["torch_body", "torch_light"]);
    const triangles = mesh.primitives.reduce((n, p) => n + glb.json.accessors[p.indices]!.count / 3, 0);
    assert.ok(triangles <= TORCH_BUDGET.triangles, `${animal}: ${triangles} triangles`);
    const lens = at("torch_lens")!.translation!, aim = at("torch_aim")!.translation!;
    const d = aim.map((v, i) => v - lens[i]!), long = Math.hypot(...d);
    assert.ok(-d[2]! / long > 0.99, `${animal}'s torch points ahead (${d})`);
  }
});
