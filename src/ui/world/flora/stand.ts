// Trees and rocks standing still: one instanced draw per shape in fixed buffers, each one's version
// (near, mid, far) chosen by how far the eye is. Over BAND metres two versions change places card by
// card, and the last one sinks away (material.ts), so nothing pops and a still picture is whole. The instances are written again only
// when the eye has gone STEP metres or what stands there has changed: no frames are asked for.
// The forest (forest.ts) and the garden (FloraGarden.tsx) are both stands.
import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, type BufferGeometry, type Material, type Object3D } from "three";
import type { FloraModel } from "./model.ts";

/** The eye goes this far before the versions are chosen again. */
export const STEP = 2;
/** One version hands over to the next across this many metres. */
export const BAND = 5;
/** Distances are taken to this height over a thing's foot (material.ts does the same). */
export const WAIST = 2;

/** A shape in a stand: drawn between two distances, for at most `room` instances; `last`: no version follows it;
 *  `flat`: a picture that turns to the eye. */
export interface Cast { from: number; to: number; room: number; last?: true; flat?: true }
/** One thing: where it stands, its matrix (column by column), its tint (linear), and the shapes that draw it. */
export interface Standing { x: number; y: number; z: number; matrix: ArrayLike<number>; tint: readonly [number, number, number]; shapes: readonly string[] }

export const drawnAt = (c: Cast, distance: number): boolean =>
  (c.from === 0 || distance > c.from - BAND / 2 - STEP) && distance < c.to + BAND / 2 + STEP;

const fraction = (v: number) => v - Math.floor(v);
/** What sets this one apart from its neighbours, 0 to 1: the same for the same two numbers. */
export const own = (a: number, b: number, salt: number) => fraction(Math.sin(a * 12.9898 + b * 78.233 + salt * 37.719) * 43758.5453);

/** Turned by `yaw`, `wide` across and `tall` up, its foot at (x, y, z). */
export function placed(x: number, y: number, z: number, yaw: number, wide: number, tall: number, deep = wide): number[] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [c * wide, 0, -s * wide, 0, 0, tall, 0, 0, s * deep, 0, c * deep, 0, x, y, z, 1];
}

export class Stand {
  readonly meshes = new Map<string, InstancedMesh>();
  private readonly casts: ReadonlyMap<string, Cast>;
  private readonly root: Object3D;
  private things: { t: Standing; distance: number }[] = [];
  private at: [number, number, number] = [Infinity, Infinity, Infinity];
  /** `shadows`: each casts the simple shape the model keeps for it, in the same draw (it adds none to the view's). */
  constructor(model: FloraModel, root: Object3D, material: Material, casts: ReadonlyMap<string, Cast>, shadows = false) {
    this.root = root; this.casts = casts;
    // The near shapes are drawn before the further ones, which then shade only what still shows.
    for (const [name, cast] of [...casts].sort((a, b) => a[1].from - b[1].from)) {
      const shape = model.shapes.get(name);
      if (!shape) throw new Error(`the flora model has no ${name}`);
      const geometry = shared(shape);
      // One value for every instance: where this version comes in and goes out.
      geometry.setAttribute("floraReach", new InstancedBufferAttribute(new Float32Array([cast.from, cast.to, cast.last ? 1 : 0, cast.flat ? 1 : 0]), 4, false, 1e6));
      const mesh = new InstancedMesh(geometry, material, cast.room);
      mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cast.room * 3), 3);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage); mesh.instanceColor.setUsage(DynamicDrawUsage);
      mesh.name = `flora ${name}`; mesh.count = 0; mesh.frustumCulled = false;
      const seen = shape.userData.seen as number, shade = shape.userData.shade as number;
      if (shadows && shade) {
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.onBeforeShadow = () => geometry.setDrawRange(seen, shade);
        mesh.onAfterShadow = () => geometry.setDrawRange(0, seen);
      }
      root.add(mesh); this.meshes.set(name, mesh);
    }
  }
  /** What stands here, whenever it changes. */
  plant(things: readonly Standing[]): void { this.things = things.map((t) => ({ t, distance: 0 })); this.at[0] = Infinity; }
  /** Chooses the versions for an eye here; true when it wrote the instances. */
  look(x: number, y: number, z: number): boolean {
    if (Math.hypot(x - this.at[0], y - this.at[1], z - this.at[2]) < STEP) return false;
    this.at = [x, y, z];
    for (const mesh of this.meshes.values()) mesh.count = 0;
    for (const it of this.things) it.distance = Math.hypot(it.t.x - x, it.t.y + WAIST - y, it.t.z - z);
    // Nearest first: what a near crown hides is not shaded. Nearly in order already from the last time.
    this.things.sort((a, b) => a.distance - b.distance);
    for (const { t, distance } of this.things) {
      for (const name of t.shapes) {
        const cast = this.casts.get(name)!, mesh = this.meshes.get(name)!;
        if (mesh.count >= cast.room || !drawnAt(cast, distance)) continue;
        const i = mesh.count++;
        mesh.instanceMatrix.array.set(t.matrix, i * 16);
        mesh.instanceColor!.array.set(t.tint, i * 3);
      }
    }
    for (const mesh of this.meshes.values()) {
      if (!mesh.count) continue;
      for (const a of [mesh.instanceMatrix, mesh.instanceColor!]) { a.clearUpdateRanges(); a.addUpdateRange(0, mesh.count * a.itemSize); a.needsUpdate = true; }
    }
    return true;
  }
  /** Its own buffers; the model stays, shared by every stand, and the material is whoever's made it. */
  dispose(): void {
    for (const mesh of this.meshes.values()) { this.root.remove(mesh); mesh.dispose(); }
    this.meshes.clear();
  }
}

/** The model's vertices under a geometry of the stand's own, for its reach and its draw range. */
function shared(shape: BufferGeometry): BufferGeometry {
  const g = new (shape.constructor as new () => BufferGeometry)();
  for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
  g.setIndex(shape.index);
  g.boundingSphere = shape.boundingSphere; g.boundingBox = shape.boundingBox;
  g.setDrawRange(0, shape.userData.seen as number);
  return g;
}
