import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { Matrix4, Vector3 } from "three";
import { planBuilding } from "../src/ui/world/building.ts";
import { COLOURS, type Person } from "../src/ui/world/people/crowd.ts";
import { BONES as BODY_BONES, Figure, newPose, type Rest } from "../src/ui/world/people/figure.ts";
import { BONE, BONES } from "../src/ui/world/regions/beach/athlete.ts";
import { follow, player, sunbather, things } from "../src/ui/world/regions/beach/athletePeople.ts";
import { LOUNGER_TOP, SUN_LOOKS, sunPose, SUNBATHERS_BUDGET, SUN_MAX } from "../src/ui/world/regions/beach/athleteSun.ts";
import { makeRally, newFrame, PLAYERS, rallyAt, RALLY_BUDGET } from "../src/ui/world/regions/beach/rally.ts";
import { HANGER, placement, POSE, SkiArea, SKIERS, stance, STATION_CABLE } from "../src/ui/world/regions/mountain/ski.ts";
import { mountain } from "../src/ui/world/regions/mountain/region.ts";
import { manner, skier } from "../src/ui/world/regions/mountain/skiPeople.ts";
import { held, ON_SKIS } from "../src/ui/world/regions/mountain/skiPose.ts";

const FILE = new URL("../src/ui/world/models/people.glb", import.meta.url);
type Range = [number, number, number, number];
const extras = (() => {
  const data = readFileSync(FILE), json = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());
  return json.meshes[0].extras as { bones: string[]; rest: Record<string, [number, number, number][]>; parts: Record<string, { mirror: boolean; sizes: Range[]; cut?: Record<string, Range[]> }> };
})();
/** Triangles of a person at size `size`; throws if the model lacks one of their parts. */
function triangles(p: Person, size: number): number {
  let n = 0;
  for (const name of p.wears.flat()) {
    const [id, cut] = name.split(":") as [string, string | undefined], part = extras.parts[id], range = cut ? part?.cut?.[cut] : part?.sizes;
    assert.ok(range, `the model has ${name}`);
    n += (range[size]![3] / 3) * (part!.mirror ? 2 : 1);
  }
  return n;
}
const figure = (who: string) => new Figure(Object.fromEntries(extras.rest[who]!.map((p, i) => [BODY_BONES[i]!, new Vector3(...p)])) as Rest);
const rallies = [makeRally(1, { outer: -1 }), makeRally(2, { outer: 1 })];
const players = rallies.map((r) => r.looks.map(player)), bathers = SUN_LOOKS.map(sunbather), skiers = Array.from({ length: SKIERS }, (_, i) => skier(i));
const area = new SkiArea(planBuilding([], [], []).bounds);

test("the people model is under 1.5 MB, its bones are figure.ts's, and it has every part anybody wears", () => {
  assert.ok(statSync(FILE).size < 1.5 * 1024 * 1024, `${statSync(FILE).size} bytes`);
  assert.deepEqual(extras.bones, [...BODY_BONES]);
  for (const p of [...players.flat(), ...bathers, ...skiers]) {
    const [near, middle, far] = [0, 1, 2].map((s) => triangles(p, s)) as [number, number, number];
    assert.ok(near < 23_000 && middle < near * 0.5 && far < near * 0.16, `${near}, ${middle}, ${far} triangles`);
    for (const c of Object.keys(p.colours)) assert.ok((COLOURS as readonly string[]).includes(c), c);
  }
});

test("everybody is somebody: both sexes, and no two skiers in the same clothes, skin and hair", () => {
  for (const group of [players.flat(), bathers, skiers]) assert.equal(new Set(group.map((p) => p.who)).size, 2);
  assert.equal(new Set(skiers.map((p) => `${p.colours.main} ${p.colours.skin} ${p.colours.hair}`)).size, SKIERS);
});

test("the beach's budgets hold its people, all of them near", () => {
  for (const four of players) {
    const n = four.reduce((sum, p) => sum + triangles(p, 0), 0);
    assert.ok(n < RALLY_BUDGET.triangles && n > RALLY_BUDGET.triangles * 0.8, `${n} triangles`);
  }
  const n = bathers.reduce((sum, p) => sum + triangles(p, 0), 0);
  assert.equal(bathers.length, SUN_MAX);
  assert.ok(n < SUNBATHERS_BUDGET.triangles && n > SUNBATHERS_BUDGET.triangles * 0.8, `${n} triangles`);
});

test("the mountain's budget holds its skiers, all of them near", () => {
  const n = skiers.reduce((sum, p) => sum + triangles(p, 0), 0);
  // The rest of the mountain is about 106,000.
  assert.ok(n + 106_000 < mountain.budget.triangles, `${n} triangles`);
});

test("a player's hands and feet are where the rally has them, so the ball is met and the sand stood on", () => {
  const frame = newFrame(), at = new Vector3(), want = new Vector3(), m = new Matrix4();
  for (const [r, script] of rallies.entries()) for (let t = 20; t < 60; t += 0.37) {
    rallyAt(script, t, frame);
    for (let p = 0; p < PLAYERS; p++) {
      const look = script.looks[p]!, f = figure(players[r]![p]!.who);
      follow(f, frame.bones, p * BONES * 16, look.scale);
      for (const [bone, own] of [[BONE.lHand, "hand_L"], [BONE.rHand, "hand_R"], [BONE.lFoot, "foot_L"], [BONE.rFoot, "foot_R"]] as const) {
        want.setFromMatrixPosition(m.fromArray(frame.bones, (p * BONES + bone) * 16));
        at.copy(f.at[own]).multiplyScalar(look.scale);
        // A raised arm lifts its shoulder, which the athlete's skeleton does not.
        assert.ok(at.distanceTo(want) < 0.14, `${own} of player ${p} at ${t.toFixed(2)}: ${at.distanceTo(want).toFixed(3)} m off`);
      }
    }
  }
});

test("who plays the ball has their hands on it", () => {
  const frame = newFrame(), at = new Vector3(), want = new Vector3(), m = new Matrix4();
  rallies.forEach((script, r) => {
    for (const c of script.contacts.slice(0, 200)) {
      rallyAt(script, c.t, frame);
      const f = figure(players[r]![c.player]!.who), { scale } = script.looks[c.player]!;
      follow(f, frame.bones, c.player * BONES * 16, scale);
      for (const [bone, own] of [[BONE.lHand, "hand_L"], [BONE.rHand, "hand_R"]] as const) {
        want.setFromMatrixPosition(m.fromArray(frame.bones, (c.player * BONES + bone) * 16));
        const off = at.copy(f.at[own]).multiplyScalar(scale).distanceTo(want);
        assert.ok(off < 0.09, `${own} of player ${c.player} at ${c.t.toFixed(2)}: ${off.toFixed(3)} m off`);
      }
    }
  });
});

test("a sunbather lies on the lounger, not in it", () => {
  const bones = new Float32Array(BONES * 16);
  SUN_LOOKS.forEach((look, i) => {
    sunPose(look, 5, 0, 0, 0, 0, bones, 0);
    const f = figure(bathers[i]!.who);
    follow(f, bones, 0, look.scale); things(f, bones, 0, look);
    for (const b of ["pelvis", "chest", "head"] as const) assert.ok(f.at[b].y * look.scale > LOUNGER_TOP + 0.04 && f.at[b].y * look.scale < LOUNGER_TOP + 0.6, `${b} of ${i} at ${(f.at[b].y * look.scale).toFixed(2)}`);
  });
});

test("skiing, the boots are on their skis on the snow, the knees bent and both hands at their poles", () => {
  const s = stance(), pose = newPose(), p = placement(), m = new Matrix4(), foot = new Vector3();
  for (let i = 0; i < SKIERS; i++) {
    const f = figure(skiers[i]!.who), me = manner(i);
    for (let t = 1000; t < 1000 + area.period; t += 0.61) {
      area.skierAt(i, t, p); area.stanceAt(i, t, s);
      f.solve(held(pose, me, s, -p.roll, t, 1, (STATION_CABLE - HANGER) / me.scale));
      assert.ok(f.short.L < 0.03 && f.short.R < 0.03, `skier ${i} at ${t}: a hand short by ${Math.max(f.short.L, f.short.R).toFixed(3)}`);
      for (const n of ["L", "R"] as const) assert.ok(f.at[`foot_${n}`].distanceTo(pose.feet[n].at) < 0.02, `skier ${i} at ${t}: a boot off its ski`);
      if (s.carves < 1) continue;
      assert.equal(p.kind, POSE.ski);
      m.makeRotationZ(p.roll);
      const [l, r] = (["L", "R"] as const).map((n) => foot.copy(f.at[`foot_${n}`]).applyMatrix4(m).y) as [number, number];
      // Both edges on the snow, however far the body leans over them (the ankle is 8.9 cm over the sole).
      for (const y of [l, r]) assert.ok(y > ON_SKIS && y < ON_SKIS + 0.14, `skier ${i} leaning ${p.roll.toFixed(2)}: an ankle at ${y.toFixed(3)}`);
      const knee = f.at.shin_L.clone().sub(f.at.thigh_L).angleTo(f.at.foot_L.clone().sub(f.at.shin_L));
      assert.ok(knee > 0.25, `knees bent (${knee.toFixed(2)})`);
    }
  }
});

test("nobody snaps from one way of holding themselves to the next, round a whole lap", () => {
  const s = stance(), pose = newPose(), p = placement(), h = 1 / 60, seat = STATION_CABLE - HANGER;
  const last = new Vector3(), now = new Vector3();
  for (const i of [0, 3, 7]) {
    const me = manner(i), f = figure(skiers[i]!.who);
    let sat = false, first = true;
    for (let t = 2000; t < 2000 + area.period; t += h) {
      area.skierAt(i, t, p); area.stanceAt(i, t, s);
      f.solve(held(pose, me, s, -p.roll, t, 1, seat / me.scale));
      const sits = p.kind === POSE.sit;
      // Seated, their frame is the seat's; the step onto and off it is that much higher.
      now.copy(f.at.head).setY(f.at.head.y + (sits ? seat / me.scale : 0));
      if (!first) assert.ok(now.distanceTo(last) < (sits === sat ? 6 : 8) * h, `skier ${i} at ${t.toFixed(2)}: the head moves ${(now.distanceTo(last) / h).toFixed(1)} m/s in their own frame`);
      last.copy(now); sat = sits; first = false;
    }
  }
});
