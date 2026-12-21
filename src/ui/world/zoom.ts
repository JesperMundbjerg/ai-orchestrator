// Zooming the camera round the founder's animal (Player.tsx), pure so it is tested without a browser.
// The founder asked (2026-12-21): "zoom in and out should not change the position of the avatar, only
// change distance from camera to avatar". So zoom is a dolly: one number, how many times the usual
// framing distance the camera stands back from the animal along the line it looks at it on (its
// distance and its drop below the sightline scale together, so the animal keeps its place on screen).
// The lens keeps its usual field of view, and nothing here reads or moves the animal.

/** The closest: a third of the usual distance, a close-up. */
export const ZOOM_MIN = 1 / 3;
/** The furthest: about 51 m back for the eagle, enough to take in the whole building (dragged down, from above). */
export const ZOOM_MAX = 16;
/** One + or − key press, as a factor on the distance. */
export const ZOOM_KEY = 1.2;

export const clampZoom = (z: number) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));

/** A zoom by `factor` (over 1 out, under 1 in): the distance times it, so each step feels the same at any distance. */
export const zoomBy = (zoom: number, factor: number) => clampZoom(zoom * factor);

/** A wheel's (or a trackpad pinch's, which arrives with ctrlKey) deltaY as a zoom factor: down (positive) zooms out. */
export const wheelFactor = (deltaY: number, pinch: boolean) => Math.exp(deltaY * (pinch ? 0.01 : 0.0015));

/**
 * An old overview "lift" (0, the usual view, to 1, high over the building), as places in the Areas
 * menu still give it, as a zoom: the same share of the way out on the exponential scale.
 */
export const liftZoom = (lift = 0) => clampZoom(ZOOM_MAX ** Math.max(0, Math.min(1, lift)));

/** The zoom shown this frame easing towards the one asked for, frame-rate independent, along the exponential scale. */
export function easeZoom(shown: number, target: number, seconds: number): number {
  const k = Math.exp(-Math.max(0, seconds) * 12);
  const next = Math.exp(Math.log(target) + (Math.log(shown) - Math.log(target)) * k);
  return Math.abs(Math.log(next / target)) < 1e-3 ? target : next;
}

/** The camera's framing at this zoom, into `out`: the animal's own framing with its distance and drop scaled, its drawn size kept. */
export function dolly<F extends { distance: number; drop: number; scale: number }>(framing: F, zoom: number, out: { distance: number; drop: number; scale: number }) {
  out.distance = framing.distance * zoom;
  out.drop = framing.drop * zoom;
  out.scale = framing.scale;
  return out;
}
