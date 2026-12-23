import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { Vector3 } from "three";
import { BONES, eagleRig } from "../src/ui/world/eagleRig.ts";
import { ANKLE, ELBOW, HEAD_PIVOT, HIP, KNEE, NECK, SHOULDER, TAIL_BASE, WRIST, type V3 } from "../src/ui/world/owlPose.ts";
import { GLB_PATH, loadEagle, readGlb, type Glb } from "./eagle.fixture.ts";

// The committed eagle (src/ui/world/models/eagle.glb), as scripts/blender/eagle.py builds it: what the
// runtime drives must be in it, and it must stay within its budget (docs/WILDS.md).
const glb = readGlb();

/** A WebP's width and height, from its header (lossy VP8, lossless VP8L or extended VP8X). */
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

test("the eagle stays within its budget: 3 MB, textures at most 2048 px and the roughness 1024, about 40k triangles, three draw calls", () => {
  assert.ok(statSync(GLB_PATH).size <= 3 * 1024 * 1024, `GLB ${statSync(GLB_PATH).size} bytes`);
  assert.ok(glb.json.images.length > 0 && glb.json.images.length <= 3);
  for (let i = 0; i < glb.json.images.length; i++) {
    assert.equal(glb.json.images[i]!.mimeType, "image/webp");
    const [w, h] = webpSize(image(glb, i));
    const most = glb.json.images[i]!.name === "eagle_orm" ? 1024 : 2048;
    assert.ok(w <= most && h <= most, `texture ${w}×${h}`);
  }
  assert.equal(glb.json.meshes.length, 1, "one skinned mesh");
  const primitives = glb.json.meshes[0]!.primitives;
  assert.ok(primitives.length <= 3, "one draw call per material, three at most");
  const triangles = primitives.reduce((n, p) => n + glb.json.accessors[p.indices]!.count / 3, 0);
  assert.ok(triangles <= 40_000, `${triangles} triangles`);
});

test("its materials: opaque plumage, alpha-cut double-sided feather cards, glossy eyes", () => {
  const byName = new Map(glb.json.materials.map((m) => [m.name, m]));
  assert.ok(byName.has("eagle_feathers"));
  assert.equal(byName.get("eagle_feather_cards")?.alphaMode, "MASK");
  assert.equal(byName.get("eagle_feather_cards")?.doubleSided, true);
  assert.ok(byName.get("eagle_eyes")?.extensions?.KHR_materials_clearcoat, "a wet clear coat on the eyes");
});

test("it has every bone the runtime drives, jointed where the pose math puts them", () => {
  const eagle = loadEagle(glb), names = new Set(eagle.bones.map((b) => b.name));
  for (const name of BONES) assert.ok(names.has(name), `bone ${name}`);
  assert.doesNotThrow(() => eagleRig(eagle.root));
  // At rest, each joint's bone starts where owlPose says that joint is (the right side; the left mirrors it).
  const at = (name: string) => eagle.bones.find((b) => b.name === name)!.getWorldPosition(new Vector3());
  const joints: [string, V3][] = [["neck", NECK], ["head", HEAD_PIVOT], ["tail", TAIL_BASE], ["upperarm_R", SHOULDER], ["forearm_R", ELBOW], ["hand_R", WRIST], ["thigh_R", HIP], ["shin_R", KNEE], ["foot_R", ANKLE]];
  for (const [name, [x, y, z]] of joints) {
    assert.ok(at(name).distanceTo(new Vector3(x, y, z)) < 1e-3, `${name} at ${at(name).toArray().map((n) => n.toFixed(3))}`);
    const left = name.replace(/_R$/, "_L");
    if (left !== name) assert.ok(at(left).distanceTo(new Vector3(-x, y, z)) < 1e-3, `${left} mirrors ${name}`);
  }
  // Every vertex is skinned to real joints with weights that add up.
  for (const part of eagle.parts) {
    for (let i = 0; i < part.weights.length / 4; i++) {
      const w = part.weights.slice(i * 4, i * 4 + 4);
      assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 0.01);
      for (let k = 0; k < 4; k++) if (w[k]! > 0) assert.ok(part.joints[i * 4 + k]! < eagle.bones.length);
    }
  }
});
