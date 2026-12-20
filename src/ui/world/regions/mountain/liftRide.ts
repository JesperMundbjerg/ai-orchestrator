// The one thing the founder's owl (Player.tsx) and the ski area (Ski.tsx, a lazily loaded chunk)
// share about riding the chairlift up and skiing down. Nothing here imports the ski area, so the
// office chunk stays as it was; the ride and the descent are worked out in ride.ts and descent.ts
// and handed over as functions.

/** Where the owl sits this instant: the seat's surface, the direction of travel, and whether the ride is over. */
export interface SeatPose {
  x: number;
  y: number;
  z: number;
  /** Direction of travel, in the lift's own convention (atan2(dx, dz), model forward +Z). */
  yaw: number;
  /** Plan metres from the bottom station along the line, and still to go to the unload point. */
  along: number;
  left: number;
  /** Which of the double chair's seats: -1 or 1, the side of the grip line the seat is on (its plan offset is side × (cos yaw, -sin yaw)). */
  side: number;
  /** At the top station: this pose is the unload point, and the ride ends here. */
  done: boolean;
}

export const seatPose = (): SeatPose => ({ x: 0, y: 0, z: 0, yaw: 0, along: 0, left: 0, side: 1, done: false });

/**
 * The chair's seat (skiShapes.chair) from a seat pose, along the direction of travel: its top
 * surface is SEAT_TOP above the pose, its front edge SEAT_FRONT ahead of it.
 */
export const SEAT_TOP = -0.005, SEAT_FRONT = 0.43;

/** A ride in progress; `seat` writes the seat at a time in seconds (performance.now() / 1000) into `out`. */
export interface Riding {
  seat(seconds: number, out: SeatPose): SeatPose;
  /** Riding with the skis on (skied into the lift line, or a chair clicked on skis): they hang from its feet. */
  readonly skis?: boolean;
  /** With the skis on, at the top station: the descent it skis off on, starting at `seconds`. */
  skiOff?(seconds: number): Skiing | null;
}

/** Where the owl is on its skis this instant: the snow under it, and how the skis lie on it (owlPose.ts stands the owl on them). */
export interface SkiPose {
  x: number;
  /** The snow surface under the skis. */
  y: number;
  z: number;
  /** The skis' heading, in the lift's convention (atan2(dx, dz), model forward +Z). */
  yaw: number;
  /** Nose down the slope (positive), and the lean into a turn (positive leans right). */
  pitch: number;
  roll: number;
  /** The snow's slope across the skis: positive where it rises to the right. */
  bank: number;
  /** How far the soles' middle stands above the snow at (x, z) so the skis rest on it end to end and edge to edge (in a hollow). */
  rise: number;
  /** The skis' heading smoothed, so a carve doesn't whip the view: the view turns with it. Same convention as yaw. */
  heading: number;
  /** At the bottom: this pose is where the owl stops, and the skis come off (or, in the lift line, its chair takes it up). */
  done: boolean;
  /** The legs: pushing on (0 to 1) and where in the stride (radians); standing still on purpose (0 to 1, an idle shuffle). */
  push: number;
  stride: number;
  still: number;
  /** Digging in, slow or stuck (0 to 1): the legs' stroke deeper and wider (owlPose.ts). */
  dig?: number;
  /** How far the skis are turned right of the way it goes (radians): 0 carving, up to π/2 skidding square across (steer.ts). */
  skid: number;
}

export const skiPose = (): SkiPose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, bank: 0, rise: 0, heading: 0, done: false, push: 0, dig: 0, stride: 0, still: 0, skid: 0 });

/**
 * A descent in progress; `pose` moves it on to a time in seconds (performance.now() / 1000), the
 * founder's steer held meanwhile (-1 is A, left; 1 is D, right; 0 or left out, hands off), and
 * writes the eagle's pose then into `out`.
 */
export interface Skiing {
  pose(seconds: number, out: SkiPose, steer?: number): SkiPose;
  /** The eagle glides onto its skis from up to this far (metres; left out, the usual distance). */
  readonly glide?: number;
  /** Skied into the lift line: once a pose is `done` there, the ride its chair takes it up on, skis on. */
  boarded?(): Riding | null;
}

/**
 * `riding`: set by a click on the lift, cleared by the owl getting off (a movement control, a jump,
 * or the top station). `skiing`: set by a click on the skis at the top station, cleared the same
 * way or at the bottom. `worn`: where the owl (Player) put the skis this frame while skiing, with
 * the owl's drawn scale, for the ski area to draw them there.
 */
export const lift: { riding: Riding | null; skiing: Skiing | null; worn: SkiPose & { scale: number } } = { riding: null, skiing: null, worn: { ...skiPose(), scale: 1 } };

/**
 * "Put on skis" anywhere on the mountain. The owl (Player) writes where it is drawn each frame
 * (`eagle`: plan position, and the way it faces in the lift's convention). The ski area works out
 * from that whether skis put on now would go on within reach (`ready`, and `moved`, how many whole
 * metres from the eagle that snow is) and keeps `putOn` set: it puts them on there and says whether
 * it did. The button (WorldView) shows while ready; it reads `ready` through `skisSnapshot`, which
 * changes only when the button would, and `subscribeSkis` is told then.
 */
export const skisHere: { eagle: { x: number; z: number; yaw: number }; ready: boolean; moved: number; putOn: (() => boolean) | null } = { eagle: { x: 0, z: 0, yaw: 0 }, ready: false, moved: 0, putOn: null };
const watchers = new Set<() => void>();
export const subscribeSkis = (watch: () => void) => (watchers.add(watch), () => void watchers.delete(watch));
/** -1 while there is no button; otherwise how far (whole metres) the skis would go on from the eagle. */
export const skisSnapshot = () => (skisHere.ready ? skisHere.moved : -1);
/** The ski area's verdict this frame; watchers hear only of a change. */
export function skisReady(ready: boolean, moved = 0) {
  const metres = ready ? Math.round(moved) : 0;
  if (ready === skisHere.ready && metres === skisHere.moved) return;
  skisHere.ready = ready; skisHere.moved = metres;
  for (const watch of watchers) watch();
}
