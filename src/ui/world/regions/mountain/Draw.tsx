// The mountain's drawing and animation, and its part of the opt-in `?wildsMeasure=1` hook. The
// drawing itself is Ski.tsx: the massif, the lift, chairs and skiers, the founder's skis; and beside
// it MooseHerd.tsx, the moose.
import type { Rect } from "../../building.ts";
import { Ski, skiProbe, skiStatus, steeredRun } from "./Ski.tsx";
import { MooseHerd, mooseStatus } from "./MooseHerd.tsx";
import { placement, SKIERS } from "./ski.ts";
import { lift, skisHere } from "./liftRide.ts";

export function Draw({ office }: { office: Rect }) {
  return <><Ski office={office} /><MooseHerd office={office} /></>;
}

/** `window.__wilds.ski()`, `.boardable()`, `.skis()`, `.skisHere()` and `.moose()`, read by test/wilds.browser.mjs and test/cervids.browser.mjs. */
export function measure() {
  skiStatus.skiers = Array.from({ length: SKIERS }, placement);
  return {
    ski: () => { const run = steeredRun(); return { ...skiStatus, steered: undefined, descent: skiStatus.descent && { ...skiStatus.descent }, run: run && { ...run }, worn: { ...lift.worn }, skiers: skiStatus.skiers.map((p) => ({ ...p })) }; },
    boardable: () => skiProbe.boardable(),
    skis: () => skiProbe.skis(),
    skisHere: () => ({ ready: skisHere.ready, moved: skisHere.moved, eagle: { ...skisHere.eagle } }),
    moose: () => ({ herd: mooseStatus.herd, shown: mooseStatus.shown, moose: mooseStatus.moose.map((a) => ({ ...a })) }),
  };
}
