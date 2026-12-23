// The land's drawn surface as data: shared vertices, each with the height function's own slope and
// what lies there. Built in the workers for the near chunks (land.ts) and the far meshes
// (regions/far.ts) alike, so both are the same land; terrain.ts draws it. Pure, no three.js.

/** Metres either side a vertex's slope is read over: the near chunks' cell, whoever builds the vertex. */
export const SLOPE_SPAN = 4;
/** Metres either side its lie is read over: hollow (shaded a little) or crest. */
export const LIE_SPAN = 12;
/** Metres across the groomed run that `form`'s third value spans, either side of its centreline. */
export const ACROSS = 32;

/**
 * What the regions write for one vertex (docs/REGIONS.md, Terrain.color): the bare ground's linear
 * RGB, then the snow, rock, groomed snow and forest floor over it (0 to 1), then metres across the run.
 */
export type Ground = [r: number, g: number, b: number, snow: number, rock: number, groomed: number, forest: number, across: number];
export const newGround = (): Ground => [0, 0, 0, 0, 0, 0, 0, 0];

/** 28 bytes a vertex. */
export interface Surface {
  /** x, y, z in metres from the mesh's own corner. */
  positions: Float32Array;
  /** The slope's normal x and z, metres across the run over ACROSS, and how hollow it lies (crest negative); normalised. */
  form: Int16Array;
  /** The bare ground's colour as square roots (dark greens need the steps), and the snow; normalised. */
  colors: Uint8Array;
  /** Rock, groomed snow, forest floor, and one spare; normalised. */
  covers: Uint8Array;
}
export const BYTES_PER_VERTEX = 28;
export const newSurface = (vertices: number): Surface => ({ positions: new Float32Array(vertices * 3), form: new Int16Array(vertices * 4), colors: new Uint8Array(vertices * 4), covers: new Uint8Array(vertices * 4) });
export const buffersOf = (s: Surface): ArrayBuffer[] => [s.positions.buffer, s.form.buffer, s.colors.buffer, s.covers.buffer] as ArrayBuffer[];

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const byte = (v: number) => Math.round(clamp(v, 0, 1) * 255);
const short = (v: number) => Math.round(clamp(v, -1, 1) * 32767);

/**
 * Write vertex `i` at (px, py, pz). `sx`, `sz` are the ground's slopes (rise over run) along x and
 * z; `lie` is how much higher the land LIE_SPAN away is, on average, in metres.
 */
export function putVertex(s: Surface, i: number, px: number, py: number, pz: number, sx: number, sz: number, lie: number, g: Ground): void {
  const n = 1 / Math.sqrt(1 + sx * sx + sz * sz);
  s.positions[i * 3] = px; s.positions[i * 3 + 1] = py; s.positions[i * 3 + 2] = pz;
  s.form[i * 4] = short(-sx * n); s.form[i * 4 + 1] = short(-sz * n); s.form[i * 4 + 2] = short(g[7] / ACROSS); s.form[i * 4 + 3] = short(lie / 6);
  for (let k = 0; k < 3; k++) s.colors[i * 4 + k] = byte(Math.sqrt(Math.max(0, g[k]!)));
  s.colors[i * 4 + 3] = byte(g[3]);
  for (let k = 0; k < 3; k++) s.covers[i * 4 + k] = byte(g[4 + k]!);
}

/** Two triangles a cell, split along the diagonal land.ts's `ground` interpolates over. */
export function gridIndex(nx: number, nz: number, keep: (ix: number, iz: number) => boolean = () => true): Uint16Array {
  const out: number[] = [];
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    if (!keep(ix, iz)) continue;
    const a = iz * (nx + 1) + ix, b = a + 1, c = a + nx + 1, d = c + 1;
    out.push(a, c, b, b, c, d);
  }
  return new Uint16Array(out);
}
