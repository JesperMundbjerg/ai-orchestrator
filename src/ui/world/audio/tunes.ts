// Which tune a ride plays: a bench or the stand at the beach (benchSit.ts, the same `lift.riding`
// handle the chairlift uses) plays the beach's tune, the chairlift its own, and no ride none.

import { benchOf } from "../regions/beach/benchSit.ts";
import type { Riding } from "../regions/mountain/liftRide.ts";
import { BEACH_TUNE } from "./beachTune.ts";
import { LIFT_TUNE } from "./liftTune.ts";
import type { Tune, TuneId } from "./tune.ts";

export const TUNES: Readonly<Record<TuneId, Tune>> = { lift: LIFT_TUNE, beach: BEACH_TUNE };

/** The tune for the ride the eagle is on, or null when it is on none. */
export function tuneFor(riding: Riding | null): TuneId | null {
  if (!riding) return null;
  return benchOf(riding) ? "beach" : "lift";
}
