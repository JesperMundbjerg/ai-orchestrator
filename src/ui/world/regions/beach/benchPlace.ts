// The teams' benches beside each court and what the sunglasses on them cost: pure and import-free,
// so court.ts (which builds the benches), bench.ts (which seats the eagle on them) and region.ts
// (which counts the beach's budget, and is imported by the workers) can all share it.

/**
 * The benches in a court's frame: two on its outer side at (outer × out, ±along), turned to face the
 * court. In a bench's own frame (+z to the court, the seat along x): the seat's top above the sand,
 * its half-length and its front edge.
 */
export const BENCH = { out: 8.2, along: 5.4, seatTop: 0.48, seatHalf: 0.95, seatFront: 0.19 } as const;
/** Benches on the beach: two courts, two each. */
export const BENCH_COUNT = 4;
/** One pair of sunglasses at most (sunglasses.ts builds it within this). */
export const PAIR_TRIANGLES = 620;
/** What the sunglasses cost at most (Bench.tsx): one merged mesh with a pair on each bench. */
export const SUNGLASSES_BUDGET = { calls: 1, triangles: BENCH_COUNT * PAIR_TRIANGLES, instances: 0 } as const;
