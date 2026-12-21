// Zoom is a dolly (src/ui/world/zoom.ts): it changes only how far the camera stands back from the
// founder's animal, never where the animal is.
import assert from "node:assert/strict";
import test from "node:test";
import { clampZoom, dolly, easeZoom, liftZoom, wheelFactor, ZOOM_KEY, ZOOM_MAX, ZOOM_MIN, zoomBy } from "../src/ui/world/zoom.ts";
import { standBack } from "../src/ui/world/orbit.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const framing = { distance: 3.2, drop: 0.55, scale: 0.62 };

/** The camera's position for an animal at `animal`, as Player places it: the animal less the stand-back along the zoomed framing. */
function cameraFor(animal: { x: number; y: number; z: number }, yaw: number, pitch: number, zoom: number) {
  const s = standBack(yaw, pitch, dolly(framing, zoom, { distance: 0, drop: 0, scale: 0 }));
  return { x: animal.x - s.x, y: animal.y - s.y, z: animal.z - s.z };
}

test("zooming moves only the camera: the animal stays put and the camera's distance to it scales", () => {
  const animal = { x: 4, y: 1.7, z: -9 };
  const before = { ...animal };
  const yaw = 0.8, pitch = -0.3;
  const usual = cameraFor(animal, yaw, pitch, 1);
  const dist = (c: { x: number; y: number; z: number }) => Math.hypot(c.x - animal.x, c.y - animal.y, c.z - animal.z);
  let zoom = 1;
  for (const factor of [ZOOM_KEY, ZOOM_KEY, 1 / ZOOM_KEY, wheelFactor(300, false), wheelFactor(-50, true)]) {
    zoom = zoomBy(zoom, factor);
    const c = cameraFor(animal, yaw, pitch, zoom);
    assert.deepEqual(animal, before);
    near(dist(c), dist(usual) * zoom, 1e-9);
    // Along the same line from the animal: the animal keeps its place on screen, only nearer or further.
    for (const k of ["x", "y", "z"] as const) near((c[k] - animal[k]) / zoom, usual[k] - animal[k], 1e-9);
  }
});

test("the dolly keeps the animal's drawn size; only distance and drop scale", () => {
  const out = dolly(framing, 2.5, { distance: 0, drop: 0, scale: 0 });
  near(out.distance, 8);
  near(out.drop, 1.375);
  near(out.scale, framing.scale);
  // Its input is untouched.
  assert.deepEqual(framing, { distance: 3.2, drop: 0.55, scale: 0.62 });
});

test("limits: a close-up at a third of the usual distance, out to an overview of the building", () => {
  near(ZOOM_MIN, 1 / 3);
  assert.ok(ZOOM_MAX * framing.distance >= 45, "far enough back to take in the 29 m hall");
  let zoom = 1;
  for (let i = 0; i < 100; i++) zoom = zoomBy(zoom, 1 / ZOOM_KEY);
  near(zoom, ZOOM_MIN);
  for (let i = 0; i < 100; i++) zoom = zoomBy(zoom, ZOOM_KEY);
  near(zoom, ZOOM_MAX);
  near(clampZoom(0.01), ZOOM_MIN);
  near(clampZoom(1e6), ZOOM_MAX);
});

test("exponential steps: each notch changes the distance by the same factor, wherever you are", () => {
  const notch = wheelFactor(100, false);
  assert.ok(notch > 1, "scrolling down zooms out");
  assert.ok(wheelFactor(-100, false) < 1, "scrolling up zooms in");
  near(wheelFactor(100, false) * wheelFactor(-100, false), 1);
  for (const at of [0.5, 1, 4, 10]) near(zoomBy(at, notch) / at, notch);
  // In and back out returns exactly.
  near(zoomBy(zoomBy(1, ZOOM_KEY), 1 / ZOOM_KEY), 1);
});

test("an old overview lift from a place becomes a camera distance on the same scale", () => {
  near(liftZoom(), 1);
  near(liftZoom(0), 1);
  near(liftZoom(1), ZOOM_MAX);
  near(liftZoom(0.5), Math.sqrt(ZOOM_MAX));
  near(liftZoom(2), ZOOM_MAX);
  near(liftZoom(-1), 1);
});

test("the shown distance eases to the asked one, the same at any frame rate, and settles exactly", () => {
  const fine = Array.from({ length: 60 }).reduce<number>((z) => easeZoom(z, 4, 1 / 60), 1);
  const coarse = Array.from({ length: 10 }).reduce<number>((z) => easeZoom(z, 4, 1 / 10), 1);
  near(fine, coarse, 1e-6);
  assert.equal(fine, 4);
  const first = easeZoom(1, 4, 1 / 60);
  assert.ok(first > 1 && first < 4, "eased, not a snap");
  assert.equal(easeZoom(4, 4, 1 / 60), 4);
});
