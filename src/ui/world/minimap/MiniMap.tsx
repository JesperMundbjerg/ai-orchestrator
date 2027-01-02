import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { BuildingPlan } from "../building.ts";
import type { Area } from "../regions/types.ts";
import { depthAt, sheetAt, span, TILE, type Layer, type Tile } from "./frame.ts";
import { here, onMove } from "./here.ts";
import type { House } from "./paint.ts";
import { paintTiles } from "./painter.ts";

// The large map is its own chunk, loaded when it is first opened.
const WorldMap = lazy(() => import("./WorldMap.tsx").then((m) => ({ default: m.WorldMap })));

/** CSS pixels a metre on the small map, and the tiles that are sharp there on a fine screen. */
const SCALE = 0.85, LEVEL = 2;
/** The sheet moves on once he is within this many metres of its edge: more than the small map shows to one side. */
const NEAR_EDGE = 120;
/** The ground before it is painted. */
const BLANK: Record<Layer, string> = { over: "#cfdcac", under: "#e9e4d0" };
/** The office opens first; the map is painted once it has a moment. */
const SETTLED_MS = 600;

/** The founder's animal as an arrow: points up, turned by whoever holds it. */
export const Arrow = () => (
  <svg viewBox="-12 -12 24 24" aria-hidden="true"><path d="M0-10 7.5 8 0 4.2-7.5 8Z" /></svg>
);

/** What the map shows of the building, the same object until it is built differently. */
function useHouse(plan: BuildingPlan): House {
  const key = JSON.stringify([plan.bounds, plan.outline, plan.hall, plan.rooms.map((r) => [r.center, r.half, r.facing]), plan.garden.beds, plan.garden.paths]);
  return useMemo(() => ({
    bounds: plan.bounds, outline: plan.outline, hall: plan.hall, beds: plan.garden.beds, paths: [plan.garden.clearing, ...plan.garden.paths],
    pond: { x: plan.garden.pond.center[0], z: plan.garden.pond.center[1], r: plan.garden.pond.radius }, door: plan.frontDoor,
    rooms: plan.rooms.map((r) => {
      // `half` is across and deep as one faces the room from the hall.
      const side = Math.abs(Math.sin(r.facing)) > 0.5, w = side ? r.half[1] : r.half[0], d = side ? r.half[0] : r.half[1];
      return { minX: r.center[0] - w, maxX: r.center[0] + w, minZ: r.center[1] - d, maxZ: r.center[1] + d };
    }),
  }), [key]);
}

/**
 * The small map in the corner: the land round the founder's animal, or the caves once it is under
 * water, moved under an arrow that turns as it does. Painted in a worker a tile at a time; then only
 * transforms change, outside React, at most ten times a second and only as the animal moves (Here.tsx).
 * Clicked, the large map opens over the office. docs/MINIMAP.md.
 */
export function MiniMap({ plan, onGo, covered }: { plan: BuildingPlan; onGo: (area: Area) => void; /** A jump is under way: nothing opens. */ covered: boolean }) {
  const house = useHouse(plan);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const view = useRef<HTMLSpanElement>(null), arrow = useRef<HTMLSpanElement>(null), depth = useRef<HTMLSpanElement>(null);
  const over = useRef<HTMLCanvasElement>(null), under = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const sheets = { over: { at: null as [number, number] | null, el: over.current! }, under: { at: null as [number, number] | null, el: under.current! } };
    const size = span(LEVEL), stops: Array<() => void> = [];
    let shown: Layer | null = null, metres = -1;
    // Lays the sheet round him: what of it is painted already moves over, the rest is asked for.
    const lay = (layer: Layer) => {
      const s = sheets[layer], x0 = s.at ? here.x - s.at[0] * size : 0, z0 = s.at ? here.z - s.at[1] * size : 0;
      if (s.at && Math.min(x0, z0, 2 * size - x0, 2 * size - z0) >= NEAR_EDGE) return s.at;
      const to = sheetAt(LEVEL, here.x, here.z), pen = s.el.getContext("2d")!, was = s.at;
      if (!was) { s.el.width = s.el.height = 2 * TILE; }
      const dx = was ? (was[0] - to[0]) * TILE : 2 * TILE, dz = was ? (was[1] - to[1]) * TILE : 2 * TILE;
      pen.globalCompositeOperation = "copy";
      if (was) pen.drawImage(s.el, dx, dz);
      pen.globalCompositeOperation = "destination-over";
      pen.fillStyle = BLANK[layer]; pen.fillRect(0, 0, 2 * TILE, 2 * TILE);
      pen.globalCompositeOperation = "source-over";
      const wanted: Tile[] = [];
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const kept = was && to[0] + i >= was[0] && to[0] + i < was[0] + 2 && to[1] + j >= was[1] && to[1] + j < was[1] + 2;
        if (!kept || missing.has(`${layer}${to[0] + i},${to[1] + j}`)) wanted.push({ layer, level: LEVEL, ix: to[0] + i, iz: to[1] + j });
      }
      for (const t of wanted) missing.add(`${layer}${t.ix},${t.iz}`);
      s.at = to;
      stops.push(paintTiles(wanted, house, (t, picture) => {
        missing.delete(`${layer}${t.ix},${t.iz}`);
        if (s.at) pen.drawImage(picture, (t.ix - s.at[0]) * TILE, (t.iz - s.at[1]) * TILE);
      }, true));
      return to;
    };
    const missing = new Set<string>();
    const move = () => {
      const layer = here.layer, at = lay(layer), box = view.current!;
      if (layer !== shown) { shown = layer; button.current!.dataset.layer = layer; }
      const half = halfOf(box);
      sheets[layer].el.style.transform = `translate(${(half - (here.x - at[0] * size) * SCALE).toFixed(2)}px, ${(half - (here.z - at[1] * size) * SCALE).toFixed(2)}px)`;
      arrow.current!.style.transform = `rotate(${here.turn.toFixed(3)}rad)`;
      const m = layer === "under" ? depthAt(here.y) : 0;
      if (m !== metres) { metres = m; depth.current!.textContent = layer === "under" ? `${m} m down` : ""; }
    };
    let half = 0;
    const halfOf = (box: HTMLElement) => (half ||= box.clientWidth / 2);
    const resized = new ResizeObserver(() => { half = 0; if (shown) move(); });
    let off = () => {};
    const timer = setTimeout(() => { move(); off = onMove(move); resized.observe(view.current!); }, SETTLED_MS);
    return () => { clearTimeout(timer); off(); resized.disconnect(); for (const stop of stops) stop(); };
  }, [house]);

  const close = () => (setOpen(false), button.current?.focus());
  return (
    <>
      <button ref={button} type="button" className="minimap" data-layer="over" aria-haspopup="dialog" aria-expanded={open} aria-disabled={covered} aria-label="Map: open the whole world" title="Where you are. Click for the whole world." onClick={() => !covered && setOpen(true)}>
        <span className="minimap-view" ref={view}>
          <canvas ref={over} className="minimap-over" aria-hidden="true" style={{ width: 2 * span(LEVEL) * SCALE, height: 2 * span(LEVEL) * SCALE }} />
          <canvas ref={under} className="minimap-under" aria-hidden="true" style={{ width: 2 * span(LEVEL) * SCALE, height: 2 * span(LEVEL) * SCALE }} />
          <span className="map-arrow" ref={arrow}><Arrow /></span>
        </span>
        <span className="minimap-depth" ref={depth} aria-hidden="true" />
      </button>
      {open ? <Suspense fallback={null}><WorldMap house={house} office={plan} onClose={close} onGo={(area) => (close(), onGo(area))} /></Suspense> : null}
    </>
  );
}
