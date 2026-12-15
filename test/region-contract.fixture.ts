// The rules every region keeps (docs/REGIONS.md, "Rules"), checked on the region alone.
// test/regions.test.ts runs it on every registered region; a region's own test may call it too.
import assert from "node:assert/strict";
import { planBuilding } from "../src/ui/world/building.ts";
import { checkRegion, inside, type Region } from "../src/ui/world/regions/index.ts";
import { meadow } from "../src/ui/world/wilds/land.ts";

const MEADOW = [0.22, 0.34, 0.13];

export function assertRegionContract(r: Region): void {
  // The static rules: a slug id, a finite box, a whole budget, a far mesh within it, a scene root.
  checkRegion(r);
  const plan = planBuilding([], [], []), office = plan.bounds, b = r.bounds, t = r.terrain;
  // On its bounds' edge it changes nothing: no seam in the ground or its colour where it starts,
  // and no straight snow line keeping grass out.
  for (let i = 0; i <= 400; i++) {
    const f = i / 400, x = b.minX + (b.maxX - b.minX) * f, z = b.minZ + (b.maxZ - b.minZ) * f;
    for (const [px, pz] of [[x, b.minZ], [x, b.maxZ], [b.minX, z], [b.maxX, z]] as const) {
      const below = meadow(px, pz, office);
      if (t?.height) assert.equal(t.height(px, pz, below, office), below, `${r.id}: the height on its edge at (${px}, ${pz})`);
      if (t?.color) {
        const c = [...MEADOW];
        assert.equal(t.color(c, px, pz, below, 0.2), false, `${r.id}: colour on its edge at (${px}, ${pz})`);
        assert.deepEqual(c, MEADOW);
      }
      if (t?.snow) assert.ok(t.snow(px, pz, below) <= 0.5, `${r.id}: snow on its edge at (${px}, ${pz})`);
    }
  }
  // Pure: the same answers again, in the opposite order.
  const points: Array<[number, number]> = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) points.push([b.minX + ((i + 0.37) / 40) * (b.maxX - b.minX), b.minZ + ((j + 0.61) / 40) * (b.maxZ - b.minZ)]);
  const answer = ([x, z]: [number, number]) => {
    const below = meadow(x, z, office), c = [...MEADOW];
    const y = t?.height ? t.height(x, z, below, office) : below;
    t?.color?.(c, x, z, y, 0.4);
    const spot = { kind: "oak" as const, x, y, z, size: 1, yaw: 0, chance: 0.5 };
    return [y, ...c, t?.snow?.(x, z, y) ?? 0, t?.scenery?.(spot, office) ?? true, spot.kind, spot.size];
  };
  const first = points.map(answer), again = [...points].reverse().map(answer).reverse();
  assert.deepEqual(again, first, `${r.id}: its terrain is pure`);
  // Its Areas entries: named, and standing inside it.
  for (const a of r.areas) {
    assert.ok(a.id && a.label && a.hint, `${r.id}: area ${a.id} is named`);
    const p = a.place(plan);
    for (const v of [...p.pos, p.yaw, p.pitch ?? 0, p.lift ?? 0]) assert.ok(Number.isFinite(v), `${r.id}: area ${a.id}`);
    assert.ok(inside(b, p.pos[0], p.pos[1]), `${r.id}: area ${a.id} stands inside the region`);
  }
}
