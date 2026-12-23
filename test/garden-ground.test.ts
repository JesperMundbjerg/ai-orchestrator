// The garden's paving and ground (src/ui/world/garden/): laid out purely from its plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planBuilding, type Garden, type Rect } from "../src/ui/world/building.ts";
import { groundMesh, groundOf } from "../src/ui/world/garden/ground.ts";
import { bankHeight, layCobbles, layFlags, pavedRects } from "../src/ui/world/garden/paving.ts";
import { meterGround } from "../src/ui/world/meters.ts";
import { benchNook, plantGarden, pondEdge } from "../src/ui/world/planting.ts";
import type { Team } from "../src/shared/types.ts";

const team = (i: number) => ({ id: `t${i}`, name: `Team ${i}`, purpose: "", handsTo: null, path: null, branch: null, standing: true, worktrees: [], createdAt: "2026-01-01T00:00:00.000Z", status: "idle", blockedBy: [] }) as unknown as Team;
const gardens = [0, 6, 14].map((n) => planBuilding([], Array.from({ length: n }, (_, i) => team(i)), []).garden);
const middle = (r: Rect): [number, number] => [(r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2];
const paving = (g: Garden) => layFlags(g, []).filter((f) => pavedRects(g).some((r) => f.x > r.minX && f.x < r.maxX && f.z > r.minZ && f.z < r.maxZ) && Math.min(f.w, f.d) > 0.2);

test("the flagstones fit together: inside what is paved, none over another, nearly all of it covered", () => {
  for (const g of gardens) {
    const stones = paving(g);
    const rects = pavedRects(g);
    for (const s of stones) {
      assert.ok(rects.some((r) => s.x - s.w / 2 > r.minX - 1e-6 && s.x + s.w / 2 < r.maxX + 1e-6 && s.z - s.d / 2 > r.minZ - 1e-6 && s.z + s.d / 2 < r.maxZ + 1e-6), `the stone at ${s.x},${s.z} lies on the paving`);
    }
    for (let i = 0; i < stones.length; i++) for (let j = i + 1; j < stones.length; j++) {
      const [a, b] = [stones[i]!, stones[j]!];
      assert.ok(Math.abs(a.x - b.x) > (a.w + b.w) / 2 - 1e-6 || Math.abs(a.z - b.z) > (a.d + b.d) / 2 - 1e-6, `the stones at ${a.x},${a.z} and ${b.x},${b.z} overlap`);
    }
    const area = (w: number, d: number) => w * d;
    const paved = rects.reduce((n, r) => n + area(r.maxX - r.minX, r.maxZ - r.minZ), 0);
    const covered = stones.reduce((n, s) => n + area(s.w, s.d), 0);
    assert.ok(covered / paved > 0.95, `${covered / paved} covered`);
  }
});

test("nobody trips: every flagstone lies within 3 cm of the floor", () => {
  for (const g of gardens) for (const s of layFlags(g, [])) assert.ok(s.top > 0.005 && s.top <= 0.0301, `${s.top}`);
});

test("the ground is what the plan says: beds, gravel at the benches and the pond, paving, and lawn between", () => {
  for (const g of gardens) {
    const ground = groundOf(g, plantGarden(g));
    const at = (p: [number, number]) => ground(...p);
    assert.ok(at(middle(g.inner))[0] > 0, "the inner bed is earth");
    for (const b of g.benches) assert.ok(at(middle(benchNook(b)))[1] > 0, "gravel round each bench");
    assert.ok(at(middle(g.clearing))[2] > 0 && at(middle(g.clearing))[0] < 0, "the clearing is paved, no bed");
    const { center, radius } = g.pond;
    assert.ok(at([center[0], center[1] + radius * pondEdge(0) + 0.1])[1] > 0, "pebbles at the water's edge");
    const meters = at(middle(meterGround(g)));
    assert.ok(meters[3] < 0 && meters[1] < 0 && meters[2] < 0, "the meters stand on mown lawn");
  }
});

test("the ground lies the same every time, inside the garden, below the meters' rings but for the pond's bank", () => {
  for (const g of gardens) {
    const planting = plantGarden(g);
    const mesh = groundMesh(g, planting);
    assert.deepEqual(mesh, groundMesh(g, plantGarden(g)));
    assert.deepEqual(layFlags(g, planting.steps), layFlags(g, planting.steps));
    const { center, radius } = g.pond;
    for (let i = 0; i < mesh.position.length; i += 3) {
      const [x, y, z] = mesh.position.slice(i, i + 3) as unknown as [number, number, number];
      assert.ok(x >= g.area.minX - 1e-4 && x <= g.area.maxX + 1e-4 && z >= g.area.minZ - 1e-4 && z <= g.area.maxZ + 1e-4);
      if (Math.hypot(x - center[0], z - center[1]) > radius + 0.4) assert.ok(y > 0.003 && y < 0.012, `${y}`);
    }
    assert.ok(mesh.index.every((v) => v < mesh.position.length / 3));
  }
});

test("the pond's bank rises out of the water and back to the lawn, and its cobbles lie on it", () => {
  assert.ok(bankHeight(-0.2) < 0.05 && bankHeight(0.1) > 0.05 && bankHeight(0.4) < 0.01);
  for (const g of gardens) {
    const { center, radius } = g.pond;
    for (const c of layCobbles(g)) {
      const d = Math.hypot(c.x - center[0], c.z - center[1]);
      const edge = radius * pondEdge(Math.atan2(c.x - center[0], c.z - center[1]));
      assert.ok(d > edge - 0.1 && d < edge + 0.35, `a cobble ${d - edge} from the water's edge`);
    }
  }
});
