// How the garden's plan (planting.ts) is drawn with the flora model. Pure: which shape each tree and
// rock gets, and the matrix that makes it exactly as high and as wide as planned, its crown hanging
// at the planned height.
import { Color } from "three";
import { HEADROOM, type Stone, type Tree } from "../planting.ts";
import type { FloraModel } from "./model.ts";
import { own, placed, type Cast, type Standing } from "./stand.ts";

const NEAR = 20;
const near = { from: 0, to: NEAR, room: 128 }, mid = { from: NEAR, to: 200, room: 128 };
export const GARDEN: ReadonlyMap<string, Cast> = new Map<string, Cast>([
  ["pine_a_near", near], ["pine_mid", mid], ["oak_a_near", near], ["oak_mid", mid], ["broadleaf_near", near], ["broadleaf_mid", mid],
  ["birch_near", near], ["birch_mid", mid], ["shade_near", near], ["shade_mid", mid], ["palm_near", near], ["palm_mid", mid],
  ["rock_a_near", { from: 0, to: 9, room: 128 }], ["rock_mid", { from: 9, to: 200, room: 128 }],
]);

const TINTS: Record<Tree["kind"] | "rock", readonly string[]> = {
  broadleaf: ["#ffffff", "#e3efc4", "#f3e8c0", "#c9dfbd"], shade: ["#d5e6c2", "#c6dcb8", "#e2ebc6"], birch: ["#ffffff", "#f8efc0", "#e2efc6"],
  palm: ["#ffffff", "#e8f0cc", "#d5e6c0"], conifer: ["#ffffff", "#d3e2c4", "#c4d8dc"], rock: ["#ffffff", "#e9dfcf", "#d3d7dc"],
};
const color = new Color();
function tint(kind: keyof typeof TINTS, seed: number): [number, number, number] {
  const all = TINTS[kind];
  color.set(all[Math.floor(own(seed, 1, 2) * all.length)]!).multiplyScalar(0.92 + own(seed, 1, 3) * 0.2);
  return [color.r, color.g, color.b];
}

/** A broadleaf whose crown comes down low, as those round the building do, is an oak. */
const shapeFor = (t: Tree): [string, string] => {
  const name = t.kind === "conifer" ? "pine" : t.kind === "broadleaf" && t.base < HEADROOM ? "oak" : t.kind;
  return [name === "pine" || name === "oak" ? `${name}_a_near` : `${name}_near`, `${name}_mid`];
};

export function treeStanding(model: FloraModel, t: Tree): Standing {
  const shapes = shapeFor(t), fit = model.shapes.get(shapes[0])!.userData as { crown: number; base: number; top: number };
  const wide = t.crown / fit.crown, [x, z] = t.pos;
  // The oak, the spruce and the palm stand on their own feet, scaled whole; the others are set by
  // their crown, and the trunk, which goes on under the ground, makes up the rest.
  const whole = shapes[0].startsWith("pine") || shapes[0].startsWith("oak") || t.kind === "palm";
  const tall = whole ? t.height / fit.top : (t.height - t.base) / (fit.top - fit.base);
  const y = whole ? 0 : t.base - fit.base * tall;
  return { x, y: 0, z, matrix: placed(x, y, z, own(t.seed, x, 1) * Math.PI * 2, wide, tall), tint: tint(t.kind, t.seed), shapes };
}

export function rockStanding(model: FloraModel, r: Stone): Standing {
  const fit = model.shapes.get("rock_a_near")!.userData as { crown: number; top: number }, [x, z] = r.pos, wide = r.radius / fit.crown;
  return { x, y: 0, z, matrix: placed(x, 0, z, own(r.seed, 1, 1) * Math.PI * 2, wide, (r.height * 0.82) / fit.top), tint: tint("rock", r.seed), shapes: ["rock_a_near", "rock_mid"] };
}
