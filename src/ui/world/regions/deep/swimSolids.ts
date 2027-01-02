// What stands in the water besides the rock: a world's own pillars, houses and wrecks. Its drawing
// adds them while it is mounted, and swimming and the camera (swim.ts) slide along them as along the
// walls. Pure: world metres, no three.js. docs/UNDERWATER.md, "Solid things".
import { EDGE, MOUTHS, rim } from "./network.ts";

export interface Solid {
  /** Everything of it lies inside: x0, y0, z0, x1, y1, z1. */
  box: readonly [number, number, number, number, number, number];
  /** Metres to its surface: positive in the water, negative inside it. Never more than the truth; asked only in the box and `NEAR` round it. */
  distance(x: number, y: number, z: number): number;
}
/** Nearer its box than this a solid is asked itself; further off the way to the box will do. More than the animal's own room and its feelers. */
const NEAR = 3;
/** The rocks round the mouths are always there. */
const all: Solid[] = MOUTHS.map((m) => ({ box: [m.x - m.r - EDGE, m.bed - 2, m.z - m.r - EDGE, m.x + m.r + EDGE, m.bed + 3.5, m.z + m.r + EDGE], distance: (x, y, z) => rim(m, x, y, z) }));

/** Puts a solid in the water; what it returns takes it out again (call it on unmount). */
export function addSolid(s: Solid): () => void {
  all.push(s);
  return () => { const i = all.indexOf(s); if (i >= 0) all.splice(i, 1); };
}

/** Metres of free water to the nearest solid, at most. */
export function solidsAt(x: number, y: number, z: number): number {
  let d = Infinity;
  for (const s of all) {
    const b = s.box, dx = Math.max(b[0] - x, 0, x - b[3]), dy = Math.max(b[1] - y, 0, y - b[4]), dz = Math.max(b[2] - z, 0, z - b[5]);
    const out = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (out < d) d = out > NEAR ? out : Math.min(d, s.distance(x, y, z));
  }
  return d;
}

export interface Capsule { a: readonly [number, number, number]; b: readonly [number, number, number]; r: number }
/** One solid of round bars (pillars, branches, arches), each from `a` to `b`. Give what stands together as one solid: each bar in it is asked in turn. */
export function capsules(bars: readonly Capsule[]): Solid {
  const side = (k: 0 | 1 | 2, s: 1 | -1) => s * Math.max(...bars.map((c) => Math.max(s * c.a[k], s * c.b[k]) + c.r));
  return {
    box: [side(0, -1), side(1, -1), side(2, -1), side(0, 1), side(1, 1), side(2, 1)],
    distance(x, y, z) {
      let d = Infinity;
      for (const { a, b, r } of bars) {
        const ax = x - a[0], ay = y - a[1], az = z - a[2], bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
        const t = Math.max(0, Math.min(1, (ax * bx + ay * by + az * bz) / (bx * bx + by * by + bz * bz || 1)));
        const px = ax - bx * t, py = ay - by * t, pz = az - bz * t;
        d = Math.min(d, Math.sqrt(px * px + py * py + pz * pz) - r);
      }
      return d;
    },
  };
}
