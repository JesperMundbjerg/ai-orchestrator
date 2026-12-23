// Everything that grows and lies outside (wilds/land.ts's places), drawn from the flora model: pines,
// oaks, rocks, grass and reeds, and a soft dark patch on the ground under each tree and rock. A place
// keeps its spot, size and turn; only its shape and tint are chosen here.
import { Color, Group, type Camera, type MeshLambertMaterial, type Scene, type WebGLRenderer } from "three";
import type { Kind, Place } from "../wilds/land.ts";
import { WORLD } from "../regions/index.ts";
import { HAND_OVER, hazed } from "../wilds/haze.ts";
import { GroundShade } from "./groundShade.ts";
import { floraMaterial } from "./material.ts";
import type { FloraModel } from "./model.ts";
import { Stand, own, placed, type Cast, type Standing, type View } from "./stand.ts";

/** No tree further than this: past HAND_OVER the ground under it is the far mesh, and it would be cut in the air. */
export const LAST = HAND_OVER - 8;
/** Every shape outside: whole within which distance, coming in from which, and room for how many: 81 chunks hold at most 16 trees, 8 rocks and 56 tufts each. */
const solid = { whole: LAST - 16, to: LAST };
export const FOREST: ReadonlyMap<string, Cast> = new Map<string, Cast>([
  ["pine_a", { ...solid, room: 400 }], ["pine_b", { ...solid, room: 400 }], ["oak_a", { ...solid, room: 400 }], ["oak_b", { ...solid, room: 400 }],
  ["rock_a", { ...solid, room: 320 }], ["rock_b", { ...solid, room: 320 }],
  ["grass", { whole: 30, to: 66, room: 900 }], ["reeds", { whole: 60, to: 104, room: 900 }],
]);

const TINTS: Record<Kind, readonly [string, string, string]> = {
  pine: ["#ffffff", "#d3e2c4", "#c4d8dc"],
  oak: ["#ffffff", "#f3e6bd", "#cfe0c2"],
  rock: ["#ffffff", "#e6dccb", "#cdd2d8"],
  grass: ["#ffffff", "#ffe9b8", "#cfe6bd"],
  shore: ["#ffffff", "#f6e6bf", "#d5e5c2"],
};
const tone = new Color(), from = new Color();
/** Its own tint: between the kind's three, a little lighter or darker. */
export function tintOf(kind: Kind, x: number, z: number): [number, number, number] {
  const t = own(x, z, 2) * 2, [a, b, c] = TINTS[kind];
  tone.set(t < 1 ? b : a).lerp(from.set(t < 1 ? a : c), t < 1 ? t : t - 1).multiplyScalar(0.9 + own(x, z, 3) * 0.24);
  return [tone.r, tone.g, tone.b];
}
export function shapeOf(kind: Kind, x: number, z: number): string {
  if (kind === "grass") return "grass";
  if (kind === "shore") return "reeds";
  return `${kind}_${own(x, z, 1) < 0.5 ? "a" : "b"}`;
}

/** How much snow lies on a tree or rock whose foot is here: as on the ground under it, once that is mostly white. */
export function snowOn(x: number, y: number, z: number): number {
  const t = Math.min(1, Math.max(0, (WORLD.snow(x, z, y) - 0.35) / 0.5));
  return t * t * (3 - 2 * t);
}

export class Forest {
  readonly stand: Stand;
  readonly shade: GroundShade;
  private readonly material: MeshLambertMaterial;
  private readonly group = new Group();
  /** `ground`: the height of the drawn land, which the patches lie along. */
  constructor(model: FloraModel, root: Group, ground: (x: number, z: number) => number) {
    this.group.name = "Forest";
    root.add(this.group);
    this.material = hazed(floraMaterial(model.map, model.normalMap), "near");
    this.stand = new Stand(model, this.group, this.material, FOREST);
    this.shade = new GroundShade(this.group, ground);
  }
  /**
   * Readies it for its first frame without holding one up: its shaders compile beside the page (the
   * atlas is on the GPU already, model.ts). Hidden until then.
   */
  async warm(gl: WebGLRenderer, camera: Camera, scene: Scene): Promise<this> {
    this.group.visible = false;
    await gl.compileAsync(this.group, camera, scene);
    this.group.visible = true;
    return this;
  }
  /** Draw calls it can make at most. */
  get batches(): number { return this.stand.draws.length + 1; }
  /** The land's places, whenever its chunks change. */
  plant(places: readonly Place[]): void {
    this.stand.plant(places.map((p): Standing => ({ x: p.x, y: p.y, z: p.z, matrix: placed(p.x, p.y, p.z, p.yaw, p.size, p.size), tint: tintOf(p.kind, p.x, p.z), shape: shapeOf(p.kind, p.x, p.z), snow: p.kind === "grass" || p.kind === "shore" ? 0 : snowOn(p.x, p.y, p.z) })));
    this.shade.plant(places);
  }
  /** Chooses what is in reach of an eye here, and in its view if given; true when it wrote the instances. */
  look(x: number, y: number, z: number, view?: View): boolean {
    if (!this.stand.look(x, y, z, view)) return false;
    this.shade.look(x, y, z);
    return true;
  }
  /** Its own buffers and materials; the model stays, shared with the garden. */
  dispose(): void { this.stand.dispose(); this.shade.dispose(); this.material.dispose(); this.group.removeFromParent(); }
}
