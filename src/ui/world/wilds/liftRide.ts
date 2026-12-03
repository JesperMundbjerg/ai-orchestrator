// The one thing the founder's owl (Player.tsx) and the ski area (Ski.tsx, a lazily loaded chunk)
// share about riding the chairlift. Nothing here imports the ski area, so the office chunk stays
// as it was; the ride itself is worked out in ride.ts and handed over as a function.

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

/** Set by a click on the lift, cleared by the owl getting off (a movement control, a jump, or the top station). */
export const lift: { riding: Riding | null } = { riding: null };
