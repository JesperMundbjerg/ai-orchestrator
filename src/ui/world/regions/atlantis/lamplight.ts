// The light of the whole city's lamps at once, as a small map seen from above: how strongly the lamps and the lit
// fronts of the houses light each place, and how high they burn there. The shared look lights with the eight glows
// nearest the eye; this is what lets a whole town of them warm its streets from far away, for one look at a texture.
// Pure but for the texture at the end.
import { DataTexture, LinearFilter, RGBAFormat } from "three";
import { ORIGIN, PEARL, PIECES } from "./plan.ts";

/** The map's middle and side (world metres), its cells, and the height 1 stands for. */
export const LAMPLIGHT = { x: ORIGIN.x, z: ORIGIN.z, y: ORIGIN.y, side: 172, cells: 256, high: 40 } as const;

/** Strength (as its square root, to spend the eight bits on the dim) and height, four bytes a cell. */
export function lamplight(): Uint8Array<ArrayBuffer> {
  const { side, cells, high } = LAMPLIGHT, size = side / cells, sum = new Float32Array(cells * cells), tall = new Float32Array(cells * cells);
  const shine = (x: number, y: number, z: number, strong: number, reach: number) => {
    const i0 = Math.max(0, Math.floor((x - reach + side / 2) / size)), i1 = Math.min(cells - 1, Math.ceil((x + reach + side / 2) / size));
    const j0 = Math.max(0, Math.floor((z - reach + side / 2) / size)), j1 = Math.min(cells - 1, Math.ceil((z + reach + side / 2) / size));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d2 = (((i + 0.5) * size - side / 2 - x) ** 2 + ((j + 0.5) * size - side / 2 - z) ** 2) / (reach * reach);
      if (d2 >= 1) continue;
      const w = (strong * (1 - d2) ** 2) / (1 + d2 * 7), k = j * cells + i;
      sum[k]! += w; tall[k]! += w * y;
    }
  };
  for (const p of PIECES) {
    if (p.kind === "lamp") shine(p.x, p.y + 1.6, p.z, 0.5, 9);
    else if (p.kind.startsWith("statue") && p.kind !== "statue-fallen") shine(p.x - 2.2, p.y + 10, p.z, 0.25, 5);
    else if (p.kind === "facade" || (p.kind.startsWith("house") && p.kind !== "house-ruin" && p.seed > 0.35)) shine(p.x - Math.sin(p.yaw) * 3, p.y + 1.8, p.z - Math.cos(p.yaw) * 3, 0.2 + p.seed * 0.15, 6.5);
  }
  shine(PEARL.x - 1, PEARL.y - 1, PEARL.z, 0.4, 15);
  const out = new Uint8Array(cells * cells * 4);
  for (let k = 0; k < sum.length; k++) {
    const s = Math.round(255 * Math.min(1, Math.sqrt(sum[k]!)));
    out[k * 4] = out[k * 4 + 1] = out[k * 4 + 2] = s;
    out[k * 4 + 3] = sum[k]! > 0 ? Math.round((255 * Math.max(0, tall[k]! / sum[k]!)) / high) : 0;
  }
  return out;
}

export function lamplightMap(): DataTexture {
  const t = new DataTexture(lamplight(), LAMPLIGHT.cells, LAMPLIGHT.cells, RGBAFormat);
  t.minFilter = t.magFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}
