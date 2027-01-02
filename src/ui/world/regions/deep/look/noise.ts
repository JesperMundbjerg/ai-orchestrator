// The stone's noise: a tiling 64-cubed volume, each point its height (alpha) and its slope (rgb), three
// octaves deep, so one read of it gives a bump and its normal. The volume's own mip levels take out
// whatever is finer than a pixel: no shimmer. Filled in slices, off the frame's back. `fillNoise` is pure.
import { Data3DTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType } from "three";

export const SIZE = 64;
/** Cells across the volume at each octave, and its share. */
const OCTAVES = [[4, 1], [8, 0.5], [16, 0.27]] as const;
/** The slope is stored divided by this (per unit of the volume), the height times 0.5 about 0.5. */
export const SLOPE = 14;

const random = (x: number, y: number, z: number, salt: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2246822519) ^ Math.imul(salt, 3266489917);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
// Gradients: the cube's twelve edges, seeded per lattice point.
const EDGE = [[1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1]] as const;
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10), slope = (t: number) => 30 * t * t * (t * (t - 2) + 1);

/** Writes layers [from, to) of the volume: RGBA bytes, slope and height, tiling on every side. */
export function fillNoise(data: Uint8Array, from: number, to: number): void {
  const edges = OCTAVES.map(([cells], salt) => {
    const e = new Uint8Array(cells ** 3);
    for (let z = 0; z < cells; z++) for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) e[(z * cells + y) * cells + x] = Math.floor(random(x, y, z, salt + 11) * 12);
    return e;
  });
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255)));
  for (let k = from; k < to; k++) for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
    let h = 0, gx = 0, gy = 0, gz = 0;
    for (let o = 0; o < OCTAVES.length; o++) {
      const [cells, share] = OCTAVES[o]!, e = edges[o]!, wrap = cells - 1;
      const px = (i + 0.5) / SIZE * cells, py = (j + 0.5) / SIZE * cells, pz = (k + 0.5) / SIZE * cells;
      const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz), fx = px - ix, fy = py - iy, fz = pz - iz;
      const ux = fade(fx), uy = fade(fy), uz = fade(fz), dx = slope(fx), dy = slope(fy), dz = slope(fz);
      for (let c = 0; c < 8; c++) {
        const cx = c & 1, cy = (c >> 1) & 1, cz = c >> 2;
        const g = EDGE[e[(((iz + cz) & wrap) * cells + ((iy + cy) & wrap)) * cells + ((ix + cx) & wrap)]!]!;
        const d = g[0] * (fx - cx) + g[1] * (fy - cy) + g[2] * (fz - cz);
        const wx = cx ? ux : 1 - ux, wy = cy ? uy : 1 - uy, wz = cz ? uz : 1 - uz, w = wx * wy * wz;
        h += share * w * d;
        gx += share * cells * (w * g[0] + (cx ? dx : -dx) * wy * wz * d);
        gy += share * cells * (w * g[1] + (cy ? dy : -dy) * wx * wz * d);
        gz += share * cells * (w * g[2] + (cz ? dz : -dz) * wx * wy * d);
      }
    }
    const at = ((k * SIZE + j) * SIZE + i) * 4;
    data[at] = byte(gx / SLOPE); data[at + 1] = byte(gy / SLOPE); data[at + 2] = byte(gz / SLOPE); data[at + 3] = byte(h);
  }
}

/** The volume as a texture, empty until filled: 1.2 MB on the GPU with its mips. */
export function noiseTexture(): Data3DTexture {
  const t = new Data3DTexture(new Uint8Array(SIZE ** 3 * 4).fill(128), SIZE, SIZE, SIZE);
  t.format = RGBAFormat; t.type = UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
  t.magFilter = LinearFilter; t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  return t;
}

/** Fills the texture a few layers at a time, letting frames through between, then marks it for upload. */
export async function growNoise(t: Data3DTexture): Promise<void> {
  const data = t.image.data as Uint8Array;
  for (let k = 0; k < SIZE; k += 4) {
    fillNoise(data, k, k + 4);
    await new Promise((r) => setTimeout(r, 0));
  }
  t.needsUpdate = true;
}
