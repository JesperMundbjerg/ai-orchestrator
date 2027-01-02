// The map's own geometry, pure: the land in world metres (x across, z down the map, so -z is up),
// cut into square tiles that are painted once each (paint.ts, in a worker) and then only moved.
import { LINES, WORLDS, type WorldId } from "../regions/deep/network.ts";
import { WORLD } from "../regions/index.ts";
import type { Bounds } from "../regions/types.ts";
import { WATER } from "../wilds/land.ts";

/** What the map shows: the land and the lakes' surface, or the lakes' beds and the caves under the land. */
export type Layer = "over" | "under";

/** A tile's side in pixels. At `level` pixels a metre it spans TILE / level metres. */
export const TILE = 512;
export type Level = 1 | 2 | 4;
export const span = (level: Level) => TILE / level;
export interface Tile { layer: Layer; level: Level; ix: number; iz: number }
export const tileKey = (t: Tile) => `${t.layer}/${t.level}/${t.ix},${t.iz}`;

/** The coarsest tiles that still look sharp at `pixels` device pixels a metre. */
export const levelFor = (pixels: number): Level => (pixels <= 1.15 ? 1 : pixels <= 2.3 ? 2 : 4);

/** Under once the animal itself is below the surface; between the two it stays as it was, so bobbing there never flips the map. */
export const layerAt = (y: number, was: Layer): Layer => (y < WATER - 0.25 ? "under" : y > WATER + 0.1 ? "over" : was);
/** Whole metres under the surface, 0 over it. */
export const depthAt = (y: number) => Math.max(0, Math.round(WATER - y));

/** The turn on the map, radians clockwise from up (-z), of something turned by this quaternion that faces its own -z, as the founder's animal does. */
export const turnOf = (q: { x: number; y: number; z: number; w: number }) => Math.atan2(-2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));

const MARGIN = 24;
const around = (boxes: readonly Bounds[]): Bounds => ({
  minX: Math.min(...boxes.map((b) => b.minX)) - MARGIN, maxX: Math.max(...boxes.map((b) => b.maxX)) + MARGIN,
  minZ: Math.min(...boxes.map((b) => b.minZ)) - MARGIN, maxZ: Math.max(...boxes.map((b) => b.maxZ)) + MARGIN,
});
/** What the large map has to show: every region over the water; every passage and hall under it. */
export const EXTENT: Record<Layer, Bounds> = {
  over: around(WORLD.regions.map((r) => r.bounds)),
  under: around([
    ...LINES.map((l) => ({ minX: l.box[0], maxX: l.box[3], minZ: l.box[2], maxZ: l.box[5] })),
    ...(Object.keys(WORLDS) as WorldId[]).map((id) => { const h = WORLDS[id]; return { minX: h.x - h.reach, maxX: h.x + h.reach, minZ: h.z - h.reach, maxZ: h.z + h.reach }; }),
  ]),
};

/** A view of the map: the world point at its top left corner, and CSS pixels a metre. */
export interface View { x: number; z: number; scale: number }
/** All of `b` in a box of w by h CSS pixels, in its middle: the land goes on past it on the longer side. */
export function fit(b: Bounds, w: number, h: number): View {
  const scale = Math.min(w / (b.maxX - b.minX), h / (b.maxZ - b.minZ));
  return { x: (b.minX + b.maxX) / 2 - w / scale / 2, z: (b.minZ + b.maxZ) / 2 - h / scale / 2, scale };
}
export const toMap = (v: View, x: number, z: number): [number, number] => [(x - v.x) * v.scale, (z - v.z) * v.scale];

/** The tiles a box of the world touches, those nearest (x, z) first. */
export function tilesIn(layer: Layer, level: Level, b: Bounds, x: number, z: number): Tile[] {
  const s = span(level), out: Tile[] = [];
  for (let iz = Math.floor(b.minZ / s); iz < b.maxZ / s; iz++) for (let ix = Math.floor(b.minX / s); ix < b.maxX / s; ix++) out.push({ layer, level, ix, iz });
  const far = (t: Tile) => Math.hypot((t.ix + 0.5) * s - x, (t.iz + 0.5) * s - z);
  return out.sort((a, c) => far(a) - far(c));
}
/** The small map's sheet: the two by two tiles whose middle corner is nearest (x, z), by their first tile. He is never nearer its edge than half a tile. */
export const sheetAt = (level: Level, x: number, z: number): [number, number] => [Math.round(x / span(level)) - 1, Math.round(z / span(level)) - 1];

/** The colour of water `depth` metres down: darker is deeper. Used by the painting and by the large map's scale. */
const DEPTHS: readonly (readonly [number, number, number, number])[] = [
  [0, 205, 230, 220], [8, 160, 208, 202], [25, 104, 170, 180], [45, 62, 124, 150], [65, 42, 88, 122], [85, 31, 60, 96], [106, 21, 38, 70],
];
export const DEEPEST = DEPTHS.at(-1)![0];
export function depthColor(depth: number): [number, number, number] {
  const d = Math.max(0, Math.min(DEEPEST, depth)), i = Math.max(1, DEPTHS.findIndex((s) => s[0] >= d)), a = DEPTHS[i - 1]!, b = DEPTHS[i]!, t = (d - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}
