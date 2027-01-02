import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { MODELS, type Model } from "../src/ui/world/furniture/placed.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { meetingLength } from "../src/ui/world/meeting.ts";
import { JAR } from "../src/ui/world/jars.ts";
import { BENCH_FROM, BENCH_TO, BENCH_TOP, HOOK_Y, HOOK_Z, LAYOUT, PULL_Y, PULL_Z, UPRIGHT_Y, UPRIGHT_Z } from "../src/ui/world/gym.ts";
import { NET_H, TABLE_H, TABLE_L } from "../src/ui/world/pingpong.ts";
import { PLAYS } from "../src/ui/world/games.ts";
import { craftsWorld } from "./crafts-world.fixture.ts";

// The furniture as the office gets it (scripts/blender/furniture.py, docs/FURNITURE.md), read straight from the file.
const path = new URL("../src/ui/world/models/furniture.glb", import.meta.url);
const file = readFileSync(path);
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString()) as {
  meshes: Array<{ extras: { models: Record<string, number[]>; reach: number; layers: Array<{ name: string }> }; primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors: Array<{ bufferView: number }>; bufferViews: Array<{ extensions: { EXT_meshopt_compression: { byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string } } }>;
};
const { models, reach } = gltf.meshes[0]!.extras;
const packed = gltf.bufferViews[gltf.accessors[gltf.meshes[0]!.primitives[0]!.attributes.POSITION!]!.bufferView]!.extensions.EXT_meshopt_compression;
await MeshoptDecoder.ready;
const unpacked = new Uint8Array(packed.count * packed.byteStride);
const start = 28 + jsonLength + packed.byteOffset;
MeshoptDecoder.decodeGltfBuffer(unpacked, packed.count, packed.byteStride, new Uint8Array(file.subarray(start, start + packed.byteLength)), packed.mode, "NONE");
const positions = new Int16Array(unpacked.buffer);

function points(name: Model): Array<[number, number, number]> {
  const [first, count] = models[name]!;
  return Array.from({ length: count! }, (_, i) => [0, 1, 2].map((o) => (positions[(first! + i) * 4 + o]! / 32767) * reach) as [number, number, number]);
}

test("the file holds every piece the office places, and nothing else", () => {
  assert.deepEqual(Object.keys(models).sort(), [...MODELS].sort());
});

test("the file stays under 4 MB, and each piece and its shadow within their triangles", () => {
  assert.ok(statSync(path).size < 4_000_000, `${statSync(path).size} bytes`);
  for (const name of MODELS) {
    const [, , , seen, , , , cast] = models[name]!;
    assert.ok(seen! / 3 < 12_000, `${name}: ${seen! / 3}`);
    assert.ok(cast! / 3 <= 1_000, `${name} casts ${cast! / 3}`);
  }
});

test("every piece stands on the floor, and the couches keep to the places the plan gives them", () => {
  // Two do not: the drawing board hangs over its pen tray, and the projector is placed on its table.
  for (const name of MODELS.filter((n) => n !== "sketch-board" && n !== "projector")) assert.ok(Math.abs(Math.min(...points(name).map((p) => p[1]))) < 0.01, name);
  for (const [name, width] of [["couch-boucle", 2.4], ["couch-leather", 2.4], ["couch-oak", 2], ["couch-velvet", 2]] as const) {
    const all = points(name);
    assert.ok(Math.max(...all.map(([x]) => Math.abs(x))) < width / 2 + 0.07, `${name} is too wide`);
    assert.ok(Math.max(...all.map(([, , z]) => Math.abs(z))) < 0.46, `${name} is too deep`);
  }
});

test("whoever sits down has a seat under them and nothing in their back", () => {
  // Hips at 0.47 m, back 0.15 m behind the place (Avatar.tsx); 0.55 and 0.5 to the side are the lounge's and the nooks' places.
  const seats: Array<[Model, number[]]> = [["couch-boucle", [-0.55, 0.55]], ["couch-leather", [-0.55, 0.55]], ["couch-oak", [-0.5, 0.5]], ["couch-velvet", [-0.5, 0.5]], ["chair-task", [0]], ["chair-shell", [0]]];
  for (const [name, places] of seats) for (const at of places) {
    const near = points(name).filter(([x, , z]) => Math.abs(x - at) < 0.13 && Math.abs(z - 0.05) < 0.14);
    const top = Math.max(...near.map((p) => p[1]));
    assert.ok(top > 0.4 && top < 0.52, `${name}'s seat at ${at} is ${top.toFixed(3)} m up`);
    const inTheWay = points(name).filter(([x, y, z]) => Math.abs(x - at) < 0.15 && y > 0.6 && y < 1.1 && z > -0.13);
    assert.equal(inTheWay.length, 0, `${name}: something is where the back of someone at ${at} is`);
  }
  // A bench's slats run from end to end, so its corners say it all.
  const bench = points("bench"), slats = bench.filter(([x, , z]) => Math.abs(x) > 0.8 && z > -0.13);
  const top = Math.max(...slats.map((p) => p[1]));
  assert.ok(top > 0.44 && top < 0.5, `the bench's seat is ${top.toFixed(3)} m up`);
  assert.equal(bench.filter(([, y, z]) => y > 0.6 && z > -0.13).length, 0);
});

test("tables and counters keep the sizes they had, the games are played on and not in theirs, and the meeting table is as long as its room asks", () => {
  // Width and depth either side of the middle, and where the top is: what stands on a table, and who sits at it, goes by these.
  for (const [name, w, d, top] of [["table-nook", 0.45, 0.3, 0.325], ["table-high", 0.8, 0.35, 1.07], ["table-meeting", 0.65, 2.1, 0.765], ["counter", 0.37, 1.15, 1.1]] as const) {
    const all = points(name).filter(([, y]) => Math.abs(y - top) < 0.004);
    assert.ok(Math.abs(Math.max(...all.map(([x]) => x)) - w) < 0.015 && Math.abs(Math.max(...all.map(([, , z]) => z)) - d) < 0.015, name);
  }
  // The balls roll 0.065 over the cloth and drop into pockets open to 0.765; the cue passes 1.029 over the rails; a dart's point comes to 0.015 (games.ts, Games.tsx).
  const pool = points("pool-table"), board = points("dart-stand").filter(([x, y]) => Math.hypot(x, y - 1.75) < 0.47);
  for (const frame of PLAYS.pool.flat()) for (const [x, y, z] of frame.balls) {
    if (y < 1.03 && y > 0.831) continue; // On its way over the pocket's lip.
    const under = pool.filter(([a, , c]) => Math.hypot(a - x, c - z) < 0.03);
    assert.ok(under.every(([, h]) => h <= y - 0.06), `the ball at ${x}, ${y}, ${z} is in something`);
  }
  assert.ok(pool.some(([, y]) => Math.abs(y - 0.965) < 0.001));
  assert.ok(pool.filter(([x]) => Math.abs(x) < 0.03).every(([, y]) => y < 1.029), "the cue scrapes the rail");
  const front = Math.max(...board.map(([, , z]) => z));
  assert.ok(front > 0.02 && front < 0.03, `the board's face is at ${front}`);
  // The usage jars stand 0.89 up (jars.ts); the cork's face is 4.4 by 2.2 m, 0.052 in front of the frame's middle, which is 1.22 up (CorkBoard.tsx).
  assert.ok(Math.abs(Math.max(...points("jar-table").map(([, y]) => y)) - (JAR.base - 0.01)) < 0.003);
  const frame = points("board-frame"), face = frame.filter(([x, y]) => Math.abs(x) < 2.19 && Math.abs(y - 1.22) < 1.09);
  assert.ok(face.every(([, , z]) => z < 0.045), "something of the frame is in front of the cork");
  assert.ok(Math.max(...frame.map(([, , z]) => z)) > 0.055, "the frame does not stand proud of the cork");
  // The gym's stands fit its bars and its lifters (gym.ts): a bar 0.016 thick rests in the hooks, the pad is where the bench's lifter lies.
  const nearest = (name: Model, [x, z]: [number, number], [low, high]: [number, number]) => Math.max(...points(name).filter(([a, y, c]) => Math.abs(Math.abs(a) - x) < 0.04 && Math.abs(c - z) < 0.04 && y > low && y < high).map(([, y]) => y));
  const bottom = (y: number) => y - 0.016;
  assert.ok(Math.abs(nearest("gym-rack", [0.62, HOOK_Z - 0.01], [1.3, 1.386]) - bottom(HOOK_Y)) < 0.006, "the squat stand's hooks");
  assert.ok(Math.abs(nearest("gym-bench", [0.55, UPRIGHT_Z + 0.01], [0.9, 0.99]) - bottom(UPRIGHT_Y)) < 0.006, "the bench's hooks");
  const pad = points("gym-bench").filter(([x, y, z]) => Math.abs(x) < 0.1 && y > 0.4 && z > BENCH_FROM && z < BENCH_TO).map(([, y]) => y);
  assert.ok(Math.abs(Math.max(...pad) - BENCH_TOP) < 0.01, `the pad is ${Math.max(...pad)} up`);
  const bar = points("gym-pullup").filter(([x, y, z]) => Math.abs(x) < 0.6 && Math.abs(z - PULL_Z) < 0.1 && y > 2.3 && y < 2.4);
  assert.ok(bar.length && bar.every(([, y, z]) => Math.hypot(y - PULL_Y, z - PULL_Z) < 0.03), "the pull-up bar");
  assert.ok(Math.min(...points("gym-pullup").map(([, , z]) => z)) >= 0.14 - LAYOUT.pullup.z, "the rig is in the wall");
  const tennis = points("table-tennis");
  assert.ok(Math.abs(Math.max(...tennis.map(([x]) => x)) - TABLE_L / 2) < 0.005 && Math.abs(Math.max(...tennis.map(([, y]) => y)) - TABLE_H - NET_H) < 0.01);
  for (const teams of [0, 1, 9]) {
    const { agents, teams: of } = craftsWorld(0, Math.max(1, teams));
    for (const room of planBuilding(teams ? agents : [], teams ? of : [], []).rooms.filter((r) => r.kind === "meeting")) assert.equal(meetingLength(room), 4.2);
  }
});
