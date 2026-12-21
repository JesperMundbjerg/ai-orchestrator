import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BEAT_DOWN, BEAT_UP, BASK_S, FORE_HINGE, HIND_HINGE } from "../src/ui/world/avatars/butterflyPose.ts";
import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { DIVE_GEAR_BUDGET, carry, type P3 } from "../src/ui/world/avatars/diveGear.ts";
import { accessor, readGlb, type Glb } from "./eagle.fixture.ts";

// The committed dive gear (src/ui/world/models/divegear.glb), as scripts/blender/divegear.py builds
// it: within its budget, a mask and a tank for each animal, the empties the runtime reads, every
// piece outside its animal's skin, the butterfly's tank clear of its wings through the beat, and the
// same bytes from every build.
const GLB = new URL("../src/ui/world/models/divegear.glb", import.meta.url);
const glb = readGlb(readFileSync(GLB));
const ANIMALS = ["eagle", "butterfly"] as const;

interface Node { name?: string; mesh?: number; translation?: number[]; extras?: Record<string, unknown> }
const nodes = glb.json.nodes as Node[];
const node = (name: string) => nodes.find((n) => n.name === name);
const meshOf = (name: string) => glb.json.meshes[node(name)!.mesh!]!;
const positions = (g: Glb, mesh: { primitives: { attributes: Record<string, number> }[] }) => mesh.primitives.flatMap((p) => accessor(g, p.attributes.POSITION!).values);
const triangles = (mesh: { primitives: { indices: number }[] }) => mesh.primitives.reduce((n, p) => n + glb.json.accessors[p.indices]!.count / 3, 0);

test("the gear stays within its budget: under 500 KB, two small palette textures, two draw calls for a mask, one for a tank", () => {
  assert.ok(statSync(GLB).size <= DIVE_GEAR_BUDGET.glbBytes, `GLB ${statSync(GLB).size} bytes`);
  assert.equal(glb.json.images.length, 2, "the palette's colour and its roughness/metalness");
  for (const im of glb.json.images) assert.equal(im.mimeType, "image/png");
  for (const animal of ANIMALS) {
    const mask = meshOf(`${animal}_mask`), tank = meshOf(`${animal}_tank`);
    assert.equal(mask.primitives.length, 2, "the glass and the rest");
    assert.equal(tank.primitives.length, 1);
    const tris = triangles(mask) + triangles(tank);
    assert.ok(tris <= 12_000, `${animal}: ${tris} triangles`);
  }
  // With the live hose and the bubbles: a handful of calls in all, worn.
  assert.ok(DIVE_GEAR_BUDGET.calls <= 5);
});

test("its materials: see-through glass, and one palette material for metal, silicone, webbing and plastic", () => {
  const byName = new Map(glb.json.materials.map((m) => [m.name, m]));
  assert.equal(byName.get("divegear_glass")?.alphaMode, "BLEND");
  const gear = byName.get("divegear_gear") as { pbrMetallicRoughness?: { baseColorTexture?: unknown; metallicRoughnessTexture?: unknown } } | undefined;
  assert.ok(gear?.pbrMetallicRoughness?.baseColorTexture && gear.pbrMetallicRoughness.metallicRoughnessTexture, "colour, roughness and metalness per swatch");
  for (const animal of ANIMALS) {
    const [glass] = meshOf(`${animal}_mask`).primitives.map((p) => glb.json.materials[p.material]!.name);
    assert.equal(glass, "divegear_glass", `${animal}'s mask has its lenses`);
  }
});

test("every point the runtime reads is there: the hose's path, its width, the exhaust and the pivots", () => {
  for (const animal of ANIMALS) {
    for (const name of ["hose_0", "hose_1", "hose_2", "hose_3", "exhaust_0", "exhaust_1", "mouthpiece_0", "mouthpiece_1", "mask_pivot", "tank_pivot"]) assert.ok(node(`${animal}_${name}`)?.translation, `${animal}_${name}`);
    const r = node(`${animal}_hose_0`)!.extras?.hose_radius;
    assert.ok(typeof r === "number" && r > 0 && r < 0.01, `${animal}'s hose radius ${r}`);
    // The hose runs from the regulator at the mouth (in front, low) back to the first stage on the back.
    const front = node(`${animal}_hose_0`)!.translation!, back = node(`${animal}_hose_3`)!.translation!;
    assert.ok(front[2]! < back[2]! - 0.05 && back[1]! > front[1]!, `${animal}: front ${front}, back ${back}`);
  }
});

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** The point of triangle abc nearest p (Ericson, Real-Time Collision Detection, 5.1.5). */
function closest(p: V, a: V, b: V, c: V): V {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [a[0] + ab[0] * v, a[1] + ab[1] * v, a[2] + ab[2] * v]; }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [a[0] + ac[0] * w, a[1] + ac[1] * w, a[2] + ac[2] * w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [b[0] + (c[0] - b[0]) * w, b[1] + (c[1] - b[1]) * w, b[2] + (c[2] - b[2]) * w]; }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

/**
 * The animal's opaque skin at rest (its model's shell and eyes) as triangles in a grid: how far a
 * point is outside it, at the nearest point of its nearest triangle (negative: inside), or null with
 * no skin within reach.
 */
function skin(model: string, keep: readonly string[]) {
  const g = readGlb(readFileSync(new URL(`../src/ui/world/models/${model}`, import.meta.url)));
  const tris: [V, V, V, V][] = [];
  for (const p of g.json.meshes[0]!.primitives) {
    if (!keep.includes(g.json.materials[p.material]!.name)) continue;
    const pos = accessor(g, p.attributes.POSITION!).values, idx = accessor(g, p.indices).values;
    const at = (i: number): V => [pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!];
    for (let t = 0; t < idx.length; t += 3) {
      const a = at(idx[t]!), b = at(idx[t + 1]!), c = at(idx[t + 2]!);
      const n = cross(sub(b, a), sub(c, a)), l = Math.hypot(...n);
      if (l > 1e-12) tris.push([a, b, c, [n[0] / l, n[1] / l, n[2] / l]]);
    }
  }
  const cell = 0.02, grid = new Map<string, number[]>();
  tris.forEach(([a, b, c], i) => {
    const lo = [0, 1, 2].map((k) => Math.floor(Math.min(a[k]!, b[k]!, c[k]!) / cell)), hi = [0, 1, 2].map((k) => Math.floor(Math.max(a[k]!, b[k]!, c[k]!) / cell));
    for (let x = lo[0]!; x <= hi[0]!; x++) for (let y = lo[1]!; y <= hi[1]!; y++) for (let z = lo[2]!; z <= hi[2]!; z++) {
      const k = `${x},${y},${z}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    }
  });
  return (x: number, y: number, z: number): number | null => {
    const p: V = [x, y, z];
    let bd = Infinity, sign = 1;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const i of grid.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
        const [ta, tb, tc, n] = tris[i]!, q = closest(p, ta, tb, tc), d = sub(p, q), dd = dot(d, d);
        if (dd < bd - 1e-14) { bd = dd; sign = dot(d, n) >= 0 ? 1 : -1; }
      }
    }
    return bd === Infinity ? null : sign * Math.sqrt(bd);
  };
}

test("every piece sits on its animal, never inside it: the mask on the face, the tank and harness on the body", () => {
  const fits = [
    { animal: "eagle", model: "eagle.glb", keep: ["eagle_feathers", "eagle_eyes"], tolerance: 0.0005 },
    { animal: "butterfly", model: "butterfly.glb", keep: ["butterfly_body"], tolerance: 0.0003 },
  ] as const;
  for (const { animal, model, keep, tolerance } of fits) {
    const outside = skin(model, keep);
    for (const piece of ["mask", "tank"]) {
      const p = positions(glb, meshOf(`${animal}_${piece}`));
      let inside = 0, near = 0, worst = 0;
      for (let i = 0; i < p.length; i += 3) {
        const d = outside(p[i]!, p[i + 1]!, p[i + 2]!);
        if (d === null) continue;
        near++;
        if (d < -tolerance) inside++;
        worst = Math.min(worst, d);
      }
      assert.ok(near > 100, `${animal}'s ${piece} lies on the skin (${near} vertices near it)`);
      assert.equal(inside, 0, `${animal}'s ${piece}: ${inside} vertices inside the skin (worst ${worst.toFixed(4)})`);
    }
  }
});

/** The distance from p to the segment ab. */
function toSegment(p: V, a: V, b: V): number {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
  return Math.hypot(...sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]));
}
const point = (name: string): V => node(name)!.translation as V;

test("the bubbles leave at the mouth: two ports, one each side of the regulator's mouthpiece, within 2 cm of it; the mouthpiece's bite is on the beak / mouth parts", () => {
  const skins = { eagle: skin("eagle.glb", ["eagle_feathers", "eagle_eyes"]), butterfly: skin("butterfly.glb", ["butterfly_body"]) };
  for (const animal of ANIMALS) {
    const ports = [point(`${animal}_exhaust_0`), point(`${animal}_exhaust_1`)], leaves = point(`${animal}_mouthpiece_0`), bite = point(`${animal}_mouthpiece_1`);
    for (const [i, p] of ports.entries()) assert.ok(toSegment(p, leaves, bite) <= 0.02, `${animal}: port ${i} is ${toSegment(p, leaves, bite).toFixed(4)} from the mouthpiece`);
    assert.ok(Math.hypot(...sub(ports[0]!, ports[1]!)) > 0.01, `${animal}: the two ports are apart (one each side)`);
    // The bite lies on the animal's own beak / mouth, not off in the air or in the body.
    const d = skins[animal](...bite);
    assert.ok(d !== null && Math.abs(d) < 0.006, `${animal}: the mouthpiece's bite is ${d?.toFixed(4)} from its skin`);
    // And nowhere near the tank or the back.
    const back = point(`${animal}_tank_pivot`);
    for (const p of ports) assert.ok(Math.hypot(...sub(p, back)) > 0.15, `${animal}: the ports are far from the tank`);
  }
});

test("worn, at any pose, a bubble is born at the mouthpiece: the ports carried by the head's frame stay within 2 cm of it", () => {
  const q = new Quaternion(), m = new Matrix4();
  for (const animal of ANIMALS) {
    const ports = [point(`${animal}_exhaust_0`), point(`${animal}_exhaust_1`)], leaves = point(`${animal}_mouthpiece_0`), bite = point(`${animal}_mouthpiece_1`);
    for (let i = 0; i < 24; i++) {
      // Any head frame: turned and tilted anywhere, anywhere in the world, the animal's drawn size 0.5 to 1.5.
      const s = 0.5 + (i % 3) * 0.5;
      m.compose(new Vector3(i * 37 - 400, -3 - i, i * 11 - 90), q.setFromEuler(new Euler(i * 0.7, i * 1.9, i * 0.3, "YXZ")), new Vector3(s, s, s));
      const to = (p: V): P3 => carry(m.elements, { x: p[0], y: p[1], z: p[2] }, { x: 0, y: 0, z: 0 });
      const a = to(leaves), b = to(bite);
      for (const port of ports) {
        const p = to(port);
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y) + (p.z - a.z) * (b.z - a.z)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2)));
        const d = Math.hypot(p.x - (a.x + (b.x - a.x) * t), p.y - (a.y + (b.y - a.y) * t), p.z - (a.z + (b.z - a.z) * t));
        assert.ok(d <= 0.02 * s + 1e-9, `${animal} at ${s}x: ${d.toFixed(4)} m from the mouthpiece`);
      }
    }
  }
});

test("the mask covers the eyes: each lens in front of its eye, the glass outside it", () => {
  const eyes = { eagle: [0.053, 0.182, -0.466, 0.0165], butterfly: [0.024, 0.01, -0.153, 0.031] } as const;
  for (const animal of ANIMALS) {
    const glass = meshOf(`${animal}_mask`).primitives[0]!;
    const p = accessor(glb, glass.attributes.POSITION!).values;
    const [ex, ey, ez, er] = eyes[animal];
    for (const s of [1, -1]) {
      let count = 0, closest = Infinity;
      for (let i = 0; i < p.length; i += 3) {
        if (Math.sign(p[i]!) !== s) continue;
        count++;
        closest = Math.min(closest, Math.hypot(p[i]! - s * ex, p[i + 1]! - ey, p[i + 2]! - ez));
      }
      assert.ok(count > 50, `${animal}: a lens on each side`);
      assert.ok(closest > er, `${animal}: the glass clears the eye (${closest.toFixed(4)} > ${er})`);
      assert.ok(closest < er * 3, `${animal}: and sits just over it (${closest.toFixed(4)})`);
    }
  }
});

test("the butterfly's tank sits between its wings and clears them through the whole beat and the bask", () => {
  const p = positions(glb, meshOf("butterfly_tank"));
  // Each wing turns about the body's long axis through its hinge (butterflyRig: raised about Z).
  // Flying, the beat runs BEAT_DOWN..BEAT_UP; basking (still, under the water too) opens and closes to 0.76 + 0.7.
  const highest = Math.max(BEAT_UP, 0.76 + 0.7);
  assert.ok(BASK_S > 0);
  let checked = 0;
  for (const [hinge, span] of [[FORE_HINGE, [-0.31, 0.06]], [HIND_HINGE, [-0.02, 0.45]]] as const) {
    for (let angle = BEAT_DOWN; angle <= highest + 1e-9; angle += 0.02) {
      const dx = Math.cos(angle), dy = Math.sin(angle);
      for (let i = 0; i < p.length; i += 3) {
        const z = p[i + 2]!;
        // The tank, its valve, first stage and bands (the harness and the pad hug the body, under the wing roots, as a harness does).
        if (z < span[0] || z > span[1] || p[i + 1]! < 0.065) continue;
        for (const s of [1, -1]) {
          // The right wing (s = 1) and its mirror, in the plane across the body.
          const rx = s * p[i]! - hinge[0], ry = p[i + 1]! - hinge[1];
          const along = rx * dx + ry * dy;
          if (along <= 0) continue; // beside the body, not under the wing
          const off = Math.abs(rx * dy - ry * dx);
          checked++;
          assert.ok(off > 0.004, `a tank vertex ${off.toFixed(4)} from the wing at ${angle.toFixed(2)} rad`);
        }
      }
    }
  }
  assert.ok(checked > 1000);
});

// Rebuilding needs Blender (`BLENDER_REBUILD=1`, BLENDER=path to override /opt/homebrew/bin/blender): ~10 s.
test("rebuilding it gives the committed bytes", { skip: process.env.BLENDER_REBUILD !== "1" && "set BLENDER_REBUILD=1 to rebuild with Blender" }, () => {
  const out = join(mkdtempSync(join(tmpdir(), "divegear-")), "divegear.glb");
  const script = fileURLToPath(new URL("../scripts/blender/divegear.py", import.meta.url));
  execFileSync(process.env.BLENDER ?? "/opt/homebrew/bin/blender", ["-b", "--factory-startup", "-P", script, "--", "--out", out], { stdio: "ignore", timeout: 300_000 });
  assert.ok(readFileSync(out).equals(readFileSync(GLB)), "byte-identical");
});
