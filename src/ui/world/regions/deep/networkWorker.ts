import { chunksOf, GRAIN, CELLS, rimChunk, wallChunk, type Grain, type WallChunk } from "./networkWalls.ts";
import { MOUTHS, type Mouth, type SpaceId } from "./network.ts";

export interface Ask { space?: SpaceId; grain?: Grain; eye: [number, number, number]; ahead: number }
/** Told its space once; then asked for the nearest chunk left within `ahead` metres of the eye: answered by it, by "later" when none is so near, or by null when there are no more. */
let left: [number, number, number][] = [], space: SpaceId, grain: Grain = {}, half = 0, rims: Mouth[] = [];
const give = (chunk: WallChunk) => self.postMessage(chunk, { transfer: [chunk.positions.buffer, chunk.normals.buffer, chunk.index.buffer, chunk.deep.buffer] });
self.onmessage = ({ data }: MessageEvent<Ask>) => {
  if (data.space) {
    space = data.space; grain = data.grain ?? {};
    const cell = grain.cell ?? GRAIN[space].cell;
    left = chunksOf(space, cell); half = (cell * CELLS) / 2; rims = space === "tunnels" ? [...MOUTHS] : [];
  }
  const [x, y, z] = data.eye;
  // The rocks round a mouth come before its shaft's depths.
  const near = rims.findIndex((m) => Math.hypot(m.x - x, m.bed - y, m.z - z) < data.ahead + 12);
  if (near >= 0) { give(rimChunk(rims.splice(near, 1)[0]!)); return; }
  while (left.length) {
    let best = 0, near = Infinity;
    for (let i = 0; i < left.length; i++) { const c = left[i]!, d = Math.hypot(c[0] + half - x, c[1] + half - y, c[2] + half - z); if (d < near) { near = d; best = i; } }
    if (near > data.ahead + half * 1.8) { self.postMessage("later"); return; }
    const at = left[best]!;
    left[best] = left.at(-1)!; left.pop();
    const chunk = wallChunk(space, at, grain);
    if (chunk) { give(chunk); return; }
  }
  self.postMessage(rims.length ? "later" : null);
};
