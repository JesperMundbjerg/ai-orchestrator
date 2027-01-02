import { createContext, useContext, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferAttribute, Color, CylinderGeometry, Frustum, LatheGeometry, Matrix4, MeshStandardMaterial, Sphere, Vector2, type BufferGeometry, type Camera, type Group } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { BuildingPlan } from "./building.ts";
import type { Kit } from "./Furniture.tsx";
import type { Model } from "./furniture/placed.ts";
import { lookFor } from "./look.ts";
import { usePace } from "./Pace.tsx";
import { BAR_LENGTH, GymPlayback, gymCorner, gymSpot, newPose, PLATE_R, PLATFORM_H, restingBar, STATIONS, type Station } from "./gym.ts";
import { coolerAt, matsAt } from "./regulars.ts";
import type { Spot } from "./spatial.ts";

// The gym as drawn: its floor and stands go in with the building's furniture (`furnishGym`,
// scripts/blender/furniture_rooms.py), and what is lifted, the bars and their plates, is a few meshes on shared geometry and materials (`GymScene`).
// A bar is where its lifter's pose says while they train, and back where it rests otherwise: the
// lifter is whoever the gym's clock has at its station, an agent or a regular moving round.

export const GymContext = createContext<GymPlayback | null>(null);
export const useGym = () => useContext(GymContext);

const frustum = new Frustum(), projection = new Matrix4(), around = new Sphere();
/**
 * Whether someone training or playing at (x, z) may be in view, with all they hold and the shadow they
 * cast (the sun is high: under 2 m of it). What moves there asks the pacer for frames only then. Its pose
 * goes by the clock, so the first frame that shows it again shows it where it should be.
 */
export function inSight(camera: Camera, x: number, z: number): boolean {
  around.center.set(x, 1.1, z);
  around.radius = 3;
  return frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)).intersectsSphere(around);
}

const RUBBER = "#7b8186";

/** The gym's furniture, each station in its own frame (+z the way its lifter faces). */
export function furnishGym(kit: Kit, plan: BuildingPlan) {
  const { nook, half } = gymCorner(plan);
  // A rubber floor along the outer wall, behind the nook's sofa and plants.
  const floor = kit.at(nook.center, nook.facing);
  floor("fabric", [0, 0.003, -half + 1.45], [2 * half - 0.3, 0.006, 2.6], 0, RUBBER, "rubber");
  const stand = (station: Station, model: Model) => {
    const spot = gymSpot(plan, station);
    kit.put(model, spot.pos, spot.facing);
  };
  {
    // A lifting platform: an oak middle to stand on, rubber either side where the plates land.
    const spot = gymSpot(plan, "platform"), add = kit.at(spot.pos, spot.facing);
    for (let k = 0; k < 6; k++) add("wood", [-0.5 + k * 0.2, PLATFORM_H / 2, 0.05], [0.2, PLATFORM_H, 2]);
    for (const sx of [-1, 1]) add("fabric", [sx * 0.9, PLATFORM_H / 2, 0.05], [0.6, PLATFORM_H, 2], 0, "#5c6268", "rubber");
  }
  stand("rack", "gym-rack");
  stand("bench", "gym-bench");
  stand("pullup", "gym-pullup");
  // A plate tree by the wall between the stand and the bench.
  const tree = treeAt(plan);
  kit.put("gym-tree", tree.pos, tree.facing);
  // Where the regulars stretch and drink (regulars.ts); the cooler's bottle is Regulars.tsx's.
  const cooler = coolerAt(plan);
  kit.put("water-cooler", cooler.pos, cooler.facing);
  matsAt(plan).forEach((m, i) => kit.put("mat", m.pos, m.facing, [0, 0], 0, i % 2 ? "#b9795a" : "#6f9a88"));
}

/** Where the plate tree stands. */
function treeAt(plan: BuildingPlan): Spot {
  const { half, at, nook } = gymCorner(plan);
  return { pos: at(0.56, -half + 0.5), facing: nook.facing, zone: "lounge", group: "gym", approach: [] };
}

// Shared by every bar and plate: one geometry each, one material each finish.
const BAR = new CylinderGeometry(0.016, 0.016, 1, 8);
const DISC = new CylinderGeometry(1, 1, 1, 14);
/** A plate as a round of radius 1 and height 1: a rim, a recessed face and a hub. */
const PLATE = new LatheGeometry(([[0.1, -0.5], [0.25, -0.5], [0.3, -0.3], [0.78, -0.3], [0.84, -0.5], [1, -0.4], [1, 0.4], [0.84, 0.5], [0.78, 0.3], [0.3, 0.3], [0.25, 0.5], [0.1, 0.5]] as const).map(([x, y]) => new Vector2(x, y)), 15);
const STEEL = new MeshStandardMaterial({ color: "#c9cdd2", roughness: 0.35, metalness: 0.6 });

/** What each station's bar carries: plates from the inside out, as radius, thickness and colour. */
const LOADS: Record<Exclude<Station, "pullup">, Array<[number, number, string]>> = {
  platform: [[PLATE_R, 0.07, "#b8433a"], [PLATE_R, 0.05, "#2f5fa8"]],
  rack: [[0.22, 0.05, "#2b2f35"], [0.22, 0.05, "#2b2f35"], [0.16, 0.035, "#2b2f35"]],
  bench: [[0.2, 0.05, "#2b2f35"], [0.14, 0.035, "#2b2f35"]],
};

const PLATES = new MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
/** A round of radius `r` and width `w` lying across the bar at `x`. */
const round = (shape: BufferGeometry, x: number, r: number, w: number) =>
  shape.clone().applyMatrix4(new Matrix4().makeRotationZ(Math.PI / 2)).scale(w, r, r).translate(x, 0, 0);

/** A loaded bar as two shapes, the steel (bar and collars) and the plates in their colours: two draws, not one a piece. */
function loadedBar(station: Exclude<Station, "pullup">): { steel: BufferGeometry; plates: BufferGeometry } {
  // Loaded outside the uprights each bar rests in.
  let at = station === "rack" ? 0.7 : 0.62;
  const steel = [round(BAR, 0, 1, BAR_LENGTH)], discs: BufferGeometry[] = [];
  for (const [r, w, color] of LOADS[station]) {
    const { r: red, g, b } = new Color(color);
    for (const sx of [-1, 1]) {
      const disc = round(PLATE, sx * (at + w / 2), r, w), n = disc.attributes.position!.count, dye = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) dye.set([red, g, b], i * 3);
      discs.push(disc.setAttribute("color", new BufferAttribute(dye, 3)));
    }
    at += w + 0.004;
  }
  for (const sx of [-1, 1]) steel.push(round(DISC, sx * (at + 0.02), 0.035, 0.04));
  return { steel: mergeGeometries(steel), plates: mergeGeometries(discs) };
}
const LOADED = { platform: loadedBar("platform"), rack: loadedBar("rack"), bench: loadedBar("bench") };

/** The bars and plates. Only a bar being lifted in view asks the pacer for frames. */
export function GymScene({ plan }: { plan: BuildingPlan }) {
  const spots = useMemo(() => new Map(STATIONS.map((s) => [s, gymSpot(plan, s)] as const)), [plan]);
  return (
    <group name="gym">
      {(["platform", "rack", "bench"] as const).map((s) => <Barbell key={s} station={s} spot={spots.get(s)!} />)}
    </group>
  );
}

function Barbell({ station, spot }: { station: Exclude<Station, "pullup">; spot: Spot }) {
  const root = useRef<Group>(null);
  const gym = useGym();
  const pace = usePace();
  const pose = useMemo(newPose, []);
  // The lifter's height, looked up once each time someone new is at the station.
  const lifter = useRef<{ id: string | null; height: number }>({ id: null, height: 1 });
  useFrame(({ camera }) => {
    const g = root.current;
    if (!g) return;
    const id = gym?.lifterAt(station) ?? null;
    const l = lifter.current;
    if (id !== l.id) { l.id = id; l.height = id ? lookFor(id).height : 1; }
    const p = id ? gym!.pose(id, Date.now(), l.height, pose) : null;
    const h = p ? l.height : 1;
    if (p?.moving && inSight(camera, spot.pos[0], spot.pos[1])) pace?.moved(performance.now());
    if (!p) restingBar(station, pose);
    const f = spot.facing;
    g.position.set(spot.pos[0] + Math.sin(f) * pose.barZ * h, pose.barY * h, spot.pos[1] + Math.cos(f) * pose.barZ * h);
    g.rotation.y = f;
  });
  return (
    <group ref={root} name={`gym-bar:${station}`}>
      <mesh geometry={LOADED[station].steel} material={STEEL} castShadow />
      <mesh geometry={LOADED[station].plates} material={PLATES} castShadow />
    </group>
  );
}
