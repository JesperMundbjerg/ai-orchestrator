// The names on the large map, pure. Every place of the Areas menu is there by itself, read from the
// registry: under the water if it arrives there. A hall without an entry yet and the lakes with a way
// down are named too, but only the menu's places can be gone to.
import { LINES, MOUTHS, ROOMS, WORLDS, type WorldId } from "../regions/deep/network.ts";
import { WORLD } from "../regions/index.ts";
import type { Area, OfficeShape } from "../regions/types.ts";
import type { Rect } from "../building.ts";
import { height, WATER } from "../wilds/land.ts";
import { toMap, type Layer, type View } from "./frame.ts";

export interface MapPlace { id: string; label: string; x: number; z: number; layer: Layer; /** In the Areas menu: clicked, it goes there. */ area: Area | null; /** The radius of the hall it names, metres; 0 for a point. */ reach: number; kind: "area" | "hall" | "lake" }

const title = (s: string) => s.replace(/^the /, "The ");
const isWorld = (id: string): id is WorldId => id in WORLDS;

export function placesOn(layer: Layer, office: OfficeShape): MapPlace[] {
  const out: MapPlace[] = [];
  for (const r of WORLD.regions) {
    const hall = isWorld(r.id) ? WORLDS[r.id] : null;
    r.areas.forEach((area, i) => {
      const p = area.place(office);
      // A hall is named in its middle, not at the tunnel one arrives by.
      const [x, z] = hall && i === 0 ? [hall.x, hall.z] : p.pos;
      out.push({ id: area.id, label: area.label, x, z, layer: p.under === undefined ? "over" : "under", area, reach: hall && i === 0 ? hall.reach : 0, kind: "area" });
    });
    if (hall && !r.areas.length) out.push({ id: r.id, label: r.name, x: hall.x, z: hall.z, layer: "under", area: null, reach: hall.reach, kind: "hall" });
  }
  // A lake is named at its first mouth; both layers show it, as that is where one goes down.
  const lakes = new Map(MOUTHS.toReversed().map((m) => [m.lake, m]));
  for (const [lake, m] of lakes) out.push({ id: `lake-${m.id}`, label: title(lake), x: m.x, z: m.z, layer, area: null, reach: 0, kind: "lake" });
  return out.filter((p) => p.layer === layer);
}

export interface Box { x: number; y: number; w: number; h: number }
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** How far from its point a name may be moved, in steps of its own height. */
const STEPS = 7;
/**
 * Where each name goes: beside its point (`at`, its middle), or as near as it can without lying on another
 * name or another's point, always inside w by h. In order: put what matters most first.
 */
export function layNames(names: readonly { at: readonly [number, number]; w: number; h: number; pin: number }[], w: number, h: number): Box[] {
  const placed: Box[] = [], pins = names.map((n) => ({ x: n.at[0] - n.pin, y: n.at[1] - n.pin, w: 2 * n.pin, h: 2 * n.pin }));
  for (const [k, n] of names.entries()) {
    let best: Box | null = null, least = Infinity;
    for (let step = 0; step <= STEPS; step++) {
      const up = step * n.h * 0.6, gap = n.pin + 3;
      const ways = n.pin === 0 && step === 0 ? [[-n.w / 2, -n.h / 2]] : [
        [gap, -n.h / 2 - up], [-n.w - gap, -n.h / 2 - up], [gap, -n.h / 2 + up], [-n.w - gap, -n.h / 2 + up],
        [-n.w / 2, gap + up], [-n.w / 2, -n.h - gap - up],
      ];
      for (const [dx, dy] of ways) {
        const b: Box = { x: Math.max(4, Math.min(w - n.w - 4, n.at[0] + dx!)), y: Math.max(4, Math.min(h - n.h - 4, n.at[1] + dy!)), w: n.w, h: n.h };
        const air = { x: b.x - 2, y: b.y - 2, w: b.w + 4, h: b.h + 4 };
        let on = step * 0.01;
        for (const p of placed) on += overlap(air, p) * 4;
        for (const [j, p] of pins.entries()) if (j !== k || n.pin) on += overlap(b, p);
        if (on < least) { least = on; best = b; }
      }
      if (least < 1) break;
    }
    placed.push(best!);
  }
  return placed;
}

/** Whether a name may lie on this point: open water, and under water no cave or mouth drawn there, each with a little air round it. */
function open(x: number, z: number, layer: Layer, office: Rect, air: number): boolean {
  if (height(x, z, office) > WATER - 0.15) return false;
  if (layer === "over") return true;
  for (const h of [...Object.values(WORLDS), ...ROOMS]) if (Math.hypot(x - h.x, z - h.z) < h.reach + air) return false;
  for (const l of LINES) {
    if (x < l.box[0] - air || x > l.box[3] + air || z < l.box[2] - air || z > l.box[5] + air) continue;
    for (let i = 0; i < l.at.length; i += 8) if (Math.hypot(x - l.at[i]!, z - l.at[i + 2]!) < l.at[i + 3]! + air + 1) return false;
  }
  return true;
}
/** A lake's name lies at most this far from its mouth, metres, tried every STEP. */
const FAR = 110, STEP = 5;
const AROUND = (() => {
  const out: [number, number][] = [], n = FAR / STEP;
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) <= n) out.push([i * STEP, j * STEP]);
  return out.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
})();
/** Whether it is water all the way there from the mouth: over land lies another lake. */
function sameLake(at: { x: number; z: number }, dx: number, dz: number, office: Rect): boolean {
  const n = Math.ceil(Math.hypot(dx, dz) / 3);
  for (let i = 1; i < n; i++) if (height(at.x + (dx * i) / n, at.z + (dz * i) / n, office) > WATER) return false;
  return true;
}
/**
 * Where a lake's name goes: the nearest place to its mouth where all of it is on open water of that lake, off every
 * box in `taken` and inside w by h. The first of `sizes` (one line, then two) that fits; null where none does.
 */
export function onWater(at: { x: number; z: number }, sizes: readonly { w: number; h: number }[], layer: Layer, v: View, office: Rect, taken: readonly Box[], w: number, h: number): Box | null {
  for (const s of sizes) for (const [dx, dz] of AROUND) {
    const [cx, cy] = toMap(v, at.x + dx, at.z + dz), b = { x: cx - s.w / 2, y: cy - s.h / 2, w: s.w, h: s.h };
    if (b.x < 4 || b.y < 4 || b.x + b.w > w - 4 || b.y + b.h > h - 4 || taken.some((t) => overlap(b, t) > 0)) continue;
    // Every 7 pixels along it and across, its edges too.
    const nx = Math.ceil(b.w / 7), ny = Math.ceil(b.h / 7);
    let free = true;
    for (let j = 0; free && j <= ny; j++) for (let i = 0; free && i <= nx; i++) free = open(v.x + (b.x + (b.w * i) / nx) / v.scale, v.z + (b.y + (b.h * j) / ny) / v.scale, layer, office, 2 / v.scale);
    if (free && sameLake(at, dx, dz, office)) return b;
  }
  return null;
}
