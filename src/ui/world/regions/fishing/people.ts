// Who the three fishermen are: what each wears and their own colours, from models/people_fishing.glb
// (scripts/blender/people_fishing.py), on the world's shared body (people/, docs/PEOPLE.md).
import type { Person } from "../../people/crowd.ts";
import type { Who } from "./angler.ts";

/** Each person's build in the model file. */
export const BUILD: Record<Who, string> = { jetty: "old", wader: "w", rower: "m" };
const parts = (who: string, ...names: string[]) => names.map((n) => `${n}_${who}`);

/** The order they are drawn in. */
export const PEOPLE: readonly Who[] = ["jetty", "wader", "rower"];

export const FISHERS: Record<Who, Person> = {
  jetty: {
    who: BUILD.jetty as Person["who"],
    wears: [parts("old", "head", "eyes", "hair_short", "locks_short", "beard", "hat", "hand", "shirt", "vest", "trousers", "boots")],
    colours: { skin: "#cf9878", hair: "#d5d1c8", iris: "#56707e" },
  },
  wader: {
    who: BUILD.wader as Person["who"],
    wears: [parts("w", "head", "eyes", "hair_tied", "locks_tied", "pony", "cap", "hand", "shirt", "waders", "boots")],
    colours: { skin: "#e0ab8b", hair: "#7a4a2b", accent: "#2f6d68", hat: "#cdbf98", iris: "#4f6a4a" },
  },
  rower: {
    who: BUILD.rower as Person["who"],
    wears: [parts("m", "head", "eyes", "hair_curly", "locks_curly", "knit", "hand", "jersey", "trousers", "boots")],
    colours: { skin: "#a86f48", hair: "#2a1b12", iris: "#3a2a1e" },
  },
};
/** The wader's legs alone: what of them is under water is drawn once more, as seen through it. */
export const LEGS: Person = { ...FISHERS.wader, wears: [parts("w", "waders", "boots")] };
