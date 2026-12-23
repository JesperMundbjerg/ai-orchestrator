// Trees and rocks standing still: instanced draws in fixed buffers. Each keeps its one shape at every
// distance, so nothing changes as the eye comes near. A tree further off is thinned leaf card by leaf card
// (material.ts); past THIN a second, lighter draw of the same vertices has exactly what is left, so the
// change from one to the other cannot be seen. At its last distance it comes in softly. The
// instances are written again only when the eye has gone STEP metres or turned TURN, or what stands there
// has changed: no frames are asked for. What is well outside the view is not drawn (the garden's is, for its
// shadows). The forest (forest.ts) and the garden (FloraGarden.tsx) are both stands.
import { type BufferAttribute, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Vector3, type BufferGeometry, type Material, type Object3D, type PerspectiveCamera } from "three";
import type { FloraModel } from "./model.ts";

/** The eye goes this far before the instances are chosen again. */
export const STEP = 2;
/** The view turns this far (radians) before they are chosen again. */
export const TURN = 0.17;
/** No tree or rock reaches further than this from its middle, in metres. */
const REACH = 8;
/** Distances are taken to this height over a thing's foot (material.ts does the same). */
export const WAIST = 2;
/** Between these distances a tree's leaf cards are taken in one after another, the rest growing to cover for them. */
export const THIN: readonly [number, number] = [26, 60];

/** A shape in a stand: whole within `whole` metres, coming in softly from `to`, for at most `room` instances. */
export interface Cast { whole: number; to: number; room: number }
/** Where an eye looks: a direction one long, and how far off it, in radians, the picture's corners lie. */
export interface View { x: number; y: number; z: number; half: number }
const ahead = new Vector3();
export function viewOf(camera: PerspectiveCamera): View {
  camera.getWorldDirection(ahead);
  return { x: ahead.x, y: ahead.y, z: ahead.z, half: Math.atan(Math.hypot(1, camera.aspect) * Math.tan((camera.fov * Math.PI) / 360) / camera.zoom) };
}
/** Whether something so far off, `along` metres ahead, may come into view before the instances are chosen again. */
const inView = (along: number, distance: number, half: number): boolean => {
  const near = REACH + STEP;
  return distance <= near || Math.acos(Math.max(-1, Math.min(1, along / distance))) < half + TURN + Math.asin(near / distance);
};
/** One thing: where it stands, its matrix (column by column), its tint (linear), the shape that draws it, and how much snow lies on it (0 to 1). */
export interface Standing { x: number; y: number; z: number; matrix: ArrayLike<number>; tint: readonly [number, number, number]; shape: string; snow?: number }

export const drawnAt = (c: Cast, distance: number): boolean => distance < c.to + STEP;
/** The lighter draw takes over only where, wherever the eye goes before it is asked again, nothing is left to take in. */
export const lightAt = (distance: number): boolean => distance > THIN[1] + STEP;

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
  /** The lighter draws of those that are thinned. */
  readonly light = new Map<string, InstancedMesh>();
  private readonly casts: ReadonlyMap<string, Cast>;
  private readonly root: Object3D;
  private things: { t: Standing; distance: number }[] = [];
  private at: [number, number, number] = [Infinity, Infinity, Infinity];
  private view: View | undefined;
  /** `shadows`: each casts the simple shape the model keeps for it, in the same draw (it adds none to the view's). */
  constructor(model: FloraModel, root: Object3D, material: Material, casts: ReadonlyMap<string, Cast>, shadows = false) {
    this.root = root; this.casts = casts;
    for (const [name, cast] of casts) {
      const shape = model.shapes.get(name);
      if (!shape) throw new Error(`the flora model has no ${name}`);
      const { light, shade } = shape.userData as { light: BufferAttribute | null; shade: number };
      const draw = (index: BufferAttribute | null, called: string): InstancedMesh => {
        const geometry = shared(shape, index), drawn = geometry.drawRange.count;
        // One value for every instance: whole within the first distance, gone at the second.
        geometry.setAttribute("floraReach", new InstancedBufferAttribute(new Float32Array([cast.whole, cast.to, shape.userData.grow, shape.userData.reach]), 4, false, 1e6));
        const mesh = new InstancedMesh(geometry, material, cast.room);
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cast.room * 3), 3);
        mesh.instanceMatrix.setUsage(DynamicDrawUsage); mesh.instanceColor.setUsage(DynamicDrawUsage);
        const snow = new InstancedBufferAttribute(new Float32Array(cast.room), 1);
        snow.setUsage(DynamicDrawUsage); geometry.setAttribute("floraSnow", snow);
        mesh.name = `flora ${called}`; mesh.count = 0; mesh.frustumCulled = false;
        if (shadows && shade) {
          mesh.castShadow = mesh.receiveShadow = true;
          mesh.onBeforeShadow = () => geometry.setDrawRange(drawn, shade);
          mesh.onAfterShadow = () => geometry.setDrawRange(0, drawn);
        }
        root.add(mesh);
        return mesh;
      };
      this.meshes.set(name, draw(shape.index, name));
      if (light && drawnAt(cast, THIN[1])) {
        const mesh = draw(light, `${name} from afar`);
        // After the near ones, which hide some of them.
        mesh.renderOrder = 1;
        this.light.set(name, mesh);
      }
    }
  }
  /** Every draw it can make. */
  get draws(): InstancedMesh[] { return [...this.meshes.values(), ...this.light.values()]; }
  /** What stands here, whenever it changes. */
  plant(things: readonly Standing[]): void { this.things = things.map((t) => ({ t, distance: 0 })); this.at[0] = Infinity; }
  /** Chooses what is in reach of an eye here, and in its view if that is given; true when it wrote the instances. */
  look(x: number, y: number, z: number, view?: View): boolean {
    const moved = !(Math.hypot(x - this.at[0], y - this.at[1], z - this.at[2]) < STEP), was = this.view;
    const turned = view && (!was || view.half !== was.half || view.x * was.x + view.y * was.y + view.z * was.z < Math.cos(TURN));
    if (!moved && !turned) return false;
    this.view = view;
    if (moved) {
      this.at = [x, y, z];
      for (const it of this.things) it.distance = Math.hypot(it.t.x - x, it.t.y + WAIST - y, it.t.z - z);
      // Nearest first: what a near crown hides is not shaded. Nearly in order already from the last time.
      this.things.sort((a, b) => a.distance - b.distance);
    }
    [x, y, z] = this.at;
    for (const mesh of this.draws) mesh.count = 0;
    for (const { t, distance } of this.things) {
      const cast = this.casts.get(t.shape)!, mesh = (lightAt(distance) && this.light.get(t.shape)) || this.meshes.get(t.shape)!;
      if (mesh.count >= cast.room || !drawnAt(cast, distance)) continue;
      if (view && !inView((t.x - x) * view.x + (t.y + WAIST - y) * view.y + (t.z - z) * view.z, distance, view.half)) continue;
      const i = mesh.count++;
      mesh.instanceMatrix.array.set(t.matrix, i * 16);
      mesh.instanceColor!.array.set(t.tint, i * 3);
      snowOf(mesh).array[i] = t.snow ?? 0;
    }
    for (const mesh of this.draws) {
      if (!mesh.count) continue;
      for (const a of [mesh.instanceMatrix, mesh.instanceColor!, snowOf(mesh)]) { a.clearUpdateRanges(); a.addUpdateRange(0, mesh.count * a.itemSize); a.needsUpdate = true; }
    }
    return true;
  }
  /** Its own buffers; the model stays, shared by every stand, and the material is whoever's made it. */
  dispose(): void {
    for (const mesh of this.draws) { this.root.remove(mesh); mesh.dispose(); }
    this.meshes.clear(); this.light.clear();
  }
}

const snowOf = (mesh: InstancedMesh) => mesh.geometry.getAttribute("floraSnow") as InstancedBufferAttribute;

/** The model's vertices under a geometry of the stand's own, for its reach, with this index, the last of which only casts its shadow. */
function shared(shape: BufferGeometry, index: BufferAttribute | null): BufferGeometry {
  const g = new (shape.constructor as new () => BufferGeometry)();
  for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
  g.setIndex(index);
  g.boundingSphere = shape.boundingSphere; g.boundingBox = shape.boundingBox;
  g.setDrawRange(0, (index?.count ?? 0) - (shape.userData.shade as number));
  return g;
}
