// What a region's drawing costs at most, counted from its scene root: every mesh as if all of it
// were in view at once, each instanced mesh at full capacity. The opt-in `?wildsMeasure=1` hook
// reports it beside the region's declared budget (`__wilds.regions()`).
import { InstancedMesh, Line, Mesh, Points, type Object3D } from "three";
import type { Budget } from "./types.ts";

export function cost(root: Object3D): Budget {
  const out = { calls: 0, triangles: 0, instances: 0 };
  root.traverse((o) => {
    if (!(o instanceof Mesh || o instanceof Line || o instanceof Points)) return;
    const g = o.geometry, copies = o instanceof InstancedMesh ? o.instanceMatrix.count : 1;
    // One call per mesh; a mesh with a material per group draws each group.
    out.calls += Array.isArray(o.material) ? Math.max(1, g.groups.length) : 1;
    if (o instanceof InstancedMesh) out.instances += copies;
    if (o instanceof Mesh) out.triangles += Math.floor((g.index ? g.index.count : g.getAttribute("position")?.count ?? 0) / 3) * copies;
  });
  return out;
}
