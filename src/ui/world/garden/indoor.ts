// What grows in the office outside its garden: the potted plants and the greenery along the planters
// between the bays and round the lounge. The office says where a pot or a planter stands and how big
// it is; this picks what grows there, the same every time. Pure.
import type { Vec2 } from "../spatial.ts";
import type { Growing, Species } from "./species.ts";

/** A potted plant: where it stands, and how tall it grows above its pot's soil. */
export interface Pot { pos: Vec2; height: number }
/** A planter: its middle, its length and which way it runs (its own x axis turned by `yaw`), and the height of its edge. */
export interface Planter { pos: Vec2; length: number; yaw: number; edge: number }

/** A pot's height, and how far its soil lies up it. */
export const POT = { height: 0.44, soil: 0.4 };
/** A planter's greens stay this low over its edge, so every team is seen from the hall. */
export const LOW = 0.32;

const HOUSEPLANTS: Species[] = ["monstera", "fiddle", "olive", "rubber", "snake"];
/** How wide each may be, so that its leaves stay out of the wall it stands by: they reach half a metre at most. */
const WIDEST: Partial<Record<Species, number>> = { monstera: 1.06, fiddle: 1.3, olive: 1.3, rubber: 1.25, snake: 1.4 };
/** Glazes: chalk, clay, charcoal, sage and sand. */
const GLAZES = ["#efebe2", "#b86f4c", "#4a4d50", "#9aa892", "#d2bf9f"];

const fraction = (v: number) => v - Math.floor(v);
/** A number from 0 to 1 that stays the same for the same place and key. */
const own = ([x, z]: Vec2, key: number) => fraction(Math.sin(Math.round(x * 20) * 12.9898 + Math.round(z * 20) * 78.233 + key * 37.719) * 43758.5453);

function potted(pots: readonly Pot[]): Growing[] {
  return pots.flatMap(({ pos, height }, i) => {
    const [x, z] = pos;
    // One after another, so that neighbours differ. A snake plant stays low: it would look a hedge at a tree's height.
    let species = HOUSEPLANTS[(i * 3 + Math.floor(own(pos, 1) * 2)) % HOUSEPLANTS.length]!;
    if (species === "snake" && height > 1.3) species = "olive";
    const round = own(pos, 2) > 0.5, whole = { x, z, turn: own(pos, 3) * Math.PI * 2, own: own(pos, 4), still: true as const };
    return [
      { ...whole, species: round ? "potround" : "pottapered", y: 0, width: 1, height: 1, dye: GLAZES[Math.floor(own(pos, 5) * GLAZES.length)]! },
      { ...whole, species, y: POT.soil, width: Math.min(0.35 + 0.55 * height, WIDEST[species]!), height, dye: "#ffffff" },
    ] satisfies Growing[];
  });
}

/** Along a planter: runs of clipped box, then a stretch of grasses and ferns, ivy hanging over the edge here and there. */
function planted({ pos, length, yaw, edge }: Planter): Growing[] {
  const out: Growing[] = [];
  const [ax, az] = [Math.cos(yaw), -Math.sin(yaw)];
  const put = (species: Species, along: number, across: number, y: number, width: number, height: number, turn: number, key: number, dye = "#ffffff") =>
    out.push({ species, x: pos[0] + ax * along - az * across, y: edge + y, z: pos[1] + az * along + ax * across, width, height, turn, dye, own: own(pos, key + 0.5), still: true });
  const room = Math.max(0.2, length - 0.1), n = Math.max(1, Math.ceil(room / 0.6)), step = room / n;
  let clipped = own(pos, 11) > 0.4, left = 2 + Math.floor(own(pos, 12) * 3);
  for (let i = 0; i < n; i++) {
    const at = -room / 2 + (i + 0.5) * step, k = 20 + i * 9, r = (j: number) => own(pos, k + j);
    // Each a hair over the last where they lap.
    put("bed", at, 0, 0.02 + (i % 2) * 0.002, 1, 1, yaw, k);
    if (clipped) put("hedge", at, 0, 0, 1, 0.9 + r(1) * 0.1, r(2) > 0.5 ? yaw : yaw + Math.PI, k);
    else {
      put("fern", at - step * 0.22, (r(1) - 0.5) * 0.06, 0, 0.46 + r(2) * 0.08, 0.25 + r(3) * 0.06, r(4) * 6.28, k);
      if (r(5) > 0.45) put("fescue", at + step * 0.26, (r(6) - 0.5) * 0.08, 0, 0.36, 0.25 + r(7) * 0.06, r(8) * 6.28, k + 1, r(6) > 0.5 ? "#8fa35c" : "#7f9f98");
      else put("boxwood", at + step * 0.26, 0, -0.05, 0.32, 0.3, r(8) * 6.28, k + 1);
    }
    // Over one side or the other, now and then over both.
    for (const side of [0, 1]) if (own(pos, k + 3.3 + side) > (clipped ? 0.8 : 0.52)) put("ivy", at, 0, 0.02, 0.9 + r(3) * 0.2, 0.8 + own(pos, k + 5.3 + side) * 0.4, yaw + side * Math.PI, k + 2);
    if (--left <= 0) { clipped = !clipped; left = clipped ? 3 + Math.floor(r(6) * 3) : 2 + Math.floor(r(6) * 2); }
  }
  return out;
}

/** Every potted plant and everything in the planters. */
export const indoors = (pots: readonly Pot[], planters: readonly Planter[]): Growing[] => [...potted(pots), ...planters.flatMap(planted)];

/** The credits' seedling at its fullest (Meters.tsx scales it down): what it shows, how tall, and its parts' colours. */
export interface Sprout { height: number; leaves: number; bloom: boolean; dry: boolean; colours: { leaf: string; stem: string; bloom: string } }

/** A stem, pairs of leaves up it, each pair turned a little from the one below, and a tip or a flower on top; dry, only a stub of a stem and its tip. */
export function sprout({ height, leaves, bloom, dry, colours }: Sprout): Growing[] {
  const part = (species: Species, y: number, dye: string, turn = 0, tall = 1): Growing => ({ species, x: 0, y, z: 0, width: 1, height: tall, turn, dye, own: 0.5, still: true });
  const top = height * (dry ? 0.6 : 1), pairs = Math.ceil(leaves / 2);
  return [
    part("sproutstem", 0, colours.stem, 0, top),
    ...Array.from({ length: leaves }, (_, i) => {
      const k = Math.floor(i / 2);
      return part("sproutleaf", height * (pairs > 1 ? 0.35 + (0.55 * k) / (pairs - 1) : 0.6), colours.leaf, (i % 2) * Math.PI + k * 1.1 + Math.PI / 2);
    }),
    bloom ? part("sproutbloom", height + 0.03, colours.bloom) : part("sprouttip", top, colours.leaf),
  ];
}

/** The heap of earth it stands in, always as big. */
export const mound = (dye: string): Growing[] => [{ species: "sproutmound", x: 0, y: 0, z: 0, width: 1, height: 1, turn: 0, dye, own: 0.5, still: true }];
