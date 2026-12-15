// The office building at the origin: the hub every trip starts from and comes back to.
// It owns the hub's Areas entries and nothing of the terrain: the ground (wilds/land.ts) flattens
// the lawn round the building at whatever size its teams make it, and the building is drawn and
// paced by the office view itself (20 fps indoors), never by the wilds. So it adds nothing to the
// wilds' cost, and the inbox never pays for the world.
import { CLEARING_VIEW } from "../../spatial.ts";
import type { Region } from "../types.ts";

export const office: Region = {
  id: "office",
  name: "The office",
  // The building, its garden and the lawn round it, with room for many more teams than today's.
  bounds: { minX: -64, maxX: 64, minZ: -64, maxZ: 64 },
  areas: [
    { id: "office", label: "The office", hint: "The clearing, facing the bays", place: () => ({ pos: CLEARING_VIEW, yaw: 0, lift: 0.15 }) },
    { id: "front-door", label: "Front door", hint: "Facing out, the wilds ahead", place: (o) => ({ pos: [0, o.frontDoor.z - 2.5], yaw: Math.PI }) },
  ],
  budget: { calls: 0, triangles: 0, instances: 0 },
};
