// Who skis: sixteen people, each with their own build, skin, hair and ski clothes, chosen once (people/, docs/PEOPLE.md).
import { cut, type Person } from "../../people/crowd.ts";
import type { Manner } from "./skiPose.ts";

const SKINS = ["#e6b590", "#f1c9a5", "#c68a5e", "#dca684", "#8a5433", "#e9bd9a", "#a8693f", "#f0c6a6", "#5f3822"];
const HAIRS = ["#3b2516", "#8a5a2c", "#1d1512", "#d2aa62", "#5a3019", "#9b3f1f", "#22160f", "#b08a5a"];
/** Jacket, its shoulders, trousers, helmet, goggles and straps, mirror, skis. */
const KITS = [
  ["#c9352c", "#20242c", "#23272f", "#f0f1f2", "#1a1c20", "#ff9a3c", "#d8392b"],
  ["#1f7f8c", "#f4f1e8", "#e9e6dd", "#17323a", "#22262c", "#5fc7d8", "#f2f2ee"],
  ["#f0b429", "#23272e", "#2b3550", "#23272e", "#15171a", "#e0543c", "#1f5fa8"],
  ["#7a3f8f", "#e8b9d4", "#2a2530", "#f3eff4", "#2a2530", "#c77be0", "#7a3fa0"],
  ["#24508f", "#e8702a", "#d9d3c4", "#e8702a", "#1c1f25", "#4f8fe0", "#202733"],
  ["#e9e7e1", "#b9c4cc", "#8c2f3f", "#e9e7e1", "#3a3d42", "#e9a05c", "#c64b6a"],
  ["#2e7d4f", "#dfe6d2", "#33382f", "#2b2e2a", "#20231f", "#9fd05a", "#2f8f5b"],
  ["#e0612c", "#ffe3c4", "#1f2730", "#28303a", "#20242a", "#ffb84a", "#e2682a"],
  ["#1c2530", "#d23b33", "#1c2530", "#d23b33", "#111418", "#c9d2da", "#f2c230"],
  ["#5fa8c4", "#1d3a4f", "#27313c", "#f2f4f5", "#1d3a4f", "#62d0e8", "#13a0b5"],
  ["#a9aa3c", "#2e3322", "#4a4636", "#2e3322", "#1e2118", "#e8c23a", "#3b3f46"],
  ["#d6577f", "#40202f", "#2f2a33", "#40202f", "#241a20", "#ff8fb0", "#e9e7e1"],
] as const;

/** Skier `i`, always the same one. */
export function skier(i: number): Person {
  const w = i % 2 === 1, who = w ? "w" : "m", k = KITS[(i * 5) % KITS.length]!;
  const head = [`head_${who}:ski`, `eyes_${who}`, ...cut(w ? "tied" : i % 4 === 2 ? "curly" : "short", ":ski"), `helmet_${who}`, `goggles_${who}`];
  if (w) head.push("pony"); else if (i % 4 === 0) head.push("beard");
  return {
    who, wears: [[`jacket_${who}`, `glove_${who}`, "pants", "boot", "ski", "pole"], head],
    colours: { skin: SKINS[(i * 4) % SKINS.length]!, hair: HAIRS[(i * 3) % HAIRS.length]!, main: k[0], accent: k[1], lower: k[2], hat: k[3], trim: k[4], glass: k[5], gear: k[6], iris: "#4a3a2c" },
  };
}

/** Skier `i`'s way of skiing, and their size: women a little shorter than men, no two alike. */
export function manner(i: number): Manner {
  const r = (salt: number) => (((Math.sin((i + 1) * 91.17 + salt * 47.3) * 9173.31) % 1) + 1) % 1;
  return { low: r(1), wide: r(2), phase: r(3) * 40, scale: (i % 2 ? 0.905 : 0.965) + (r(4) - 0.5) * 0.07 };
}
