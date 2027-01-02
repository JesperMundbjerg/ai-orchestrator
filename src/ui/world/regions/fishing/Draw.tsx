// The fishing spot's drawing, loaded lazily (regions/draw.ts). The model itself waits until the founder
// is outside or near the front door, from where the lake can be seen, and then dissolves in. Nothing
// moves and no frame is asked for indoors, with the tab hidden, far off or out of view.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Frustum, Matrix4, Sphere, Vector3, type PerspectiveCamera } from "three";
import type { Rect } from "../../building.ts";
import { usePace } from "../../Pace.tsx";
import { away } from "../../wilds/land.ts";
import { cost } from "../cost.ts";
import { CENTRE, fishing, REACH, WATER } from "./region.ts";
import { FISHER_MODEL } from "./Bodies.ts";
import { loadModel, Scene } from "./Scene.ts";

/** Nearer the front door than this the lake may soon be seen, so it loads. */
const DOOR = 14;
/** Seen within this of its middle (the fog ends before it), and fishing at the full rate within the nearer one. */
const SEEN = 150, LIVELY = 75;
/** Further off than this it is let go: model, textures and all. */
const GONE = 220;
/** A visitor this near is looked at. */
const MET = 14;

export const fishingStatus = { loaded: false, visible: false, active: false, ms: 0, shown: 0 };
let current: Scene | null = null;

export function Draw({ office }: { office: Rect }) {
  const { scene, camera, gl } = useThree();
  const pace = usePace();
  const [wanted, setWanted] = useState(false), [turn, setTurn] = useState(0);
  const drawn = useRef<Scene | null>(null);
  const scratch = useRef({ frustum: new Frustum(), m: new Matrix4(), ball: new Sphere(new Vector3(CENTRE.x, WATER + 1, CENTRE.z), Math.hypot(REACH.x, REACH.z)), eye: new Vector3() });
  const plan = JSON.stringify(office);
  useEffect(() => {
    if (!wanted) return;
    let stopped = false, made: Scene | null = null;
    Promise.all([loadModel(), FISHER_MODEL.use(gl)]).then(async ([model, people]) => {
      if (stopped) return;
      made = new Scene(model, people, office, (Math.random() * 2 ** 31) | 0);
      scene.add(made.root);
      await made.warm(gl, camera, scene);
      if (stopped) return;
      drawn.current = current = made; fishingStatus.loaded = true;
    }).catch((error: unknown) => console.error("the fishing spot did not load", error));
    return () => { stopped = true; drawn.current = current = null; fishingStatus.loaded = false; fishingStatus.visible = false; made?.dispose(); FISHER_MODEL.release(); };
  }, [wanted, turn, plan, scene, gl]);
  // The pictures' decoded copies are let go once uploaded, so a lost GPU memory means loading anew.
  useEffect(() => {
    const again = () => setTurn((n) => n + 1);
    gl.domElement.addEventListener("webglcontextrestored", again);
    return () => gl.domElement.removeEventListener("webglcontextrestored", again);
  }, [gl]);
  useFrame((_, delta) => {
    const { x, z } = camera.position, out = away(office, x, z) > 0, far = Math.hypot(x - CENTRE.x, z - CENTRE.z);
    if (!wanted && far < SEEN && (out || z > office.maxZ - DOOR)) setWanted(true);
    if (wanted && far > GONE) setWanted(false);
    const d = drawn.current;
    if (!d) return;
    const s = scratch.current;
    const visible = document.visibilityState === "visible" && far < SEEN && (out || z > office.maxZ - DOOR);
    d.root.visible = fishingStatus.visible = visible;
    camera.updateMatrixWorld();
    const active = visible && s.frustum.setFromProjectionMatrix(s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)).intersectsSphere(s.ball);
    fishingStatus.active = active; fishingStatus.shown = d.shown.value;
    if (!active) return;
    const now = performance.now();
    d.step(Math.min(delta, 0.25), far < MET + REACH.x ? s.eye.copy(camera.position) : null, camera as PerspectiveCamera, gl);
    fishingStatus.ms = performance.now() - now;
    if (out) { if (far < LIVELY) pace?.moved(now); else pace?.ambled(now); }
  });
  return null;
}

/** `window.__wilds.fishing()` for the headless checks: what it does, what it costs, and the party itself. */
export function measure() {
  return { fishing: () => ({ ...fishingStatus, cost: current ? cost(current.root) : null, people: current?.party.list.map((a) => ({ who: a.spec.who, phase: a.phase, t: a.t, catches: a.catches, fish: a.kind, short: { ...a.figure.short } })) ?? [] }), fishingScene: () => current };
}
