// The names on the large map, pure. Every place of the Areas menu is there by itself, read from the
// registry: under the water if it arrives there. A hall without an entry yet and the lakes with a way
// down are named too, but only the menu's places can be gone to.
import { MOUTHS, WORLDS, type WorldId } from "../regions/deep/network.ts";
import { WORLD } from "../regions/index.ts";
import type { Area, OfficeShape } from "../regions/types.ts";
import type { Layer } from "./frame.ts";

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
 * name or another's point, always inside w by h. In order: put what matters most first. One that is only `nice`
 * to have is left out (null) where there is no room right beside its point.
 */
export function layNames(names: readonly { at: readonly [number, number]; w: number; h: number; pin: number; nice?: boolean }[], w: number, h: number): (Box | null)[] {
  const placed: (Box | null)[] = [], pins = names.map((n) => ({ x: n.at[0] - n.pin, y: n.at[1] - n.pin, w: 2 * n.pin, h: 2 * n.pin }));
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
        for (const p of placed) if (p) on += overlap(air, p) * 4;
        for (const [j, p] of pins.entries()) if (j !== k || n.pin) on += overlap(b, p);
        if (on < least) { least = on; best = b; }
      }
      if (least < 1 || (n.nice && step === 1)) break;
    }
    placed.push(n.nice && least > 20 ? null : best);
  }
  return placed;
}
