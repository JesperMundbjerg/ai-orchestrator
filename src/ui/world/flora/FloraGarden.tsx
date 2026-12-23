// The garden's trees and rocks, drawn with the flora model the forest uses (loaded once for both).
//
//   await FLORA.preload();                          // at module load: the office opens with its trees in it
//   const flora = useFlora();                       // null only if models/flora.glb cannot be had
//   return flora && <FloraGarden flora={flora} trees={trees} rocks={rocks} time={TIME} />;
//
// `trees` and `rocks` are planting.ts's lists (keep them stable: a new array plants again). `time` is
// the garden's own sway clock in seconds; it is only read, and nothing here asks for a frame. Every
// tree gets its planned height, crown and lowest leaves; every rock its radius and height. They cast
// shadows with a few triangles each, in the same draws, and receive them.
import { useFrame, useThree } from "@react-three/fiber";
import { use, useEffect, useRef, useState } from "react";
import { Group, type IUniform } from "three";
import type { Stone, Tree } from "../planting.ts";
import { GARDEN, rockStanding, treeStanding } from "./garden.ts";
import { floraMaterial } from "./material.ts";
import { FLORA, type FloraModel } from "./model.ts";
import { Stand } from "./stand.ts";

/** How far the outermost leaves move, in metres of the model. */
const SWAY = 0.07;

/** The model for this renderer, at once when it is preloaded. The office opened again in another renderer opens once the
 *  images are back, as the eagle does (Bird.tsx). They are let go when the textures are up. */
export function useFlora(): FloraModel | null {
  const gl = useThree((s) => s.gl);
  const flora = FLORA.now(gl) ?? (FLORA.lacks(gl) ? null : use(FLORA.load(gl)));
  useEffect(() => { if (flora) void FLORA.load(gl); }, [flora, gl]);
  return flora;
}

export function FloraGarden({ flora, trees, rocks, time }: { flora: FloraModel; trees: readonly Tree[]; rocks: readonly Stone[]; time: IUniform<number> }) {
  const [root] = useState(() => new Group());
  const stand = useRef<Stand | null>(null);
  useEffect(() => {
    const material = floraMaterial(flora.map, flora.normalMap, { time, reach: SWAY });
    const s = stand.current = new Stand(flora, root, material, GARDEN, true);
    return () => { stand.current = null; s.dispose(); material.dispose(); };
  }, [flora, root, time]);
  useEffect(() => {
    stand.current?.plant([...trees.map((t) => treeStanding(flora, t)), ...rocks.map((r) => rockStanding(flora, r))]);
  }, [flora, root, time, trees, rocks]);
  useFrame(({ camera }) => { stand.current?.look(camera.position.x, camera.position.y, camera.position.z); });
  return <primitive object={root} />;
}
