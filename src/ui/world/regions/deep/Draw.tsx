// The drawing under water outside the beach's reef: the view in every lake and cave (`Waters`), and
// plain grey walls for each space of the network (`plain`) until its builder's own drawing takes
// over (regions/draw.ts). Everything here costs nothing while the eye is above the water.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { Color, Group, MeshStandardMaterial, type Object3D, type Scene } from "three";
import type { Rect } from "../../building.ts";
import { usePace } from "../../Pace.tsx";
import { ground, WATER } from "../../wilds/land.ts";
import { dive, submerged, waterFog } from "../beach/dive.ts";
import { airBack, buildUnderwater, waterIn } from "../beach/Underwater.ts";
import { reefUniforms } from "../beach/UnderwaterShaders.ts";
import { WORLD } from "../index.ts";
import type { SpaceId } from "./network.ts";
import { buildWalls, type Walls } from "./networkMesh.ts";
import { eye as deepEye, toDay } from "./route.ts";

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
export const sight = { metres: 60 };

/** The view under water everywhere but over the beach's reef, which has its own (beach/Reef.tsx). */
export function Waters({ office }: { office: Rect }) {
  const { scene, camera, gl } = useThree();
  const pace = usePace();
  const officeKey = JSON.stringify(office);
  const built = useRef<{ view: ReturnType<typeof buildUnderwater>; root: Group; uniforms: ReturnType<typeof reefUniforms>; ready: boolean } | null>(null);
  const state = useRef({ under: false, colour: new Color(), me: {}, fog: { r: 0, g: 0, b: 0, near: 0, far: 0 } });
  useEffect(() => hideLand(scene), [scene]);
  useEffect(() => {
    const uniforms = reefUniforms(WATER), root = new Group();
    root.name = "Deep — waters";
    // The reef's own view, without a reef: the surface from below, the shafts and the tint. Its seabed and vents stay at the reef.
    const view = buildUnderwater(scene, camera, { x: 0, z: 0 }, 1, WATER, 120, uniforms, (x, z) => ground(x, z, office), []);
    for (const o of [...view.group.children]) if (o.name.endsWith("bubbles")) o.visible = false;
    root.add(view.group);
    scene.add(root);
    const b: NonNullable<typeof built.current> = { view, root, uniforms, ready: false };
    built.current = b;
    gl.compileAsync(root, camera, scene).catch(() => {}).finally(() => { b.ready = true; });
    root.visible = false;
    const s = state.current;
    return () => { airBack(scene, s.me); view.dispose(); scene.remove(root); built.current = null; s.under = false; };
  }, [scene, camera, gl, officeKey]);
  useFrame(() => {
    const b = built.current, s = state.current, p = camera.position;
    if (!b) return;
    // --- deep-light's look takes over from here: in a cave (`cave` true) this is a plain dark fog. ---
    const at = deepEye.at, cave = at.in === "network";
    const wet = p.y < WATER && (cave || ground(p.x, p.z, office) < WATER) && !(dive.site && !cave && submerged(dive.site, p.x, p.y, p.z));
    if (!wet) {
      if (s.under) { s.under = false; b.root.visible = false; airBack(scene, s.me); }
      return;
    }
    s.under = true;
    const depth = WATER - p.y, f = waterFog(depth, s.fog), dark = cave ? Math.min(1, Math.max(0, (toDay(at) - 6) / 40)) : 0;
    const wide = at.space === null || at.space === "tunnels" ? 0 : at.space === "atlantis" ? 110 : 50;
    s.colour.setRGB(f.r * (1 - 0.7 * dark), f.g * (1 - 0.7 * dark), f.b * (1 - 0.7 * dark));
    sight.metres = f.far + (cave ? 12 + wide : 0);
    waterIn(scene, s.me, s.colour, f.near, sight.metres);
    // The surface and its shafts only where they can be seen.
    b.root.visible = b.ready && !deepEye.buried;
    b.view.group.position.set(p.x, 0, p.z);
    b.view.look(s.colour, f.near, f.far, depth);
    b.uniforms.uTime.value = performance.now() / 1000;
    if (b.root.visible) pace?.moved(performance.now());
  });
  return null;
}

/** A space's walls in plain grey, drawn only under water. */
export function plain(space: SpaceId) {
  return function Plain() {
    const { scene, camera, invalidate } = useThree();
    const material = useMemo(() => new MeshStandardMaterial({ color: "#8b8f8e", roughness: 1 }), []);
    const root = useRef<{ group: Group; walls: Walls } | null>(null);
    useEffect(() => {
      const group = new Group(), p = camera.position;
      group.name = WORLD.byId(space)!.scene!.root;
      const walls = buildWalls(space, material, { near: [p.x, p.y, p.z], added: invalidate });
      group.add(walls.group);
      group.visible = false;
      scene.add(group);
      root.current = { group, walls };
      return () => { walls.dispose(); scene.remove(group); material.dispose(); root.current = null; };
    }, [scene, camera, material, invalidate]);
    useFrame(() => {
      if (!root.current) return;
      root.current.group.visible = camera.position.y < WATER;
      root.current.walls.within(camera.position, sight.metres);
    });
    return null;
  };
}
