import { test } from "node:test";
import assert from "node:assert/strict";
import {
  wet, BREATH_S, BUBBLE_LIFE_S, EXHALE_S, LOAD_NEAR, MASK_TRAVEL, POP_BAND, SHOWN_FROM, TANK_TRAVEL, WEAR_OFF_S, WEAR_ON_S,
  bubbleAt, born, BUBBLES, exhaleProgress, exhaling, PER_BREATH, puffBubble, puffCount, exhaustPush, hosePoint, maskFit, stepWear, tankFit, wantGear, EXHAUST_DRAG, EXHAUST_SPEED, type P3,
} from "../src/ui/world/avatars/diveGear.ts";

// The dive gear's maths (avatars/diveGear.ts): worn only under the beach sea, on quickly as the
// animal goes under and off at the surface, each piece easing into its place without passing it;
// the live hose meeting both fittings; the bubbles rising and gone at the surface.

/** Runs the worn weight for `seconds` at `fps`, under or not, from `from`. */
function run(from: number, under: boolean, seconds: number, fps: number): number {
  let w = from;
  for (let i = Math.round(seconds * fps); i > 0; i--) w = stepWear(w, under, 1 / fps);
  return w;
}

test("the gear is off above the water and never shows there", () => {
  let w = 0;
  for (let i = 0; i < 600; i++) {
    w = stepWear(w, false, 1 / 60);
    assert.equal(w, 0);
    assert.equal(maskFit(w).shown, false);
    assert.equal(tankFit(w).shown, false);
  }
});

test("going under puts it on in WEAR_ON_S; at the surface it comes off in WEAR_OFF_S, at any frame rate", () => {
  for (const fps of [20, 60, 144]) {
    assert.ok(run(0, true, WEAR_ON_S * 0.5, fps) < 1, `half way on at ${fps} fps`);
    assert.equal(run(0, true, WEAR_ON_S + 0.02, fps), 1, `fully on at ${fps} fps`);
    assert.ok(run(1, false, WEAR_OFF_S * 0.5, fps) > 0, `half way off at ${fps} fps`);
    assert.equal(run(1, false, WEAR_OFF_S + 0.02, fps), 0, `fully off at ${fps} fps`);
    // The same time in any number of frames lands in the same place.
    assert.ok(Math.abs(run(0, true, 0.2, fps) - Math.round(0.2 * fps) / fps / WEAR_ON_S) < 1e-9);
  }
  assert.ok(WEAR_ON_S <= 0.5 && WEAR_OFF_S <= 0.5, "a short, quick ease");
  // A long frame (a tab coming back) cannot skip the ease in one step.
  assert.ok(stepWear(0, true, 5) < 1);
});

test("bobbing at the surface turns it back mid-way without a jump", () => {
  let w = run(0, true, WEAR_ON_S * 0.6, 60);
  const before = w;
  w = stepWear(w, false, 1 / 60);
  assert.ok(w < before && before - w < 1 / 60 / WEAR_OFF_S + 1e-9);
});

test("each piece eases into its place and never past it: the mask onto the face from in front, the tank down onto the back", () => {
  let lastMask = maskFit(0), lastTank = tankFit(0);
  assert.equal(lastMask.travel, MASK_TRAVEL);
  assert.equal(lastTank.travel, TANK_TRAVEL);
  for (let i = 1; i <= 100; i++) {
    const w = i / 100, m = maskFit(w), t = tankFit(w);
    assert.ok(m.travel >= 0 && t.travel >= 0, "never past its place (into the face or the back)");
    assert.ok(m.scale <= 1 && t.scale <= 1, "never larger than worn");
    assert.ok(m.travel <= lastMask.travel && t.travel <= lastTank.travel, "always closer");
    assert.ok(m.scale >= lastMask.scale && t.scale >= lastTank.scale, "always growing");
    lastMask = { ...m }; lastTank = { ...t };
  }
  assert.deepEqual(maskFit(1), { shown: true, scale: 1, travel: 0 });
  assert.deepEqual(tankFit(1), { shown: true, scale: 1, travel: 0 });
  // Shown from its first moment on (no frame of nothing while under), gone once off.
  assert.equal(maskFit(SHOWN_FROM * 2).shown, true);
  assert.equal(maskFit(0).shown, false);
  // A quick ease out: most of the way there in the first half.
  assert.ok(maskFit(0.5).travel < MASK_TRAVEL * 0.2);
});

test("the model is fetched under the water or nearing the dive site, and nowhere else", () => {
  const site = { x: 8, z: -184, reach: 45 };
  assert.equal(wantGear(false, null, 8, -184), false, "no beach loaded, no site: nothing fetched");
  assert.equal(wantGear(true, null, 0, 0), true);
  assert.equal(wantGear(false, site, 8, -184), true);
  assert.equal(wantGear(false, site, 8, -184 + site.reach + LOAD_NEAR - 1), true);
  assert.equal(wantGear(false, site, 8, -184 + site.reach + LOAD_NEAR + 1), false);
  assert.equal(wantGear(false, site, 0, 0), false, "the office");
});

test("the hose passes through its four points (regulator, head, neck, first stage) and runs smoothly between", () => {
  const pts: [P3, P3, P3, P3] = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0.5, z: 0.2 }, { x: 2, y: 0.4, z: 1 }, { x: 3, y: 1, z: 1.5 }];
  const out = { x: 0, y: 0, z: 0 };
  for (const [t, p] of [[0, pts[0]], [1 / 3, pts[1]], [2 / 3, pts[2]], [1, pts[3]]] as const) {
    hosePoint(pts, t, out);
    assert.ok(Math.hypot(out.x - p.x, out.y - p.y, out.z - p.z) < 1e-9, `through point at t=${t}`);
  }
  let prev = hosePoint(pts, 0, { x: 0, y: 0, z: 0 });
  for (let i = 1; i <= 300; i++) {
    const p = hosePoint(pts, i / 300, { x: 0, y: 0, z: 0 });
    assert.ok(Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) < 0.05, "no jump along it");
    prev = p;
  }
});

test("bubbles leave on the breath out, rise, wobble, swell and are gone at the surface", () => {
  let out = 0;
  for (let t = 0; t < BREATH_S; t += 0.01) if (exhaling(t)) out += 0.01;
  assert.ok(Math.abs(out - EXHALE_S) < 0.03, `breathing out ${out.toFixed(2)} s of ${BREATH_S}`);
  const water = 0, b = { x: 0, y: 0, z: 0, w: 0 };
  let y = -Infinity, gone = false;
  for (let age = 0; age < BUBBLE_LIFE_S + 1; age += 1 / 60) {
    bubbleAt(0, -3, 0, 0.01, 0.3, age, water, b);
    assert.ok(b.y >= y - 1e-9, "always rising");
    assert.ok(b.y <= water, "never above the surface");
    assert.ok(Math.hypot(b.x, b.z) < 0.03, "a small wobble");
    if (water - b.y < POP_BAND * 0.01) { assert.ok(b.w < 0.001, "gone at the surface"); gone = true; }
    y = b.y;
  }
  assert.ok(gone, "reaches the surface from 3 m down within its life");
  bubbleAt(0, -3, 0, 0.01, 0.3, 1, water, b);
  assert.ok(b.w > 0.01, "swells as it rises");
  bubbleAt(0, -30, 0, 0.01, 0.3, BUBBLE_LIFE_S, water, b);
  assert.equal(b.w, 0, "gone after its life, deep down");
  bubbleAt(0, -3, 0, 0.01, 0.3, -0.1, water, b);
  assert.equal(b.w, 0, "not yet born");
});

test("a breath out is a full burst: lead bubbles with small ones after them, a few big, fullest at the start, all fitting the slots", () => {
  const b = born();
  const sizes: number[] = [], bigs: number[] = [];
  let perPort = 0;
  for (let puff = 1; puff <= PER_BREATH; puff++) {
    const progress = (puff - 1) / (PER_BREATH - 1), n = puffCount(puff, 0);
    assert.ok(n >= 1 && n <= 3, "a lead and up to two after it");
    perPort += n;
    for (let j = 0; j < n; j++) {
      puffBubble(puff, 0, j, progress, b);
      sizes.push(b.size);
      if (j === 0 && b.size > 0.012) bigs.push(progress);
      if (j > 0) assert.ok(b.size < 0.007, "the ones after the lead are small");
      assert.ok(Math.hypot(b.dx, b.dy, b.dz) < 0.01, "off the port by a few mm, no more");
    }
  }
  assert.ok(perPort >= 22 && perPort <= 36, `${perPort} bubbles from a port in a breath`);
  assert.ok(sizes.some((s) => s > 0.014) && sizes.some((s) => s < 0.004), "big ones and small ones");
  assert.ok(bigs.length >= 1 && bigs.length <= 6, `${bigs.length} big lead bubbles`);
  puffBubble(5, 1, 0, 0, b); const full = b.size;
  puffBubble(5, 1, 0, 1, b);
  assert.ok(b.size < full * 0.7, "tapering as the lungs empty");
  assert.ok(2 * perPort * 2 <= BUBBLES, "two breaths' bubbles (both ports) fit the slots, so none vanish mid-water");
  assert.equal(exhaleProgress(0), 0, "breathing in");
  assert.ok(Math.abs(exhaleProgress(BREATH_S - 0.001) - 1) < 0.01 && exhaleProgress(BREATH_S - EXHALE_S / 2) > 0.45 && exhaleProgress(BREATH_S - EXHALE_S / 2) < 0.55, "through the breath out");
  // A bubble mushrooms: born small, at full size within 0.2 s.
  const m = { x: 0, y: 0, z: 0, w: 0 };
  bubbleAt(0, -3, 0, 0.02, 0.3, 0.001, 0, m); const first = m.w;
  bubbleAt(0, -3, 0, 0.02, 0.3, 0.25, 0, m);
  assert.ok(first < 0.02 * 0.4 && m.w > 0.02, "born at about a third of its size, then mushrooms");
});

test("each port's bubbles leave out to its own side and forward, away from the face, level, and the water soon stops them", () => {
  // The model's frame: -z ahead, +x right. Two ports either side of a mouthpiece that runs from the housing (z -0.51) back to its bite (z -0.5).
  const ports: [P3, P3] = [{ x: 0.02, y: 0.12, z: -0.52 }, { x: 0.04, y: 0.12, z: -0.5 }];
  const out: [P3, P3] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
  exhaustPush(ports, { x: 0.03, y: 0.13, z: -0.51 }, { x: 0.03, y: 0.14, z: -0.5 }, out);
  for (const p of out) { assert.ok(Math.abs(Math.hypot(p.x, p.y, p.z) - 1) < 1e-9, "a unit vector"); assert.equal(p.y, 0, "level"); assert.ok(p.z < 0, "forward, away from the face"); }
  assert.ok(out[0].x < 0 && out[1].x > 0, "each out to its own side");
  const b = { x: 0, y: 0, z: 0, w: 0 }, still = { x: 0, y: 0, z: 0, w: 0 };
  let far = 0;
  for (let age = 0; age < 3; age += 1 / 60) {
    bubbleAt(1, -3, 2, 0.01, 0.3, age, 0, b, 0.3, -0.1);
    bubbleAt(1, -3, 2, 0.01, 0.3, age, 0, still);
    assert.equal(b.y, still.y, "the push does not change how it rises");
    far = Math.max(far, Math.hypot(b.x - still.x, b.z - still.z));
  }
  assert.ok(Math.abs(far - Math.hypot(0.3, 0.1) / EXHAUST_DRAG) < 0.01, `it ends ${far.toFixed(3)} m out, a push of 0.3 m/s over the drag`);
  assert.ok(EXHAUST_SPEED / EXHAUST_DRAG < 0.2, "a hand's breadth, not a jet");
  bubbleAt(1, -3, 2, 0.01, 0.3, 0, 0, b, 0.3, -0.1);
  assert.ok(Math.hypot(b.x - 1, b.z - 2) < 1e-9 && b.y === -3, "at its port to begin with");
});

test("the gear follows the animal's head through the surface, not the camera above it", () => {
  assert.equal(wet(true, -0.8, -1.2), true, "under, the head in the water");
  assert.equal(wet(true, -0.8, -0.5), false, "the camera still under, the head already out");
  assert.equal(wet(false, -0.8, -1.2), false, "not under");
  assert.equal(wet(true, null, 3), true, "no site known: under alone");
});
