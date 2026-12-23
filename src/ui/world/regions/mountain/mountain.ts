// The ski mountain: a fixed massif north-west of the front door, added to the wilds heightfield.
// Pure and allocation-free on the hot path (height/colour are called per vertex, per skier).

/** The highest summit; the lift's top station sits just below it. */
export const SUMMIT = { x: -270, z: 520 };
/** Lift stations (plan positions) and the piste's centreline from the top down to the queue. */
export const BOTTOM = { x: -138, z: 200 };
export const TOP = { x: -244, z: 456 };
/** The massif's footprint; outside it the mountain adds exactly nothing. */
export const MASSIF = { minX: -680, maxX: -15, minZ: 150, maxZ: 960 };
export const PISTE_HALF_WIDTH = 19;

// Concave cones (x, z, height, radius), joined by a smooth max: distinct peaks with saddles.
const PEAKS = [
  [-270, 520, 150, 380],
  [-112, 650, 116, 170],
  [-485, 515, 134, 205],
  [-345, 700, 128, 250],
  [-575, 690, 104, 170],
] as const;
/** The meadow under the massif is raised to this, so no lake sits on the mountain or its base. */
const FOOT = 1.2;
/** The flattened base area's height. */
export const APRON_Y = 3.2;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
export const between = (a: number, b: number, v: number) => smooth((v - a) / (b - a));
function hash(x: number, z: number, salt: number): number {
  let h = Math.imul(x, 668265263) ^ Math.imul(z, 374761393) ^ Math.imul(salt + 0x5ca1, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, z: number, salt: number): number {
  const ix = Math.floor(x), iz = Math.floor(z), u = smooth(x - ix), v = smooth(z - iz);
  const a = hash(ix, iz, salt), b = hash(ix + 1, iz, salt), c = hash(ix, iz + 1, salt), d = hash(ix + 1, iz + 1, salt);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const ridged = (x: number, z: number, salt: number) => 1 - Math.abs(2 * noise(x, z, salt) - 1);

// The piste: a Catmull-Rom centreline sampled every ~2 m (top to bottom), shared by terrain and skiers.
const RUN_POINTS: [number, number][] = [
  [-236, 448], [-218, 438], [-196, 420], [-180, 396], [-170, 368], [-162, 338], [-150, 310],
  [-134, 284], [-120, 258], [-112, 234], [-114, 214], [-124, 200], [-138, 192], [-150, 190],
];
function sampleRun(): Float64Array {
  const out: number[] = [];
  const p = (i: number) => RUN_POINTS[Math.max(0, Math.min(RUN_POINTS.length - 1, i))]!;
  for (let i = 0; i < RUN_POINTS.length - 1; i++) {
    const [a, b, c, d] = [p(i - 1), p(i), p(i + 1), p(i + 2)];
    const steps = Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / 2);
    for (let s = 0; s < steps; s++) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      for (const k of [0, 1]) out.push(0.5 * (2 * b[k]! + (-a[k]! + c[k]!) * t + (2 * a[k]! - 5 * b[k]! + 4 * c[k]! - d[k]!) * t2 + (-a[k]! + 3 * b[k]! - 3 * c[k]! + d[k]!) * t3));
    }
  }
  const last = RUN_POINTS.at(-1)!;
  out.push(last[0], last[1]);
  return new Float64Array(out);
}
/** x,z pairs along the piste centreline, top to bottom. */
export const RUN = sampleRun();
/** Cumulative plan length at each RUN sample. */
export const RUN_LENGTHS = (() => {
  const out = new Float64Array(RUN.length / 2);
  for (let i = 1; i < out.length; i++) out[i] = out[i - 1]! + Math.hypot(RUN[i * 2]! - RUN[i * 2 - 2]!, RUN[i * 2 + 1]! - RUN[i * 2 - 1]!);
  return out;
})();
export const RUN_LENGTH = RUN_LENGTHS[RUN_LENGTHS.length - 1]!;
// Runs of 12 samples with padded boxes: most height samples on the massif skip the piste entirely.
const GROUP = 12, REACH = PISTE_HALF_WIDTH + 12;
const GROUPS = (() => {
  const out: number[] = [];
  for (let g = 0; g < RUN.length / 2 - 1; g += GROUP) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = g; i <= Math.min(g + GROUP, RUN.length / 2 - 1); i++) {
      minX = Math.min(minX, RUN[i * 2]!); maxX = Math.max(maxX, RUN[i * 2]!); minZ = Math.min(minZ, RUN[i * 2 + 1]!); maxZ = Math.max(maxZ, RUN[i * 2 + 1]!);
    }
    out.push(minX - REACH, maxX + REACH, minZ - REACH, maxZ + REACH);
  }
  return new Float64Array(out);
})();

/** Which side of the centreline the last `runDistance` was on: 1 right (going down) or out of reach, -1 left. Set anew by every call. */
let side = 1;
/** Plan distance to the piste centreline; Infinity when clearly beyond its reach. */
export function runDistance(x: number, z: number): number {
  let best = Infinity;
  side = 1;
  for (let g = 0; g < GROUPS.length; g += 4) {
    if (x < GROUPS[g]! || x > GROUPS[g + 1]! || z < GROUPS[g + 2]! || z > GROUPS[g + 3]!) continue;
    const first = (g / 4) * GROUP, last = Math.min(first + GROUP, RUN.length / 2 - 1);
    for (let i = first * 2; i < last * 2; i += 2) {
      const ax = RUN[i]!, az = RUN[i + 1]!, dx = RUN[i + 2]! - ax, dz = RUN[i + 3]! - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      const ex = ax + dx * t - x, ez = az + dz * t - z, d = ex * ex + ez * ez;
      if (d < best) { best = d; side = ex * dz - ez * dx < 0 ? -1 : 1; }
    }
  }
  return Math.sqrt(best);
}
/** Metres across the run from its centreline, positive on the right going down; Infinity when clearly beyond its reach. */
export const acrossRun = (x: number, z: number) => { const d = runDistance(x, z); return d * side; };
// The off-piste: a gap in the groomed run's right side (going down; the pair's side, away from the
// lift and the skiers) opens onto rough, ungroomed snow with trees, rocks and stumps (offPiste.ts),
// and funnels back in lower down. In the run's own frame (u metres down the centreline, s metres
// right of it): from OFF_IN to OFF_OPEN the outer side moves out to OFF_WIDE beyond the groomed
// band, and from OFF_CLOSE to OFF_OUT back in to it.
/** The groomed band's right side, metres right of the centreline (steer.LIMIT). */
export const BAND = PISTE_HALF_WIDTH - 1.5;
export const OFF_IN = 62, OFF_OPEN = 78, OFF_CLOSE = 130, OFF_OUT = 190, OFF_WIDE = 40;
/** The off-piste's outer side at u, metres right of the centreline: the band's right side where it is shut. */
export const outerAt = (u: number) => BAND + OFF_WIDE * between(OFF_IN, OFF_OPEN, u) * (1 - between(OFF_CLOSE, OFF_OUT, u));
/** The off-piste's snow fades in over SOFT metres beyond the groomed band, and out SOFT beyond its outer side. */
const SOFT = 4;
// The centreline samples the off-piste lies beside, and a box round it all: most points skip it.
const OFF_FIRST = RUN_LENGTHS.findIndex((l) => l >= OFF_IN - 20), OFF_LAST = RUN_LENGTHS.findIndex((l) => l >= OFF_OUT + 20);
const OFF_BOX = (() => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = OFF_FIRST; i <= OFF_LAST; i++) {
    const r = BAND + OFF_WIDE + SOFT + 2;
    minX = Math.min(minX, RUN[i * 2]! - r); maxX = Math.max(maxX, RUN[i * 2]! + r); minZ = Math.min(minZ, RUN[i * 2 + 1]! - r); maxZ = Math.max(maxZ, RUN[i * 2 + 1]! + r);
  }
  return [minX, maxX, minZ, maxZ] as const;
})();
/**
 * 1 on the off-piste's snow, fading to 0 at its sides; 0 on the groomed run and everywhere else.
 * (u, s) is the nearest point of the centreline, which is the run's frame wherever the bend's
 * radius is wider than the off-piste (it is, at least 110 m).
 */
export function offPisteWeight(x: number, z: number): number {
  if (x < OFF_BOX[0] || x > OFF_BOX[1] || z < OFF_BOX[2] || z > OFF_BOX[3]) return 0;
  let best = Infinity, u = 0, s = 0;
  for (let i = OFF_FIRST; i < OFF_LAST; i++) {
    const ax = RUN[i * 2]!, az = RUN[i * 2 + 1]!, dx = RUN[i * 2 + 2]! - ax, dz = RUN[i * 2 + 3]! - az, l = Math.hypot(dx, dz) || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (l * l)));
    const ex = x - ax - dx * t, ez = z - az - dz * t, d = ex * ex + ez * ez;
    if (d < best) { best = d; u = RUN_LENGTHS[i]! + t * l; s = (ex * -dz + ez * dx) / l; }
  }
  const outer = outerAt(u);
  if (outer - BAND < SOFT) return 0;
  return between(BAND, BAND + SOFT, s) * (1 - between(outer, outer + SOFT, s));
}
/** The off-piste's bumps: up and down by MOGUL metres over a few metres, never steep enough to make a hollow on its slope. */
const MOGUL = 0.5;

/** 1 on the groomed piste, fading to 0 just beyond its edge. */
export const pisteWeight = (x: number, z: number) => 1 - between(PISTE_HALF_WIDTH - 5, PISTE_HALF_WIDTH + 5, runDistance(x, z));

/** Plan distance to the lift line (station to station). */
export function liftDistance(x: number, z: number): number {
  const dx = TOP.x - BOTTOM.x, dz = TOP.z - BOTTOM.z;
  const t = Math.max(-0.08, Math.min(1.06, ((x - BOTTOM.x) * dx + (z - BOTTOM.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(BOTTOM.x + dx * t - x, BOTTOM.z + dz * t - z);
}
/** The flattened, snow-covered base area round the bottom station and the end of the run. */
export const apronWeight = (x: number, z: number) => 1 - between(14, 34, Math.hypot(x - BOTTOM.x - 6, z - BOTTOM.z - 2));

/** Smooth maximum that vanishes with its arguments, so the footprint stays compact. */
function smax(a: number, b: number, k: number): number {
  const m = Math.max(a, b), h = Math.max(k - Math.abs(a - b), 0) / k;
  return m + h * h * k * 0.25 * Math.min(1, m / k);
}
/** The massif's own height above the meadow, before the base area is levelled; 0 outside it. */
export function rise(x: number, z: number): number {
  if (x <= MASSIF.minX || x >= MASSIF.maxX || z <= MASSIF.minZ || z >= MASSIF.maxZ) return 0;
  let h = 0;
  for (const [px, pz, ph, pr] of PEAKS) {
    const u = Math.hypot(x - px, z - pz) / pr;
    if (u < 1) h = smax(h, ph * (1 - u) ** 1.55, 30);
  }
  // Keep the walking line north from the door, and everything east of it, untouched.
  h *= between(MASSIF.maxX, MASSIF.maxX - 55, x) * between(MASSIF.minZ, MASSIF.minZ + 40, z);
  if (h <= 0) return 0;
  const e = Math.min(1, h / 150);
  // Domain-warped ridges and gullies, finer ribs and grain, all muted on the groomed piste.
  const wx = x + (noise(x / 140, z / 140, 31) - 0.5) * 90, wz = z + (noise(x / 140, z / 140, 37) - 0.5) * 90;
  const ridges = ridged(wx / 95, wz / 95, 3) - 0.55;
  const ribs = ridged(x / 36, z / 36, 7) - 0.5;
  const grain = noise(x / 15, z / 15, 11) - 0.5;
  const calm = 1 - 0.85 * pisteWeight(x, z), rough = offPisteWeight(x, z);
  const bumps = rough > 0 ? (noise(x / 7, z / 7, 53) - 0.5) * 2 * MOGUL * rough : 0;
  return Math.max(0, h + (ridges * 26 * e ** 0.7 + ribs * 6 * e + grain * 2.4 * e) * calm + bumps);
}
/** The whole wilds height where the mountain stands, given the meadow's height `meadow` there. */
export function onMountain(x: number, z: number, meadow: number): number {
  const h = rise(x, z);
  // The meadow in front of the base area is dry too, so the queue doesn't look out over a lake.
  const base = 1 - between(70, 110, Math.hypot(x - BOTTOM.x, z - BOTTOM.z));
  if (h <= 0 && base <= 0) return meadow;
  const dry = Math.max(between(0, 5, h), base);
  const raised = meadow + Math.max(0, FOOT - meadow) * dry + h;
  const apron = apronWeight(x, z);
  return apron > 0 ? raised + (APRON_Y - raised) * apron : raised;
}

/** 0 (bare meadow) to 1 (deep snow): by height, with a ragged line; always on the piste and apron. */
export function snowWeight(x: number, z: number, y: number): number {
  const line = between(14, 30, y + (noise(x / 23, z / 23, 19) - 0.5) * 16);
  return Math.max(line, pisteWeight(x, z), apronWeight(x, z));
}

/**
 * Bare rock where snow can't stick: steep faces and wind-scoured ridge crests; high up, the ridge
 * crests are bare too, dark bands that give the summit its shape from afar. 0 to 1; never on the piste.
 */
function rockOf(x: number, z: number, y: number, steep: number, piste: number): number {
  const crest = between(0.62, 0.8, ridged(x / 41, z / 41, 47)) * between(78, 105, y);
  return (1 - piste) * Math.max(between(0.8, 1.15, steep + (noise(x / 9, z / 9, 23) - 0.5) * 0.4) * between(22, 40, y), crest);
}
/** How bare rock the mountain is drawn at (x, z), height y, `steep` its rise over run: 0 snow or grass, 1 rock. */
export const rockWeight = (x: number, z: number, y: number, steep: number) => rockOf(x, z, y, steep, pisteWeight(x, z));
/**
 * Snow the skis run on: drawn white (snow at least half, rock less than half). Everywhere else
 * (the meadow below the snow line, bare rock) the skis stop at its edge (steer.ts).
 */
export const skiableSnow = (x: number, z: number, y: number, steep: number) => snowMargin(x, z, y, steep) >= 0;
/** How far into the snow the skis run on (x, z) is, in weight: positive on it, 0 at its edge, negative off it. */
export const snowMargin = (x: number, z: number, y: number, steep: number) => Math.min(snowWeight(x, z, y) - 0.5, 0.5 - rockWeight(x, z, y, steep));

/**
 * What lies on the mountain at (x, z), height y, `steep` its rise over run: writes how much snow,
 * bare rock, groomed snow and snowy forest floor (0 to 1 each) and the metres across the run into
 * out[3..7] (wilds/terrainMesh.ts, Ground); the bare ground's colour stays as given. The terrain's shader
 * (wilds/terrain.ts) draws them per pixel: snow and rock change where their weight passes a half, as
 * the skis have it (`skiableSnow`). Returns false (out untouched) off the massif and below its snow.
 */
export function mountainGround(out: number[], x: number, z: number, y: number, steep: number): boolean {
  if (x <= MASSIF.minX || x >= MASSIF.maxX || z <= MASSIF.minZ || z >= MASSIF.maxZ) return false;
  const snow = snowWeight(x, z, y), piste = pisteWeight(x, z);
  if (snow <= 0) return false;
  out[3] = snow;
  out[4] = rockOf(x, z, y, steep, piste);
  out[5] = piste;
  // Snowy forest floor under the pines: darker in clumps, reading as forest belts from afar.
  out[6] = clearOfRuns(x, z) ? (1 - between(40, 95, y)) * between(0.35, 0.6, noise(x / 30, z / 30, 41)) : 0;
  out[7] = acrossRun(x, z);
  return true;
}

/**
 * Trees thin out with height and keep clear of the piste, the lift line and the base area, and of a
 * trail from the front door (at `doorZ`) to the base area, so the mountain is in sight from the door.
 */
export function treeAllowed(x: number, z: number, y: number, chance: number, doorZ: number): boolean {
  const tx = BOTTOM.x, tz = BOTTOM.z - doorZ, t = Math.max(0, Math.min(1, (x * tx + (z - doorZ) * tz) / (tx * tx + tz * tz)));
  if (Math.hypot(x - tx * t, z - doorZ - tz * t) < 7 + 22 * t) return false;
  if (x <= MASSIF.minX || x >= MASSIF.maxX || z <= MASSIF.minZ || z >= MASSIF.maxZ) return true;
  if (!clearOfRuns(x, z)) return false;
  return chance < 1 - between(40, 95, y);
}
/**
 * Away from the piste, the lift line, the base area and the off-piste (where rocks and trees may
 * stand; the off-piste has its own, the eagle's obstacles, in offPiste.ts).
 */
export const clearOfRuns = (x: number, z: number) => runDistance(x, z) >= PISTE_HALF_WIDTH + 3 && liftDistance(x, z) >= 9 && apronWeight(x, z) <= 0 && offPisteWeight(x, z) <= 0;
