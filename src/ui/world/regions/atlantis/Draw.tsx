// Atlantis as the wilds draw it: the hall's rock in the city's own stone, the city (city.ts), what swims over it
// (swimmers.ts) and its lights, under the shared look (../deep/look). Loaded and let go by the way to swim here
// (regions/draw.ts `along`); made a piece a frame, and shown only once the GPU has all of it. docs/ATLANTIS.md.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { BufferAttribute, BufferGeometry, Group, Mesh, Vector3 } from "three";
import type { Rect } from "../../building.ts";
import { WATER } from "../../wilds/land.ts";
import { sight } from "../deep/Draw.tsx";
import { glows, type Glow } from "../deep/look/glow.ts";
import { rockMaterial } from "../deep/look/rock.ts";
import { CLEAR, warmLook, water, type Water } from "../deep/look/uniforms.ts";
import { buildWalls, type Walls } from "../deep/networkMesh.ts";
import { eye as deepEye, toRegion } from "../deep/route.ts";
import { addSolid } from "../deep/swimSolids.ts";
import { WORLD } from "../index.ts";
import { buildCity, type City } from "./city.ts";
import { buildGlints } from "./glints.ts";
import { frame, loadKit } from "./kit.ts";
import { ORIGIN, PEARL, PIECES } from "./plan.ts";
import { CITY } from "./solids.ts";
import { buildSwimmers, type Swimmers } from "./swimmers.ts";

/** Old, clear water: the far side of the town is to be seen from the balcony. */
const OURS: Water = { lit: [0.011, 0.11, 0.168], dark: [0.0034, 0.0165, 0.029], takes: [0.022, 0.0115, 0.0098], milky: 0.5 };
/** The water clears over the last metres of a tunnel, from the first of these to the second, and never faster than in `CLEARS` seconds. */
const FROM = 34, TO = 4, CLEARS = 2.5;
/** As far as the hall is seen in its clear water, metres. */
const SEES = 130;
/** Further along the tunnels than this nothing of the city can be seen: the two in the west bend before their doors, the others look straight in. */
const hidden = (x: number) => x < ORIGIN.x - 60 ? 40 : 56;

/** What lights the stone near it: the pearl, every lamp and crystal, and the treasure room's own. */
function cityGlows(): Glow[] {
  const at = (x: number, y: number, z: number) => ({ x: ORIGIN.x + x, y: ORIGIN.y + y, z: ORIGIN.z + z });
  const all: Glow[] = [{ at: at(PEARL.x - 1, PEARL.y, PEARL.z), color: [0.95, 0.72, 0.5], reach: 24 }];
  for (const p of PIECES) {
    if (p.kind === "lamp") all.push({ at: at(p.x, p.y + 1.7, p.z), color: [0.42, 0.2, 0.06], reach: 11 });
    else if (p.kind === "crystal") all.push({ at: at(p.x, p.y + 1.2, p.z), color: [0.08, 0.55, 0.5], reach: 9 });
  }
  for (const z of [-3, 2]) all.push({ at: at(-2.5, 3, z), color: [0.8, 0.45, 0.18], reach: 9 });
  return all;
}

const mix = (to: number[], a: readonly number[], b: readonly number[], t: number) => { for (let i = 0; i < 3; i++) to[i] = a[i]! + (b[i]! - a[i]!) * t; };
/** The shared water, `t` of the way from everybody's to ours. */
function pour(t: number) {
  mix(water.lit, CLEAR.lit, OURS.lit, t); mix(water.dark, CLEAR.dark, OURS.dark, t); mix(water.takes, CLEAR.takes, OURS.takes, t);
  water.milky = CLEAR.milky + (OURS.milky - CLEAR.milky) * t;
}

interface Built { root: Group; walls: Walls; rock: boolean; town: Group; city: City | null; life: Swimmers | null; ready: boolean; clear: number }
let shown: { ready: boolean; steps: [string, number][] } | null = null;
/** `?wildsMeasure=1`: whether the city is shown, and how long each step of making it held the page (ms). */
export const measure = () => ({ atlantis: () => shown ?? { ready: false } });

export function Draw(_: { office: Rect }) {
  const { scene, camera, gl, invalidate } = useThree();
  const built = useRef<Built | null>(null);
  // The browser gave the GPU's memory back empty: everything is made again.
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const restored = () => setAgain((n) => n + 1);
    gl.domElement.addEventListener("webglcontextrestored", restored);
    return () => gl.domElement.removeEventListener("webglcontextrestored", restored);
  }, [gl]);
  useEffect(() => {
    const root = new Group(), town = new Group(), stone = rockMaterial({ life: -0.55, pale: "#857c6c", layered: 0.8 }, { baked: true });
    root.name = WORLD.byId("atlantis")!.scene!.root;
    root.visible = town.visible = false;
    const walls = buildWalls("atlantis", stone, { cell: 2.1, ledges: 4.2, added: invalidate });
    root.add(walls.group, town);
    scene.add(root);
    const b: Built = { root, walls, rock: false, town, city: null, life: null, ready: false, clear: 0 };
    built.current = b;
    let over = false;
    const undo: (() => void)[] = [], steps: [string, number][] = [];
    shown = { ready: false, steps };
    // One step a frame, so that none is long.
    const step = async <T,>(name: string, make: () => T): Promise<T> => { await frame(); const t = performance.now(), made = make(); steps.push([name, performance.now() - t]); return made; };
    const make = async () => {
      await warmLook(gl);
      // The rock's program, on a triangle that is never drawn.
      const g = new BufferGeometry();
      for (const [name, n] of [["position", 3], ["normal", 3], ["aDeep", 2]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(3 * n), n));
      await gl.compileAsync(new Mesh(g, stone), camera, scene).catch(() => {});
      g.dispose();
      b.rock = true;
      invalidate();
      const kit = await loadKit(gl, () => over);
      if (over) { kit.dispose(); return; }
      const city = await step("city", () => buildCity(kit));
      undo.push(() => city.dispose());
      if (over) return;
      const life = await step("life", () => buildSwimmers(new Vector3())), glints = buildGlints();
      undo.push(() => life.dispose(), () => glints.dispose());
      if (over) return;
      town.add(city.group, life.group, glints.points);
      city.ready(gl, camera);
      await gl.compileAsync(town, camera, scene).catch(() => {});
      if (over) return;
      const lights = cityGlows();
      for (const l of lights) glows.add(l);
      undo.push(() => { for (const l of lights) glows.remove(l); }, addSolid(CITY));
      b.city = city; b.life = life; b.ready = true;
      shown = { ready: true, steps };
      invalidate();
    };
    make().catch((e: unknown) => { if (!over) console.error("Atlantis could not be made", e); }).finally(() => { if (over) clear(); });
    const clear = () => { for (const f of undo.splice(0)) f(); };
    return () => {
      over = true;
      clear();
      walls.dispose(); stone.dispose();
      scene.remove(root);
      if (b.clear > 0) pour(0);
      built.current = null; shown = null;
    };
  }, [scene, camera, gl, invalidate, again]);
  const first = useRef(true);
  useFrame((_, dt) => {
    const b = built.current, p = camera.position;
    if (!b) return;
    const under = p.y < WATER, far = under && deepEye.at.in === "network" ? toRegion(deepEye.at, "atlantis") : Infinity;
    // The water: ours in the hall, everybody's by the tunnels' other ends. At once for who arrives by the menu.
    const want = Math.max(0, Math.min(1, (FROM - far) / (FROM - TO))), was = b.clear;
    b.clear = first.current ? want : was + Math.max(-dt / CLEARS, Math.min(dt / CLEARS, want - was));
    if (far < Infinity) first.current = false;
    if (b.clear > 0 || was > 0) pour(b.clear);
    b.root.visible = b.rock && under;
    if (!under) return;
    b.walls.near(p, Math.max(sight.metres, sight.metres + (SEES - sight.metres) * b.clear));
    const seen = b.ready && far < hidden(p.x);
    if (seen) { b.city!.look(p, b.town.visible ? Math.min(dt, 0.1) : undefined); b.life!.shy(camera); b.city!.ready(gl, camera); }
    b.town.visible = seen;
  });
  return null;
}
