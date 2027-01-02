// Atlantis's plan: the city fits its hall, leaves the tunnels' mouths free and the grand canal open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { BufferAttribute, BufferGeometry, DataArrayTexture, PerspectiveCamera, type BatchedMesh, type WebGLRenderer } from "three";
import { buildCity } from "../src/ui/world/regions/atlantis/city.ts";
import { bedAt, CLIFF, COURT, CRACKS, GRAND, groundAt, GROWTH, ORIGIN, PIECES, polar, RINGS, SHELL, TOWERS } from "../src/ui/world/regions/atlantis/plan.ts";
import { OPENINGS } from "../src/ui/world/regions/atlantis/cracks.ts";
import { CITY, FAR, solidDistance } from "../src/ui/world/regions/atlantis/solids.ts";
import { swim } from "../src/ui/world/regions/deep/swim.ts";
import { addSolid } from "../src/ui/world/regions/deep/swimSolids.ts";
import { arrivals } from "../src/ui/world/regions/deep/network.ts";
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
    assert.ok(p.y > floor - 0.45 && p.y < floor + 0.6, `${p.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: ${p.y.toFixed(2)} over a floor at ${floor.toFixed(2)}`);
    assert.ok(p.kind === "bank" || p.x > -32 || Math.abs(p.z) > 2, `${p.kind} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)} is in the way`);
  }
});

test("everything that swims keeps to open water: clear of the rock, the towers and the shell, all the way round", () => {
  const all = [...SCHOOLS.map((w) => ({ ...w, half: w.wide })), ...RAYS.map((w) => ({ ...w, half: w.size })), ...TURTLES.map((w) => ({ ...w, half: w.size * 0.6 }))];
  for (const [i, w] of all.entries()) for (let k = 0; k < 360; k++) {
    const [x, y, z] = wayAt(w, (k / 360) * ((2 * Math.PI * w.r) / Math.abs(evenSpeed(w)))), where = `way ${i} at ${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`;
    assert.ok(distance(ORIGIN.x + x, ORIGIN.y + y, ORIGIN.z + z) > w.half * 0.8, `${where} meets the rock`);
    for (const t of TOWERS) { const [tx, tz] = polar(t.at, t.r), top = (t.r > RINGS.a.outer ? RINGS.b.top : RINGS.a.top) + (t.kind === "beacon" ? 27 : 20) * t.up; assert.ok(y - w.half > top || Math.hypot(x - tx, z - tz) > 2.6 + w.half * 0.5, `${where} meets the tower at ${t.at}`); }
    assert.ok(solidDistance(ORIGIN.x + x, ORIGIN.y + y, ORIGIN.z + z) > 1, `${where} meets the stone`);
    // The shell stands behind the pearl, from x = SHELL.x eastwards, up to some 32 m.
    assert.ok(!(x > SHELL.x - 4 && x < SHELL.x + 7 && Math.abs(z) < SHELL.side && y < 27.5), `${where} meets the shell`);
  }
});

test("the rays and turtles keep a metre and a half from every stone and the rock, to the tips of their wings, tail and flippers", () => {
  const ray = [[0.7, 0, 0], [-1.35, 0, 0], ...[-1, 1].flatMap((s) => [[-0.5, 0.6, s], [-0.5, -0.4, s], [0, 0.2, s * 0.5], [0, -0.15, s * 0.5]])], turtle = [[0.7, 0, 0], [-0.6, 0, 0], ...[-1, 1].flatMap((s) => [[0.3, 0.3, s * 0.8], [0.3, -0.3, s * 0.8]])];
  for (const [kind, ways, tips] of [["ray", RAYS, ray], ["turtle", TURTLES, turtle]] as const) for (const [i, w] of ways.entries()) {
    const round = (2 * Math.PI * w.r) / Math.abs(evenSpeed(w));
    for (let k = 0; k < 720; k++) {
      const at = wayAt(w, (k / 720) * round), on = wayAt(w, (k / 720) * round + 0.1), l = Math.hypot(on[0] - at[0], on[2] - at[2]), fx = (on[0] - at[0]) / l, fz = (on[2] - at[2]) / l;
      for (const [x, y, z] of tips as number[][]) {
        const p = [at[0] + (fx * x! - fz * z!) * w.size, at[1] + y! * w.size, at[2] + (fz * x! + fx * z!) * w.size] as const, on3 = [ORIGIN.x + p[0], ORIGIN.y + p[1], ORIGIN.z + p[2]] as const, d = Math.min(solidDistance(...on3), distance(...on3));
        assert.ok(d > 1.5, `${kind} ${i} comes within ${d.toFixed(2)} m of the stone at ${p.map((v) => v.toFixed(1)).join(", ")}`);
      }
    }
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

test("the look's openings are the plan's cracks", () => {
  assert.equal(OPENINGS.length, CRACKS.length);
  for (const [i, c] of CRACKS.entries()) {
    const o = OPENINGS[i]!, d = [c.to.x - c.x, -c.y, c.to.z - c.z], long = Math.hypot(...d);
    assert.ok(Math.hypot(o.at.x - ORIGIN.x - c.x, o.at.y - ORIGIN.y - c.y + 2, o.at.z - ORIGIN.z - c.z) < 0.3, `crack ${i} has moved: write cracks.ts again`);
    assert.ok(Math.hypot(o.dir.x - d[0]! / long, o.dir.y - d[1]! / long, o.dir.z - d[2]! / long) < 0.01);
  }
});

/** Swims from place to place (local metres) as Player does, sliding along whatever is met. Where it ends up short of one, that one. */
function tour(from: readonly number[], ...to: readonly (readonly number[])[]): number[] | null {
  const at = { x: ORIGIN.x + from[0]!, y: ORIGIN.y + from[1]!, z: ORIGIN.z + from[2]! }, land = () => 0, take = addSolid(CITY);
  try {
    for (const p of to) {
      let left = Infinity;
      for (let i = 0; i < 600 && left > 0.5; i++) {
        const dx = ORIGIN.x + p[0]! - at.x, dy = ORIGIN.y + p[1]! - at.y, dz = ORIGIN.z + p[2]! - at.z; left = Math.hypot(dx, dy, dz);
        const k = Math.min(1, 0.3 / left);
        swim(at, dx * k, dy * k, dz * k, land);
        assert.ok(solidDistance(at.x, at.y, at.z) > 0.6, "the swimmer is in the stone");
      }
      if (left > 0.5) return [at.x - ORIGIN.x, at.y - ORIGIN.y, at.z - ORIGIN.z, ...p].map((v) => +v.toFixed(1));
    }
    return null;
  } finally { take(); }
}

test("a swimmer comes from the balcony through the gate, up the stairs, down the shaft and out by the passage", () => {
  assert.equal(tour([-55, 32, -6], [-60, 12, 0], [-60, 3, 0], [-45, 2.5, 0], [-34, 3, 0], [-22, 10, 0], [-13, 15.5, 0], [-8, 16, 5], [3.4, 15.2, 4], [3.4, 15, 0], [3.4, 5, 0], [1, 3, 2.5], [0, 1.9, 7.5], [0, 1.9, 24], [0, 2.5, 28.3]), null);
});
test("the canals can be swum all the way round, under the bridges and the viaduct", () => {
  for (const [r, from, to] of [[28.2, 200, 345], [28.2, 15, 160], [44.6, 222, 345], [43.5, 15, 165]] as const) {
    const stops = Array.from({ length: Math.round((to - from) / 5) + 1 }, (_, i) => { const [x, z] = polar(from + i * 5, r); return [x, 2.6, z]; });
    assert.equal(tour(stops[0]!, ...stops.slice(1)), null, `round at ${r} m`);
  }
});
test("walls, houses and guardians stop a swimmer", () => {
  for (const [from, to] of [[[-28, 2.5, 20], [0, 2.5, 20]], [[-45, 15, -8.4], [-28, 15, -8.4]], [[-12, 20, 3], [20, 20, 3]]] as const) assert.notEqual(tour(from, to), null, `through the stone at ${from}`);
});
test("every way in is free of the city's stone", () => {
  for (const a of arrivals("atlantis")) for (let m = 0; m <= 8; m++) {
    const d = solidDistance(a.at.x + a.into.x * m, a.at.y + a.into.y * m, a.at.z + a.into.z * m);
    assert.ok(d >= Math.min(FAR, 2.2), `${a.passage}, ${m} m in: ${d.toFixed(1)} m free`);
  }
});
test("what is whole and what has holes are drawn from lists of their own", () => {
  // A kit of one triangle a piece is enough: the lists are what is asked.
  const names = [...new Set(PIECES.map((p) => p.kind)), "at-vault", "at-hill"], one = () => {
    const g = new BufferGeometry();
    for (const [name, n] of [["position", 3], ["normal", 3], ["uv", 2], ["aTint", 4], ["aStuff", 4]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(3 * n), n));
    return g.setIndex([0, 1, 2]);
  };
  const kit = { pieces: new Map(names.map((n) => [n, { near: one(), far: n.startsWith("at-") || n === "block" ? null : one() }])), reach: 96, uv: 32, tint: 2, stuffs: new DataArrayTexture(new Uint8Array(4), 1, 1, 1), vertices: names.length * 6, indices: names.length * 6, dispose() {} };
  const city = buildCity(kit), camera = new PerspectiveCamera(62, 1.6, 0.1, 160), sent: unknown[] = [];
  camera.position.set(ORIGIN.x - 50, ORIGIN.y + 3, ORIGIN.z); camera.lookAt(ORIGIN.x, ORIGIN.y + 8, ORIGIN.z);
  for (const b of [city.mesh, city.cut]) assert.ok((b as unknown as { _colorsTexture: unknown })._colorsTexture, `${b.name} has its colours before it is compiled, or the program made ahead is not the one drawn with`);
  city.look(camera.position);
  // A step nearer with time running: some are now between their forms, in the cut batch.
  camera.position.x += 6; city.look(camera.position, 0.1);
  city.ready({ initTexture: (t: unknown) => sent.push(t) } as unknown as WebGLRenderer, camera);
  type Inner = { _indirectTexture: { image: { data: Uint32Array } }; _matricesTexture: { version: number }; _multiDrawCount: number };
  const [whole, cut] = [city.mesh, city.cut].map((m) => { const i = m as unknown as Inner; return { m, ids: [...i._indirectTexture.image.data.slice(0, i._multiDrawCount)], texture: i._indirectTexture }; }) as [{ m: BatchedMesh; ids: number[]; texture: unknown }, { m: BatchedMesh; ids: number[]; texture: unknown }];
  assert.ok(whole.ids.length > 50 && cut.ids.length > 0, `${whole.ids.length} whole, ${cut.ids.length} cut`);
  for (const { m, ids, texture } of [whole, cut]) { assert.ok(ids.every((id) => m.getVisibleAt(id)), `${m.name} draws only what it shows`); assert.ok(sent.includes(texture), "sent before the drawing"); }
  for (const b of [city.mesh, city.cut]) assert.ok((b as unknown as Inner)._matricesTexture.version > 0, `the GPU is told where ${b.name} stands`);
  assert.ok(!cut.ids.some((id) => whole.m.getVisibleAt(id)), "nothing twice");
  city.dispose();
});
