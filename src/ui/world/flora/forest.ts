// The trees and rocks outside (wilds/land.ts's places), drawn from the flora model: near, mid and
// far versions by distance, one instanced draw per shape, in fixed buffers. Nothing moves: the
// instances are written again only when the eye has gone STEP metres or the land has changed.
import { Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, type Group } from "three";
import type { Place } from "../wilds/land.ts";
import { HAND_OVER, hazed } from "../wilds/haze.ts";
import { floraMaterial } from "./material.ts";
import type { FloraModel } from "./model.ts";

export type Wood = "pine" | "oak" | "rock";
export const isWood = (kind: Place["kind"]): kind is Wood => kind === "pine" || kind === "oak" || kind === "rock";
export type Level = "near" | "mid" | "far";

/** Nearer than the first is the near version, than the second the mid one; beyond, the far cards (a rock: nothing). */
export const REACH: Record<Wood, readonly [number, number]> = { pine: [30, 72], oak: [30, 72], rock: [26, 72] };
/** No tree further than this: past HAND_OVER the ground under it is the far mesh, and it would be cut in the air. */
export const LAST = HAND_OVER - 6;
/** The eye goes this far before the versions are chosen again. */
export const STEP = 2;
/** Instances per shape. 81 chunks hold at most 16 trees and 8 rocks each; the near and mid circles far fewer. */
export const ROOM: Record<Level, number> = { near: 96, mid: 400, far: 1296 };

export const levelAt = (kind: Wood, distance: number): Level | null =>
  distance > LAST ? null : distance < REACH[kind][0] ? "near" : distance < REACH[kind][1] ? "mid" : kind === "rock" ? null : "far";

const fraction = (v: number) => v - Math.floor(v);
/** What sets this one apart from its neighbours, 0 to 1: the same for the same spot. */
export const own = (x: number, z: number, salt: number) => fraction(Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453);
export const shapeOf = (kind: Wood, level: Level, x: number, z: number) => (level === "near" ? `${kind}_${own(x, z, 1) < 0.5 ? "a" : "b"}_near` : `${kind}_${level}`);

const TINTS: Record<Wood, readonly [string, string, string]> = {
  pine: ["#ffffff", "#d3e2c4", "#c4d8dc"],
  oak: ["#ffffff", "#f3e6bd", "#cfe0c2"],
  rock: ["#ffffff", "#e6dccb", "#cdd2d8"],
};
const tone = new Color(), from = new Color();
/** Its own tint: between the kind's three, a little lighter or darker. */
export function tintOf(kind: Wood, x: number, z: number, out = tone): Color {
  const t = own(x, z, 2) * 2, [a, b, c] = TINTS[kind];
  out.set(t < 1 ? b : a).lerp(from.set(t < 1 ? a : c), t < 1 ? t : t - 1);
  return out.multiplyScalar(0.9 + own(x, z, 3) * 0.24);
}

export class Forest {
  readonly meshes = new Map<string, InstancedMesh>();
  private places: Place[] = [];
  private at = [Infinity, Infinity, Infinity];
  private readonly root: Group;
  private readonly material;
  constructor(model: FloraModel, root: Group) {
    this.root = root;
    this.material = hazed(floraMaterial(model.map, model.normalMap), "near");
    for (const [name, geometry] of model.shapes) {
      const [kind, ...rest] = name.split("_"), level = rest.at(-1) as Level;
      if (!isWood(kind as Place["kind"]) || !(level in ROOM)) continue;
      const mesh = new InstancedMesh(geometry, this.material, ROOM[level]);
      mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(ROOM[level] * 3), 3);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage); mesh.instanceColor.setUsage(DynamicDrawUsage);
      mesh.name = `flora ${name}`; mesh.count = 0; mesh.frustumCulled = false;
      root.add(mesh); this.meshes.set(name, mesh);
    }
  }
  /** The land's trees and rocks, whenever its chunks change. */
  plant(places: Iterable<Place>): void {
    this.places = [...places].filter((p) => isWood(p.kind));
    this.at[0] = Infinity;
  }
  /** Chooses each one's version for an eye here; true when it wrote the instances. */
  look(x: number, y: number, z: number): boolean {
    if (Math.hypot(x - this.at[0]!, y - this.at[1]!, z - this.at[2]!) < STEP) return false;
    this.at = [x, y, z];
    for (const mesh of this.meshes.values()) mesh.count = 0;
    for (const p of this.places) {
      const kind = p.kind as Wood, level = levelAt(kind, Math.hypot(p.x - x, p.y + 2 - y, p.z - z));
      if (!level) continue;
      const mesh = this.meshes.get(shapeOf(kind, level, p.x, p.z));
      if (!mesh || mesh.count >= ROOM[level]) continue;
      const i = mesh.count++, m = mesh.instanceMatrix.array, c = Math.cos(p.yaw) * p.size, s = Math.sin(p.yaw) * p.size;
      m.set([c, 0, -s, 0, 0, p.size, 0, 0, s, 0, c, 0, p.x, p.y, p.z, 1], i * 16);
      tintOf(kind, p.x, p.z).toArray(mesh.instanceColor!.array, i * 3);
    }
    for (const mesh of this.meshes.values()) {
      for (const a of [mesh.instanceMatrix, mesh.instanceColor!]) { a.clearUpdateRanges(); a.addUpdateRange(0, mesh.count * a.itemSize); a.needsUpdate = true; }
    }
    return true;
  }
  /** Its own buffers and material; the model stays, shared with the garden. */
  dispose(): void {
    for (const mesh of this.meshes.values()) { this.root.remove(mesh); mesh.dispose(); }
    this.meshes.clear(); this.material.dispose();
  }
}
