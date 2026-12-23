// The garden's trees and rocks, drawn with the flora model the forest uses (loaded once for both).
//
//   const flora = useFlora();                       // null until models/flora.glb is in
//   {flora ? <FloraGarden flora={flora} trees={trees} rocks={rocks} time={TIME} /> : /* today's shapes */}
//
// `trees` and `rocks` are planting.ts's lists (keep them stable: a new array plants again). `time` is
// the garden's own sway clock in seconds; it is only read, and nothing here asks for a frame. Every
// tree gets its planned height, crown and lowest leaves; every rock its radius and height. They cast
// shadows with a few triangles each, in the same draws, and receive them.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Group, type IUniform } from "three";
import type { Stone, Tree } from "../planting.ts";
import { GARDEN, rockStanding, treeStanding } from "./garden.ts";
import { floraMaterial } from "./material.ts";
import { loadFlora, type FloraModel } from "./model.ts";
import { Stand } from "./stand.ts";

/** How far the outermost leaves move, in metres of the model. */
const SWAY = 0.07;

export function useFlora(): FloraModel | null {
  const [model, setModel] = useState<FloraModel | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    let gone = false;
    loadFlora().then((m) => { if (!gone) { setModel(m); invalidate(); } }, (error: unknown) => console.error("the flora model did not load; the stand-ins stay", error));
    return () => { gone = true; };
  }, [invalidate]);
  return model;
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
