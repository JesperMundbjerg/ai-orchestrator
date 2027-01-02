import assert from "node:assert/strict";
import test from "node:test";
import { planBuilding } from "../src/ui/world/building.ts";
import { ground as groundAt, WATER } from "../src/ui/world/wilds/land.ts";
import { arrivals, BASIN, distance, gradient, LINES, MOUTHS, rim, spaceAt, WORLD_IDS, WORLDS } from "../src/ui/world/regions/deep/network.ts";
import { inHole, UNDER } from "../src/ui/world/regions/deep/holes.ts";
import { locate, look, nodesApart, toDaylight, toRegion, toWorlds, where } from "../src/ui/world/regions/deep/route.ts";
import { BODY, divable, easeReach, free, LENS, lensUnder, reachOf, settleIn, swim, swimFloor } from "../src/ui/world/regions/deep/swim.ts";
import { addSolid, capsules, solidsAt } from "../src/ui/world/regions/deep/swimSolids.ts";
import { chunksOf, GRAIN, rimChunk, wallChunk } from "../src/ui/world/regions/deep/networkWalls.ts";
import { arrivalIn } from "../src/ui/world/regions/deep/region.ts";

const plan = planBuilding([], [], []), office = plan.bounds;
const ground = (x: number, z: number) => groundAt(x, z, office);
let seed = 11;
const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);

test("every passage is free water all along its line, wide enough to swim", () => {
  for (const l of LINES) for (let i = 0; i < l.at.length; i += 4) assert.ok(distance(l.at[i]!, l.at[i + 1]!, l.at[i + 2]!) > 2.8, `${l.id} at ${l.along[i / 4]!.toFixed(0)} m`);
});

test("the long tunnels change on the way: chambers and narrows, and niches and blind shafts that are open water", () => {
  const long = LINES.filter((l) => l.length > 80);
  assert.ok(long.length >= 6);
  for (const l of long) {
    const r = [...l.along.keys()].map((i) => l.at[i * 4 + 3]!);
    assert.ok(Math.max(...r) - Math.min(...r) > 1.5, l.id);
    assert.ok(l.pockets.length >= 1, l.id);
    for (const c of l.pockets) { assert.ok(distance(c[3], c[4], c[5]) > 1.2, `${l.id}: room in its end`); assert.equal(spaceAt(c[3], c[4], c[5]), "tunnels"); }
  }
});

test("rock lies between the land and every cave, but at the mouths", () => {
  for (let x = -260; x <= 260; x += 3) for (let z = -260; z <= 260; z += 3) {
    if (MOUTHS.some((m) => Math.hypot(x - m.x, z - m.z) < m.r + 4)) continue;
    assert.ok(distance(x, ground(x, z), z) < -3, `(${x}, ${z})`);
  }
});

test("each mouth is a hole in a basin that falls to it, its edge in the land under the rim's rocks all the way round", () => {
  for (const m of MOUTHS) {
    for (let a = 0; a < 16; a++) {
      const c = Math.cos(a / 16 * Math.PI * 2), s = Math.sin(a / 16 * Math.PI * 2);
      const at = (r: number) => [m.x + c * r, m.bed, m.z + s * r] as const;
      assert.ok(Math.abs(ground(at(m.r)[0], at(m.r)[2]) - m.bed) < 0.2, `${m.id}: flat at the hole's edge`);
      assert.ok(Math.abs(distance(...at(m.r))) < 0.1, `${m.id}: the shaft's wall at the bed`);
      for (let y = 0; y < 0.45; y += 0.1) assert.ok(rim(m, at(m.r + UNDER)[0], m.bed + y, at(m.r + UNDER)[2]) < 0, `${m.id}: the land's edge is under rock`);
      assert.ok(ground(at(m.r + BASIN)[0], at(m.r + BASIN)[2]) > m.bed + 0.8);
      assert.equal(inHole(...at(m.r + UNDER - 0.1)), true); assert.equal(inHole(...at(m.r + UNDER + 0.1)), false);
    }
    assert.ok(BASIN > 0 && m.bed < WATER - 6);
  }
});

test("the gradient points to open water, unit length", () => {
  const g = { x: 0, y: 0, z: 0 };
  for (const l of LINES) for (let i = 8; i < l.at.length; i += 40) {
    const x = l.at[i]! + 2.2, y = l.at[i + 1]! + 2.2, z = l.at[i + 2]!;
    if (distance(x, y, z) > 1.8) continue;
    gradient(x, y, z, g);
    assert.ok(Math.abs(Math.hypot(g.x, g.y, g.z) - 1) < 1e-6);
    assert.ok(distance(x + g.x * 0.5, y + g.y * 0.5, z + g.z * 0.5) > distance(x, y, z) - 0.05);
  }
});

test("the worlds: Atlantis the largest, the deep the lowest, each reached by two ways or more, with every arrival in its own water", () => {
  const { atlantis, "the-deep": deep, "glow-cavern": glow } = WORLDS;
  assert.ok(atlantis.reach > deep.reach && deep.reach > glow.reach && deep.floor < atlantis.floor && atlantis.floor < glow.floor);
  assert.ok(atlantis.reach * 2 >= 140 && atlantis.ceiling - atlantis.floor >= 35);
  assert.equal(arrivals("atlantis").length, 4);
  for (const id of WORLD_IDS) {
    assert.ok(arrivals(id).length >= 2, id);
    for (const a of arrivals(id)) { assert.equal(spaceAt(a.at.x, a.at.y, a.at.z), id); assert.ok(distance(a.at.x, a.at.y, a.at.z) > 4); }
  }
});

test("the way is by the tunnels, never by the map: on the grass above, or in the air over a mouth, everything is infinitely far", () => {
  for (const [x, z] of [[128, 118], [-76, 92], [122, -85], [2, 100]] as const) for (const y of [Math.max(WATER, ground(x, z)) + 2.8, 20]) {
    const w = locate(where(), x, y, z);
    for (const id of [...WORLD_IDS, "tunnels"] as const) assert.equal(toRegion(w, id), Infinity);
    assert.equal(look(x, y, z).buried, false);
  }
  const pond = MOUTHS.find((m) => m.id === "pond")!;
  const near = toWorlds(pond.x + 10, -3, pond.z);
  assert.ok(near.atlantis > 70 && near.atlantis < 130 && Number.isFinite(near["glow-cavern"]) && near["glow-cavern"] > near.atlantis);
  // Right over the hall in the lake, 15 m above its ceiling, it is still the tunnel's length away.
  assert.equal(toWorlds(128, -50, 118).atlantis, 0);
  assert.equal(toDaylight(0, 10, 0), 0);
  assert.ok(toDaylight(-76, -80, 92) > 80);
  assert.equal(look(-76, -80, 92).buried, true);
});

test("there are loops: with any one tunnel gone, every world still has a way in from some lake", () => {
  for (const gone of LINES) {
    const reached = new Set<string>(MOUTHS.map((m) => m.id));
    for (let i = 0; i < LINES.length; i++) for (const l of LINES) if (l !== gone) { if (reached.has(l.from)) reached.add(l.to); if (reached.has(l.to)) reached.add(l.from); }
    for (const id of WORLD_IDS) assert.ok(reached.has(id), `${id} without ${gone.id}`);
  }
  for (const a of MOUTHS) for (const b of MOUTHS) assert.ok(Number.isFinite(nodesApart(a.id, b.id)), `${a.id} to ${b.id}`);
});

test("swimming any way at any speed never enters the rock, and never sticks: some way on is always open", () => {
  for (const l of LINES) {
    const i = Math.floor(l.at.length / 8) * 4, at = { x: l.at[i]!, y: l.at[i + 1]!, z: l.at[i + 2]! };
    for (let k = 0; k < 150; k++) {
      const yaw = random() * Math.PI * 2, pitch = random() * 2.4 - 1.2, speed = [0.07, 0.15, 2.7][k % 3]!;
      for (let n = 0; n < 12; n++) {
        swim(at, Math.cos(yaw) * Math.cos(pitch) * speed, Math.sin(pitch) * speed, Math.sin(yaw) * Math.cos(pitch) * speed, ground);
        assert.ok(free(at.x, at.y, at.z, ground, true) >= BODY - 0.11, `${l.id}: ${JSON.stringify(at)}`);
      }
      let most = 0;
      for (let a = 0; a < 14; a++) {
        const p = { ...at }, t = a / 12 * Math.PI * 2;
        swim(p, a < 12 ? Math.cos(t) * 0.3 : 0, a === 12 ? 0.3 : a === 13 ? -0.3 : 0, a < 12 ? Math.sin(t) * 0.3 : 0, ground);
        most = Math.max(most, Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z));
      }
      assert.ok(most > 0.2, `${l.id}: stuck at ${JSON.stringify(at)}`);
    }
  }
});

test("the whole of every passage can be swum at full speed from either end, aiming down its line", () => {
  for (const l of LINES) for (const back of [false, true]) {
    const n = l.at.length / 4, p = (i: number) => { const k = (back ? n - 1 - i : i) * 4; return { x: l.at[k]!, y: l.at[k + 1]!, z: l.at[k + 2]! }; };
    const at = p(0);
    settleIn(at, ground);
    for (let i = 1; i < n; i++) {
      const to = p(i);
      for (let s = 0; s < 60; s++) {
        const dx = to.x - at.x, dy = to.y - at.y, dz = to.z - at.z, d = Math.hypot(dx, dy, dz);
        if (d < 1.5) break;
        swim(at, dx / d * 0.15, dy / d * 0.15, dz / d * 0.15, ground);
      }
      assert.ok(Math.hypot(to.x - at.x, to.y - at.y, to.z - at.z) < 1.6, `${l.id}${back ? " back" : ""}: held up at ${i}`);
    }
  }
});

test("from a lake's surface down its mouth and up again, both without a jump; a shore lifts the swimmer out", () => {
  for (const m of MOUTHS) {
    const at = { x: m.x + 8, y: WATER + 2, z: m.z };
    assert.ok(divable(ground(at.x, at.z)), m.id);
    let last = { ...at };
    const go = (to: readonly [number, number, number]) => {
      for (let s = 0; s < 800; s++) {
        const d = Math.hypot(to[0] - at.x, to[1] - at.y, to[2] - at.z);
        if (d < 0.5) return true;
        swim(at, (to[0] - at.x) / d * 0.1, (to[1] - at.y) / d * 0.1, (to[2] - at.z) / d * 0.1, ground);
        assert.ok(Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z) < 0.35, `${m.id}: jumped`);
        last = { ...at };
      }
      return false;
    };
    assert.ok(go([m.x, m.bed + 1.5, m.z]) && go([m.x, m.bed - 5, m.z]) && go([m.x, WATER + 2, m.z]), m.id);
  }
  // Over land and shallows the floor is the cruising height; it falls smoothly to the bed in deep water.
  assert.ok(swimFloor(5) > 6.5 && swimFloor(WATER - 0.5) > WATER + 1.5 && Math.abs(swimFloor(WATER - 5) - (WATER - 5 + BODY)) < 1e-9);
  for (let g = WATER - 6; g < 2; g += 0.01) assert.ok(Math.abs(swimFloor(g + 0.01) - swimFloor(g)) < 0.06);
});

test("the camera stands in free water on the way out from the animal, and eases out but never lags in", () => {
  for (const l of LINES) for (let i = 0; i < l.at.length; i += 24) for (let k = 0; k < 8; k++) {
    const at = { x: l.at[i]!, y: l.at[i + 1]!, z: l.at[i + 2]! }, a = random() * 6.3, e = random() * 2 - 1, d = [3.3, 12, 50][k % 3]!;
    if (!settleIn(at, ground)) continue;
    const to = { x: at.x + Math.cos(a) * Math.cos(e) * d, y: at.y + Math.sin(e) * d, z: at.z + Math.sin(a) * Math.cos(e) * d };
    const t = reachOf(at, to, ground);
    assert.ok(t >= 0 && t <= 1 && free(at.x + (to.x - at.x) * t, at.y + (to.y - at.y) * t, at.z + (to.z - at.z) * t, ground, false) >= LENS - 1e-6, l.id);
  }
  // It goes under the surface with the animal, smoothly, and is left alone above it and deep down.
  assert.equal(lensUnder(1.2, WATER + 0.1), 1.2); assert.equal(lensUnder(-5, -8), -5);
  assert.ok(Math.abs(lensUnder(0.2, WATER - 1.1) - (WATER - 0.3)) < 1e-9);
  for (let y = 1; y > -4; y -= 0.05) assert.ok(Math.abs(lensUnder(y + 0.9, y) - lensUnder(y + 0.85, y - 0.05)) < 0.2);
  assert.equal(easeReach(1, 0.4, 0.016), 0.4);
  const out = easeReach(0.4, 1, 0.016);
  assert.ok(out > 0.4 && out < 0.5);
});

test("the walls lie on the distance, face the water, and every edge inside a chunk is shared by two triangles", () => {
  let chunks = 0;
  for (const space of ["tunnels", "glow-cavern"] as const) for (const at of chunksOf(space, 1).filter((_, i) => i % 5 === 0)) {
    const c = wallChunk(space, at, { cell: 1, ledges: 0 });
    if (!c) continue;
    chunks++;
    const P = c.positions, v = (i: number) => [P[i * 3]! + at[0], P[i * 3 + 1]! + at[1], P[i * 3 + 2]! + at[2]] as const;
    let facing = 0, area = 0;
    for (let i = 0; i < c.index.length; i += 3) {
      const [a, b, d] = [c.index[i]!, c.index[i + 1]!, c.index[i + 2]!], p = v(a), q = v(b), r = v(d);
      const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], w = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!], size = Math.hypot(...n);
      area += size;
      facing += n[0]! * c.normals[a * 3]! + n[1]! * c.normals[a * 3 + 1]! + n[2]! * c.normals[a * 3 + 2]!;
    }
    assert.ok(facing > area * 0.9, `${space} ${at}: faces the water (${(facing / area).toFixed(2)})`);
    for (let i = 0; i < P.length / 3; i++) { const p = v(i); if (!MOUTHS.some((m) => p[1] >= m.bed - 1.8 && Math.hypot(p[0] - m.x, p[2] - m.z) < m.r + 12)) assert.ok(Math.abs(distance(...p)) < 0.35, `${space}: ${distance(...p)} off the wall`); }
  }
  assert.ok(chunks > 15);
});

test("the rocks round every mouth are one light mesh that lies on them, over the land's edge all the way round", () => {
  for (const m of MOUTHS) {
    const c = rimChunk(m), round = new Set<number>();
    assert.ok(c.index.length / 3 < 20000 && c.index.length > 9000, `${m.id}: ${c.index.length / 3} triangles`);
    for (let i = 0; i < c.positions.length; i += 3) {
      const x = c.positions[i]! + c.at[0], y = c.positions[i + 1]! + c.at[1], z = c.positions[i + 2]! + c.at[2], r = Math.hypot(x - m.x, z - m.z);
      assert.ok(Math.abs(rim(m, x, y, z)) < 0.2 && r < m.r + 7.5);
      if (y > m.bed + 0.2 && Math.abs(r - m.r - UNDER) < 0.4) round.add(Math.floor((Math.atan2(z - m.z, x - m.x) / Math.PI + 1) * 18));
    }
    assert.equal(round.size, 36, m.id);
  }
});

test("no wall has a hole: every edge of a hall's ledged walls is shared, but where a tunnel comes in", () => {
  for (const space of ["glow-cavern", "atlantis"] as const) {
    // There is one vertex in a cell, so its cell is its name, in every chunk that has it.
    const edges = new Map<string, number>(), places = new Map<string, readonly number[]>();
    for (const at of chunksOf(space)) {
      const c = wallChunk(space, at);
      if (!c) continue;
      const key = (i: number) => { const p = [0, 1, 2].map((a) => c.positions[i * 3 + a]! + at[a]!), k = p.map((n) => Math.floor(n / GRAIN[space].cell)).join(); places.set(k, p); return k; };
      for (let i = 0; i < c.index.length; i += 3) for (const [p, q] of [[0, 1], [1, 2], [2, 0]] as const) {
        const a = key(c.index[i + p]!), b = key(c.index[i + q]!), e = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(e, (edges.get(e) ?? 0) + 1);
      }
    }
    const open = [...edges].filter(([, n]) => n === 1).map(([e]) => places.get(e.split("|")[0]!)!);
    const holes = open.filter((p) => !arrivals(space).some((a) => Math.hypot(p[0]! - a.at.x, p[1]! - a.at.y, p[2]! - a.at.z) < a.r + 14));
    assert.ok(open.length > 0 && holes.length === 0, `${space}: ${holes.length} open edges, first at ${holes[0]}`);
  }
});

test("arriving from the Areas menu is in the world's own free water", () => {
  for (const id of WORLD_IDS) {
    const p = arrivalIn(id)(plan);
    assert.ok(p.under !== undefined && spaceAt(p.pos[0], p.under, p.pos[1]) === id && distance(p.pos[0], p.under, p.pos[1]) > 3, id);
  }
});

test("a world's own solids stop the animal and the camera while they are in, and let out an animal they came in around", () => {
  const h = WORLDS.atlantis, y = h.floor + 20, mid = { x: h.x, y, z: h.z };
  const take = addSolid(capsules([{ a: [h.x, h.floor, h.z], b: [h.x, h.floor + 30, h.z], r: 2 }, { a: [h.x, h.floor + 30, h.z], b: [h.x + 10, h.floor + 30, h.z], r: 1 }]));
  // Far off the box will do, but never says more than the truth.
  for (let i = 0; i < 400; i++) { const x = h.x + (random() - 0.5) * 80, z = h.z + (random() - 0.5) * 80; assert.ok(solidsAt(x, y, z) <= Math.hypot(x - h.x, z - h.z) - 2 + 1e-9); }
  // Straight at the pillar, a little to one side: round it, never in it.
  const at = { x: h.x - 15, y, z: h.z + 0.4 };
  for (let i = 0; i < 400; i++) { swim(at, 0.3, 0, 0, ground); assert.ok(solidsAt(at.x, at.y, at.z) > BODY - 0.12); if (at.x > h.x + 12) break; }
  assert.ok(at.x > h.x + 12, "round the pillar");
  // The camera stays on the animal's side of it.
  const from = { x: h.x - 6, y, z: h.z }, t = reachOf(from, { x: h.x + 6, y, z: h.z }, ground);
  assert.ok(t > 0.1 && from.x + 12 * t < h.x - 2);
  const caught = { x: h.x + 0.5, y, z: h.z + 0.2 };
  for (let i = 0; i < 40; i++) swim(caught, 0.1, 0, 0, ground);
  assert.ok(solidsAt(caught.x, caught.y, caught.z) > BODY - 0.12);
  take();
  assert.ok(solidsAt(mid.x, mid.y, mid.z) > 50);
  assert.equal(reachOf(from, { x: h.x + 6, y, z: h.z }, ground), 1);
});
