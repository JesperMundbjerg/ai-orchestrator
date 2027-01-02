import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { NAMES } from "../src/server/names.ts";
import { ACCESSORIES, BOTTOMS, HAIR_STYLES, lookFor, TOPS } from "../src/ui/world/look.ts";
import { COLOURS } from "../src/ui/world/people/crowd.ts";
import { BONES } from "../src/ui/world/people/figure.ts";
import { bodyOf } from "../src/ui/world/people/names.ts";
import { colleague } from "../src/ui/world/people/office.ts";
import { CAST } from "../src/ui/world/regulars.ts";

const FILE = new URL("../src/ui/world/models/people-office.glb", import.meta.url);
const data = readFileSync(FILE), json = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());
const extras = json.meshes[0].extras as { bones: string[]; parts: Record<string, { sizes: unknown[]; cut?: Record<string, unknown[]> }> };

test("every name the office gives, and every regular's, has a body", () => {
  assert.deepEqual([...NAMES, ...CAST.map((r) => r.name)].filter((n) => !bodyOf(n)), []);
  assert.equal(bodyOf("Ada 2"), "w");
  assert.equal(bodyOf("Omar (earlier)"), "m");
  assert.equal(bodyOf("docs reviewer"), null);
});

test("the office's people are under 1.6 MB, on the shared bones, with every part any look can wear", () => {
  assert.ok(statSync(FILE).size < 1.6 * 1024 * 1024, `${statSync(FILE).size} bytes`);
  assert.deepEqual(extras.bones, [...BONES]);
  const base = lookFor("somebody"), missing = new Set<string>();
  for (const who of ["m", "w"] as const) for (const hairStyle of HAIR_STYLES) for (const accessory of ACCESSORIES) for (const top of TOPS) for (const bottoms of BOTTOMS) {
    if (who === "m" && bottoms === "skirt") continue;
    for (const seed of [0, 1]) {
      const p = colleague({ ...base, who, hairStyle, accessory, top, bottoms }, seed);
      for (const c of Object.keys(p.colours)) assert.ok((COLOURS as readonly string[]).includes(c), c);
      for (const name of p.wears.flat()) {
        const [id, cut] = name.split(":") as [string, string | undefined], part = extras.parts[id];
        if (!(cut ? part?.cut?.[cut] : part?.sizes)) missing.add(name);
      }
    }
  }
  assert.deepEqual([...missing], []);
});
