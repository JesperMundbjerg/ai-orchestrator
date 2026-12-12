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
  /** Plan metres from the bottom station along the line. */
  along: number;
  /** At the top station: this pose is the unload point, and the ride ends here. */
  done: boolean;
}

export const seatPose = (): SeatPose => ({ x: 0, y: 0, z: 0, yaw: 0, along: 0, done: false });

/** A ride in progress; `seat` writes the seat at a time in seconds (performance.now() / 1000) into `out`. */
export interface Riding {
  seat(seconds: number, out: SeatPose): SeatPose;
}

/** Where the owl is on its skis this instant: the snow under it, and how the skis lie on it. */
export interface SkiPose {
  x: number;
  /** The snow surface under the skis. */
  y: number;
  z: number;
  /** The skis' heading, in the lift's convention (atan2(dx, dz), model forward +Z). */
  yaw: number;
  /** Nose down the slope (positive), and the lean into a turn. */
  pitch: number;
  roll: number;
  /** Where the descent is heading, smoothed over the turns: the view turns with it. Same convention as yaw. */
  heading: number;
  /** At the bottom: this pose is where the owl stops, and the skis come off. */
  done: boolean;
}

export const skiPose = (): SkiPose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, heading: 0, done: false });

/** A descent in progress; `pose` writes the owl's pose at a time in seconds (performance.now() / 1000) into `out`. */
export interface Skiing {
  pose(seconds: number, out: SkiPose): SkiPose;
}

/** The owl's middle stands this far above the skis' soles, in the owl's own drawn scale (Bird at scale 1). */
export const SKI_STANCE = 0.52;

/**
 * `riding`: set by a click on the lift, cleared by the owl getting off (a movement control, a jump,
 * or the top station). `skiing`: set by a click on the skis at the top station, cleared the same
 * way or at the bottom. `worn`: where the owl (Player) put the skis this frame while skiing, with
 * the owl's drawn scale, for the ski area to draw them there.
 */
export const lift: { riding: Riding | null; skiing: Skiing | null; worn: SkiPose & { scale: number } } = { riding: null, skiing: null, worn: { ...skiPose(), scale: 1 } };
