// The off-piste's trees and rocks drawn with the world's flora (flora/), each as wide at the eagle's
// height as what the eagle meets of it (offPiste.ts). The stumps stay with skiShapes.ts, which also
// draws simple trees and rocks until the flora is loaded. Unlike the forest's, they are seen from far
// off, as the lift is: past the chunks they are pictures on the far massif.
import { Group, type Camera, type MeshLambertMaterial, type Scene, type WebGLRenderer } from "three";
import { floraMaterial } from "../../flora/material.ts";
import type { FloraModel } from "../../flora/model.ts";
import { Stand, own, placed, type Cast, type Standing } from "../../flora/stand.ts";
import { tintOf } from "../../flora/forest.ts";
import { hazed } from "../../wilds/haze.ts";
import { OBSTACLE, OBSTACLES, PINE_R, ROCK_R } from "./offPiste.ts";
import type { SkiArea } from "./ski.ts";

/** Seen this far, then sinking into the snow. */
const FAR = 420;
/** Room for every one of them that can be within a shape's distances of one eye. */
export const OFF_PISTE: ReadonlyMap<string, Cast> = new Map<string, Cast>([
  ["pine_a_near", { from: 0, to: 24, room: 28 }], ["pine_mid", { from: 24, to: 72, room: 35 }], ["pine_far", { from: 72, to: FAR, room: 35, last: true, flat: true }],
  ["rock_a_near", { from: 0, to: 26, room: 22 }], ["rock_mid", { from: 26, to: FAR, room: 23, last: true }],
]);
/** How high a size-1 young spruce and a size-1 rock stand above their feet. */
const SPRUCE = 3.3, ROCK = 1.05;

/** Every tree and rock of the off-piste, its foot at the lowest snow under it, drawn round (ox, oz). */
export function offPisteStanding(model: FloraModel, area: SkiArea, ox: number, oz: number): Standing[] {
  const fit = (name: string) => model.shapes.get(name)!.userData as { crown: number; top: number };
  return OBSTACLES.filter((o) => o.kind !== OBSTACLE.stump).map((o) => {
    const pine = o.kind === OBSTACLE.pine, near = pine ? "pine_a_near" : "rock_a_near", { crown, top } = fit(near);
    let y = Infinity;
    for (let k = 0; k < 6; k++) y = Math.min(y, area.groundAt(o.x + Math.sin(k) * o.r, o.z + Math.cos(k) * o.r));
    const wide = ((pine ? PINE_R : ROCK_R) / crown) * o.size, tall = ((pine ? SPRUCE * (0.94 + 0.12 * own(o.x, o.z, 4)) : ROCK) / top) * o.size;
    return { x: o.x, y, z: o.z, matrix: placed(o.x - ox, y, o.z - oz, o.yaw, wide, tall), tint: tintOf(pine ? "pine" : "rock", o.x, o.z), shapes: pine ? [near, "pine_mid", "pine_far"] : [near, "rock_mid"] };
  });
}

export class OffPisteFlora {
  readonly group = new Group();
  private readonly stand: Stand;
  private readonly material: MeshLambertMaterial;
  /** (ox, oz): where the region's root stands. */
  constructor(model: FloraModel, area: SkiArea, ox: number, oz: number) {
    this.group.name = "Ski mountain — off-piste trees and rocks";
    this.material = hazed(floraMaterial(model.map, model.normalMap), "any");
    this.stand = new Stand(model, this.group, this.material, OFF_PISTE);
    this.stand.plant(offPisteStanding(model, area, ox, oz));
  }
  /** Compiles its shader beside the page, before it is shown. */
  async warm(gl: WebGLRenderer, camera: Camera, scene: Scene): Promise<this> { await gl.compileAsync(this.group, camera, scene); return this; }
  look(x: number, y: number, z: number): void { this.stand.look(x, y, z); }
  dispose(): void { this.stand.dispose(); this.material.dispose(); this.group.removeFromParent(); }
}
