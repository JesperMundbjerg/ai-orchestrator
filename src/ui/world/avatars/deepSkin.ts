// The founder's animal under the shared underwater look (regions/deep/look/): in the water its own
// materials give way to copies that the look lights, and come back above it. The copies draw exactly
// as the originals at `deep.inside` 0 and ease from there, so the change is never seen. The look's
// code is fetched the first time the animal goes under, and the copies are compiled aside first.
import { Mesh, type Camera, type Material, type Object3D, type Scene, type WebGLRenderer } from "three";
import { deep } from "../regions/deep/look/state.ts";

interface Swap { mesh: Mesh; air: Material | Material[]; water: Material | Material[] }

export interface DeepSkin {
  /** A frame: `under` whether the animal is in the water. */
  update(gl: WebGLRenderer, scene: Scene, camera: Camera, under: boolean): void;
  dispose(): void;
}

/** For everything under `roots` (meshes may be added to them later). */
export function deepSkin(roots: readonly Object3D[]): DeepSkin {
  type Patch = typeof import("../regions/deep/look/material.ts").deepMaterial;
  let patch: Patch | null = null, asked = false, seen = -1, on = false, gone = false, ready = 0;
  let swaps: Swap[] = [];
  const copies = new Map<Material, Material>();
  const wearing = (water: boolean) => { for (const s of swaps) s.mesh.material = water ? s.water : s.air; on = water; };

  const gather = (gl: WebGLRenderer, scene: Scene, camera: Camera) => {
    const had = on;
    if (on) wearing(false);
    swaps = [];
    const copy = (m: Material): Material => {
      // Lit materials only: the bubbles and the glare are light themselves.
      if (!("isMeshStandardMaterial" in m || "isMeshLambertMaterial" in m)) return m;
      let c = copies.get(m);
      if (!c) { c = patch!(m.clone(), { both: true }); copies.set(m, c); }
      return c;
    };
    for (const root of roots) root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const air = o.material as Material | Material[], water = Array.isArray(air) ? air.map(copy) : copy(air);
      if (water !== air) swaps.push({ mesh: o, air, water });
    });
    // The originals too: a piece may have its first frame under the water and its next above it.
    for (const r of roots) void gl.compileAsync(r, camera, scene).catch(() => {});
    // Compiled as they will be drawn, then the originals back until they are ready (at once, if the copies were on already).
    wearing(true);
    const turn = ++ready;
    const compiled = Promise.all(roots.map((r) => gl.compileAsync(r, camera, scene)));
    if (had) return;
    wearing(false);
    compiled.then(() => { if (turn === ready) usable = true; }, () => {});
  };
  let usable = false;

  return {
    update(gl, scene, camera, under) {
      const wanted = under || deep.inside > 0;
      if (!wanted) { if (on) wearing(false); return; }
      if (!asked) {
        asked = true;
        import("../regions/deep/look/material.ts").then((m) => { if (!gone) patch = m.deepMaterial; }, (error: unknown) => console.error("the underwater look did not load", error));
      }
      if (!patch) return;
      // A piece of the gear arrived since: take it in.
      const now = roots.reduce((n, r) => n + r.children.length, 0);
      if (now !== seen) { seen = now; gather(gl, scene, camera); }
      if (on !== (usable && deep.inside > 0)) wearing(!on);
      if (on) for (const [air, water] of copies) if ("emissiveIntensity" in air) (water as unknown as { emissiveIntensity: number }).emissiveIntensity = air.emissiveIntensity as number;
    },
    dispose() {
      gone = true;
      if (on) wearing(false);
      for (const c of copies.values()) c.dispose();
      copies.clear();
    },
  };
}
