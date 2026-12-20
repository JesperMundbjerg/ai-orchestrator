// The one thing the founder's eagle (Player.tsx, Bird.tsx) and the beach's benches (Bench.tsx, in
// the lazily loaded beach chunk) share about sitting on a bench or a stand, as liftRide.ts is for the chairlift.
// Nothing here imports the beach's drawing, so the office chunk stays as it was. Sitting is a ride
// on the lift's handle (`lift.riding`) that never moves and never ends by itself: the eagle sits
// on it as on a chair, and any movement control stands it up.
import type { Matrix4, Vector3 } from "three";
import type { OwlPose } from "../../owlPose.ts";
import type { Riding } from "../mountain/liftRide.ts";

/** A bench's ride: a seat that stays put. */
export interface BenchRide extends Riding {
  /** On sitting down, the view starts this far round from behind the eagle (radians), pitched so. */
  readonly view: number;
  readonly pitch: number;
  /** After the seated pose (poseOwl), the seat's moment: the head's part in putting on the glasses, then watching the rally. `sit` is the seated weight. */
  perch(out: OwlPose, sit: number, seconds: number): void;
}

/** A click on a bench: where the view goes (flying, or a jump if far, by the Areas' rule), and the ride it sits on there. */
export interface BenchCall {
  pos: [number, number];
  yaw: number;
  pitch: number;
  ride: BenchRide;
}

/** The wing that reaches for the glasses: the left (−1), the side they lie on. */
export const WING = -1;

/**
 * `call`: set by a click on a seat, taken by Player. `reach` and `head`: set by the seats while the
 * glasses are on the eagle or on their way there or back; each frame, after posing the eagle, Bird
 * calls `reach` with its head's frame (its bone's world matrix times its inverse bind, so the model's
 * own coordinates map to the world), which writes where the wing's tip (eagleRig.ts HAND_TIP) is to
 * go (world) and returns how far the wing reaches there (0 not at all); Bird moves the wing, then
 * calls `head` with the head's frame and the wing's hand's (the same kind of matrix), the eagle's
 * final pose this frame, so the glasses follow it exactly.
 */
export const benchSit: {
  call: BenchCall | null;
  reach: ((head: Matrix4, target: Vector3) => number) | null;
  head: ((head: Matrix4, hand: Matrix4) => void) | null;
} = { call: null, reach: null, head: null };

/** The ride as a bench's, or null (the chairlift's, or none). */
export const benchOf = (r: Riding | null): BenchRide | null => (r && "perch" in r ? (r as BenchRide) : null);
