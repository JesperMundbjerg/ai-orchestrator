import assert from "node:assert/strict";
import test from "node:test";
import { BufferAttribute, BufferGeometry, Texture, Vector3 } from "three";
import { Crowd, type Person } from "../src/ui/world/people/crowd.ts";
import { BONES, type Rest } from "../src/ui/world/people/figure.ts";
import type { PeopleModel } from "../src/ui/world/people/model.ts";

/** A model of six parts, each of one triangle more than the last. */
function model(): PeopleModel {
  const g = new BufferGeometry(), n = 64;
  const put = (name: string, size: number, normalized: boolean, of = Float32Array) => g.setAttribute(name, new BufferAttribute(new of(n * size), size, normalized));
  put("position", 3, false); put("normal", 3, false); put("uv", 2, false); put("skinIndex", 4, false); put("skinWeight", 4, false); put("_look", 4, false);
  g.setIndex(Array.from({ length: n }, (_, i) => i));
  const parts = Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((k, i) => [k, { who: "m", mirror: false, sizes: [0, 1, 2].map(() => [0, 3 * (i + 1), 0, 3 * (i + 1)] as [number, number, number, number]) }]));
  return { geometry: g, parts, reach: 1, plain: 0.5, map: new Texture(), normalMap: new Texture(), rest: { m: Object.fromEntries(BONES.map((b) => [b, new Vector3()])) as Rest } };
}
const wearing = (...wears: string[][]): Person => ({ who: "m", wears, colours: { skin: "#ffffff" } });
/** The triangles each of a person's groups is drawn with now. */
const shown = (c: Crowd, i: number, groups: number, of: number) => Array.from({ length: groups }, (_, k) => i * of + k).filter((id) => c.mesh.getVisibleAt(id)).map((id) => c.mesh.getGeometryRangeAt(c.mesh.getGeometryIdAt(id))!.count / 3);

test("people join and leave a crowd of any size, each keeping their own clothes", () => {
  const c = new Crowd(model(), [], "test", undefined, 3);
  const a = c.join(wearing(["a"], ["b"])), b = c.join(wearing(["c"])), d = c.join(wearing(["a"], ["d"], ["e"]));
  assert.deepEqual([a, b, d], [0, 1, 2]);
  for (const i of [a, b, d]) c.show(i, true);
  c.leave(b);
  // Enough newcomers to make room for, more than once; one takes the place left.
  const more = [["f"], ["a", "b"], ["c", "d"], ["e", "f"], ["a", "f"], ["b", "e"]].map((g) => c.join(wearing(g, ["b"])));
  assert.equal(more[0], b);
  for (const i of more) c.show(i, true);
  assert.deepEqual(shown(c, a, 3, 3), [1, 2]);
  assert.deepEqual(shown(c, d, 3, 3), [1, 4, 5]);
  assert.deepEqual(more.map((i) => shown(c, i, 3, 3)), [[6, 2], [3, 2], [7, 2], [11, 2], [7, 2], [7, 2]]);
  for (const i of [a, d, ...more]) c.leave(i);
  assert.equal(shown(c, a, 3, 3).length + shown(c, d, 3, 3).length, 0);
  const again = c.join(wearing(["c", "d", "e", "f"]));
  c.show(again, true);
  assert.deepEqual(shown(c, again, 3, 3), [18]);
  c.dispose();
});

test("a crowd made with its people draws them as before, whatever number of groups each has", () => {
  const c = new Crowd(model(), [wearing(["a"]), wearing(["b"], ["c"])], "test");
  c.show(0, true); c.show(1, true);
  assert.deepEqual([shown(c, 0, 2, 2), shown(c, 1, 2, 2)], [[1], [2, 3]]);
  c.sized(0);
  assert.deepEqual([shown(c, 0, 2, 2), shown(c, 1, 2, 2)], [[1], [2, 3]]);
  c.show(1, false);
  assert.deepEqual(shown(c, 1, 2, 2), []);
  c.dispose();
});
