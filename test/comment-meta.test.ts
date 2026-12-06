import assert from "node:assert/strict";
import { test } from "node:test";
import { commentMetaView, imageCaptions } from "../src/ui/commentMeta.ts";

const full = {
  owners: ["ecg.axis", "src/scenes/ecg.ts:42"], values: { label: "Time", unit: "s" }, viewport: "1280x800 desktop",
  at: "ecg.axis.3", beatSeconds: 12.4, canvasShot: "aaaa.png",
};

test("every field shows: where with seconds, viewport, owners as text, values as pretty JSON", () => {
  assert.deepEqual(commentMetaView(full), {
    where: "ecg.axis.3 · 12.4 s", viewport: "1280x800 desktop", owners: ["ecg.axis", "src/scenes/ecg.ts:42"],
    values: '{\n  "label": "Time",\n  "unit": "s"\n}', canvasShot: "aaaa.png",
  });
});

test("only the fields present show", () => {
  assert.deepEqual(commentMetaView({ at: "ecg.axis.3" }), { where: "ecg.axis.3", owners: [] });
  assert.deepEqual(commentMetaView({ beatSeconds: 3 }), { where: "3 s", owners: [] });
  assert.deepEqual(commentMetaView({ viewport: "390x844 phone", lesson: "orbits" }), { viewport: "390x844 phone", owners: [] });
});

test("seconds round to one decimal", () => {
  assert.equal(commentMetaView({ at: "a.b.1", beatSeconds: 12.3456 })?.where, "a.b.1 · 12.3 s");
  assert.equal(commentMetaView({ at: "a.b.1", beatSeconds: 0 })?.where, "a.b.1 · 0 s");
});

test("fields of the wrong type are ignored without complaint", () => {
  assert.deepEqual(commentMetaView({ at: 5, beatSeconds: "12", viewport: {}, owners: "ecg.axis", values: [1, 2], canvasShot: 7 }), null);
  assert.deepEqual(commentMetaView({ at: "x.y.1", beatSeconds: Number.NaN, owners: ["a", 3, "", null, "  b  "], values: {} }), { where: "x.y.1", owners: ["a", "b"] });
  assert.equal(commentMetaView({ beatSeconds: -2 }), null);
});

test("meta that is not an object shows nothing", () => {
  for (const meta of [null, undefined, "text", 4, [], [{ at: "a.b.c" }], true]) assert.equal(commentMetaView(meta), null);
});

test("long owners are clipped and the list is capped", () => {
  const view = commentMetaView({ owners: Array.from({ length: 30 }, (_, i) => `file${i}.ts:${"9".repeat(300)}`) });
  assert.equal(view?.owners.length, 20);
  assert.ok(view!.owners.every((o) => o.length <= 200));
});

test("the attached image named by canvasShot is captioned, the others are not", () => {
  assert.deepEqual(imageCaptions(["other.png", "aaaa.png"], full), { "aaaa.png": "canvas snapshot" });
});

test("no caption when canvasShot is missing, not attached, or not a string", () => {
  assert.deepEqual(imageCaptions(["aaaa.png"], { at: "a.b.1" }), {});
  assert.deepEqual(imageCaptions(["bbbb.png"], full), {});
  assert.deepEqual(imageCaptions(["aaaa.png"], { canvasShot: 1 }), {});
  assert.deepEqual(imageCaptions(["aaaa.png"], null), {});
  assert.deepEqual(imageCaptions([], full), {});
});
