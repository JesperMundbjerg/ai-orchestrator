import assert from "node:assert/strict";
import { test } from "node:test";
import { CEILING, CLEARANCE, MAX_BANK, NOSE_UP, PITCH_MIN, PITCH_RATE, TURN_FAST, TURN_RATE, along, bank, easeRates, flyInput, lowestPitch, rates, readKeys, rise, tilt, type Height } from "../src/ui/world/flyControls.ts";
import { birdFraming, FLIGHT_HEIGHT } from "../src/ui/world/flight.ts";

const near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
const keys = (...codes: string[]) => readKeys(new Set(codes));
const EYE = FLIGHT_HEIGHT + 0.55; // Player.tsx: the view's height over the ground, walking.
const LEVEL = -0.12; // Player.tsx: the level view's pitch.
const framing = birdFraming(62);
/** How high over flat ground the eagle (drawn ahead and below along the view) is. */
const eagleAbove = (above: number, pitch: number) => above - framing.drop * Math.cos(pitch) + framing.distance * Math.sin(pitch);

test("the founder's keys: up and down arrows along the nose, W/S tilt it, A/D or left/right turn, Q/E sidestep", () => {
  assert.equal(keys("ArrowUp").ahead, 1);
  assert.equal(keys("ArrowDown").ahead, -1);
  assert.equal(keys("KeyW").climb, 1);
  assert.equal(keys("KeyS").climb, -1);
  assert.equal(keys("KeyW").ahead, 0, "W no longer flies forward");
  assert.equal(keys("KeyA").turn, -1);
  assert.equal(keys("ArrowLeft").turn, -1);
  assert.equal(keys("KeyD").turn, 1);
  assert.equal(keys("ArrowRight").turn, 1);
  assert.equal(keys("KeyD").side, 0, "D no longer strafes");
  assert.equal(keys("KeyQ").side, -1);
  assert.equal(keys("KeyE").side, 1);
  assert.equal(keys("KeyE").turn, 0, "E no longer turns");
  assert.equal(keys("ArrowUp", "ArrowDown").ahead, 0);
  assert.equal(keys("ShiftLeft").fast, true);
  assert.equal(keys("KeyB").boost, true);
  const out = flyInput();
  assert.equal(readKeys(new Set(["KeyW"]), out), out, "reads into the given object, no allocation");
});

const hold = (input: ReturnType<typeof flyInput>, seconds: number, fps: number, rate = rates()) => {
  for (let i = 0; i < Math.round(seconds * fps); i++) easeRates(rate, input, 1 / fps);
  return rate;
};

test("turning and tilting ease in and out, the same at any frame rate", () => {
  const first = hold(keys("KeyD"), 0.05, 120);
  assert.ok(first.yaw > 0 && first.yaw < TURN_RATE * 0.5, "a tap never snaps to the full turn");
  near(hold(keys("KeyD"), 1.5, 60).yaw, TURN_RATE, 1e-3);
  near(hold(keys("ShiftLeft", "KeyA"), 1.5, 60).yaw, -TURN_FAST, 1e-3);
  near(hold(keys("KeyW"), 1.5, 60).pitch, PITCH_RATE, 1e-3);
  near(hold(keys("KeyS"), 1.5, 60).pitch, -PITCH_RATE, 1e-3);
  near(hold(keys("KeyD"), 0.4, 30).yaw, hold(keys("KeyD"), 0.4, 240).yaw, 1e-9);
  const going = hold(keys("KeyD", "KeyW"), 1, 60);
  const easing = hold(keys(), 0.05, 60, { ...going });
  assert.ok(easing.yaw > 0 && easing.yaw < going.yaw, "letting go eases out");
  const settled = hold(keys(), 2, 60, { ...going });
  assert.equal(settled.yaw, 0, "and then it is exactly still");
  assert.equal(settled.pitch, 0);
});

test("the eagle banks into a turn, inside wing down, and flies level when straight", () => {
  assert.equal(bank(0), 0);
  assert.ok(bank(TURN_RATE) > 0, "turning right rolls right");
  assert.ok(bank(-TURN_RATE) < 0);
  near(bank(TURN_FAST), MAX_BANK);
  near(bank(10), MAX_BANK);
  assert.ok(bank(TURN_RATE) < bank(TURN_FAST), "a faster turn leans further");
});

test("the arrows fly where the eagle points: its heading, climb and dive included", () => {
  const d = { x: 0, y: 0, z: 0 };
  along(0, 0, 1, 0, d);
  near(d.x, 0); near(d.y, 0); near(d.z, -1);
  along(Math.PI / 2, 0, 1, 0, d);
  near(d.x, 1); near(d.z, 0, 1e-12);
  along(0, 0.5, 1, 0, d);
  near(d.y, Math.sin(0.5)); near(d.z, -Math.cos(0.5));
  along(0, -0.5, 1, 0, d);
  assert.ok(d.y < 0, "nose down dives");
  along(0, 0.5, -1, 0, d);
  near(d.y, -Math.sin(0.5)); near(d.z, Math.cos(0.5));
  along(0, 0.3, 0, 1, d);
  near(d.x, 1); near(d.y, 0);
  along(0.7, 0.4, 1, 1, d);
  near(Math.hypot(d.x, d.y, d.z), 1);
  along(0.7, 0.4, 0, 0, d);
  assert.deepEqual(d, { x: 0, y: 0, z: 0 });
});

test("W and S tilt the nose at their rate, within limits; a drag beyond them is left alone", () => {
  near(tilt(LEVEL, PITCH_RATE, 0.1, PITCH_MIN, false), LEVEL + PITCH_RATE * 0.1);
  near(tilt(NOSE_UP - 0.01, PITCH_RATE, 0.1, PITCH_MIN, false), NOSE_UP);
  near(tilt(-0.5, -PITCH_RATE, 0.1, -0.52, false), -0.52, 1e-12);
  near(tilt(-1.2, 0, 0.1, -0.52, false), -1.2, 1e-12);
  near(tilt(-1.2, -PITCH_RATE, 0.1, -0.52, false), -1.2, 1e-12);
  near(tilt(0.98, 0, 0.1, PITCH_MIN, false), 0.98);
  const flared = tilt(-1.2, 0, 0.1, -0.52, true);
  assert.ok(flared > -1.2 && flared < -0.52, "a nose a drag left far down eases up when flying starts");
  near(tilt(-0.5, 0, 0.016, -0.45, true), -0.45, 1e-12);
  near(tilt(-0.5, 0, 0.016, -0.45, false), -0.5, 1e-12);
});

test("near the ground the nose flares so the eagle never dips into it; higher up it may dive steeply", () => {
  const atGround = lowestPitch(EYE, framing);
  assert.ok(atGround < LEVEL - 0.2, "still room to look a little down while on the ground");
  assert.ok(eagleAbove(EYE, atGround) >= CLEARANCE - 1e-9);
  assert.ok(eagleAbove(EYE, atGround - 0.1) < CLEARANCE + 0.15);
  for (const above of [0.4, 1, 2, 3, 4, 5]) assert.ok(eagleAbove(above, lowestPitch(above, framing)) >= Math.min(CLEARANCE, above - framing.drop) - 1e-9);
  assert.equal(lowestPitch(0.2, framing), 0);
  assert.equal(lowestPitch(20, framing), PITCH_MIN);
  assert.ok(lowestPitch(3.5, framing) < lowestPitch(3, framing));
  assert.ok(lowestPitch(6, framing, 10) > lowestPitch(6, framing), "diving fast, the flare starts higher");
  assert.equal(lowestPitch(6, framing, -10), lowestPitch(6, framing), "climbing changes nothing");
});

test("on the ground the eagle follows it; in the air it holds its height, lands on the ground and stops at the ceiling", () => {
  const h: Height = { alt: 0, grounded: true };
  rise(h, 0, 10 + EYE, 10);
  assert.deepEqual(h, { alt: 10 + EYE, grounded: true });
  rise(h, -0.3, 4 + EYE, 4);
  assert.deepEqual(h, { alt: 4 + EYE, grounded: true }, "walking downhill it stays on the ground");
  rise(h, 0.5, 4 + EYE, 4);
  assert.equal(h.grounded, false, "climbing takes off");
  near(h.alt, 4 + EYE + 0.5);
  rise(h, 0, EYE, 0);
  near(h.alt, 4 + EYE + 0.5, 1e-12);
  assert.equal(h.grounded, false, "the land falling away below leaves it at its height");
  rise(h, 0, 6 + EYE, 6);
  assert.deepEqual(h, { alt: 6 + EYE, grounded: true }, "rising ground below meets it: landed");
  rise(h, 1000, 6 + EYE, 6);
  near(h.alt, 6 + CEILING);
  rise(h, 5, 6 + EYE, 6);
  near(h.alt, 6 + CEILING, 1e-12);
  rise(h, 5, EYE, -200);
  near(h.alt, 6 + CEILING, 1e-12);
  rise(h, -1000, 2 + EYE, 2);
  assert.deepEqual(h, { alt: 2 + EYE, grounded: true }, "diving to the ground lands");
});

/** Flies the pure part as Player.tsx does over flat ground at y = 0, at 60 fps, for a script of [seconds, keys]. */
function fly(script: Array<[number, string[]]>, speed = 4.2) {
  let sinking = 0;
  const v = { x: 0, z: 0, yaw: 0, pitch: LEVEL, eye: EYE };
  const h: Height = { alt: EYE, grounded: true }, rate = rates(), d = { x: 0, y: 0, z: 0 }, input = flyInput();
  let lowestEagle = Infinity, highest = 0;
  for (const [seconds, held] of script) {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      const step = 1 / 60;
      readKeys(new Set(held), input);
      easeRates(rate, input, step);
      v.yaw += rate.yaw * step;
      const moving = Boolean(input.ahead || input.side);
      v.pitch = tilt(v.pitch, rate.pitch, step, lowestPitch(v.eye, framing, sinking), moving);
      along(v.yaw, v.pitch - LEVEL, input.ahead, input.side, d);
      v.x += d.x * speed * step; v.z += d.z * speed * step;
      rise(h, moving ? d.y * speed * step : 0, EYE, 0);
      sinking = (v.eye - h.alt) / step;
      v.eye = h.alt;
      lowestEagle = Math.min(lowestEagle, eagleAbove(v.eye, v.pitch));
      highest = Math.max(highest, v.eye);
    }
  }
  return { ...v, grounded: h.grounded, lowestEagle, highest };
}

test("no mouse at all: take off, turn, climb, fly on and land, never dipping the eagle into the ground", () => {
  const level = fly([[3, ["ArrowUp"]]]);
  assert.equal(level.grounded, true, "with a level nose the up arrow flies along the ground");
  near(level.eye, EYE);
  near(level.z, -4.2 * 3, 0.01);
  const trip = fly([[1, ["KeyW"]], [3, ["ArrowUp"]], [1, ["KeyD"]], [2, ["ArrowUp"]], [2, ["KeyS"]], [12, ["ArrowUp"]]]);
  assert.ok(trip.highest > EYE + 5, `took off and climbed (${trip.highest.toFixed(1)} m)`);
  assert.ok(trip.x > 1, "turned right with D");
  assert.equal(trip.grounded, true, "and landed");
  assert.ok(trip.lowestEagle >= CLEARANCE - 1e-6, `the eagle stayed over the ground (lowest ${trip.lowestEagle.toFixed(2)} m)`);
  const boosted = fly([[1.5, ["KeyW"]], [2, ["ArrowUp"]], [2.5, ["KeyS"]], [6, ["ArrowUp"]]], 27);
  assert.ok(boosted.highest > EYE + 25 && boosted.grounded, "at boost speed too");
  assert.ok(boosted.lowestEagle >= CLEARANCE - 1e-6, `the eagle stayed over the ground at boost speed (lowest ${boosted.lowestEagle.toFixed(2)} m)`);
  const hover = fly([[1, ["KeyW"]], [2, ["ArrowUp"]], [3, []]]);
  assert.equal(hover.grounded, false, "letting go in the air hovers there");
  const turnOnly = fly([[2, ["KeyA"]]]);
  near(turnOnly.x, 0); near(turnOnly.z, 0);
  assert.ok(turnOnly.yaw < -2, "A alone turns on the spot");
  const sidestep = fly([[1, ["KeyE"]]]);
  assert.ok(sidestep.x > 4 && Math.abs(sidestep.z) < 1e-9, "E sidesteps right");
});
