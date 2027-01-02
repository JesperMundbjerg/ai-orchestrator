// Who works in the office, as the world's people (docs/PEOPLE.md): what an agent's look (look.ts) is made of in
// models/people-office.glb (scripts/blender/people_office.py), the same skin, hair, clothes and colours as ever.
import type { Look } from "../look.ts";
import type { Person } from "./crowd.ts";
import { random } from "./maths.ts";

const IRISES = ["#5b4632", "#3f5d6e", "#4f6a4a", "#3a2a1e", "#6b7f8c"];
const DARK = "#22252b";
/** How light a colour is, 0 to 1. */
const light = (hex: string) => [1, 3, 5].reduce((n, i) => n + parseInt(hex.slice(i, i + 2), 16), 0) / 765;

/** The model's heads against the world's other people (people_office.py): easier to tell apart across a room. */
const HEAD = 1.13;

/** What someone with this look wears, and their colours. `seed` settles what the look leaves open: eyes, a beard, the face. */
export function colleague(look: Look, seed: number): Person {
  const { who } = look, hat = look.accessory === "cap" || look.accessory === "beanie" ? `:${look.accessory}` : "";
  const bald = look.hairStyle === "bald", top = look.top === "tee" ? "t" : "l", low = { trousers: "t", shorts: "s", skirt: "s" }[look.bottoms];
  // Under a hat curls are close to the head.
  const head = [`head_${who}${bald ? "" : ":hair"}`, "eyes", ...(bald ? [] : [`hair_${hat && look.hairStyle === "curly" ? "spiky" : look.hairStyle}${hat}`, `locks_${look.hairStyle}${hat}`])];
  if (who === "m" && seed % 4 === 1) head.push("beard");
  const on = { none: [], glasses: ["specs"], headphones: ["headphones"], cap: ["cap"], beanie: ["beanie"] }[look.accessory];
  const r = random(seed * 7 + 3), some = () => r() * 2 - 1;
  return {
    who,
    face: { nose: some(), jaw: some(), cheeks: some(), width: some(), size: HEAD },
    wears: [
      [`body_${who}:${top}${low}`, `hand_${who}`, ...(look.top === "jacket" ? [`tee_${who}:open`, `jacket_${who}`] : [`${look.top === "tee" ? "tee" : "long"}_${who}`])],
      [`${look.bottoms}_${who}`, "shoe", ...(look.bottoms === "skirt" ? [`shorts_${who}:under`] : [])], head, ["lids"], ...(on.length ? [on] : []),
    ],
    colours: {
      skin: look.skin, hair: look.hair, main: look.shirt, accent: look.accent, lower: look.pants, hat: look.jacket, gear: look.shoes, trim: DARK,
      iris: light(look.skin) < 0.62 ? "#3a2a1e" : IRISES[seed % IRISES.length]!,
    },
  };
}
