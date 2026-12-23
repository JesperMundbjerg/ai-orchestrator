// Which species each of the garden's plants is, and how it stands: planting.ts says a fern or
// flowers grow here and how big; this picks the kind, turn and flower colour, the same every time. Pure.
import type { Plant, PlantKind, Stone } from "../planting.ts";

/** A plant's shape in the garden's model (scripts/blender/garden_plants.py). */
export type Species =
  | "fern" | "hydrangea" | "boxwood" | "copper" | "coneflower" | "lavender" | "foxglove" | "poppy" | "daisy"
  | "feathergrass" | "fescue" | "bulrush" | "thyme" | "clover" | "lily" | "lilyflower"
  // Outside the garden (indoor.ts; scripts/blender/garden_indoor.py).
  | Indoor;
type Indoor = "monstera" | "rubber" | "fiddle" | "snake" | "olive" | "pottapered" | "potround" | "hedge" | "ivy" | "bed" | Sprout;
/** The credits' seedling and its parts (indoor.ts). */
type Sprout = "sproutstem" | "sproutleaf" | "sprouttip" | "sproutbloom" | "sproutmound";

/** One plant as it is drawn: its shape is a unit tall and wide. */
export interface Growing {
  species: Species;
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  turn: number;
  /** The colour of its petals, or of a grass's blades. */
  dye: string;
  /** Its own number, 0 to 1: a little of its leaves' colour. */
  own: number;
  /** Out of the wind: it does not sway. */
  still?: true;
}

/** What grows as each kind of planting, and how much of it: greens calm the beds, flowers stand out from them. */
const KINDS: Record<PlantKind, Array<[Exclude<Species, Indoor>, number]>> = {
  shrub: [["hydrangea", 0.34], ["boxwood", 0.54], ["copper", 0.12]],
  fern: [["fern", 1]],
  grass: [["feathergrass", 0.6], ["fescue", 0.4]],
  flowers: [["coneflower", 0.22], ["lavender", 0.26], ["foxglove", 0.14], ["poppy", 0.16], ["daisy", 0.22]],
  cover: [["thyme", 0.5], ["clover", 0.5]],
  reeds: [["bulrush", 1]],
};

const DYES: Record<Exclude<Species, Indoor>, string[]> = {
  fern: ["#ffffff"], boxwood: ["#ffffff"], copper: ["#ffffff"], bulrush: ["#ffffff"], lily: ["#ffffff"],
  hydrangea: ["#8fa6e0", "#a9b8ee", "#c79be0", "#eda6c4", "#f3e9ee", "#7f93dc"],
  coneflower: ["#d9669f", "#c94f8c", "#e58bb4", "#f4efe2", "#f0a24a"],
  lavender: ["#8f78d8", "#7d68c8", "#a58ce0"],
  foxglove: ["#d070b0", "#b85aa8", "#efd9e6", "#e89ac0"],
  poppy: ["#e2402c", "#ec5a34", "#d83428", "#f39a78"],
  daisy: ["#ffffff"],
  feathergrass: ["#9aa860", "#a8ab6c", "#8a9c55"],
  fescue: ["#7f9f98", "#8aa8a4", "#75948a"],
  thyme: ["#d58fc8", "#c078c4", "#e6b4d6", "#f2e6f0"],
  clover: ["#fbf6ee"],
  lilyflower: ["#f7cfdd", "#fdf6ee", "#f0a9c4"],
};

/** A number from 0 to 1 that stays the same for the same plant and key. */
const own = (seed: number, key: number) => (Math.abs(Math.sin(seed * 12.9898 + key * 78.233 + 0.5)) * 43758.5453) % 1;

export function speciesOf(p: Plant): Exclude<Species, Indoor> {
  let at = own(p.seed, 71);
  const kinds = KINDS[p.kind];
  return (kinds.find(([, share]) => (at -= share) < 0) ?? kinds[0]!)[0];
}

/** Every low plant and lily pad in the garden. */
export function growing(plants: Plant[], lilies: Stone[]): Growing[] {
  const one = (species: Exclude<Species, Indoor>, p: Plant | Stone, y: number, height: number): Growing => {
    const dyes = DYES[species];
    return { species, x: p.pos[0], y, z: p.pos[1], width: 2 * p.radius, height, turn: own(p.seed, 72) * Math.PI * 2, dye: dyes[Math.floor(own(p.seed, 73) * dyes.length)]!, own: own(p.seed, 74) };
  };
  return [
    // Ground cover lies on the earth, each patch a hair above the last, so two that meet do not flicker.
    ...plants.map((p, i) => one(speciesOf(p), p, p.kind === "cover" ? 0.008 + (i % 7) * 0.0012 : 0.004, p.height)),
    ...lilies.map((l) => one(own(l.seed, 3) > 0.55 ? "lilyflower" : "lily", l, 0.054, 2 * l.radius)),
  ];
}
