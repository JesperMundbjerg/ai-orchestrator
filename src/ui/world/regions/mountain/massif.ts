// The mountain's far massif: its far mesh (regions/far.ts), at 8 m cells, about 14k triangles.
import type { Rect } from "../../building.ts";
import { farMesh } from "../far.ts";
import { mountain } from "./region.ts";

export const MASSIF_CELL = mountain.far!.cell;
/** Lowered a little so it always meets the finer chunks from below at the hand-over, never with a gap. */
export const MASSIF_DROP = mountain.far!.drop;

export const massifMesh = (office: Rect) => farMesh(mountain, office);
