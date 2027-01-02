import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { Vector3 } from "three";
import { planBuilding } from "../src/ui/world/building.ts";
import { BONES, type Rest } from "../src/ui/world/people/figure.ts";
import { rests } from "../src/ui/world/regions/fishing/Bodies.ts";
import { Party } from "../src/ui/world/regions/fishing/party.ts";
import { BOAT, BOAT_BUCKET, BUCKET, CHAIR, DECK, fishing, JETTY, LENGTH, offJetty, WADER, WATER, WIDTH } from "../src/ui/world/regions/fishing/region.ts";
import { FISHERS, LEGS, PEOPLE } from "../src/ui/world/regions/fishing/people.ts";
import { BEND_FROM, CRANK, FISH_JOINTS, FORE, GRIP, JOINTS, RODS } from "../src/ui/world/regions/fishing/tackle.ts";
import { WORLD } from "../src/ui/world/regions/index.ts";
import { generate, ground } from "../src/ui/world/wilds/land.ts";
import { assertRegionContract } from "./region-contract.fixture.ts";

const office = planBuilding([], [], []).bounds, bed = ground(WADER.x, WADER.z, office);
/** What the fishermen's file says of itself. */
const extras = (() => {
  const data = readFileSync(new URL("../src/ui/world/models/people_fishing.glb", import.meta.url));
  return JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString()).meshes[0].extras as { bones: string[]; rest: Record<string, [number, number, number][]>; parts: Record<string, { mirror: boolean; sizes: [number, number, number, number][] }> };
})();
const rest = rests(Object.fromEntries(Object.entries(extras.rest).map(([who, at]) => [who, Object.fromEntries(at.map((p, i) => [BONES[i]!, new Vector3(...p)])) as Rest])));
const party = (seed: number) => new Party(rest, bed, seed);

test("the spot keeps the region's contract, adds no height, and stands where the water is as deep as it must be", () => {
  assertRegionContract(fishing);
  const deep = (x: number, z: number) => WATER - ground(x, z, office);
  const end = { x: JETTY.x + Math.sin(JETTY.yaw) * LENGTH, z: JETTY.z + Math.cos(JETTY.yaw) * LENGTH };
  assert.ok(deep(JETTY.x, JETTY.z) < -0.3 && deep(JETTY.x, JETTY.z) > -DECK - 0.1, `the jetty starts on land, near its deck's height: ${deep(JETTY.x, JETTY.z)}`);
  assert.ok(deep(end.x, end.z) > 0.8 && deep(end.x, end.z) < 3, `its end stands in the lake, on posts that reach the bed: ${deep(end.x, end.z)}`);
  assert.ok(deep(WADER.x, WADER.z) > 0.35 && deep(WADER.x, WADER.z) < 0.6, `the wader stands knee deep: ${deep(WADER.x, WADER.z)}`);
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [0, 0]]) assert.ok(deep(BOAT.x + dx!, BOAT.z + dz!) > 0.5, "the boat floats");
  // Nothing tall grows through the jetty, on any size of office.
  for (let cx = -2; cx <= 0; cx++) for (let cz = 1; cz <= 3; cz++) for (const p of generate(cx, cz, office).places) if (p.kind === "pine" || p.kind === "oak") assert.ok(offJetty(p.x, p.z) > 6);
  assert.ok(WORLD.byId("fishing"));
});

test("the code and the Blender script agree about the jetty, the rods and the fish", () => {
  const script = readFileSync(new URL("../scripts/blender/fishing_things.py", import.meta.url), "utf8");
  const has = (line: string) => assert.ok(script.includes(line), line);
  has(`DECK, LENGTH, WIDTH = ${DECK}, ${LENGTH}, ${WIDTH}`);
  has(`GRIP, FORE, BEND_FROM, JOINTS = ${GRIP}, ${FORE}, ${BEND_FROM}, ${JOINTS}`);
  has(`CRANK = v3(${CRANK.x}, ${CRANK.y}, ${CRANK.z})`);
  has(`RODS = {"jetty": ${RODS.jetty}, "wader": ${RODS.wader}, "rower": ${RODS.rower}}`);
  assert.deepEqual(script.match(/FISH_JOINTS = \(([^)]*)\)/)![1]!.split(",").map((v) => Math.abs(Number(v))), [...FISH_JOINTS]);
  has(`CHAIR, BUCKET, BOX = v3(0.0, DECK, ${CHAIR.z}), v3(${BUCKET.x}, DECK + CRATE, ${BUCKET.z})`);
  has(`bucket(b, v3(${BOAT_BUCKET.x}, f + 0.20, ${BOAT_BUCKET.z})`);
});

test("the three are people of the shared kit, each in clothes of their own, and stay within what the spot may cost", () => {
  assert.deepEqual(extras.bones, [...BONES]);
  const size = (names: readonly string[], s: number) => names.reduce((n, name) => { const p = extras.parts[name]; assert.ok(p, `the model has ${name}`); return n + (p.sizes[s]![3] / 3) * (p.mirror ? 2 : 1); }, 0);
  const worn = PEOPLE.map((w) => FISHERS[w].wears.flat());
  assert.equal(new Set(worn.flat()).size, worn.flat().length, "nobody wears what another does");
  for (const [w, has] of [["jetty", ["vest_old", "hat_old", "boots_old"]], ["wader", ["waders_w", "cap_w"]], ["rower", ["jersey_m", "knit_m", "boots_m"]]] as const) for (const name of has) assert.ok(FISHERS[w].wears.flat().includes(name), name);
  // All three near at once, the legs seen through the water, and the things (the jetty, the boat, the reeds: under 60,000).
  const near = worn.reduce((n, names) => n + size(names, 0), 0) + size(LEGS.wears.flat(), 1);
  assert.ok(near + 60_000 < 120_000, `${near} triangles of people`);
  const bytes = ["people_fishing", "fishing"].reduce((n, f) => n + statSync(new URL(`../src/ui/world/models/${f}.glb`, import.meta.url)).size, 0);
  assert.ok(bytes < 2 * 1024 * 1024, `${bytes} bytes to load`);
});

test("for half an hour of fishing nothing jumps, hands stay on what they hold, feet stay put, and only one has a fish at a time", () => {
  for (const seed of [1, 2, 3]) {
    const p = party(seed), DT = 1 / 20, seen = new Set<string>(), busy: string[] = [];
    const last = p.list.map(() => ({ tip: new Vector3(), end: new Vector3(), float: new Vector3(), L: new Vector3(), R: new Vector3(), head: new Vector3(), net: new Vector3(), phase: "", air: false }));
    const feet = p.list.map((a) => a.pose.feet.L.at.clone());
    let jumps = 0;
    for (let i = 0; i < (30 * 60) / DT; i++) {
      p.step(DT, i % 4000 < 2000 ? new Vector3(-15, 1, 70) : null);
      assert.ok(p.list.filter((a) => a.busy).length <= 1, "one fish at a time");
      for (const [x, z] of [[0.45, 1], [-0.45, 1], [0.45, -1.6], [-0.45, -1.6]] as const) { const y = new Vector3(x, 0.035, z).applyMatrix4(p.boat).y; assert.ok(y > WATER + 0.005, `the lake comes ${(WATER - y).toFixed(3)} m over the boat's boards`); }
      p.list.forEach((a, k) => {
        const was = last[k]!, L = a.figure.held("L", new Vector3()), R = a.figure.held("R", new Vector3()), now = { tip: a.tip, end: a.end, float: a.float, L, R, head: a.figure.at.head };
        seen.add(`${a.spec.who}:${a.phase}`);
        if (a.phase === "bite" && was.phase !== "bite") busy.push(a.spec.who);
        for (const q of [a.tip, a.end, a.float, L, R]) assert.ok(Number.isFinite(q.x + q.y + q.z), `${a.spec.who} ${a.phase}`);
        // How far each may go in a twentieth of a second: a cast is a whip, all else is unhurried.
        const cast = a.phase === "throw" || was.phase === "throw", most = { tip: cast || a.phase === "fly" ? 1.5 : 0.6, L: cast ? 0.27 : 0.2, R: cast ? 0.16 : 0.1, head: 0.1, end: cast ? 1.4 : a.phase === "fly" || was.phase === "fly" ? 1.1 : a.phase === "back" ? 0.8 : 0.5 };
        if (i > 0) for (const key of ["tip", "L", "R", "head", "end"] as const) {
          const d = now[key].distanceTo(was[key]);
          assert.ok(d <= most[key], `seed ${seed}: ${a.spec.who} ${a.phase} ${a.t.toFixed(2)} (from ${was.phase}): ${key} went ${d.toFixed(2)} m at once`);
        }
        // The right hand is always on the rod, which starts from it.
        assert.ok(a.figure.short.R < 0.02, `${a.spec.who} ${a.phase}: the right hand is ${a.figure.short.R} short`);
        // So is the left on the reel, once it is there; and a fish held up hangs from it.
        if (a["left"] === "crank" && a["moved"] === 1) assert.ok(a.figure.short.L < 0.03, `seed ${seed}: ${a.spec.who} ${a.phase} ${a.t.toFixed(2)}: the left hand is ${a.figure.short.L} short`);
        if (a.phase === "show") assert.ok(a.fish.nose.distanceTo(L.clone().applyMatrix4(a.frame)) < 0.07, `seed ${seed}: ${a.spec.who} holds the fish, ${a.t.toFixed(2)} ${a.fish.nose.distanceTo(L.clone().applyMatrix4(a.frame)).toFixed(3)} ${was.phase}`);
        if (a["air"] >= 0 && a.phase === "fight" && !was.air) jumps++;
        was.air = a["air"] >= 0;
        // The net is in the belt, or in the hand that took it there.
        if (a.spec.who === "wader") { const q = a.net.at.clone(); assert.ok(i === 0 || q.distanceTo(was.net) < 0.16, `seed ${seed}: the net went ${q.distanceTo(was.net).toFixed(2)} m at once in ${a.phase} ${a.t.toFixed(2)}`); was.net.copy(q); }
        // Feet where they stand, and the body never lifts off them.
        assert.deepEqual(a.pose.feet.L.at, feet[k]);
        assert.ok(a.figure.at.foot_L.distanceTo(a.pose.feet.L.at) < 0.02 && a.figure.at.foot_R.distanceTo(a.pose.feet.R.at) < 0.02, `${a.spec.who} ${a.phase}: feet`);
        for (const key of ["tip", "L", "R", "head", "end"] as const) was[key].copy(now[key]);
        was.phase = a.phase;
      });
    }
    for (const a of p.list) assert.ok(a.catches > 8, `seed ${seed}: ${a.spec.who} caught ${a.catches}`);
    assert.ok(jumps > busy.length * 0.8, `fish leave the water: ${jumps} times in ${busy.length} fights`);
    for (const w of ["jetty", "wader", "rower"]) for (const ph of ["wait", "bite", "strike", "fight", "show", "letgo", "bait", "back", "throw", "fly", "settle"]) if (!(w === "wader" && ph === "show")) assert.ok(seen.has(`${w}:${ph}`), `${w} ${ph}`);
    assert.ok(seen.has("jetty:bucket") && seen.has("rower:bucket") && seen.has("wader:net"));
    assert.ok(busy.length > 40);
  }
});
