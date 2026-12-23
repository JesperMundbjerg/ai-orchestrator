// Everything that grows and lies outside (wilds/land.ts's places), drawn from the flora model: pines,
// oaks and rocks near, mid and far, grass and reeds near by, and a soft dark patch on the ground
// under each tree and rock. A place keeps its spot, size and turn; only its picture is chosen here.
import { Color, Group, type Camera, type MeshLambertMaterial, type Scene, type WebGLRenderer } from "three";
import type { Kind, Place } from "../wilds/land.ts";
import { HAND_OVER, hazed } from "../wilds/haze.ts";
import { GroundShade } from "./groundShade.ts";
import { floraMaterial } from "./material.ts";
import type { FloraModel } from "./model.ts";
import { Stand, own, placed, type Cast, type Standing } from "./stand.ts";

/** No tree further than this: past HAND_OVER the ground under it is the far mesh, and it would be cut in the air. */
export const LAST = HAND_OVER - 8;
/** Every shape outside, between which distances, and room for how many: 81 chunks hold at most 16 trees, 8 rocks and 56 tufts each. */
export const FOREST: ReadonlyMap<string, Cast> = new Map<string, Cast>([
  ["pine_a_near", { from: 0, to: 24, room: 96 }], ["pine_b_near", { from: 0, to: 24, room: 96 }], ["pine_mid", { from: 24, to: 72, room: 400 }], ["pine_far", { from: 72, to: LAST, room: 1296, last: true, flat: true }],
  ["oak_a_near", { from: 0, to: 24, room: 96 }], ["oak_b_near", { from: 0, to: 24, room: 96 }], ["oak_mid", { from: 24, to: 72, room: 400 }], ["oak_far", { from: 72, to: LAST, room: 1296, last: true, flat: true }],
  ["rock_a_near", { from: 0, to: 26, room: 96 }], ["rock_b_near", { from: 0, to: 26, room: 96 }], ["rock_mid", { from: 26, to: 72, room: 400, last: true }],
  ["grass", { from: 0, to: 46, room: 900, last: true }], ["reeds", { from: 0, to: 64, room: 900, last: true }],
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
export function shapesOf(kind: Kind, x: number, z: number): string[] {
  if (kind === "grass") return ["grass"];
  if (kind === "shore") return ["reeds"];
  const near = `${kind}_${own(x, z, 1) < 0.5 ? "a" : "b"}_near`;
  return kind === "rock" ? [near, "rock_mid"] : [near, `${kind}_mid`, `${kind}_far`];
}

export class Forest {
  readonly stand: Stand;
  readonly shade: GroundShade;
  private readonly material: MeshLambertMaterial;
  private readonly group = new Group();
  private readonly model: FloraModel;
  /** `ground`: the height of the drawn land, which the patches lie along. */
  constructor(model: FloraModel, root: Group, ground: (x: number, z: number) => number) {
    this.model = model;
    this.group.name = "Forest";
    root.add(this.group);
    this.material = hazed(floraMaterial(model.map, model.normalMap), "near");
    this.stand = new Stand(model, this.group, this.material, FOREST);
    this.shade = new GroundShade(this.group, ground);
  }
  /**
   * Readies it for its first frame without holding one up: the atlas goes to the GPU with room for a
   * frame between its two pictures, and the shaders compile beside the page. Hidden until then.
   */
  async warm(gl: WebGLRenderer, camera: Camera, scene: Scene): Promise<this> {
    this.group.visible = false;
    for (const t of [this.model.map, this.model.normalMap]) { gl.initTexture(t); await new Promise((r) => setTimeout(r, 30)); }
    await gl.compileAsync(this.group, camera, scene);
    this.group.visible = true;
    return this;
  }
  /** Draw calls it can make at most. */
  get batches(): number { return this.stand.meshes.size + 1; }
  /** The land's places, whenever its chunks change. */
  plant(places: readonly Place[]): void {
    this.stand.plant(places.map((p): Standing => ({ x: p.x, y: p.y, z: p.z, matrix: placed(p.x, p.y, p.z, p.yaw, p.size, p.size), tint: tintOf(p.kind, p.x, p.z), shapes: shapesOf(p.kind, p.x, p.z) })));
    this.shade.plant(places);
  }
  /** Chooses each one's version for an eye here; true when it wrote the instances. */
  look(x: number, y: number, z: number): boolean {
    if (!this.stand.look(x, y, z)) return false;
    this.shade.look(x, y, z);
    return true;
  }
  /** Its own buffers and materials; the model stays, shared with the garden. */
  dispose(): void { this.stand.dispose(); this.shade.dispose(); this.material.dispose(); this.group.removeFromParent(); }
}
