// Once per vertex, in the walls' worker: how much daylight really reaches it past the bends of the
// cave, and how open it lies (a crevice is darker than a bulge). Pure: reads the caves only through
// `distance(x, y, z)`, metres to the nearest wall, positive in the water.
import { lobe, outside, type Opening } from "./daylight.ts";

export type Distance = (x: number, y: number, z: number) => number;

/** Whether, and how nearly, a straight line from a to b stays in the water: 1 clear, 0 blocked, soft between. */
export function clearWay(distance: Distance, ax: number, ay: number, az: number, bx: number, by: number, bz: number, soft = 0.35): number {
  const dx = bx - ax, dy = by - ay, dz = bz - az, far = Math.hypot(dx, dy, dz);
  if (far < 1e-6) return 1;
  let clear = 1, t = 0.5;
  for (let i = 0; i < 48 && t < far; i++) {
    const k = t / far, d = distance(ax + dx * k, ay + dy * k, az + dz * k);
    clear = Math.min(clear, d / (soft * Math.min(t, far - t) + 0.02));
    if (clear <= 0) return 0;
    t += Math.max(0.3, d);
  }
  return Math.min(1, clear);
}

/**
 * Writes `aDeep` (daylight, openness; two numbers a vertex, 0 to 1) for vertices at `points` facing
 * `normals` into the water. Light that a bend hides still arrives weaker, off the walls.
 */
export function bakeDeep(distance: Distance, openings: readonly Opening[], points: ArrayLike<number>, normals: ArrayLike<number>, out = new Float32Array(points.length / 3 * 2)): Float32Array {
  for (let i = 0, n = points.length / 3; i < n; i++) {
    const nx = normals[i * 3]!, ny = normals[i * 3 + 1]!, nz = normals[i * 3 + 2]!;
    const x = points[i * 3]! + nx * 0.15, y = points[i * 3 + 1]! + ny * 0.15, z = points[i * 3 + 2]! + nz * 0.15;
    let day = 0;
    for (const o of openings) {
      const l = lobe(o, x, y, z);
      if (l < 0.004) continue;
      const r = o.radius * 0.5;
      const out = outside(o, x, y, z);
      day += l * (0.25 + 0.75 * (out >= 1 ? 1 : Math.max(out, clearWay(distance, x, y, z, o.at.x - o.dir.x * r, o.at.y - o.dir.y * r, o.at.z - o.dir.z * r))));
    }
    // Openness: how fast the walls draw back along the normal, over three reaches.
    let open = 0;
    for (const [reach, share] of [[0.5, 0.3], [1.3, 0.35], [3, 0.35]] as const) open += share * Math.max(0, Math.min(1, distance(x + nx * reach, y + ny * reach, z + nz * reach) / reach));
    out[i * 2] = openings.length ? Math.min(1, day) : 1;
    out[i * 2 + 1] = 0.08 + 0.92 * open * Math.sqrt(open);
  }
  return out;
}
