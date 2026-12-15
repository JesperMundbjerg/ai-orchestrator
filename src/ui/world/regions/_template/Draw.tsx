// TEMPLATE: the knoll's drawing. A region's drawing is mounted under the wilds (regions/draw.ts)
// and keeps to its budget: everything built once, in fixed-size buffers, disposed on unmount;
// nothing allocated per frame; hidden (and doing no work) indoors, with the tab hidden and far away;
// a frame asked for only while something moves (it calls `usePace()?.moved(now)` then; these
// stones never move, so they never ask).
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { BoxGeometry, Group, InstancedMesh, MeshStandardMaterial, Object3D } from "three";
import type { Rect } from "../../building.ts";
import { away, height } from "../../wilds/land.ts";
import { hazed } from "../../wilds/haze.ts";
import { CENTRE, REACH, RING, STONES, template } from "./region.ts";

/** Drawn only within this plan distance of the knoll's middle (the fog ends at 112 m). */
const NEAR = REACH + 140;

export function Draw({ office }: { office: Rect }) {
  const { scene, camera } = useThree();
  const root = useRef<Group | null>(null);
  const size = JSON.stringify(office);
  useEffect(() => {
    const group = new Group();
    group.name = template.scene!.root;
    group.visible = false;
    // Built round the knoll's own centre and placed there (docs/REGIONS.md, rule 2), so a floating
    // origin only has to move the group.
    group.position.set(CENTRE.x, 0, CENTRE.z);
    scene.add(group);
    const geometry = new BoxGeometry(0.9, 3.2, 0.55).translate(0, 1.3, 0);
    // "near": drawn within the hand-over like the chunks, with the same haze (wilds/haze.ts).
    const material = hazed(new MeshStandardMaterial({ color: "#8d8a80", flatShading: true, roughness: 1 }), "near");
    const stones = new InstancedMesh(geometry, material, STONES);
    const o = new Object3D();
    for (let i = 0; i < STONES; i++) {
      const a = (i / STONES) * Math.PI * 2, x = CENTRE.x + Math.cos(a) * RING, z = CENTRE.z + Math.sin(a) * RING;
      // On the world's one height, so the stones stand on the drawn ground.
      o.position.set(x - CENTRE.x, height(x, z, office) - 0.2, z - CENTRE.z); o.rotation.set(0, -a, 0); o.updateMatrix();
      stones.setMatrixAt(i, o.matrix);
    }
    group.add(stones);
    root.current = group;
    return () => { scene.remove(group); stones.dispose(); geometry.dispose(); material.dispose(); root.current = null; };
  }, [scene, size]);
  useFrame(() => {
    const g = root.current;
    if (!g) return;
    const { x, z } = camera.position;
    g.visible = document.visibilityState === "visible" && away(office, x, z) > 4 && Math.hypot(x - CENTRE.x, z - CENTRE.z) < NEAR;
  });
  return null;
}
