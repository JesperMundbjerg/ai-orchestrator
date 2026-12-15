import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceFlap, flightPose, GLIDE_AFTER, glideWeight } from "../src/ui/world/flight.ts";
import { LINGER_MS } from "../src/ui/world/pace.ts";

/** Steps the glide as Player.tsx does: `active` frames reset the stillness, others add to it. */
function run(frames: Array<[number, boolean]>, fps = 60, glide = 0) {
  let still = 0;
  for (const [seconds, active] of frames) for (let i = 0; i < Math.round(seconds * fps); i++) {
    still = active ? 0 : still + 1 / fps;
    glide = glideWeight(glide, still, 1 / fps);
  }
  return glide;
}

test("still, the eagle settles into its glide well inside the pacer's motion linger, so it needs no frames of its own", () => {
  assert.equal(run([[GLIDE_AFTER * 0.9, false]]), 0, "a short pause keeps beating");
  const settled = (LINGER_MS / 1000) * 0.6;
  assert.equal(run([[settled, false]]), 1, `fully gliding within ${settled} s`);
  assert.ok(run([[GLIDE_AFTER + 0.3, false]]) > 0.3, "and easing into it");
  // The same at 20 fps (the office's motion rate) and at 60.
  assert.ok(Math.abs(run([[1.5, false]], 20) - run([[1.5, false]], 60)) < 0.01);
});

test("moving again ends the glide at once, without a snap", () => {
  const first = run([[0.016, true]], 60, 1);
  assert.ok(first < 1 && first > 0.5, "eases out over a few frames");
  assert.equal(run([[1, true]], 60, 1), 0, "and is gone within a second");
});

test("gliding, the wings are spread and still, with a slower, smaller bob", () => {
  const tau = Math.PI * 2;
  const spread = Array.from({ length: 40 }, (_, i) => flightPose(i / 5, advanceFlap(0, i / 5, 0, false), 0, undefined, 1));
  const flaps = new Set(spread.map((p) => p.flap.toFixed(6))), folds = new Set(spread.map((p) => p.fold));
  assert.equal(flaps.size, 1, "no wing beat at all");
  assert.deepEqual([...folds], [0], "wings fully spread");
  const hover = Array.from({ length: 100 }, (_, i) => flightPose(i / 50, tau * i / 100, 0));
  const reach = (poses: { bob: number }[]) => Math.max(...poses.map((p) => Math.abs(p.bob)));
  assert.ok(reach(spread) < reach(hover), "smaller bob");
  assert.ok(reach(spread) > 0.02, "but still alive");
  assert.deepEqual(flightPose(1, 2, 0.5, undefined, 0), flightPose(1, 2, 0.5), "no glide: the pose as before");
  const half = flightPose(0.2, tau / 4, 0, undefined, 0.5), none = flightPose(0.2, tau / 4, 0);
  assert.ok(Math.abs(half.flap - 0.08) < Math.abs(none.flap - 0.08), "half-way in, half the beat");
});
