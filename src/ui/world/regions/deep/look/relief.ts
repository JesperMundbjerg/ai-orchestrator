// The stone's own shape: beds of rock that stand out and fall back, split by joints into blocks, with
// sharp edges. In metres, to add to the caves' distance where the walls are drawn (not where anyone
// swims: it stays within IN and OUT of the smooth wall). Pure; the walls' worker calls it per point.
// The shader's beds (rock.ts) dip the same way, so the colours follow the ledges.

/** It comes at most this far into the water, and goes at most this far into the rock (metres, at `size` 1). */
export const IN = 0.3, OUT = 1.5;
/** The way the beds are stacked: nearly up, dipping a little. rock.ts has the same. */
export const DIP = [0.11, 1, -0.07] as const;

const random = (x: number, y: number, z: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2246822519) ^ 0x51c1;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Flat across a cell, steep at its edges. */
const edge = (t: number, soft: number) => { const u = (t - 0.5) / soft + 0.5; return u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u); };
/** Stone broken into blocks: each point belongs to its nearest seed, whose face lies at its own depth and tilt; `seam` units of blend between. 0 to 1, or a little past. */
function broken(x: number, y: number, z: number, tilt: number, seam: number, salt: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  let sum = 0, all = 0;
  for (let c = k - 1; c <= k + 1; c++) for (let b = j - 1; b <= j + 1; b++) for (let a = i - 1; a <= i + 1; a++) {
    const p = random(a, b, c + salt), q = random(a + 911, b, c + salt), r = random(a, b + 911, c + salt);
    const dx = a + 0.1 + 0.8 * p - x, dy = b + 0.1 + 0.8 * q - y, dz = c + 0.1 + 0.8 * r - z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > 1.6) continue;
    const w = Math.exp(-d / seam), t = (p * 7.3) % 1 - 0.5, u = (q * 7.3) % 1 - 0.5, v = (r * 7.3) % 1 - 0.5;
    sum += w * ((p + q * 3 + r * 5) % 1 + (dx * t + dy * u + dz * v) * tilt); all += w;
  }
  return sum / all;
}
function smooth3(x: number, y: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), f = (t: number) => t * t * (3 - 2 * t), a = f(x - i), b = f(y - j), c = f(z - k);
  const layer = (n: number) => { const p = random(i, j, n), q = random(i + 1, j, n), r = random(i, j + 1, n), s = random(i + 1, j + 1, n); return p + (q - p) * a + (r - p) * b + (p - q - r + s) * a * b; };
  const lo = layer(k);
  return lo + (layer(k + 1) - lo) * c;
}

/**
 * How much further the water reaches at a point of the wall than the smooth wall says: negative where
 * a ledge stands out. `size` scales the whole pattern (a large hall, drawn with larger cells: 2).
 * Needs cells of about 0.5 m times `size` or finer, or the ledges melt.
 */
export function rockRelief(x: number, y: number, z: number, size = 1): number {
  x /= size; y /= size; z /= size;
  const bend = smooth3(x / 7, y / 7, z / 7) * 2.4;
  // In the beds' own frame: blocks wider than they are thick, so their edges run on as ledges.
  const bed = x * DIP[0] + y * DIP[1] + z * DIP[2] + bend, u = x * 0.83 + z * 0.56, v = z * 0.83 - x * 0.56;
  const big = broken(u / 3.1, bed / 1.7, v / 3.1, 0.9, 0.045, 0), thin = broken(u / 1.25, bed / 0.7, v / 1.25, 1.1, 0.08, 5000);
  // Smoother in places, where water has worn it.
  const worn = 0.4 + 0.6 * edge(smooth3(x / 6.1 + 9, y / 6.1, z / 6.1), 0.6);
  const out = -IN + (big * big * 1.7 + thin * 0.42) * worn;
  return Math.max(-IN, Math.min(OUT, out)) * size;
}
