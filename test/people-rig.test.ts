import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Group, Vector3 } from "three";
import { BONES, Figure, newPose, type Rest } from "../src/ui/world/people/figure.ts";
import { rigPose, type Bearing, type RigJoints } from "../src/ui/world/people/rig.ts";

const data = readFileSync(new URL("../src/ui/world/models/people-office.glb", import.meta.url));
const { rest } = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString()).meshes[0].extras as { rest: Record<string, [number, number, number][]> };
const figure = (who: string) => new Figure(Object.fromEntries(rest[who]!.map((p, i) => [BONES[i]!, new Vector3(...p)])) as Rest);
const pair = () => [new Group(), new Group()];

/** The joints as Avatar.tsx hangs them, for shoulders `build` wide, and where a hand of theirs is. */
function rig(build: number) {
  const body = new Group(), upper = new Group(), legs = pair(), knees = pair(), ankles = pair(), arms = pair(), elbows = pair();
  upper.position.y = 0.86;
  body.add(upper);
  for (const i of [0, 1]) {
    const s = i ? 1 : -1;
    arms[i]!.position.set(s * 0.27 * build, 0.56, 0);
    elbows[i]!.position.y = -0.27;
    upper.add(arms[i]!);
    arms[i]!.add(elbows[i]!);
  }
  const hand = (i: number) => { body.updateMatrixWorld(true); return elbows[i]!.localToWorld(new Vector3(0, -0.27, 0)); };
  return { joints: { upper, head: new Group(), legs, knees, ankles, arms, elbows } as RigJoints, hand };
}
const on = (b: Partial<Bearing>): Bearing => ({ stance: "stand", ground: 0, seat: 0.43, loose: 0, bar: false, planted: true, aside: 0, ...b });

test("what a hand holds is where the pose has it, for both bodies, so tools, paddles and bars stay in the hand", () => {
  for (const who of ["m", "w"]) for (const build of [0.9, 1.2]) for (const [x, z, bend, elbow] of [[-0.9, 0, 0, 0], [-1.25, -0.2, 0.3, -0.4], [-0.3, 0.1, 0.15, -1.2], [-2.6, 0.1, 0, -0.5]] as const) {
    const { joints, hand } = rig(build), f = figure(who);
    joints.upper!.rotation.x = bend;
    for (const i of [0, 1]) { joints.arms[i]!.rotation.set(x, 0, i ? z : -z); joints.elbows[i]!.rotation.x = elbow; }
    f.solve(rigPose(joints, on({}), build, f, newPose()));
    for (const [i, n] of [[1, "L"], [0, "R"]] as const) {
      const off = f.held(n, new Vector3()).distanceTo(hand(i));
      assert.ok(off < 0.035, `${who} ${build} ${x}: ${n} ${off.toFixed(3)} m off`);
    }
  }
});

test("standing and through a whole step, one foot is on the floor and neither under it", () => {
  for (const who of ["m", "w"]) for (let p = 0; p < 6.3; p += 0.3) {
    const { joints } = rig(1), f = figure(who), swing = Math.sin(p) * 0.55;
    joints.legs[0]!.rotation.x = swing;
    joints.legs[1]!.rotation.x = -swing;
    f.solve(rigPose(joints, on({ ground: 0.02, loose: 1 }), 1, f, newPose()));
    const sole = f.rest.foot_L.y, low = Math.min(f.at.foot_L.y, f.at.foot_R.y) - 0.02 - sole;
    assert.ok(low > -0.01 && low < 0.05, `${who} at ${p.toFixed(1)}: ${low.toFixed(3)}`);
  }
});

test("somebody sitting is on the seat with their shins over its edge and their feet on the floor", () => {
  for (const who of ["m", "w"]) {
    const { joints } = rig(1), f = figure(who);
    f.solve(rigPose(joints, on({ stance: "sit", ground: 0.05, seat: 0.48 }), 1, f, newPose()));
    for (const n of ["L", "R"] as const) {
      assert.ok(Math.abs(f.at[`foot_${n}`].y - 0.05 - f.rest[`foot_${n}`].y) < 0.01);
      assert.ok(f.at[`shin_${n}`].z > 0.33, "the knee is in front of the seat's edge");
      assert.ok(f.at[`thigh_${n}`].y > 0.53 && f.at[`thigh_${n}`].y < 0.62);
    }
  }
});
