import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Area, OfficeShape } from "../regions/types.ts";
import { DEEPEST, depthAt, depthColor, EXTENT, fit, levelFor, span, tilesIn, toMap, type Layer, type View } from "./frame.ts";
import { here, onMove } from "./here.ts";
import { Arrow } from "./MiniMap.tsx";
import type { House } from "./paint.ts";
import { paintTiles } from "./painter.ts";
import { layNames, onWater, placesOn } from "./places.ts";

const LAYERS: readonly { id: Layer; label: string }[] = [{ id: "over", label: "Over water" }, { id: "under", label: "Under water" }];
/** The depths written on the scale. */
const MARKS = [0, 25, 50, 75, 100];
const scaleOf = () => `linear-gradient(to right, ${Array.from({ length: 12 }, (_, i) => `rgb(${depthColor((i / 11) * DEEPEST).map(Math.round).join()})`).join(", ")})`;

/** A layer's picture, kept until the map is another size or the building changes: opening it again paints nothing. */
interface Sheet { key: string; canvas: HTMLCanvasElement; stop: () => void }
const sheets: Partial<Record<Layer, Sheet>> = {};
const houses = new WeakMap<House, number>();
let counted = 0;
function sheetOf(layer: Layer, view: View, w: number, h: number, house: House): HTMLCanvasElement {
  if (!houses.has(house)) houses.set(house, ++counted);
  const dpr = Math.min(2, devicePixelRatio || 1), key = [w, h, dpr, houses.get(house)].join();
  const kept = sheets[layer];
  if (kept?.key === key) return kept.canvas;
  kept?.stop();
  const canvas = document.createElement("canvas"), pen = canvas.getContext("2d")!;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const level = levelFor(view.scale * dpr), size = span(level), box = { minX: view.x, maxX: view.x + w / view.scale, minZ: view.z, maxZ: view.z + h / view.scale };
  const px = (v: number) => Math.round(v * view.scale * dpr);
  pen.imageSmoothingQuality = "high";
  const stop = paintTiles(tilesIn(layer, level, box, here.x, here.z), house, (t, picture) => {
    // Whole pixels on every side, so no seam shows between two.
    const x = px(t.ix * size - view.x), y = px(t.iz * size - view.z);
    pen.drawImage(picture, x, y, px((t.ix + 1) * size - view.x) - x, px((t.iz + 1) * size - view.z) - y);
  });
  sheets[layer] = { key, canvas, stop };
  return canvas;
}

let ruler: CanvasRenderingContext2D | null = null;
function wide(text: string, font: string): number {
  ruler ??= document.createElement("canvas").getContext("2d")!;
  ruler.font = font;
  return Math.ceil(ruler.measureText(text).width);
}

/** The whole world, over the office: both layers, the founder's arrow and the places. Those of the Areas menu are gone to by it. */
export function WorldMap({ house, office, onClose, onGo }: { house: House; office: OfficeShape; onClose: () => void; onGo: (area: Area) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), stage = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLDivElement>(null), deep = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<Layer>(here.layer);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [where, setWhere] = useState(() => ({ layer: here.layer, depth: depthAt(here.y) }));

  useLayoutEffect(() => {
    const d = dialog.current!;
    if (!d.open) d.showModal();
    const measured = () => { const s = stage.current!; setSize({ w: s.clientWidth, h: s.clientHeight }); };
    measured();
    addEventListener("resize", measured);
    return () => { removeEventListener("resize", measured); d.close(); };
  }, []);

  const view = useMemo(() => (size ? fit(EXTENT[layer], size.w, size.h) : null), [layer, size]);
  useLayoutEffect(() => {
    if (view && size) sheet.current!.replaceChildren(sheetOf(layer, view, size.w, size.h, house));
  }, [view, house]);
  // The arrow, and his depth on the scale: kept on the map's edge when he is further off.
  useLayoutEffect(() => {
    if (!view || !size) return;
    const move = () => {
      const [x, y] = toMap(view, here.x, here.z), edge = 16;
      arrow.current!.style.transform = `translate(${Math.max(edge, Math.min(size.w - edge, x)).toFixed(1)}px, ${Math.max(edge, Math.min(size.h - edge, y)).toFixed(1)}px) rotate(${here.turn.toFixed(3)}rad)`;
      const depth = depthAt(here.y);
      if (deep.current) deep.current.style.left = `${Math.min(100, (depth / DEEPEST) * 100)}%`;
      setWhere((w) => (w.layer === here.layer && w.depth === depth ? w : { layer: here.layer, depth }));
    };
    move();
    return onMove(move);
  }, [view]);

  const names = useMemo(() => {
    if (!view || !size) return [];
    const places = placesOn(layer, office).map((p) => {
      const [x, y] = toMap(view, p.x, p.z);
      // A hall one can go to is named on its near wall, so what lies in it stays in sight.
      return { ...p, at: [x, y + (p.kind === "area" ? p.reach * view.scale : 0)] as [number, number] };
    });
    const family = getComputedStyle(document.body).fontFamily;
    const sized = places.filter((p) => p.kind !== "lake").map((p) => {
      // One with no entry has its name in its middle, over two lines where it is too narrow for one.
      const pin = p.reach ? 0 : 6;
      if (p.kind === "area") return { ...p, w: wide(p.label, `600 13px ${family}`) + 22, h: 28, pin };
      const w = wide(p.label, `600 13px ${family}`) + 8, two = w > p.reach * view.scale * 1.7;
      return { ...p, w: two ? Math.round(w * 0.7) : w, h: two ? 36 : 20, pin };
    });
    // He himself first: no name lies on the arrow.
    const you = { at: toMap(view, here.x, here.z), w: 0, h: 0, pin: 13 };
    const boxes = layNames([you, ...sized], size.w, size.h).slice(1);
    const laid = sized.map((p, i) => ({
      ...p, box: boxes[i]!,
      // Two places on nearly the same spot share the first one's dot; each keeps its own name.
      dot: p.pin > 0 && !sized.slice(0, i).some((q) => q.pin > 0 && Math.hypot(q.at[0] - p.at[0], q.at[1] - p.at[1]) < 11),
    }));
    // The lakes last, on water that is still free: one without the room goes without its name.
    const taken = [...boxes, ...[you, ...sized].map((n) => ({ x: n.at[0] - n.pin, y: n.at[1] - n.pin, w: 2 * n.pin, h: 2 * n.pin }))];
    const lakes = places.flatMap((p) => {
      if (p.kind !== "lake") return [];
      const w = wide(p.label, "italic 12px Georgia, serif") + 4, last = p.label.lastIndexOf(" ");
      const half = Math.max(wide(p.label.slice(0, last), "italic 12px Georgia, serif"), wide(p.label.slice(last + 1), "italic 12px Georgia, serif")) + 4;
      const box = onWater(p, [{ w, h: 16 }, { w: half, h: 29 }], layer, view, house.bounds, taken, size.w, size.h);
      if (!box) return [];
      taken.push(box);
      return [{ ...p, box, pin: 0, dot: false, two: box.h > 16 }];
    });
    return [...laid.map((p) => ({ ...p, two: false })), ...lakes];
  }, [view, house, office.frontDoor.z]);

  const said = where.layer === "under" ? `You are ${where.depth} m under water` : "You are over water";
  return (
    <dialog
      ref={dialog}
      className="worldmap"
      aria-label="Map of the world"
      onCancel={(e) => (e.preventDefault(), onClose())}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}
      // Its keys stay here: none flies the animal or closes a panel behind it.
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); onClose(); } }}
    >
      <div className="worldmap-card">
        <header className="worldmap-head">
          <strong>Map</strong>
          <div className="worldmap-layers" role="group" aria-label="What the map shows">
            {LAYERS.map((l) => <button key={l.id} type="button" aria-pressed={layer === l.id} onClick={() => setLayer(l.id)}>{l.label}</button>)}
          </div>
          <span className="muted worldmap-said">{said}</span>
          <span className="spacer" />
          <button type="button" className="ghost small worldmap-close" onClick={onClose} aria-label="Close the map" title="Close (Esc)">×</button>
        </header>
        <div className="worldmap-stage" ref={stage} data-layer={layer}>
          <div className="worldmap-sheet" ref={sheet} aria-hidden="true" />
          <svg className="worldmap-pins" aria-hidden="true">
            {names.map((n) => {
              if (n.kind !== "area" || !n.pin) return null;
              const x = Math.max(n.box.x, Math.min(n.box.x + n.box.w, n.at[0])), y = Math.max(n.box.y, Math.min(n.box.y + n.box.h, n.at[1]));
              return <g key={n.id}><path d={`M${n.at[0]} ${n.at[1]}L${x} ${y}`} />{n.dot ? <circle cx={n.at[0]} cy={n.at[1]} r={4.5} /> : null}</g>;
            })}
          </svg>
          {names.map((n) => {
            const style: CSSProperties = { left: n.box.x, top: n.box.y, width: n.box.w, height: n.box.h };
            return n.area
              ? <button key={n.id} type="button" className="worldmap-place" style={style} title={n.area.hint} aria-label={`Go to ${n.label}`} onClick={() => onGo(n.area!)}>{n.label}</button>
              : <span key={n.id} className={`worldmap-name ${n.kind}`} style={style}>{n.two ? <span>{n.label.slice(0, n.label.lastIndexOf(" "))}<br />{n.label.slice(n.label.lastIndexOf(" ") + 1)}</span> : n.label}</span>;
          })}
          <div className={where.layer === layer ? "map-arrow large" : "map-arrow large elsewhere"} ref={arrow} role="img" aria-label="You are here"><Arrow /></div>
          {layer === "under" ? (
            <div className="worldmap-depth" role="img" aria-label={`Darker is deeper, down to ${DEEPEST} m. ${said}.`}>
              <div className="worldmap-scale" style={{ background: scaleOf() }}>{where.layer === "under" ? <div className="worldmap-deep" ref={deep} style={{ left: `${Math.min(100, (where.depth / DEEPEST) * 100)}%` }} /> : null}</div>
              <div className="worldmap-marks">{MARKS.map((m) => <span key={m} style={{ left: `${(m / DEEPEST) * 100}%` }}>{m ? `${m}` : "0 m"}</span>)}</div>
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
