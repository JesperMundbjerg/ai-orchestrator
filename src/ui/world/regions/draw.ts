// The regions' drawings, by region id. Only the wilds (wilds/Wilds.tsx, a lazily loaded chunk of
// its own) import this, so the office never loads a region's drawing, models or animation. The
// pure registry (regions/index.ts) stays importable by the workers and the office. A region drawn
// `nearby` is a chunk of its own, loaded and mounted only once the camera comes near its bounds
// (and unmounted again well away), so nothing of it loads in other regions.
import { useFrame, useThree } from "@react-three/fiber";
import { createElement, lazy, Suspense, useRef, useState, type ComponentType } from "react";
import type { Rect } from "../building.ts";
import { WORLD } from "./index.ts";
import { ground, WATER } from "../wilds/land.ts";
import { look, toRegion } from "./deep/route.ts";
import { mouthNear, type SpaceId } from "./deep/network.ts";
import { Draw as MountainDraw, measure as mountainMeasure } from "./mountain/Draw.tsx";

export interface Drawing {
  /** The region's id (regions/index.ts). */
  id: string;
  /** Mounted under the wilds; draws and animates the region within its budget. */
  Draw: ComponentType<{ office: Rect }>;
  /** Its part of the opt-in `?wildsMeasure=1` hook: functions merged into `window.__wilds`. */
  measure?: () => Record<string, () => unknown>;
}

/** What a lazily loaded drawing's module gives. */
interface Module { Draw: ComponentType<{ office: Rect }>; measure?: () => Record<string, () => unknown> }

/**
 * A region's drawing loaded by `load` (a dynamic import: its own chunk) and mounted, in Suspense,
 * only while the camera is within `near` metres (plan) of the region's bounds; unmounted beyond
 * `far`. Its measure hooks answer `{ loaded: false }` until it has loaded, and `mounted:<id>` says
 * whether it is mounted now (a check may pass over a region the camera is far from).
 */
function nearby(id: string, load: () => Promise<Module>, hooks: readonly string[], near = 130, far = 200): Drawing {
  const region = WORLD.byId(id);
  if (!region) throw new Error(`No region ${id}`);
  let loaded: Module | null = null, mountedNow = false;
  const Lazy = lazy(() => load().then((m) => { loaded = m; return { default: m.Draw }; }));
  function Draw({ office }: { office: Rect }) {
    const camera = useThree((s) => s.camera);
    const [mounted, setMounted] = useState(false);
    const state = useRef(false);
    useFrame(() => {
      const { x, z } = camera.position, b = region!.bounds;
      const d = Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));
      const want = state.current ? d < far : d < near;
      if (want !== state.current) { state.current = want; mountedNow = want; setMounted(want); }
    });
    return mounted ? createElement(Suspense, { fallback: null }, createElement(Lazy, { office })) : null;
  }
  const measure = () => ({
    ...Object.fromEntries(hooks.map((k) => [k, () => loaded?.measure?.()[k]?.() ?? { loaded: false }])),
    [`mounted:${id}`]: () => mountedNow,
  });
  return { id, Draw, measure };
}

/**
 * A region under the land: like `nearby`, but by the way to swim there (deep/route.ts), never by
 * distance on the map: mounted within `near` metres along the tunnels, let go beyond `far` or after
 * `KEEP_MS` out of the water.
 */
const KEEP_MS = 20_000;
/** Low over a lake, this near a mouth (metres on the map), the tunnels' drawing is mounted ahead of the dive, and builds only that mouth's shaft. */
const SHORE = 40, LOW = 16;
function along(id: SpaceId, load: () => Promise<Module>, hooks: readonly string[] = [], near = 75, far = 130): Drawing {
  let loaded: Module | null = null, mountedNow = false;
  const Lazy = lazy(() => load().then((m) => { loaded = m; return { default: m.Draw }; }));
  function Draw({ office }: { office: Rect }) {
    const camera = useThree((s) => s.camera);
    const [mounted, setMounted] = useState(false);
    const state = useRef({ on: false, dry: 0 });
    useFrame(() => {
      const { x, y, z } = camera.position, s = state.current, at = look(x, y, z).at, d = toRegion(at, id), now = performance.now();
      const shore = id === "tunnels" && at.in === "out" && y < WATER + LOW && mouthNear(x, z, SHORE - 20) !== null;
      if (at.in !== "out" || shore) s.dry = now;
      const want = d < near || shore || (s.on && (at.in === "out" ? now - s.dry < KEEP_MS : d < far));
      if (want !== s.on) { s.on = want; mountedNow = want; setMounted(want); }
    });
    return mounted ? createElement(Suspense, { fallback: null }, createElement(Lazy, { office })) : null;
  }
  const measure = () => ({
    ...Object.fromEntries(hooks.map((k) => [k, () => loaded?.measure?.()[k]?.() ?? { loaded: false }])),
    [`mounted:${id}`]: () => mountedNow,
  });
  return { id, Draw, measure };
}
/** The view under water in every lake and cave (deep/Draw.tsx `Waters`), loaded once the camera is down by a lake's surface or in a cave. */
function waters(): Drawing {
  const Lazy = lazy(() => import("./deep/Draw.tsx").then((m) => ({ default: m.Waters })));
  function Draw({ office }: { office: Rect }) {
    const camera = useThree((s) => s.camera);
    const [wanted, setWanted] = useState(false);
    useFrame(() => { 
      const { x, y, z } = camera.position;
      // By a lake's surface, or already in a cave (a jump from the Areas menu), where the land above may be dry.
      if (!wanted && y < WATER + 4 && (look(x, y, z).at.in !== "out" || ground(x, z, office) < WATER)) setWanted(true);
     });
    return wanted ? createElement(Suspense, { fallback: null }, createElement(Lazy, { office })) : null;
  }
  return { id: "waters", Draw };
}
/** A world before its builder's own drawing: plain walls (deep/Draw.tsx `plain`). */
const plain = (id: SpaceId) => () => import("./deep/Draw.tsx").then((m) => ({ Draw: m.plain(id) }));

export const DRAWINGS: readonly Drawing[] = [
  { id: "mountain", Draw: MountainDraw, measure: mountainMeasure },
  nearby("beach", () => import("./beach/Draw.tsx"), ["beach"]),
  nearby("fishing", () => import("./fishing/Draw.tsx"), ["fishing", "fishingScene"]),
  waters(),
  along("tunnels", () => import("./tunnels/Draw.tsx"), ["tunnels"]),
  // A world's builder puts its own module here: () => import("./atlantis/Draw.tsx").
  along("glow-cavern", plain("glow-cavern")),
  along("atlantis", () => import("./atlantis/Draw.tsx"), ["atlantis"]),
  along("the-deep", () => import("./the-deep/Draw.tsx")),
];
