// Atlantis's plan: the city fits its hall, leaves the tunnels' mouths free and the grand canal open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { bedAt, CLIFF, COURT, CRACKS, GRAND, groundAt, GROWTH, ORIGIN, PIECES, polar, RINGS, SHELL, TOWERS } from "../src/ui/world/regions/atlantis/plan.ts";
import { evenSpeed, RAYS, SCHOOLS, TURTLES, wayAt } from "../src/ui/world/regions/atlantis/swimmers.ts";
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
  const over = PIECES.filter((p) => !GROWTH.includes(p)).filter((p) => p.x < -33 && Math.abs(p.z) < GRAND - 1).map((p) => p.kind).sort();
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

test("what grows stands on its floor or hangs from a ledge, and leaves the middle of the grand canal free", () => {
  assert.ok(GROWTH.length > 300, `${GROWTH.length} plants and corals`);
  for (const p of GROWTH) {
    if (p.kind === "weed") continue;
    const floor = groundAt(p.x, p.z) || bedAt(p.x, p.z);
    assert.ok(Math.abs(p.y - floor) < 0.15, `${p.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: ${p.y.toFixed(2)} over a floor at ${floor.toFixed(2)}`);
    assert.ok(p.x > -32 || Math.abs(p.z) > 2, `${p.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)} is in the way`);
  }
});

test("everything that swims keeps to open water: clear of the rock, the towers and the shell, all the way round", () => {
  const all = [...SCHOOLS.map((w) => ({ ...w, half: w.wide })), ...RAYS.map((w) => ({ ...w, half: w.size })), ...TURTLES.map((w) => ({ ...w, half: w.size * 0.6 }))];
  for (const [i, w] of all.entries()) for (let k = 0; k < 360; k++) {
    const [x, y, z] = wayAt(w, (k / 360) * ((2 * Math.PI * w.r) / Math.abs(evenSpeed(w)))), where = `way ${i} at ${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`;
    assert.ok(distance(ORIGIN.x + x, ORIGIN.y + y, ORIGIN.z + z) > w.half * 0.8, `${where} meets the rock`);
    for (const t of TOWERS) { const [tx, tz] = polar(t.at, t.r), top = (t.r > RINGS.a.outer ? RINGS.b.top : RINGS.a.top) + (t.kind === "beacon" ? 27 : 20) * t.up; assert.ok(y - w.half > top || Math.hypot(x - tx, z - tz) > 2.6 + w.half * 0.5, `${where} meets the tower at ${t.at}`); }
    // The shell stands behind the pearl, from x = SHELL.x eastwards, up to some 32 m.
    assert.ok(!(x > SHELL.x - 4 && x < SHELL.x + 7 && Math.abs(z) < SHELL.side && y < 27.5), `${where} meets the shell`);
  }
});

test("nothing that swims jumps when the look's clock starts over after an hour", () => {
  for (const w of [...SCHOOLS, ...RAYS, ...TURTLES]) {
    const a = wayAt(w, 0), b = wayAt(w, 3600);
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.01);
  }
});

test("the kit has every piece the plan asks for", () => {
  const file = readFileSync(new URL("../src/ui/world/models/atlantis.glb", import.meta.url)), json = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString());
  const made = json.meshes[0].extras.models;
  for (const kind of new Set(PIECES.map((p) => p.kind))) assert.ok(made[kind], `${kind} is not in atlantis.glb`);
  assert.ok(file.length < 4 * 1024 * 1024, "the download stays under 4 MB");
});
