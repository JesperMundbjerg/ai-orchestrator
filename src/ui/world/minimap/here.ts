// Where the founder's animal is, for the map: read from the animal itself in the scene, at most ten
// times a second, and told only when it has moved. Outside React, and it never asks for a frame.
import type { Layer } from "./frame.ts";

export const here = { x: 0, y: 0, z: 0, /** Radians clockwise from up on the map. */ turn: 0, layer: "over" as Layer };
const listeners = new Set<() => void>();
export const tell = () => { for (const l of listeners) l(); };
export function onMove(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
