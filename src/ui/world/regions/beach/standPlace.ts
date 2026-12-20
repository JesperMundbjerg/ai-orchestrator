// The spectator stands at the courts' ends and the seats on them the eagle can take: pure and
// import-free, as benchPlace.ts is for the teams' benches, so scenery.ts (which builds the stands),
// bench.ts (which seats the eagle) and benchPlace.ts (which counts the sunglasses) share it.

/**
 * The stands, in the region's frame (scenery.ts: x the frame's u, z its v): one at each court's −z
 * end (u = ±7, v = −15), facing +z (the court). Three tiers of benches; tier r's seat board is centred
 * `back(r)` behind the stand's front (its local z), its top `top(r)` above the stand's foot.
 */
export const STAND = {
  u: [-7, 7], v: -15,
  /** The seat boards: their middle's height (the board is `board` thick), their depth and length. */
  tiers: 3, rise: 0.42, first: 0.45, step: 0.62, board: 0.06, depth: 0.34, length: 6.4,
} as const;
/** Tier r's board middle above the stand's foot, and how far behind the stand's front its middle is. */
export const tierY = (r: number) => STAND.first + r * STAND.rise;
export const tierBack = (r: number) => r * STAND.step;
/** Tier r's seat top above the foot. */
export const tierTop = (r: number) => tierY(r) + STAND.board / 2;

/**
 * The seats the eagle can take on each stand: (tier, x along the tier from its middle). The top tier
 * twice and the middle tier once, apart enough that each has its own click box and its own pair of
 * sunglasses waiting beside it (to its left, +x: it faces the court).
 */
export const STAND_SEATS: ReadonlyArray<{ tier: number; x: number }> = [
  { tier: 2, x: -1.7 }, { tier: 1, x: 0.2 }, { tier: 2, x: 1.9 },
];
export const STAND_SEAT_COUNT = STAND.u.length * STAND_SEATS.length;
