// The founder's dive gear (models/divegear.glb, made by scripts/blender/divegear.py): when it is
// worn, how it goes on and comes off, where the live hose runs and where the regulator's bubbles go.
// Pure: no three.js, no React, no clock; everything writes into caller-owned objects, so a frame
// allocates nothing. diveGearMesh.ts draws what this says.
//
// The gear is worn only under the beach sea (Player's `under`: dived below its surface over the
// reef's dive site, regions/beach/dive.ts). It goes on over WEAR_ON_S as the animal goes under and
// comes off over WEAR_OFF_S at the surface, each piece growing from (or shrinking into) its own
// place on the animal: the mask onto the face from just in front of it, the tank down onto the back.
// It never appears or lingers anywhere else.

/** Seconds to put the gear on as the animal goes under, and to take it off at the surface. */
export const WEAR_ON_S = 0.35, WEAR_OFF_S = 0.28;

/** Moves the worn weight (0 off, 1 on) on by `seconds`: towards 1 while under, towards 0 otherwise, at a steady rate. */
export function stepWear(worn: number, under: boolean, seconds: number): number {
  const dt = Math.max(0, Math.min(0.25, seconds));
  return under ? Math.min(1, worn + dt / WEAR_ON_S) : Math.max(0, worn - dt / WEAR_OFF_S);
}

/** How a piece looks at a worn weight: drawn at all, its size (1 worn) and how far it still has to travel to its place (0 worn), in its animal's units. */
export interface Fit { shown: boolean; scale: number; travel: number }
export const fit = (): Fit => ({ shown: false, scale: 0, travel: 0 });

/** Below this the gear is not drawn at all. */
export const SHOWN_FROM = 0.001;
/** The mask comes from this far in front of the face, the tank from this far above the back (the animal's units, the eagle's head 1). */
export const MASK_TRAVEL = 0.05, TANK_TRAVEL = 0.07;

/** Ease out: quick at first, settling into place (no overshoot: the mask never passes into the face). */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** The mask at a worn weight, into `out`: from 55 % of its size just in front of the face, to its place. */
export function maskFit(worn: number, out: Fit = fit()): Fit {
  const e = easeOut(Math.max(0, Math.min(1, worn)));
  out.shown = worn > SHOWN_FROM;
  out.scale = 0.55 + 0.45 * e;
  out.travel = (1 - e) * MASK_TRAVEL;
  return out;
}

/** The tank at a worn weight, into `out`: from 40 % of its size a little above the back, down onto it. */
export function tankFit(worn: number, out: Fit = fit()): Fit {
  const e = easeOut(Math.max(0, Math.min(1, worn)));
  out.shown = worn > SHOWN_FROM;
  out.scale = 0.4 + 0.6 * e;
  out.travel = (1 - e) * TANK_TRAVEL;
  return out;
}

/** Each animal's gear size against the eagle's (the butterfly's head is smaller), for how far a piece travels as it goes on. */
export const GEAR_SIZE = { eagle: 1, butterfly: 0.42 } as const;

/** Within this many metres of the dive site's rim (or once under) the gear's model is fetched, ahead of the dive. */
export const LOAD_NEAR = 40;
/** Whether to fetch the model now: under already, or within LOAD_NEAR of a registered dive site (beach mounted). */
export function wantGear(under: boolean, site: { x: number; z: number; reach: number } | null, x: number, z: number): boolean {
  if (under) return true;
  if (!site) return false;
  return Math.hypot(x - site.x, z - site.z) < site.reach + LOAD_NEAR;
}

/**
 * Whether the gear is wanted now: the founder under the beach sea (Player's `under`, which follows
 * the camera's eye, riding above the animal) and the animal's own head below its water. So it comes
 * off as the head breaks the surface (not with the camera, later, with the animal already in the
 * air) and goes on as the head goes in. With no site known, `under` alone.
 */
export function wet(under: boolean, water: number | null, headY: number): boolean {
  return under && (water === null || headY < water);
}

// ------------------------------------------------------------------ the live hose

export interface P3 { x: number; y: number; z: number }

/**
 * A point on the hose at t (0 at the regulator, 1 at the first stage), into `out`: a Catmull-Rom
 * curve through its four points (two carried by the head, two by the body), so it bends with the
 * neck and always meets both fittings. The ends run straight on out of their fittings.
 */
export function hosePoint(points: readonly [P3, P3, P3, P3], t: number, out: P3): P3 {
  const u = Math.max(0, Math.min(1, t)) * 3;
  const i = Math.min(2, Math.floor(u)), f = u - i;
  const p1 = points[i]!, p2 = points[i + 1]!;
  const p0 = i > 0 ? points[i - 1]! : null, p3 = i < 2 ? points[i + 2]! : null;
  for (const k of ["x", "y", "z"] as const) {
    const a = p0 ? p0[k] : 2 * p1[k] - p2[k], d = p3 ? p3[k] : 2 * p2[k] - p1[k];
    const b = p1[k], c = p2[k];
    out[k] = 0.5 * (2 * b + (-a + c) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (-a + 3 * b - 3 * c + d) * f * f * f);
  }
  return out;
}

// ------------------------------------------------------------------ the regulator's bubbles

/** Bubbles alive at once (one instanced draw): about two breaths' worth, the slots going round oldest first. */
export const BUBBLES = 176;
/** One breath: breathing in (no bubbles), then out through the regulator's exhaust tee. */
export const BREATH_S = 4.2, EXHALE_S = 1.5;
/**
 * Puffs per breath out, about every 0.1 s through the exhale: each sends from each of the tee's two ports a lead bubble (now and then
 * a big one) and up to two small ones after it, so about 28 a port, 56 a breath, the first puffs the fullest.
 */
export const PER_BREATH = 14;
/** How fast an exhaust bubble leaves its port, sideways and forward (m/s, the animal's own size 1), and how fast that dies away in the water (1/s). */
export const EXHAUST_SPEED = 0.3, EXHAUST_DRAG = 2.2;
/** The longest a bubble lives (seconds) if it has not reached the surface by then. */
export const BUBBLE_LIFE_S = 7;
/** Bubbles shrink away over this last stretch below the surface (metres), and are gone at it. */
export const POP_BAND = 0.06;

/** Whether this moment of the breath is breathing out. */
export const exhaling = (seconds: number) => ((seconds % BREATH_S) + BREATH_S) % BREATH_S > BREATH_S - EXHALE_S;

/** How far through the breath out this moment is (0 as it begins, 1 as it ends; 0 while breathing in). */
export const exhaleProgress = (seconds: number) => {
  const t = ((seconds % BREATH_S) + BREATH_S) % BREATH_S - (BREATH_S - EXHALE_S);
  return t <= 0 ? 0 : Math.min(1, t / EXHALE_S);
};

/** A fixed pseudo-random 0..1 for an integer, the same every run. */
export const rnd = (n: number) => { const s = Math.sin(n * 91.7 + 47.3) * 43758.5453; return s - Math.floor(s); };

/** How many bubbles a puff sends from one port: the lead and up to two small ones after it (1 to 3). */
export const puffCount = (puff: number, port: number) => 1 + Math.min(2, Math.floor(rnd(puff * 2 + port + 61) * 3));

/** One bubble of a puff: its radius (m, the animal's size 1), seed, push speed (m/s, size 1) and where it starts, off the port by a few mm (size 1). */
export interface Born { size: number; seed: number; speed: number; dx: number; dy: number; dz: number }
export const born = (): Born => ({ size: 0, seed: 0, speed: 0, dx: 0, dy: 0, dz: 0 });

/**
 * Bubble `j` (0 the lead) of puff number `puff` from `port`, at `progress` through the breath out, into `out`. The lead is mostly a
 * small bubble and one in five a big one (the mushrooms); the ones after it are small. The first puffs of a breath are the fullest
 * and it tapers as the lungs empty (a quarter bigger at the start, a third smaller at the end).
 */
export function puffBubble(puff: number, port: number, j: number, progress: number, out: Born = born()): Born {
  const n = puff * 7 + port * 3 + j * 13, e = 1.25 - 0.45 * Math.max(0, Math.min(1, progress));
  const big = j === 0 && rnd(n + 23) > 0.8;
  out.size = e * (big ? 0.014 + 0.01 * rnd(n + 29) : j === 0 ? 0.005 + 0.007 * rnd(n + 3) : 0.002 + 0.003 * rnd(n + 3));
  out.seed = rnd(n + 17);
  out.speed = EXHAUST_SPEED * (j === 0 ? 0.6 + 0.8 * rnd(n + 41) : 0.35 + 0.65 * rnd(n + 41));
  const spread = j === 0 ? 0 : 0.004;
  out.dx = (rnd(n + 51) - 0.5) * 2 * spread; out.dy = (rnd(n + 53) - 0.5) * 2 * spread; out.dz = (rnd(n + 57) - 0.5) * 2 * spread;
  return out;
}

/** A column-major 4 × 4 matrix (three.js's `elements`), for the one point the bubbles are born at. */
export type Mat4 = ArrayLike<number>;

/** `p` carried by the matrix `m`, into `out`: where a point of the model's rest frame is in the world. */
export function carry(m: Mat4, p: P3, out: P3): P3 {
  const x = p.x, y = p.y, z = p.z;
  out.x = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  out.y = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  out.z = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  return out;
}

/**
 * Which way a bubble leaves each of the tee's two ports, in the model's rest frame, into `out`
 * (unit vectors): out to its own side and forward, away from the face (from the mouthpiece's bite
 * towards where it leaves the housing), so the bubbles clear the beak and the mask rather than
 * climbing through them. Real exhaust tees do the same.
 */
export function exhaustPush(ports: readonly [P3, P3], leaves: P3, bite: P3, out: [P3, P3]): [P3, P3] {
  const mid = { x: (ports[0].x + ports[1].x) / 2, y: (ports[0].y + ports[1].y) / 2, z: (ports[0].z + ports[1].z) / 2 };
  let fx = leaves.x - bite.x, fz = leaves.z - bite.z;
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl; fz /= fl;
  for (let k = 0; k < 2; k++) {
    const a = ports[k]!;
    // Sideways: from the tee's middle out along the port's side (level), then forward.
    let sx = a.x - mid.x, sz = a.z - mid.z;
    const sl = Math.hypot(sx, sz) || 1;
    sx /= sl; sz /= sl;
    let x = 0.6 * sx + 0.8 * fx, z = 0.6 * sz + 0.8 * fz;
    const l = Math.hypot(x, z) || 1;
    x /= l; z /= l;
    out[k]!.x = x; out[k]!.y = 0; out[k]!.z = z;
  }
  return out;
}

/**
 * Where a bubble is `age` seconds after leaving the exhaust at (x0, y0, z0), and its radius, into
 * `out` (w the radius, 0 once gone): it rises at a speed that grows with its size (and a little as
 * it rises and swells), wobbling sideways in a small spiral, swelling as the pressure drops, and
 * shrinks away in the last POP_BAND below the water's surface `water`, gone at it. It leaves its
 * port with a sideways push (vx, vz, m/s) that the water soon takes away (EXHAUST_DRAG).
 */
export function bubbleAt(x0: number, y0: number, z0: number, size: number, seed: number, age: number, water: number, out: P3 & { w: number }, vx = 0, vz = 0): P3 & { w: number } {
  const rise = (0.32 + 9 * size) * age + 0.05 * age * age;
  const spin = seed * 6.283 + age * (5 + 3 * seed);
  const wobble = Math.min(1, age * 3) * (0.012 + 0.6 * size);
  const push = age > 0 ? (1 - Math.exp(-age * EXHAUST_DRAG)) / EXHAUST_DRAG : 0;
  out.x = x0 + vx * push + Math.cos(spin) * wobble;
  out.y = Math.min(y0 + rise, water);
  out.z = z0 + vz * push + Math.sin(spin) * wobble;
  // Bigger bubbles swell faster as the pressure drops (up to 1.6 ×), and each is born small and mushrooms to its size over its first 0.2 s.
  const swell = Math.min(1.6, 1 + (0.08 + 6 * size) * rise);
  const bloom = age >= 0.2 ? 1 : 0.35 + 0.65 * Math.sin((Math.max(0, age) / 0.2) * Math.PI / 2);
  const below = water - out.y;
  const pop = below >= POP_BAND ? 1 : Math.max(0, below / POP_BAND);
  const fade = age >= BUBBLE_LIFE_S ? 0 : Math.min(1, (BUBBLE_LIFE_S - age) / 0.5);
  out.w = age < 0 ? 0 : size * swell * bloom * pop * fade;
  return out;
}

// ------------------------------------------------------------------ cost

/**
 * What the gear adds when worn (models/divegear.glb's pieces for one animal, plus the live hose and
 * the bubbles): the mask (its glass and its frame, skirt, strap and regulator: two calls), the tank
 * and harness (one), the hose (one) and the bubbles (one, instanced). Nothing at all when off.
 */
export const HOSE_SEGMENTS = 22, HOSE_SIDES = 8;
export const DIVE_GEAR_BUDGET = { calls: 5, triangles: 12_000 + HOSE_SEGMENTS * HOSE_SIDES * 2 + BUBBLES * 80, glbBytes: 500 * 1024 } as const;
