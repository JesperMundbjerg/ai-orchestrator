import { massifMesh } from "./massif.ts";
import type { Rect } from "../building.ts";

// One request, once the founder first goes outside; the main thread never generates the massif.
self.onmessage = ({ data }: MessageEvent<{ office: Rect }>) => {
  const mesh = massifMesh(data.office);
  self.postMessage(mesh, { transfer: [mesh.positions.buffer, mesh.colors.buffer] });
};
