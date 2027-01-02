import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Vector3 } from "three";
import { METRES, Shell, STUFFS, type Finish } from "../src/ui/world/furniture/shell.ts";

const wood: Finish = { stuff: "oak", color: "#ffffff", roughness: 0.5, chamfer: 0.01 };

/** Every triangle of what was built: its corners, the way it faces by their order, and by its first corner's normal. */
function triangles(shell: Shell) {
  const g = shell.geometry(), at = g.getAttribute("position"), n = g.getAttribute("normal"), index = g.index!;
  return Array.from({ length: index.count / 3 }, (_, t) => {
    const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(at, index.getX(t * 3 + k))) as [Vector3, Vector3, Vector3];
    return { corners: [a, b, c], faces: b.clone().sub(a).cross(c.clone().sub(a)), normal: new Vector3().fromBufferAttribute(n, index.getX(t * 3)) };
  });
}

test("the stuffs are the file's, in its order and at its sizes", () => {
  const file = readFileSync(new URL("../src/ui/world/models/furniture.glb", import.meta.url));
  const { layers } = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString()).meshes[0].extras as { layers: Array<{ name: string; metres: [number, number] }> };
  assert.deepEqual(layers.map((l) => l.name), [...STUFFS]);
  for (const l of layers) assert.deepEqual(l.metres, METRES[l.name as keyof typeof METRES], l.name);
});

test("boxes, floors and rugs are seen from outside, whichever way they are turned", () => {
  for (const yaw of [0, 0.7, Math.PI / 2, -2.5]) {
    const box = new Shell(), middle = new Vector3(3, 1.5, -2);
    box.box([3, 1.5, -2], [0.4, 1.2, 2], yaw, wood);
    for (const t of triangles(box)) {
      assert.ok(t.faces.dot(t.normal) > 0, "a side of a box is inside out");
      assert.ok(t.corners[0]!.clone().sub(middle).dot(t.normal) > 0, "a side of a box faces its middle");
    }
    const floor = new Shell();
    floor.flat([1, 2], yaw, [-2, -1, 2, 1], 0, wood);
    floor.rug([1, 2], yaw, 2.9, 2.5, 0.01, ["#ffffff", "#aaaaaa", "#888888", "#444444"]);
    for (const t of triangles(floor)) assert.ok(t.faces.dot(t.normal) > 0, "a floor or rug cannot be seen from above");
  }
});

test("a box keeps the size it was given, worn edges or not", () => {
  for (const chamfer of [0, 0.01]) {
    const s = new Shell();
    s.box([0, 2, 0], [1, 0.5, 0.2], 0, { ...wood, chamfer });
    const g = s.geometry();
    g.computeBoundingBox();
    const size = g.boundingBox!.getSize(new Vector3());
    for (const [got, want] of [[size.x, 1], [size.y, 0.5], [size.z, 0.2]] as const) assert.ok(Math.abs(got - want) < 1e-6);
  }
});

test("a rug covers its whole field", () => {
  const s = new Shell();
  s.rug([0, 0], 0, 2.9, 2.5, 0.01, ["#ffffff", "#aaaaaa", "#888888", "#444444"]);
  const level = triangles(s).filter((t) => t.corners.every((c) => Math.abs(c.y - 0.01) < 1e-6));
  const area = level.reduce((sum, t) => sum + t.faces.length() / 2, 0);
  assert.ok(Math.abs(area - 2.9 * 2.5) < 1e-4, `${area}`);
});
