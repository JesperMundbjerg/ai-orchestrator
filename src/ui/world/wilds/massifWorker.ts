import { farMesh } from "./massif.ts";
import { WORLD } from "../regions/index.ts";
import type { Rect } from "../building.ts";

// One request per region, once the founder first goes outside; the main thread never builds a far
// mesh. Without `region` it is the mountain's (Ski.tsx asks for it that way).
self.onmessage = ({ data }: MessageEvent<{ office: Rect; region?: string }>) => {
  const mesh = farMesh(WORLD.byId(data.region ?? "mountain")!, data.office);
  self.postMessage(mesh, { transfer: [mesh.positions.buffer, mesh.colors.buffer] });
};
