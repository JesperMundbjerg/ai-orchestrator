// The places the Areas menu (AreasMenu.tsx) takes the founder's eagle to: the registry's view.
// Each region lists its own entries (regions/<slug>/region.ts, `areas`), and the menu shows them
// in the registry's order (regions/index.ts): the office's first, then the mountain's. Player.tsx
// flies to a place nearby and jumps (behind a short fade, once the land there is drawn) to one far away.
import { WORLD } from "./regions/index.ts";
import type { Area } from "./regions/types.ts";
import type { Vec2 } from "./spatial.ts";

export type { Area, OfficeShape, Place } from "./regions/types.ts";
export { toward } from "./regions/place.ts";
export { fromStation } from "./regions/mountain/region.ts";

/** The places, in the menu's order. */
export const AREAS: readonly Area[] = WORLD.areas;

export const areaById = (id: string): Area | undefined => WORLD.area(id);

/** Further than this, the eagle jumps instead of flying: a 1.1 s flight would cross the land faster than it is drawn, and through hills and walls. */
export const FLY_FAR = 60;

/** Whether going from where the view is to a place flies there (near) or jumps (far). */
export const travel = (from: Vec2, to: Vec2): "fly" | "jump" => (Math.hypot(to[0] - from[0], to[1] - from[1]) > FLY_FAR ? "jump" : "fly");
