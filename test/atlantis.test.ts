// Atlantis's plan: the city fits its hall, leaves the tunnels' mouths free and the grand canal open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLIFF, COURT, CRACKS, GRAND, ORIGIN, PIECES, polar, RINGS } from "../src/ui/world/regions/atlantis/plan.ts";
import { distance, LINES } from "../src/ui/world/regions/deep/network.ts";

test("every piece stands in the hall's water, not in its walls", () => {
  for (const p of PIECES) {
    // (The fronts on the top terrace are carved into the rock, the cracks open in the roof.)
    if (p.kind === "facade" || p.kind === "crack") continue;
    const d = distance(ORIGIN.x + p.x, ORIGIN.y + Math.max(p.y, 1) + 2, ORIGIN.z + p.z);
    assert.ok(d > 0.5, `${p.kind} at ${p.x.toFixed(1)}, ${p.y}, ${p.z.toFixed(1)} is ${d.toFixed(1)} m from the wall`);
  }
});

test("nothing stands within 6 m of where a tunnel comes in", () => {
  const ends = LINES.filter((l) => l.to === "atlantis" || l.from === "atlantis").map((l) => {
    const i = l.to === "atlantis" ? l.at.length - 4 : 0;
    return { id: l.id, x: l.at[i]! - ORIGIN.x, y: l.at[i + 1]! - ORIGIN.y, z: l.at[i + 2]! - ORIGIN.z };
  });
  assert.equal(ends.length, 4);
  for (const e of ends) for (const p of PIECES) {
    const top = p.kind.startsWith("tower") || p.kind === "beacon" ? 30 : 10, dy = Math.max(p.y - e.y, 0, e.y - p.y - top);
    assert.ok(Math.hypot(p.x - e.x, dy, p.z - e.z) > 6, `${p.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)} blocks ${e.id}`);
  }
});

test("the grand canal is open to swim: only its gate and its bridge cross it", () => {
  const over = PIECES.filter((p) => p.x < -33 && Math.abs(p.z) < GRAND - 1).map((p) => p.kind).sort();
  assert.deepEqual(over, ["bridge", "gate"]);
});

test("the houses keep off the mosaic court and out of the canals", () => {
  const [cx, cz] = polar(COURT.angle, COURT.r), houses = PIECES.filter((p) => p.kind.startsWith("house"));
  assert.ok(houses.length > 50, `${houses.length} houses`);
  for (const h of houses) {
    assert.ok(Math.hypot(h.x - cx, h.z - cz) > COURT.reach + 2);
    const r = Math.hypot(h.x, h.z);
    if (r > CLIFF[0].inner + 1.5) continue;
    assert.ok((r > RINGS.a.inner + 1.5 && r < RINGS.a.outer - 1.5) || (r > RINGS.b.inner + 1.5 && r < RINGS.b.outer - 1.5), `a house at ${r.toFixed(1)} m`);
  }
});

test("about a third of the houses are ruined or half buried", () => {
  const houses = PIECES.filter((p) => p.kind.startsWith("house")), lost = houses.filter((p) => p.kind === "house-ruin" || p.lean);
  assert.ok(lost.length / houses.length > 0.25 && lost.length / houses.length < 0.42, `${lost.length} of ${houses.length}`);
});

test("the day comes in by cracks in the roof, high over the city", () => {
  assert.ok(CRACKS.length <= 4, "the look knows four openings at once");
  for (const c of CRACKS) {
    assert.ok(c.y > 30, `a crack at ${c.y} m`);
    assert.ok(distance(ORIGIN.x + c.x, ORIGIN.y + c.y - 2, ORIGIN.z + c.z) > 0);
  }
});
