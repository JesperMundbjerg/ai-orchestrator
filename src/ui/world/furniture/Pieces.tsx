import { useEffect, useLayoutEffect, useMemo } from "react";
import { useThree } from "@react-three/fiber";
import { FurnitureBatch } from "./batch.ts";
import { furnitureModel, releaseFurniture, settleFurniture } from "./model.ts";
import type { Placed } from "./placed.ts";

/** Every modelled piece in the office. Give it the same array while nothing has moved: a new one is set out again. */
export function Pieces({ pieces }: { pieces: readonly Placed[] }) {
  const gl = useThree((s) => s.gl), invalidate = useThree((s) => s.invalidate);
  const batch = useMemo(() => furnitureModel && new FurnitureBatch(furnitureModel), []);
  useLayoutEffect(() => batch?.furnish(pieces), [batch, pieces]);
  useEffect(() => {
    const settle = () => void settleFurniture(gl).then(() => invalidate());
    settle();
    gl.domElement.addEventListener("webglcontextrestored", settle);
    return () => {
      gl.domElement.removeEventListener("webglcontextrestored", settle);
      releaseFurniture();
    };
  }, [gl]);
  useEffect(() => () => void batch?.dispose(), [batch]);
  return batch ? <primitive object={batch} /> : null;
}
