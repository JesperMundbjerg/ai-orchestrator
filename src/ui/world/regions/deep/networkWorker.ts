import { chunksOf, wallChunk } from "./networkWalls.ts";
import type { SpaceId } from "./network.ts";

/** Asked once with the space; then once for each chunk wanted, answered by it, or by null when there are no more. */
let left: [number, number, number][] = [], space: SpaceId, cell: number | undefined;
self.onmessage = ({ data }: MessageEvent<{ space?: SpaceId; cell?: number; near?: [number, number, number] }>) => {
  if (data.space) {
    space = data.space; cell = data.cell;
    const p = data.near ?? [0, 0, 0];
    left = chunksOf(space, cell).sort((a, b) => Math.hypot(b[0] - p[0], b[1] - p[1], b[2] - p[2]) - Math.hypot(a[0] - p[0], a[1] - p[1], a[2] - p[2]));
  }
  for (let at = left.pop(); at; at = left.pop()) {
    const chunk = wallChunk(space, at, cell);
    if (chunk) { self.postMessage(chunk, { transfer: [chunk.positions.buffer, chunk.normals.buffer, chunk.index.buffer] }); return; }
  }
  self.postMessage(null);
};
