// The drawing under water outside the beach's reef: the view in every lake and cave (`Waters`), and
// the walls of each space of the network in the shared look's stone (`plain`), which a world's
// builder's own drawing takes over (regions/draw.ts). Everything here costs nothing while the eye is above the water.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { BufferAttribute, BufferGeometry, Color, Group, Mesh, type Object3D, type Scene } from "three";
import type { Rect } from "../../building.ts";
import { usePace } from "../../Pace.tsx";
import { ground, WATER } from "../../wilds/land.ts";
import { dive, submerged, waterFog } from "../beach/dive.ts";
import { airBack, buildUnderwater, waterIn } from "../beach/Underwater.ts";
import { reefUniforms } from "../beach/UnderwaterShaders.ts";
import { WORLD } from "../index.ts";
import { HALL_LIGHT, LIGHTS } from "./holes.ts";
import { openings } from "./look/daylight.ts";
import { rockMaterial, type RockLook } from "./look/rock.ts";
import { deep } from "./look/state.ts";
import { restLook, stepLook, warmLook } from "./look/uniforms.ts";
import { deepView, type DeepView } from "./look/view.ts";
import { mouthNear, WORLD_IDS, type SpaceId } from "./network.ts";
import { buildWalls, type Walls } from "./networkMesh.ts";
import { eye as deepEye, toDay, toRegion } from "./route.ts";

/** Scene objects whose names start with these (the founder's animal and its dive gear are "founder-…"), and lights, are drawn in the caves; nothing else at the top of the scene is. */
const KEPT = (o: Object3D) => o.name.startsWith("Deep") || o.name.startsWith("founder-") || "isLight" in o || "isCamera" in o;

/** With `?wildsMeasure` the names drawn at the top of the scene are kept for the headless check (`__wilds.swim().drawn`). */
const MEASURED = new URLSearchParams(location.search).has("wildsMeasure");

/**
 * While the eye is buried (route.ts), leaves everything of the land out of the render: the land, the
 * forest, the animals, the office, the other regions. Each object's `visible` is put back right after
 * the render, so nothing else ever sees it changed.
 */
function hideLand(scene: Scene): () => void {
  const hidden: Object3D[] = [], before = scene.onBeforeRender, after = scene.onAfterRender;
  const lit = new WeakMap<Object3D, boolean>();
  const hasLight = (o: Object3D) => {
    let has = lit.get(o);
    if (has === undefined) {
      has = Boolean(o.getObjectByProperty("isLight" as keyof Object3D, true));
      lit.set(o, has);
    }
    return has;
  };
  scene.onBeforeRender = function (...args) {
    before.apply(this, args);
    if (!deepEye.buried) { if (MEASURED) scene.userData.drawn = scene.children.filter((o) => o.visible).map((o) => o.name); return; }
    for (const o of scene.children) if (o.visible && !KEPT(o) && !hasLight(o)) { o.visible = false; hidden.push(o); }
    if (MEASURED) scene.userData.drawn = scene.children.filter((o) => o.visible).map((o) => o.name);
  };
  scene.onAfterRender = function (...args) {
    for (const o of hidden) o.visible = true;
    hidden.length = 0;
    after.apply(this, args);
  };
  return () => { scene.onBeforeRender = before; scene.onAfterRender = after; };
}

/** How far the water lets the eye see now, metres: walls further off are not drawn. */
export const sight = { metres: 45 };
/** The look's openings are registered this far beyond a mouth's basin, where they still give full daylight; further out in a lake it is open water, as light everywhere. */
const BY_MOUTH = 3;
const REST_MS = 25_000;
/** Seconds for the look to take the animal over as it goes under, and to give it back. */
const INSIDE_S = 0.35;
/** The dusk of a lake gives way to a cave's own light over this many metres past its mouth. */
const DUSK = 14;

/** The view under water everywhere: in the lakes over the land's own light, in the caves by the shared look (look/). The beach's reef keeps its own (beach/Reef.tsx). */
export function Waters({ office }: { office: Rect }) {
  const { scene, camera, gl } = useThree();
  const pace = usePace();
  const officeKey = JSON.stringify(office);
  const built = useRef<{ lake: ReturnType<typeof buildUnderwater>; root: Group; uniforms: ReturnType<typeof reefUniforms>; ready: boolean; cave: DeepView | null; caveReady: boolean } | null>(null);
  const state = useRef({ under: false, near: 0, colour: new Color(), me: {}, fog: { r: 0, g: 0, b: 0, near: 0, far: 0 } });
  useEffect(() => hideLand(scene), [scene]);
  useEffect(() => {
    const uniforms = reefUniforms(WATER), root = new Group();
    root.name = "Deep — waters";
    // The reef's own view, without a reef: the surface from below, the shafts and the tint. Its seabed and vents stay at the reef.
    const lake = buildUnderwater(scene, camera, { x: 0, z: 0 }, 1, WATER, 120, uniforms, (x, z) => ground(x, z, office), []);
    for (const o of lake.group.children) if (o.name.endsWith("bubbles")) o.visible = false;
    root.add(lake.group);
    scene.add(root);
    const b: NonNullable<typeof built.current> = { lake, root, uniforms, ready: false, cave: null, caveReady: false };
    built.current = b;
    gl.compileAsync(root, camera, scene).catch(() => {}).finally(() => { b.ready = true; });
    root.visible = false;
    const s = state.current;
    return () => {
      airBack(scene, s.me);
      lake.dispose(); b.cave?.dispose();
      if (b.cave) { scene.remove(b.cave.group); restLook(); }
      openings.set([]);
      deep.inside = 0;
      scene.remove(root); built.current = null; s.under = false;
    };
  }, [scene, camera, gl, officeKey]);
  useFrame((_, dt) => {
    const b = built.current, s = state.current, p = camera.position;
    if (!b) return;
    const at = deepEye.at, cave = at.in === "network", wet = p.y < WATER && (cave || ground(p.x, p.z, office) < WATER);
    deep.eye.x = p.x; deep.eye.y = p.y; deep.eye.z = p.z;
    deep.inside = Math.max(0, Math.min(1, deep.inside + (wet ? 1 : -1) * Math.min(dt, 0.1) / INSIDE_S));
    const mouth = mouthNear(p.x, p.z, BY_MOUTH), lit = cave || (mouth !== null && p.y < WATER + 12) ? ALL : NONE;
    // A hall's faint light comes up as the swimmer nears it, and is not there in the tunnels further off.
    for (const [i, id] of WORLD_IDS.entries()) { const t = Math.min(1, toRegion(at, id) / HALL_FAR); HALLS[i]!.strength = HALL_LIGHT[id].strength! * (1 - t * t * (3 - 2 * t)); }
    if (openings.list !== lit) openings.set(lit);
    // The caves' own view, from the first time one is near.
    if (lit === ALL && !b.cave) {
      const view = b.cave = deepView();
      view.group.visible = false;
      scene.add(view.group);
      void warmLook(gl).then(() => gl.compileAsync(view.group, camera, scene)).catch(() => {}).then(() => { b.caveReady = true; });
    }
    // Well away for longer than the regions are kept (draw.ts KEEP_MS), the look's pictures are let go too.
    const now = performance.now();
    if (lit === ALL || at.in !== "out" || mouthNear(p.x, p.z, 40)) s.near = now;
    else if (b.cave && b.caveReady && now - s.near > REST_MS) { scene.remove(b.cave.group); b.cave.dispose(); b.cave = null; b.caveReady = false; restLook(); }
    if (deep.inside > 0 || wet) stepLook(dt, WATER);
    if (b.cave) b.cave.group.visible = b.caveReady && wet && lit === ALL;
    const back = b.cave?.group.getObjectByName("Deep — far water");
    if (back) back.visible = cave;
    if (!wet || (!cave && dive.site && submerged(dive.site, p.x, p.y, p.z))) {
      if (s.under) { s.under = false; b.root.visible = false; airBack(scene, s.me); }
      return;
    }
    s.under = true;
    const depth = WATER - p.y, f = waterFog(depth, s.fog), dusk = cave ? Math.min(1, toDay(at) / DUSK) : 0;
    sight.metres = !cave ? f.far : at.space === "atlantis" ? 130 : at.space === "tunnels" ? 45 : 90;
    s.colour.setRGB(f.r * (1 - dusk), f.g * (1 - dusk), f.b * (1 - dusk));
    waterIn(scene, s.me, s.colour, f.near, f.far);
    // The surface, its shafts and the lake's tint, gone by the time the land is out of sight.
    b.root.visible = b.ready && dusk < 1;
    b.lake.group.position.set(p.x, 0, p.z);
    b.lake.look(s.colour, f.near, f.far, depth, 1 - dusk);
    b.uniforms.uTime.value = performance.now() / 1000;
    // The silt, the shafts and the surface move.
    pace?.moved(performance.now());
  });
  return null;
}
const NONE: typeof LIGHTS = [];
const HALL_FAR = 30, HALLS = WORLD_IDS.map((id) => ({ ...HALL_LIGHT[id] })), ALL: typeof LIGHTS = [...LIGHTS, ...HALLS];

/** Above the water only a mouth's own shaft is built, this far down from its bed. */
const SHAFT = 16;
/** A world's stone until its builder gives it its own. */
const STONE: Record<SpaceId, RockLook> = {
  tunnels: {}, "glow-cavern": { pale: "#6f7f86", dark: "#242c33", life: 0.55 }, atlantis: { pale: "#a1967f", dark: "#4a463f", life: 0.4 }, "the-deep": { pale: "#67645f", dark: "#1f1e20", life: 0.12 },
};
/** A space's walls in the shared look's stone, drawn only under water. */
export function plain(space: SpaceId) {
  return function Plain() {
    const { scene, camera, gl, invalidate } = useThree();
    const root = useRef<{ group: Group; walls: Walls; ready: boolean } | null>(null);
    useEffect(() => {
      const group = new Group(), material = rockMaterial(STONE[space], { baked: true });
      group.name = WORLD.byId(space)!.scene!.root;
      const walls = buildWalls(space, material, { added: invalidate });
      group.add(walls.group);
      group.visible = false;
      scene.add(group);
      const r: NonNullable<typeof root.current> = { group, walls, ready: false };
      root.current = r;
      // Its program, compiled aside on a triangle that is never drawn.
      const g = new BufferGeometry();
      for (const [name, n] of [["position", 3], ["normal", 3], ["aDeep", 2]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(3 * n), n));
      void warmLook(gl).then(() => gl.compileAsync(new Mesh(g, material), camera, scene)).catch(() => {}).then(() => { r.ready = true; g.dispose(); invalidate(); });
      return () => { walls.dispose(); scene.remove(group); material.dispose(); root.current = null; };
    }, [scene, camera, gl, invalidate]);
    useFrame(() => {
      const r = root.current, p = camera.position;
      if (!r) return;
      r.group.visible = r.ready && p.y < WATER;
      const mouth = p.y < WATER ? null : mouthNear(p.x, p.z, 60);
      if (p.y < WATER) r.walls.near(p, sight.metres);
      else if (mouth && space === "tunnels") r.walls.near({ x: mouth.x, y: mouth.bed - SHAFT / 2, z: mouth.z }, SHAFT, SHAFT / 2);
    });
    return null;
  };
}
