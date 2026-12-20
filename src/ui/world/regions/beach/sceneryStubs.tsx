// Stand-ins for the crew's drawings the beach mounts, with their interfaces exactly as agreed, so
// the region draws and measures before they land. Each draws nothing and costs nothing. When one
// lands, Draw.tsx imports it from its own file (Players.tsx: Rally, Sunbathers; Dolphins.tsx) and
// its stand-in here goes (the reef, Reef.tsx, has landed).
import type { Budget } from "../types.ts";

/** A court's centre on the sand and its turn about y (three's rotation.y), in world coordinates. */
export interface CourtSpot { x: number; y: number; z: number; yaw: number }

/** Players.tsx: four players and a ball, animated only while active. */
export function Rally(_props: { court: CourtSpot; seed: number; active: boolean }) { return null; }
export const RALLY_BUDGET: Budget = { calls: 0, triangles: 0, instances: 0 };

/** Players.tsx: a figure lying on each lounger (origin at the lounger, along local z, head to +z, surface at y + 0.4). */
export function Sunbathers(_props: { spots: CourtSpot[]; active: boolean }) { return null; }
/** Per figure. */
export const SUNBATHERS_BUDGET: Budget = { calls: 0, triangles: 0, instances: 0 };

/** Dolphins.tsx: dolphins swimming within `radius` of `centre`, at the water's height. */
export function Dolphins(_props: { centre: { x: number; z: number }; water: number; radius: number; active: boolean }) { return null; }
export const DOLPHINS_BUDGET: Budget = { calls: 0, triangles: 0, instances: 0 };
