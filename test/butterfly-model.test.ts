import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Vector3 } from "three";
import { BUTTERFLY_BONES, butterflyRig, poseButterflyRig } from "../src/ui/world/avatars/butterflyRig.ts";
import { ABDOMEN_BASE, ANTENNA_BASE, CLOSED, FORE_HINGE, HEAD_PIVOT, HIND_HINGE, LEG_FOOT, LEG_ROOT, STAND, butterflyPose, type V3 } from "../src/ui/world/avatars/butterflyPose.ts";
import { loadEagle, readGlb, skinned, strongest, type Glb } from "./eagle.fixture.ts";

// The committed peacock butterfly (src/ui/world/models/butterfly.glb), as scripts/blender/butterfly.py
// builds it: within its budget, every bone the runtime drives where the pose math puts it, the wings
// closing upright without passing through each other, and the same bytes from every build.
const GLB = new URL("../src/ui/world/models/butterfly.glb", import.meta.url);
const glb = readGlb(readFileSync(GLB));

function webpSize(b: Buffer): [number, number] {
  assert.equal(b.toString("ascii", 0, 4), "RIFF"); assert.equal(b.toString("ascii", 8, 12), "WEBP");
  const kind = b.toString("ascii", 12, 16);
  if (kind === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8L") { const bits = b.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1]; }
  if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`unknown WebP chunk ${kind}`);
}
const image = (g: Glb, i: number) => {
  const view = g.json.bufferViews[g.json.images[i]!.bufferView]!;
  return g.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
};

test("the butterfly stays within its budget: 3 MB, four textures at most 2048 px, one mesh, three draw calls", () => {
  assert.ok(statSync(GLB).size <= 3 * 1024 * 1024, `GLB ${statSync(GLB).size} bytes`);
  assert.ok(glb.json.images.length > 0 && glb.json.images.length <= 4, "colour, normal, roughness and the wings' specular colour");
  for (let i = 0; i < glb.json.images.length; i++) {
    assert.equal(glb.json.images[i]!.mimeType, "image/webp");
    const [w, h] = webpSize(image(glb, i));
    assert.ok(w <= 2048 && h <= 2048, `texture ${w}×${h}`);
  }
  assert.equal(glb.json.meshes.length, 1, "one skinned mesh");
  const primitives = glb.json.meshes[0]!.primitives;
  assert.ok(primitives.length <= 3, "one draw call per material, three at most");
  const triangles = primitives.reduce((n, p) => n + glb.json.accessors[p.indices]!.count / 3, 0);
  assert.ok(triangles <= 25_000, `${triangles} triangles`);
});

test("its materials: alpha-cut wings with a sheen and flashing blue scales, an opaque body, double-sided fur cards", () => {
  const byName = new Map(glb.json.materials.map((m) => [m.name, m]));
  const wings = byName.get("butterfly_wings"), fur = byName.get("butterfly_fur");
  assert.equal(wings?.alphaMode, "MASK", "the wing outline and fringe are cut out of the painted texture");
  assert.ok(wings?.extensions?.KHR_materials_sheen, "a soft sheen on the scales");
  // The structural blue scales: a specular colour map scaled well past a dielectric's (the map holds
  // it back to a plain 4 % everywhere else), so the eyespots' blue flashes when the light catches it.
  const specular = wings?.extensions?.KHR_materials_specular as { specularColorTexture?: unknown; specularColorFactor: number[] } | undefined;
  assert.ok(specular?.specularColorTexture, "the wings' specular colour comes from a map");
  assert.ok(Math.min(...(specular?.specularColorFactor ?? [0])) >= 8, `the blue scales reflect strongly (${specular?.specularColorFactor})`);
  assert.ok(!byName.get("butterfly_body")?.extensions?.KHR_materials_specular && !fur?.extensions?.KHR_materials_specular, "only the wings flash");
  assert.ok(byName.has("butterfly_body"));
  assert.equal(fur?.alphaMode, "MASK");
  assert.equal(fur?.doubleSided, true);
});

test("it has every bone the runtime drives, jointed where the pose math puts them", () => {
  const model = loadEagle(glb), names = new Set(model.bones.map((b) => b.name));
  for (const name of BUTTERFLY_BONES) assert.ok(names.has(name), `bone ${name}`);
  assert.doesNotThrow(() => butterflyRig(model.root));
  const at = (name: string) => model.bones.find((b) => b.name === name)!.getWorldPosition(new Vector3());
  const joints: [string, V3][] = [["head", HEAD_PIVOT], ["abdomen", ABDOMEN_BASE], ["forewing_R", FORE_HINGE], ["hindwing_R", HIND_HINGE], ["antenna_R", ANTENNA_BASE], ["leg_R_2", LEG_ROOT[0]], ["leg_R_3", LEG_ROOT[1]]];
  for (const [name, [x, y, z]] of joints) {
    assert.ok(at(name).distanceTo(new Vector3(x, y, z)) < 1e-3, `${name} at ${at(name).toArray().map((n) => n.toFixed(3))}`);
    const left = name.replace(/_R(_\d)?$/, "_L$1");
    if (left !== name) assert.ok(at(left).distanceTo(new Vector3(-x, y, z)) < 1e-3, `${left} mirrors ${name}`);
  }
  for (const part of model.parts) {
    for (let i = 0; i < part.weights.length / 4; i++) {
      const w = part.weights.slice(i * 4, i * 4 + 4);
      assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 0.01);
      for (let k = 0; k < 4; k++) if (w[k]! > 0) assert.ok(part.joints[i * 4 + k]! < model.bones.length);
    }
  }
});

test("standing at rest its feet are where the pose says, STAND below its middle", () => {
  const model = loadEagle(glb);
  for (const [k, leg] of [[0, "leg_R_2"], [1, "leg_R_3"]] as const) {
    const points = skinned(model, (b) => b === leg);
    const foot = new Vector3(...LEG_FOOT[k]!);
    const tip = points.reduce((best, p) => (p.distanceTo(new Vector3(...LEG_ROOT[k]!)) > best.distanceTo(new Vector3(...LEG_ROOT[k]!)) ? p : best));
    assert.ok(tip.distanceTo(foot) < 0.02, `${leg} reaches ${tip.toArray().map((n) => n.toFixed(3))}`);
  }
  const lowest = Math.min(...skinned(model).map((p) => p.y));
  assert.ok(lowest > -STAND - 0.01 && lowest < -STAND + 0.01, `lowest point ${lowest.toFixed(3)}`);
});

test("posed by the rig with its wings closed, they stand upright over its back, neither through the other nor the body", () => {
  const model = loadEagle(glb), rig = butterflyRig(model.root), p = butterflyPose();
  for (let i = 0; i < 2; i++) { p.fore[i] = CLOSED; p.hind[i] = CLOSED - 0.02; p.sweep[i] = -0.4; }
  p.feet.forEach((f, k) => { const r = LEG_FOOT[k % 2]!; f.x = (k < 2 ? -1 : 1) * r[0]; f.y = r[1]; f.z = r[2]; });
  poseButterflyRig(rig, p);
  const at = model.parts.findIndex((x) => x.material === "butterfly_wings"), part = model.parts[at]!;
  const offset = model.parts.slice(0, at).reduce((n, x) => n + x.positions.length / 3, 0);
  const points = skinned(model);
  for (let v = 0; v < part.positions.length / 3; v++) {
    const q = points[offset + v]!, side = strongest(model, part, v).endsWith("_R") ? 1 : -1;
    const out = Math.abs(part.positions[v * 3]!) - FORE_HINGE[0];
    // The wing's root, inside the hinge, is buried in the thorax; the rest is what shows.
    if (out < 0.01) continue;
    assert.ok(q.x * side > 0.005, `a wing stays on its own side (${q.x.toFixed(3)})`);
    assert.ok(q.y > 0, `none of it below the thorax's middle (${q.y.toFixed(3)})`);
    // Upright and together: the outer wing stands over the back, close to the middle, not out to the side.
    if (out > 0.1) assert.ok(Math.abs(q.x) < 0.08 && q.y > FORE_HINGE[1] + 0.03, `upright (${q.toArray().map((n) => n.toFixed(3))})`);
  }
  // The rest (spread flat) is what the GLB holds; posing back to it returns every wing vertex there.
  for (let k = 0; k < 2; k++) { p.fore[k] = 0; p.hind[k] = 0; p.sweep[k] = 0; }
  poseButterflyRig(rig, p);
  const rest = skinned(model);
  for (let v = 0; v < part.positions.length / 3; v++) assert.ok(rest[offset + v]!.distanceTo(new Vector3().fromArray(part.positions, v * 3)) < 1e-4);
});

// Rebuilding needs Blender (`BLENDER_REBUILD=1`, BLENDER=path to override /opt/homebrew/bin/blender): ~25 s.
test("rebuilding it gives the committed bytes", { skip: process.env.BLENDER_REBUILD !== "1" && "set BLENDER_REBUILD=1 to rebuild with Blender" }, () => {
  const out = join(mkdtempSync(join(tmpdir(), "butterfly-")), "butterfly.glb");
  const script = fileURLToPath(new URL("../scripts/blender/butterfly.py", import.meta.url));
  execFileSync(process.env.BLENDER ?? "/opt/homebrew/bin/blender", ["-b", "--factory-startup", "-P", script, "--", "--out", out], { stdio: "ignore", timeout: 300_000 });
  assert.ok(readFileSync(out).equals(readFileSync(GLB)), "byte-identical");
});
