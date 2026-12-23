// The garden's trees and rocks and the trees round the building, drawn with the forest's flora model
// (flora/FloraGarden.tsx) on the garden's clock.
import { useMemo } from "react";
import { FloraGarden } from "../flora/FloraGarden.tsx";
import { loadFlora } from "../flora/model.ts";
import type { Planting, Tree } from "../planting.ts";
import { TIME } from "./materials.ts";

/** Loaded with this module, as the garden's own model is: the office opens with its trees in it, or without them if it cannot load. */
const flora = await loadFlora().catch((error: unknown) => {
  console.error("the flora model did not load", error);
  return null;
});

export function GardenTrees({ planting, outside }: { planting: Planting; outside: Tree[] }) {
  const trees = useMemo(() => [...planting.trees, ...outside], [planting, outside]);
  return flora && <FloraGarden flora={flora} trees={trees} rocks={planting.rocks} time={TIME} />;
}
