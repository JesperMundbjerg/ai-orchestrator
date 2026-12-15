import assert from "node:assert/strict";
import { test } from "node:test";
import { MOVING_FPS, Pacer, STILL_FPS, AMBLING_FPS, LINGER_MS, SETTLE_MS } from "../src/ui/world/pace.ts";
import { officePacer } from "../src/ui/world/wilds/officeGate.ts";

/** A pacer long idle, its last frame just drawn at `now`. */
const idle = (now: number) => { const p = new Pacer(); p.drew(now); return p; };

test("the hidden office's movers ask no motion frames: the canvas stays at the still rate", () => {
  const now = 100_000, pacer = idle(now);
  let shown = false;
  const office = officePacer(pacer, () => shown);
  // A regular lifting, the ping-pong ball, an agent walking in the garden: every frame for a while.
  for (let t = now; t < now + 2000; t += 50) { office.moved(t); office.ambled(t); }
  pacer.drew(now + 2000);
  assert.equal(pacer.moving(now + 2000), false);
  assert.equal(pacer.nextFrameIn(now + 2000, true), 1000 / STILL_FPS);
});

test("in view, the office's movers ask for motion as before", () => {
  const now = 100_000, pacer = idle(now);
  let shown = true;
  const office = officePacer(pacer, () => shown);
  office.moved(now);
  assert.equal(pacer.moving(now + 10), true);
  assert.equal(pacer.nextFrameIn(now, true), 1000 / MOVING_FPS);
  const later = now + LINGER_MS + SETTLE_MS + 1;
  pacer.drew(later);
  office.ambled(later);
  assert.equal(pacer.nextFrameIn(later, true), 1000 / AMBLING_FPS);
  // Hidden again: from then on nothing it does counts.
  shown = false;
  const after = later + LINGER_MS + SETTLE_MS + 1;
  pacer.drew(after);
  office.moved(after); office.ambled(after);
  assert.equal(pacer.nextFrameIn(after, true), 1000 / STILL_FPS);
});

test("everything else through the gate is the pacer itself", () => {
  const pacer = new Pacer(), office = officePacer(pacer, () => false);
  office.outside(true);
  assert.equal(pacer.outdoors, true, "outside() reaches the pacer");
  assert.equal(office.outdoors, true);
  pacer.cover(true);
  assert.equal(office.covered, true, "reads see the pacer's state");
  office.walkedOutside(5);
  assert.equal(pacer.lastOutdoorMotion, 5, "only moved and ambled are gated");
  assert.equal(Object.keys(office).length, Object.keys(pacer).length, "nothing is shadowed on the gate");
});
