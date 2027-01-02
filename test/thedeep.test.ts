// The deep (regions/the-deep, docs/THE-DEEP.md): the ways in stay free, the wreck can be swum through and nobody gets
// stuck in it, and its animals keep out of the rock and give way.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { MeshoptDecoder } from "meshoptimizer/decoder";
import { distance, type Point } from "../src/ui/world/regions/deep/network.ts";
import { BODY, free, swim } from "../src/ui/world/regions/deep/swim.ts";
import { addSolid, solidsAt, type Solid } from "../src/ui/world/regions/deep/swimSolids.ts";
import { AFAR, Angler, SHY, whaleAt, type V3 } from "../src/ui/world/regions/the-deep/beasts.ts";
import { at, bedAt, BOW, HAUNTS, LOST, ROCKS, ROUND, STERN, VENTS, waysOut, WORMS, type Place } from "../src/ui/world/regions/the-deep/plan.ts";
import { axes, placed, standing, type Grid } from "../src/ui/world/regions/the-deep/solids.ts";

const FILE = new URL("../src/ui/world/models/thedeep.glb", import.meta.url);
/** The wreck's grids, as the page's loader reads them. */
async function grids(): Promise<Map<string, Grid>> {
  const file = readFileSync(FILE), long = file.readUInt32LE(12), doc = JSON.parse(file.subarray(20, 20 + long).toString()), bin = file.subarray(28 + long), out = new Map<string, Grid>();
  await MeshoptDecoder.ready;
  for (const n of doc.nodes) {
    if (!n.extras?.solid) continue;
    const v = doc.bufferViews[doc.accessors[doc.meshes[n.mesh].primitives[0].attributes._FIELD].bufferView], m = v.extensions.EXT_meshopt_compression, data = new Uint8Array(m.count * m.byteStride);
    MeshoptDecoder.decodeGltfBuffer(data, m.count, m.byteStride, bin.subarray(m.byteOffset, m.byteOffset + m.byteLength), m.mode);
    out.set(n.name.replace("_solid", ""), { ...n.extras.solid, data });
  }
  return out;
}
const parts = await grids(), ship = [placed(parts.get("stern")!, STERN), placed(parts.get("bow")!, BOW)];
const dry = () => 50;
/** A point of the ship (its own x from stem to stern, height over the keel, metres to starboard) in the world. */
const aboard = (part: "stern" | "bow", x: number, y: number, z: number): Point => {
  const p: Place = part === "stern" ? STERN : BOW, o = at(p.u, p.v, p.h), [X, Y, Z] = axes(p), l = x - (part === "stern" ? -14 : 15);
  return { x: o.x + X[0] * l + Y[0] * y + Z[0] * z, y: o.y + X[1] * l + Y[1] * y + Z[1] * z, z: o.z + X[2] * l + Y[2] * y + Z[2] * z };
};
const withSolids = (all: readonly Solid[], run: () => void) => { const take = all.map(addSolid); try { run(); } finally { for (const t of take) t(); } };

test("the download is within 4 MB", () => assert.ok(statSync(FILE).size < 4e6));

test("every way in is free of the wreck and of all that stands: the tunnel's own room, 8 m on", () => withSolids([...ship, ...standing()], () => {
  // 3.5 m aside with 1.5 m more: a round of 5 m, the whole tunnel. (The wreck never tells of more than 3 m.)
  for (const a of waysOut()) for (let d = -2; d <= 8; d += 0.5) for (const [side, up] of [[0, 0], [3.5, 0], [-3.5, 0], [0, 3.5], [0, -3.5]] as const) {
    const s = solidsAt(a.at.x + a.into.x * d - a.into.z * side, a.at.y + a.into.y * d + up, a.at.z + a.into.z * d + a.into.x * side);
    assert.ok(s > 1.5, `${a.passage}, ${d} m in, ${side} aside, ${up} up: ${s.toFixed(1)} m free`);
  }
}));

test("the two parts of the ship stand clear of each other and of the roof", () => {
  for (let x = -27; x < 2; x += 1.5) for (let y = 1; y < 20; y += 1.5) for (const z of [-5, 0, 5]) { const p = aboard("stern", x, y, z); assert.ok(ship[1]!.distance(p.x, p.y, p.z) > -0.13); }
  for (const [part, x, y] of [["stern", -4.6, 29], ["stern", -16, 32], ["bow", 17.5, 33], ["bow", 37, 20]] as const) { const p = aboard(part, x, y, 0); assert.ok(distance(p.x, p.y, p.z) > 0.5, `${part}'s spar at ${x}, ${y}: ${distance(p.x, p.y, p.z).toFixed(1)}`); }
});

/** Swims from one point towards each of the others in turn, as a player would: straight on, sliding. Returns how near it came to the last. */
function goes(way: readonly Point[]): string {
  const p = { ...way[0]! };
  for (const [i, to] of way.slice(1).entries()) {
    let n = 0;
    for (; n < 500; n++) {
      const d = Math.hypot(to.x - p.x, to.y - p.y, to.z - p.z);
      if (d < 0.9) break;
      const s = Math.min(0.12, d) / d;
      swim(p, (to.x - p.x) * s, (to.y - p.y) * s, (to.z - p.z) * s, dry);
      assert.ok(free(p.x, p.y, p.z, dry, true) > BODY - 0.15, "it never ends up in anything");
    }
    if (n === 500) return `held up before ${i + 1}, ${Math.hypot(to.x - p.x, to.y - p.y, to.z - p.z).toFixed(1)} m short`;
  }
  return "through";
}
test("the wreck is swum through: holds, gun decks, hatches and the captain's cabin, in and out again", () => withSolids([...ship, ...standing()], () => {
  const a = (x: number, y: number, z: number) => aboard("stern", x, y, z), b = (x: number, y: number, z: number) => aboard("bow", x, y, z);
  const ways: Record<string, Point[]> = {
    "into the hold by the hole on the trench's side, up to the gun deck": [a(-11.5, 4, -11), a(-11.5, 3.9, -4), a(-9.5, 4, 0), a(-9.5, 8.4, 0)],
    "along the gun deck from the break": [a(3, 8.4, 1.5), a(-3, 8.4, 2), a(-9.5, 8.6, 2.2), a(-20, 8.6, 1)],
    "down into the cabin from the main deck, and back": [a(-4, 16, 4), a(-9, 13.3, 1.6), a(-13, 13.3, 1.4), a(-19, 13.6, 1.2), a(-13, 13.3, 1.4), a(-8, 14, 2)],
    "through the quarterdeck's hatch into the cabin": [a(-15, 19, 2), a(-15, 13.5, 1)],
    "the bow's gun deck from the break": [b(2, 8.6, 1.5), b(8, 8.6, 1.5), b(14, 8.8, 2.2)],
  };
  for (const [name, way] of Object.entries(ways)) assert.equal(goes(way), "through", name);
}));

test("pushed against the wreck from any side, the swimmer slides and is always free to turn back", () => withSolids([...ship, ...standing()], () => {
  for (let i = 0; i < 90; i++) {
    const s = (k: number) => { const v = Math.sin(i * 91.7 + k * 47.3) * 43758.5; return v - Math.floor(v); };
    const to = i % 2 ? aboard("stern", -26 + 26 * s(1), 1 + 18 * s(2), -6 + 12 * s(3)) : aboard("bow", 5 + 20 * s(1), 1 + 15 * s(2), -6 + 12 * s(3));
    const p = { ...at(-20 + 40 * s(4), -6 + 4 * s(5), 6 + 14 * s(6)) };
    for (let n = 0; n < 420; n++) { const d = Math.hypot(to.x - p.x, to.y - p.y, to.z - p.z) || 1; swim(p, ((to.x - p.x) / d) * 0.13, ((to.y - p.y) / d) * 0.13, ((to.z - p.z) / d) * 0.13, dry); }
    assert.ok(free(p.x, p.y, p.z, dry, true) > BODY - 0.15, `${i}`);
    // Some way out of where it has come to rest moves it.
    const was = { ...p };
    let most = 0;
    for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) { const q = { ...was }; for (let n = 0; n < 12; n++) swim(q, x * 0.13, y * 0.13, z * 0.13, dry); most = Math.max(most, Math.hypot(q.x - was.x, q.y - was.y, q.z - was.z)); }
    assert.ok(most > 1, `stuck at ${JSON.stringify(was)}: ${most.toFixed(2)} m`);
  }
}));

test("what stands on the floor stands on it, the chimneys in the trench and the rest on the ledges", () => {
  for (const v of VENTS) assert.ok(bedAt(v.u, v.v, -3) < -8, `chimney at ${v.u}, ${v.v}`);
  for (const [u, v] of WORMS) assert.ok(bedAt(u, v, -3) < -6.5, `worms at ${u}, ${v}: ${bedAt(u, v, -3)}`);
  for (const [u, v] of ROCKS) { const p = at(u, v, bedAt(u, v, Math.abs(v) < 8 ? -3 : 3)); assert.ok(Math.abs(distance(p.x, p.y, p.z)) < 0.3, `boulder at ${u}, ${v}`); }
  for (const l of LOST) { const p = at(l.u, l.v, bedAt(l.u, l.v, Math.abs(l.v) < 9 ? -3 : 3)); assert.ok(Math.abs(distance(p.x, p.y, p.z)) < 0.3, `${l.what} at ${l.u}, ${l.v}`); }
});

test("the whale's round clears the rock and the masts, and goes on without a jump", () => {
  let was = whaleAt(0).p;
  for (let t = 0.1; t < ROUND.seconds; t += 0.1) {
    const { p, yaw } = whaleAt(t);
    assert.ok(Math.hypot(p[0] - was[0], p[1] - was[1], p[2] - was[2]) < 0.16);
    was = p;
    for (const on of [-7, 0, 6.5]) {
      const x = p[0] + Math.cos(yaw) * on, z = p[2] + Math.sin(yaw) * on;
      assert.ok(distance(x, p[1], z) > 2, `rock at ${t.toFixed(0)} s: ${distance(x, p[1], z).toFixed(1)}`);
      for (const s of ship) assert.ok(s.distance(x, p[1], z) > 1, `mast at ${t.toFixed(0)} s: ${s.distance(x, p[1], z).toFixed(1)}`);
    }
  }
});

test("the anglerfish waits with its lure lit, turns away unlit when somebody comes, and lights it again far off", () => withSolids([...ship, ...standing()], () => {
  const around = (x: number, y: number, z: number) => Math.min(distance(x, y, z), solidsAt(x, y, z));
  for (let first = 0; first < HAUNTS.length; first++) {
    const a = new Angler(), h = HAUNTS[first]!, o = at(...h);
    a.p = [o.x, o.y, o.z]; a.place = first;
    assert.ok(around(...a.p) > 1.6, `place ${first} is open water: ${around(...a.p).toFixed(1)}`);
    let t = 0;
    const run = (seconds: number, eye: V3) => { for (let i = 0; i < seconds * 30; i++) { const was = [...a.p], yaw = a.yaw; a.step(t += 1 / 30, 1 / 30, eye, around); assert.ok(around(...a.p) > 0.7, `in the rock or the wreck after ${t.toFixed(0)} s from ${first}`); assert.ok(Math.hypot(a.p[0] - was[0]!, a.p[1] - was[1]!, a.p[2] - was[2]!) < 0.45, "no jump"); assert.ok(Math.abs(Math.atan2(Math.sin(a.yaw - yaw), Math.cos(a.yaw - yaw))) < 0.05, "it turns slowly"); } };
    run(6, [o.x, o.y + 200, o.z]);
    assert.ok(a.lure > 0.9 && a.waiting, "lit while alone");
    const eye: V3 = [o.x + SHY * 0.5, o.y + 1, o.z + SHY * 0.4];
    run(5, eye);
    assert.ok(a.lure < 0.1 && !a.waiting, "dark as it goes");
    run(60, eye);
    const far = Math.hypot(a.p[0] - eye[0], a.p[1] - eye[1], a.p[2] - eye[2]);
    assert.ok(a.waiting && a.lure > 0.9 && far > AFAR * 0.7, `from ${first}: waiting ${a.waiting}, lure ${a.lure.toFixed(2)}, ${far.toFixed(0)} m off`);
  }
}));
