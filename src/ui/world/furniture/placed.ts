import type { Vec2 } from "../spatial.ts";

/** The pieces furniture.glb holds. */
export const MODELS = [
  "couch-boucle", "couch-leather", "couch-oak", "couch-velvet", "chair-task", "chair-shell", "stool",
  "table-coffee", "table-nook", "table-round", "table-high", "table-meeting", "counter", "fridge", "coffee-machine", "kitchen-things", "bench",
  "pool-table", "dart-stand", "cabinet-doors", "cabinet-shelves", "tools-wood", "tools-paint", "board-frame", "jar-table",
  "sketch-board", "screen", "projector", "gym-rack", "gym-bench", "gym-pullup", "gym-tree", "table-tennis", "water-cooler", "mat",
] as const;
export type Model = (typeof MODELS)[number];

/** A piece standing in the office: where, which way it faces, and its own colour, which tints its cloth or leather. */
export interface Placed {
  model: Model;
  pos: Vec2;
  yaw: number;
  /** How high it stands, when not on the floor. */
  y?: number;
  color?: string;
}
