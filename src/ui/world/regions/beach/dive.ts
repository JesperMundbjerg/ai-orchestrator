// Diving in the beach sea: where the eagle may go below the water and how deep. Pure (no three.js,
// React or clock). The reef's drawing (Reef.tsx) registers its dive site while it is mounted;
// Player.tsx asks `diveFloor` each frame, and gets null anywhere else (every other lake, and the
// beach sea while the beach is not loaded), so there the eagle keeps to the water's surface as before.
import type { Rect } from "../../building.ts";
import { ground } from "../../wilds/land.ts";

/** A disc of sea the eagle may dive in: its middle, its radius and the water's level there. */
export interface DiveSite { x: number; z: number; reach: number; water: number }

/** How far above the seabed the eagle's floor stays (Player adds its eye height on top). */
export const DIVE_MARGIN = 0.45;
/** Over this many metres inside the site's rim the depth allowed falls to nothing, so leaving it never pops the eagle up. */
export const DIVE_EDGE = 10;
/** How far beyond the reef's own radius the site reaches. */
export const SITE_BEYOND = 25;
/** The reef wakes (is drawn and ticks) once the eye is this close above the surface over the site. */
export const SURFACE_BAND = 1;
/** Over the site this close above the water (the eagle resting on the surface), the reef's shaders are compiled once, ahead of a dive; nothing is drawn. */
export const WARM_BAND = 4;

/** The site registered by the mounted reef, or null. Player reads it through `diveFloor`. */
export const dive: { site: DiveSite | null } = { site: null };

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Whether (x, z) lies inside the site's disc. */
export const inSite = (site: DiveSite, x: number, z: number) => (x - site.x) ** 2 + (z - site.z) ** 2 < site.reach * site.reach;

/**
 * The lowest the eagle may go at (x, z) in this site, given the seabed there: DIVE_MARGIN above the
 * seabed, easing up to the surface over DIVE_EDGE at the rim; null outside the disc or where that
 * would not be below the water (shallows, the shore), so the usual floor applies there. It meets the
 * usual floor (the water's surface) wherever it turns null, so crossing that line never jumps.
 */
export function floorIn(site: DiveSite, x: number, z: number, seabed: number): number | null {
  if (!inSite(site, x, z)) return null;
  const rim = site.reach - Math.hypot(x - site.x, z - site.z);
  const deepest = seabed + DIVE_MARGIN;
  const floor = site.water - (site.water - deepest) * smooth(rim / DIVE_EDGE);
  return floor < site.water - 1e-6 ? floor : null;
}

/** The eagle's floor at (x, z) in the registered beach sea, or null anywhere else. */
export function diveFloor(x: number, z: number, office: Rect): number | null {
  const site = dive.site;
  if (!site || !inSite(site, x, z)) return null;
  return floorIn(site, x, z, ground(x, z, office));
}

/** Whether the reef must be drawn and ticked for an eye at (x, y, z): inside the site, below the surface or just above it. */
export const awake = (site: DiveSite, x: number, y: number, z: number) => inSite(site, x, z) && y < site.water + SURFACE_BAND;
/** Whether the reef should have its shaders ready for an eye at (x, y, z): over the site, near the water. */
export const nearing = (site: DiveSite, x: number, y: number, z: number) => inSite(site, x, z) && y < site.water + WARM_BAND;
/** Whether an eye at (x, y, z) is under the water of the site (the underwater view). */
export const submerged = (site: DiveSite, x: number, y: number, z: number) => inSite(site, x, z) && y < site.water;

/**
 * The underwater fog for an eye this far below the surface: its colour (linear RGB, written into
 * `out`) darkens and the view shortens with depth. Returns `out`.
 */
export function waterFog(depth: number, out: { r: number; g: number; b: number; near: number; far: number }) {
  const d = smooth(Math.max(0, depth) / 12);
  out.r = 0.014 - 0.008 * d; out.g = 0.17 - 0.08 * d; out.b = 0.23 - 0.09 * d;
  out.near = 1.2;
  out.far = 34 - 10 * d;
  return out;
}
