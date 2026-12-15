// Small helpers for a region's Areas entries: where the view stands and which way it looks.
import type { Place } from "./types.ts";

type Vec2 = [number, number];

/** The view's yaw from one plan point towards another (0 looks to -z, the camera's default). */
export const toward = (from: Vec2, to: Vec2): number => Math.atan2(to[0] - from[0], from[1] - to[1]);

/** Stand at `from`, looking at `to`, tilted by `pitch`. */
export const look = (from: Vec2, to: Vec2, pitch?: number): Place => ({ pos: from, yaw: toward(from, to), pitch });
