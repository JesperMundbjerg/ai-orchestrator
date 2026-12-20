import { test } from "node:test";
import assert from "node:assert/strict";
import { Vector3 } from "three";
import { BRIDGE, FRAME, LENS, LENS_FOOT, LENS_TOP, sunglassesGeometry } from "../src/ui/world/regions/beach/sunglasses.ts";
import { beachSky, FRAME_ROUGH, LENS_ROUGH, sunglassesMaterial } from "../src/ui/world/regions/beach/sunglassesLook.ts";

// The cooler sunglasses (founder: "make the glass a bit cooler looking"): a gold frame round
// blue-violet mirror lenses, one metal material with its own beach sky to reflect.

test("the lenses are marked apart from the frame: a gold wire, a mirror coating violet at the top and ice blue at the foot", () => {
  const g = sunglassesGeometry(), pos = g.getAttribute("position"), col = g.getAttribute("color"), lens = g.getAttribute("lens");
  assert.equal(lens.count, pos.count, "a lens flag for every vertex");
  let top = { y: -Infinity, c: [0, 0, 0] }, foot = { y: Infinity, c: [0, 0, 0] }, lensTris = 0;
  for (let i = 0; i < pos.count; i++) {
    const c = [col.getX(i), col.getY(i), col.getZ(i)];
    if (lens.getX(i) === 0) { assert.deepEqual(c.map((x) => +x.toFixed(4)), FRAME.map((x) => +x.toFixed(4)), "the frame is gold"); continue; }
    if (i % 3 === 0) lensTris++;
    const y = pos.getY(i);
    if (y > top.y) top = { y, c }; if (y < foot.y) foot = { y, c };
  }
  assert.ok(lensTris >= 150, `${lensTris} lens triangles: curved and graded smoothly`);
  assert.ok(FRAME[0] > FRAME[1] && FRAME[1] > FRAME[2], "gold: red over green over blue");
  // The top of a lens violet (red over green), its foot ice blue (green over red); blue throughout.
  assert.ok(top.c[0]! > top.c[1]! && top.c[2]! > top.c[0]!, `top ${top.c}`);
  assert.ok(foot.c[1]! > foot.c[0]! && foot.c[2]! > foot.c[1]!, `foot ${foot.c}`);
  assert.ok(Math.abs(top.c[0]! - LENS_TOP[0]) < 0.1 && Math.abs(foot.c[1]! - LENS_FOOT[1]) < 0.15);
});

test("the mirror is smooth: one unit normal wherever triangles meet, the lens facing out from the head", () => {
  const g = sunglassesGeometry(), pos = g.getAttribute("position"), nor = g.getAttribute("normal"), lens = g.getAttribute("lens");
  const at = new Map<string, Vector3>(), n = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(nor, i);
    assert.ok(Math.abs(n.length() - 1) < 1e-5);
    const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((x) => x.toFixed(5)).join();
    const seen = at.get(key);
    if (seen) assert.ok(seen.distanceTo(n) < 1e-4, "no facets: the same normal at a shared point");
    else at.set(key, n.clone());
    // The lens's middle row faces out to its own side.
    if (lens.getX(i) === 1 && Math.abs(pos.getY(i) - (LENS.y - BRIDGE[1])) < LENS.ry * 0.5) assert.ok(Math.sign(n.x) === Math.sign(pos.getX(i)) && Math.abs(n.x) > 0.5, "facing out");
  }
});

test("their own sky: blue overhead, a sun far brighter than it, a dark shoreline at the horizon, sand below", () => {
  const up = beachSky(0, Math.PI / 2 - 0.01), shore = beachSky(3, 0.01), haze = beachSky(3, 0.15), sand = beachSky(3, -0.4);
  assert.ok(up[2] > up[0] * 3, "deep blue overhead");
  assert.ok(shore[0] + shore[1] + shore[2] < (haze[0] + haze[1] + haze[2]) * 0.4, "a dark line just over the horizon for the mirror to carry");
  assert.ok(sand[0] > sand[2], "warm sand");
  let sun = 0;
  for (let a = 0; a < Math.PI * 2; a += 0.01) for (let e = 0; e < Math.PI / 2; e += 0.01) sun = Math.max(sun, beachSky(a, e)[0]);
  assert.ok(sun > 20, `a hot sun to glint: ${sun}`);
  const m = sunglassesMaterial();
  try {
    assert.equal(m.metalness, 1, "everything metal: the vertex colour is the reflectance");
    assert.ok(m.envMap, "carries its sky");
    assert.ok(LENS_ROUGH < 0.1 && FRAME_ROUGH > LENS_ROUGH);
  } finally { m.envMap?.dispose(); m.dispose(); }
});
