// A stand-in for the players' rally (regions/beach/Players.tsx, built apart), with the same
// interface: Draw.tsx mounts it once per court. It draws nothing and costs nothing. When
// Players.tsx lands, Draw.tsx imports `Rally` and `RALLY_BUDGET` from there and this file goes.
import type { Budget } from "../types.ts";

export interface RallyProps {
  /** The court's centre on the sand and its turn about y (three's rotation.y), in the parent's frame. */
  court: { x: number; y: number; z: number; yaw: number };
  seed: number;
  /** Animate (and ask for frames) only while true. */
  active: boolean;
}

export const RALLY_BUDGET: Budget = { calls: 0, triangles: 0, instances: 0 };

export function Rally(_props: RallyProps) {
  return null;
}
