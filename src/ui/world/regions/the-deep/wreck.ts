// The wreck's two parts set down on the ledge (plan.ts), each mesh in its own stuff.
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3, type Material } from "three";
import type { Model } from "./model.ts";
import { at, BOW, STERN, type Place } from "./plan.ts";
import { axes } from "./solids.ts";
import type { Stuffs } from "./stuff.ts";

/** Stands a group at a place, turned as the solids are. */
export function stand<T extends Group>(g: T, p: Place, size = 1): T {
  const o = at(p.u, p.v, p.h), [x, y, z] = axes(p).map((a) => new Vector3(...a)) as [Vector3, Vector3, Vector3];
  new Matrix4().makeBasis(x, y, z).decompose(g.position, g.quaternion, g.scale);
  g.position.set(o.x, o.y, o.z);
  g.scale.setScalar(size);
  g.updateMatrixWorld(true);
  return g;
}
/** One of the model's meshes in a material, where the file places it. */
export function piece(model: Model, name: string, material: Material): Mesh {
  const from = model.meshes.get(name);
  if (!from) throw new Error(`thedeep.glb has no ${name}`);
  const m = new Mesh(from.geometry, material);
  m.name = name;
  m.position.copy(from.position); m.quaternion.copy(from.quaternion); m.scale.copy(from.scale);
  m.updateMatrix();
  m.matrixAutoUpdate = false;
  return m;
}

/** Coins lie in the holds and the cabin: drawn only from this near, metres. */
export const COINS_SEEN = 30;

export function wreck(model: Model, s: Stuffs): Group {
  const all = new Group();
  for (const [name, place] of [["stern", STERN], ["bow", BOW]] as const) {
    const g = new Group();
    g.name = `the wreck's ${name}`;
    for (const [kind, material] of [["wood", s.old], ["gold", s.gold], ["glass", s.glass], ["sail", s.rag]] as const) {
      if (model.meshes.has(`${name}_${kind}`)) g.add(piece(model, `${name}_${kind}`, material));
    }
    all.add(stand(g, place));
  }
  return all;
}
/** A copy of one of the model's shapes in metres about its own middle, for instances, merging and animals. Yours to dispose of. */
export function inMetres(model: Model, name: string): BufferGeometry {
  const from = model.meshes.get(name);
  if (!from) throw new Error(`thedeep.glb has no ${name}`);
  const g = new BufferGeometry(), p = from.geometry.getAttribute("position"), at = new Float32Array(p.count * 3), v = new Vector3();
  from.updateMatrix();
  for (let i = 0; i < p.count; i++) v.fromBufferAttribute(p, i).applyMatrix4(from.matrix).toArray(at, i * 3);
  for (const [key, a] of Object.entries(from.geometry.attributes)) {
    if (key === "position") continue;
    // (Packed attributes are interleaved with their padding: each gets an array of its own.)
    const own = new Float32Array(p.count * a.itemSize);
    for (let i = 0; i < p.count; i++) for (let k = 0; k < a.itemSize; k++) own[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(key, new BufferAttribute(own, a.itemSize));
  }
  g.setAttribute("position", new BufferAttribute(at, 3));
  g.setIndex(from.geometry.index!.clone());
  g.computeBoundingSphere();
  return g;
}
