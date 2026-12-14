// The places the Areas menu (AreasMenu.tsx) takes the founder's eagle to. Pure data: adding an
// area is one more line in AREAS. Player.tsx flies to a place nearby and jumps (behind a short
// fade, once the land there is drawn) to one far away.
import { BOTTOM, TOP } from "./wilds/mountain.ts";
import { CLEARING_VIEW, type Vec2 } from "./spatial.ts";

/** Where the view stands and which way it looks: yaw 0 looks to -z; pitch and lift as in Player's FlyTarget. */
export interface Place {
  pos: Vec2;
  yaw: number;
  pitch?: number;
  lift?: number;
}

/** What a place may depend on in the office as drawn. */
export interface OfficeShape {
  frontDoor: { z: number };
}

export interface Area {
  id: string;
  label: string;
  /** One short line under the label: what you can do there. */
  hint: string;
  place: (office: OfficeShape) => Place;
}

/** The view's yaw from one plan point towards another (0 looks to -z, the camera's default). */
export const toward = (from: Vec2, to: Vec2): number => Math.atan2(to[0] - from[0], from[1] - to[1]);
const look = (from: Vec2, to: Vec2, pitch?: number): Place => ({ pos: from, yaw: toward(from, to), pitch });

const LINE = Math.hypot(TOP.x - BOTTOM.x, TOP.z - BOTTOM.z);
const UP: Vec2 = [(TOP.x - BOTTOM.x) / LINE, (TOP.z - BOTTOM.z) / LINE];
/** A plan point from a lift station: `up` metres up the line and `right` metres to its right (the up line's side, as SkiArea.gripAt has it). */
export const fromStation = (station: { x: number; z: number }, up: number, right: number): Vec2 => [station.x + UP[0] * up + UP[1] * right, station.z + UP[1] * up - UP[0] * right];

/**
 * The places, in the menu's order. The mountain is the top station, where the founder's skis stand
 * waiting (3.2 m up the line, 2.8 m right of the top station, descent.ts's pair): one click on
 * them and the eagle skis down. The view stands 5 m down the line and 14 m out to its right, well
 * clear of the chairs swinging round the bull wheel, looking across the slope at the skis with the
 * station and the lift beside them (a little up, as the slope rises). The lift's base is the
 * bottom station from beside the queue, where a click on a chair rides up.
 */
export const AREAS: readonly Area[] = [
  { id: "office", label: "The office", hint: "The clearing, facing the bays", place: () => ({ pos: CLEARING_VIEW, yaw: 0, lift: 0.15 }) },
  { id: "front-door", label: "Front door", hint: "Facing out, the wilds ahead", place: (o) => ({ pos: [0, o.frontDoor.z - 2.5], yaw: Math.PI }) },
  { id: "mountain", label: "The mountain", hint: "Top of the run: click the skis to ski down", place: () => look(fromStation(TOP, -5, 14), fromStation(TOP, 3.2, 2.8), 0.05) },
  { id: "lift-base", label: "Lift base", hint: "Click a chair to ride up", place: () => look([BOTTOM.x + 26, BOTTOM.z - 24], [BOTTOM.x - 12, BOTTOM.z + 32], -0.02) },
];

export const areaById = (id: string): Area | undefined => AREAS.find((a) => a.id === id);

/** Further than this, the eagle jumps instead of flying: a 1.1 s flight would cross the land faster than it is drawn, and through hills and walls. */
export const FLY_FAR = 60;

/** Whether going from where the view is to a place flies there (near) or jumps (far). */
export const travel = (from: Vec2, to: Vec2): "fly" | "jump" => (Math.hypot(to[0] - from[0], to[1] - from[1]) > FLY_FAR ? "jump" : "fly");
