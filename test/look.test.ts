import { test } from "node:test";
import assert from "node:assert/strict";
import { BOTTOMS, lookFor, TOPS } from "../src/ui/world/look.ts";

const ids = Array.from({ length: 400 }, (_, i) => `agent-${i}`);

test("an agent keeps the look it already had when clothes were added", () => {
  // Recorded before tops, bottoms and jackets existed: the traits people recognise must not move.
  const before = {
    "idle-0": { skin: "#f6d5bd", hair: "#6b4a2e", hairStyle: "curly", shirt: "#3d5a80", pants: "#5a4636", shoes: "#1b1b1f", accessory: "beanie", accent: "#e9ecef", height: 1.051764705882353, build: 0.9776470588235294 },
    "idle-7": { skin: "#b8794f", hair: "#a8743f", hairStyle: "bald", shirt: "#f7f7f2", pants: "#7a6a53", shoes: "#6b3e26", accessory: "none", accent: "#118ab2", height: 1.004078431372549, build: 1.0294117647058825 },
    "regular:ottilie": { skin: "#f6d5bd", hair: "#b5452b", hairStyle: "spiky", shirt: "#ef8354", pants: "#6b7a8f", shoes: "#f2f2f2", accessory: "glasses", accent: "#06d6a0", height: 0.9965490196078431, build: 1.0941176470588236 },
  };
  for (const [id, look] of Object.entries(before)) assert.deepEqual({ ...lookFor(id), who: undefined, top: undefined, bottoms: undefined, jacket: undefined }, { ...look, who: undefined, top: undefined, bottoms: undefined, jacket: undefined }, id);
});

test("the same agent always gets the same clothes", () => {
  for (const id of ids.slice(0, 20)) assert.deepEqual(lookFor(id), lookFor(id));
});

test("clothes vary across the office: every top and every bottom turns up, trousers most", () => {
  const looks = ids.map((id) => lookFor(id));
  for (const top of TOPS) assert.ok(looks.some((l) => l.top === top), top);
  for (const bottoms of BOTTOMS) assert.ok(looks.some((l) => l.bottoms === bottoms), bottoms);
  const trousers = looks.filter((l) => l.bottoms === "trousers").length;
  assert.ok(trousers > looks.length / 2 - 40, `trousers ${trousers} of ${looks.length}`);
  // Jackets come in more than one colour, and never the shirt's own, so the open front shows.
  const jackets = looks.filter((l) => l.top === "jacket");
  assert.ok(new Set(jackets.map((l) => l.jacket)).size > 3);
  for (const l of jackets) assert.notEqual(l.jacket, l.shirt);
});

test("clothes are not tied to the other traits: a shirt colour comes with any top", () => {
  const looks = ids.map((id) => lookFor(id));
  const shirt = looks[0]!.shirt;
  const tops = new Set(looks.filter((l) => l.shirt === shirt).map((l) => l.top));
  assert.ok(tops.size >= 2, `only ${[...tops]} with ${shirt}`);
});

test("the body goes with the name, whatever the id; only a woman wears a skirt", () => {
  for (const id of ids) {
    assert.equal(lookFor(id, "Ada").who, "w");
    assert.equal(lookFor(id, "Omar 2").who, "m");
    assert.deepEqual({ ...lookFor(id, "Ada"), who: undefined, bottoms: undefined }, { ...lookFor(id, "Omar"), who: undefined, bottoms: undefined });
    assert.notEqual(lookFor(id, "Omar").bottoms, "skirt");
  }
  assert.equal(new Set(ids.map((id) => lookFor(id, "a name of their own").who)).size, 2);
});
