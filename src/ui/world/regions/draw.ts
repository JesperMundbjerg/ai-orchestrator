// The regions' drawings, by region id. Only the wilds (wilds/Wilds.tsx, a lazily loaded chunk of
// its own) import this, so the office never loads a region's drawing, models or animation. The
// pure registry (regions/index.ts) stays importable by the workers and the office.
import type { ComponentType } from "react";
import type { Rect } from "../building.ts";
import { Draw as MountainDraw, measure as mountainMeasure } from "./mountain/Draw.tsx";
import { Draw as BeachDraw, measure as beachMeasure } from "./beach/Draw.tsx";

export interface Drawing {
  /** The region's id (regions/index.ts). */
  id: string;
  /** Mounted under the wilds; draws and animates the region within its budget. */
  Draw: ComponentType<{ office: Rect }>;
  /** Its part of the opt-in `?wildsMeasure=1` hook: functions merged into `window.__wilds`. */
  measure?: () => Record<string, () => unknown>;
}

export const DRAWINGS: readonly Drawing[] = [
  { id: "mountain", Draw: MountainDraw, measure: mountainMeasure },
  { id: "beach", Draw: BeachDraw, measure: beachMeasure },
];
