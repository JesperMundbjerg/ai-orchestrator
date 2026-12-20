// The reef's fish, pure parts: each species has a real body (volume from every angle, fins, eyes on
// both sides) within its triangles, and the groups behave like reef fish: always in the water, over
// the corals and round the reef, schools turning together at changing speed, chromis hovering in a
// cloud that faces one way, clownfish at their anemones, parrotfish alone; and all of it
// deterministic.
import assert from "node:assert/strict";
import test from "node:test";
import { canopy, canopyAt, FISH, FISH_CAPS, FISH_CLEAR, FISH_TOP, FISH_TRIANGLES, fishGroups, FORMS, newSwim, SPECIES, swimAt, type Group } from "../src/ui/world/regions/beach/fish.ts";
import { bodyHeight, bodyWidth, fishGeometry } from "../src/ui/world/regions/beach/fishShape.ts";
import { layoutReef, mounds, reefSeabed } from "../src/ui/world/regions/beach/reef.ts";
import { WATER } from "../src/ui/world/wilds/land.ts";

const centre = { x: 8, z: -184 }, radius = 20, hills = mounds(centre, radius);
const floor = (x: number, z: number) => reefSeabed(x, z, WATER - 7, centre, radius, WATER, hills);
const pieces = layoutReef(centre, radius);
const groups = fishGroups(pieces, centre, radius, WATER, floor);
const angle = (a: number, b: number) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return Math.abs(d); };

test("every species is a body with volume, fins and an eye on each side, within its triangles", () => {
  for (const species of SPECIES) {
    const form = FORMS[species], g = fishGeometry(form);
    const p = g.getAttribute("position"), part = g.getAttribute("aPart");
    assert.ok(p.count / 3 <= FISH_TRIANGLES[species], `${species}: ${p.count / 3} triangles`);
    // Round in section along the middle of the body, never a flat plate.
    for (let s = 0.15; s <= 0.85; s += 0.05) assert.ok(bodyWidth(form, s) >= 0.22 * bodyHeight(form, s), `${species}: thick at ${s.toFixed(2)}`);
    const parts = new Set<number>(), eyes = { left: 0, right: 0 };
    let minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < p.count; i++) {
      const k = part.getX(i);
      parts.add(k);
      if (k === 2) p.getZ(i) > 0 ? eyes.left++ : eyes.right++;
      if (k === 0) { minZ = Math.min(minZ, p.getZ(i)); maxZ = Math.max(maxZ, p.getZ(i)); minY = Math.min(minY, p.getY(i)); maxY = Math.max(maxY, p.getY(i)); }
    }
    assert.deepEqual([...parts].sort(), [0, 1, 2, 3], `${species}: body, fins, eyes and pectorals`);
    assert.ok(eyes.left > 0 && eyes.right > 0, `${species}: eyes on both sides`);
    assert.ok(maxZ - minZ >= 0.1 && (maxZ - minZ) / (maxY - minY) >= 0.18, `${species}: wide enough seen from above`);
    assert.ok(maxY - minY >= 0.3, `${species}: deep enough seen from the side`);
  }
});

test("the groups are deterministic, every species is there, and each species fills its mesh", () => {
  assert.deepEqual(fishGroups(pieces, centre, radius, WATER, floor), groups);
  for (const s of SPECIES) assert.equal(groups.filter((g) => g.species === s).reduce((n, g) => n + g.count, 0), FISH_CAPS[s], s);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), FISH);
  assert.ok(groups.filter((g) => g.species === "chromis").every((g) => g.mode === "hover" && g.count >= 10));
  assert.ok(groups.filter((g) => g.species === "parrot").every((g) => g.mode === "cruise" && g.count === 1), "parrotfish cruise alone");
  assert.ok(groups.filter((g) => g.species === "clownfish").every((g) => g.mode === "anemone"));
  const parrot = Math.min(...groups.filter((g) => g.species === "parrot").map((g) => g.size));
  assert.ok(groups.every((g) => g.species === "parrot" || g.size < parrot), "parrotfish the largest");
});

test("every fish stays in the water, over the corals and round the reef; clownfish keep to their anemones", () => {
  const top = canopy(pieces, centre, radius, floor), sw = newSwim();
  let checks = 0;
  for (const g of groups) for (let i = 0; i < g.count; i++) for (let t = 0; t < 300; t += 3.7) {
    swimAt(g, i, t, sw);
    checks++;
    assert.ok(sw.y <= WATER - FISH_TOP * 0.8, `${g.species} below the surface (${sw.y.toFixed(2)})`);
    assert.ok(Math.hypot(sw.x - centre.x, sw.z - centre.z) < radius + 3, `${g.species} round the reef`);
    if (g.mode === "anemone") {
      assert.ok(Math.hypot(sw.x - g.home.x, sw.z - g.home.z) <= g.spread + 0.1, "by its anemone");
      assert.ok(sw.y >= g.home.y && sw.y > floor(sw.x, sw.z) + 0.2, "in the anemone's tentacles, not the sand");
    } else assert.ok(sw.y >= canopyAt(top, sw.x, sw.z) + FISH_CLEAR * 0.5, `${g.species} over the corals (${(sw.y - canopyAt(top, sw.x, sw.z)).toFixed(2)})`);
  }
  assert.ok(checks > 5000);
});

test("a school turns together along its path, its speed rising and falling, its tails beating harder when fast", () => {
  const sw = newSwim(), lead = newSwim();
  for (const g of groups.filter((q) => q.mode === "school")) {
    let apart = 0, n = 0, slow = Infinity, fast = 0, ampSlow = 0, ampFast = 0;
    const headings: number[] = [];
    for (let t = 0; t < 240; t += 1.3) {
      swimAt(g, 0, t, lead);
      headings.push(lead.yaw);
      if (lead.speed < slow) { slow = lead.speed; ampSlow = lead.amp; }
      if (lead.speed > fast) { fast = lead.speed; ampFast = lead.amp; }
      for (let i = 1; i < g.count; i++) { swimAt(g, i, t, sw); apart += angle(sw.yaw, lead.yaw); n++; }
    }
    assert.ok(apart / n < 0.5, `${g.species}: the school heads one way (${(apart / n).toFixed(2)} rad apart on average)`);
    assert.ok(fast / slow > 1.6, `${g.species}: speed varies (${slow.toFixed(2)}–${fast.toFixed(2)} m/s)`);
    assert.ok(ampFast > ampSlow, `${g.species}: stronger beat when fast`);
    // It goes all the way round: its heading takes every direction.
    const quarter = new Set(headings.map((h) => Math.floor((((h % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2))));
    assert.equal(quarter.size, 4, `${g.species}: turns all the way round`);
  }
});

test("chromis hover in a cloud over their coral head, facing one way and turning together", () => {
  const sw = newSwim();
  for (const g of groups.filter((q) => q.species === "chromis")) {
    const facing: number[] = [];
    for (let t = 0; t < 200; t += 2.1) {
      const yaws: number[] = [];
      for (let i = 0; i < g.count; i++) {
        swimAt(g, i, t, sw);
        yaws.push(sw.yaw);
        assert.ok(Math.hypot(sw.x - g.home.x, sw.z - g.home.z) < g.spread * 2 + 1, "near its coral head");
        assert.ok(sw.speed < 0.6, "hovering, not swimming off");
      }
      for (const y of yaws) assert.ok(angle(y, yaws[0]!) < 1.1, "faces with the cloud");
      facing.push(yaws[0]!);
    }
    const range = Math.max(...facing.map((f) => angle(f, facing[0]!)));
    assert.ok(range > 1, "the cloud turns over time");
  }
});

test("travelling fish swim nose first, and the same moment gives the same fish", () => {
  const a = newSwim(), b = newSwim();
  for (const g of groups.filter((q: Group) => q.mode !== "hover")) for (let i = 0; i < g.count; i++) for (let t = 0; t < 90; t += 4.1) {
    swimAt(g, i, t, a);
    const x0 = a.x, z0 = a.z, yaw = a.yaw;
    swimAt(g, i, t + 0.12, b);
    const dx = b.x - x0, dz = b.z - z0;
    if (Math.hypot(dx, dz) > 1e-3) assert.ok(Math.cos(yaw) * dx - Math.sin(yaw) * dz > 0, `${g.species} nose first`);
    swimAt(g, i, t, b);
    assert.deepEqual(b, a);
  }
});
