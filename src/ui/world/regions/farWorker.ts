import { farMesh } from "./far.ts";
import { WORLD } from "./index.ts";
import { buffersOf } from "../wilds/terrainMesh.ts";
import type { Rect } from "../building.ts";

// One request per region, once the founder first goes outside; the main thread never builds a far mesh.
self.onmessage = ({ data }: MessageEvent<{ office: Rect; region: string }>) => {
  const region = WORLD.byId(data.region);
  if (!region) throw new Error(`no region ${data.region}`);
  const mesh = farMesh(region, data.office);
  self.postMessage(mesh, { transfer: [...buffersOf(mesh), mesh.index.buffer] });
};
