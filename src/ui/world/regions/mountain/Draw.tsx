// The mountain's drawing and animation, and its part of the opt-in `?wildsMeasure=1` hook.
// The drawing itself is wilds/Ski.tsx (the massif, the lift, chairs and skiers, the skis); it
// moves into this folder with the rest of the mountain's files (docs/REGIONS.md, "Phase 2").
import { Ski, skiProbe, skiStatus, steeredRun } from "../../wilds/Ski.tsx";
import { placement, SKIERS } from "../../wilds/ski.ts";
import { lift, skisHere } from "../../wilds/liftRide.ts";

export { Ski as Draw };

/** `window.__wilds.ski()`, `.boardable()`, `.skis()` and `.skisHere()`, read by test/wilds.browser.mjs. */
export function measure() {
  skiStatus.skiers = Array.from({ length: SKIERS }, placement);
  return {
    ski: () => { const run = steeredRun(); return { ...skiStatus, steered: undefined, descent: skiStatus.descent && { ...skiStatus.descent }, run: run && { ...run }, worn: { ...lift.worn }, skiers: skiStatus.skiers.map((p) => ({ ...p })) }; },
    boardable: () => skiProbe.boardable(),
    skis: () => skiProbe.skis(),
    skisHere: () => ({ ready: skisHere.ready, moved: skisHere.moved, eagle: { ...skisHere.eagle } }),
  };
}
