import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Box3, BufferAttribute, BufferGeometry, Color, Frustum, Group, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Vector3 } from "three";
import type { Rect } from "../building.ts";
import { usePace } from "../Pace.tsx";
import { away } from "./land.ts";
import { hazed } from "./haze.ts";
import { BOTTOM, MASSIF, RUN, TOP } from "./mountain.ts";
import { CHAIRS, SKIERS, SkiArea, placement, type Placement } from "./ski.ts";
import { cablePoints, chair, liftStructure, skierCarving, skierSitting, skierStanding } from "./skiShapes.ts";

/** Chairs and skiers are drawn and animated only within this plan distance of the ski area, in view. */
export const SKI_NEAR = 420;
/** The lift's towers and cable are drawn within this distance; beyond, only the haze-softened massif. */
export const LIFT_FAR = 1200;
const JACKETS = ["#c7372f", "#1f5fa8", "#f2c230", "#2f8f5b", "#7a3fa0", "#e2682a", "#13a0b5", "#202733"];
const ZERO = new Matrix4().makeScale(0, 0, 0);

/** Read by the opt-in wilds measurement hook only. */
export const skiStatus = { outside: false, massif: false, lift: false, movers: false, animating: false, frames: 0, seconds: 0, skiers: [] as Placement[] };

interface Drawing {
  root: Group;
  massif: Mesh;
  lift: Group;
  movers: Group;
  chairs: InstancedMesh;
  skiers: InstancedMesh[];
  area: SkiArea;
  requested: boolean;
  request: () => void;
}

/**
 * The ski mountain's drawing: a coarse massif past the resident chunks (built once, off-thread, the
 * first time anyone goes outside), the lift's static structure and cable, and fixed-capacity
 * instanced chairs and skiers. Indoors, behind you or far away it is hidden and does no work.
 */
export function Ski({ office }: { office: Rect }) {
  const { scene, camera } = useThree();
  const pace = usePace();
  const drawing = useRef<Drawing | null>(null);
  const scratch = useRef({ o: new Object3D(), p: placement(), frustum: new Frustum(), m: new Matrix4(), probe: new PerspectiveCamera(), massifBox: new Box3(), skiBox: new Box3() });
  const size = JSON.stringify(office);
  useEffect(() => {
    const root = new Group();
    root.name = "Ski mountain";
    root.visible = false;
    scene.add(root);
    const area = new SkiArea(office);
    const solid = hazed(new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 }), "any");
    const massifMaterial = hazed(new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 }), "far");
    const dressed = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8 });
    dressed.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute float skiTint;")
        .replace("#include <color_vertex>", "#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\nvColor.rgb = mix(color.rgb, color.rgb * instanceColor.rgb, skiTint);\n#endif");
    };
    dressed.customProgramCacheKey = () => "ski-jacket-tint";
    hazed(dressed, "any");
    const cableMaterial = hazed(new LineBasicMaterial({ color: "#24282e" }), "any");

    const massif = new Mesh(new BufferGeometry(), massifMaterial);
    massif.frustumCulled = false; massif.visible = false; massif.name = "Ski mountain — far massif";
    const lift = new Group();
    const structure = new Mesh(liftStructure(area), solid);
    const cableGeometry = new BufferGeometry();
    cableGeometry.setAttribute("position", new BufferAttribute(cablePoints(area), 3));
    const cable = new LineSegments(cableGeometry, cableMaterial);
    for (const m of [structure, cable]) { m.frustumCulled = false; lift.add(m); }
    const movers = new Group();
    const chairs = new InstancedMesh(chair(), solid, CHAIRS);
    const skiers = [skierCarving(), skierStanding(), skierSitting()].map((g) => {
      const mesh = new InstancedMesh(g, dressed, SKIERS);
      for (let i = 0; i < SKIERS; i++) { mesh.setColorAt(i, new Color(JACKETS[i % JACKETS.length]!)); mesh.setMatrixAt(i, ZERO); }
      return mesh;
    });
    for (const m of [chairs, ...skiers]) { m.frustumCulled = false; movers.add(m); }
    root.add(massif, lift, movers);
    const d: Drawing = { root, massif, lift, movers, chairs, skiers, area, requested: false, request: () => {} };
    drawing.current = d;
    let worker: Worker | null = null;
    const s = scratch.current;
    s.massifBox.set(new Vector3(MASSIF.minX, -2, MASSIF.minZ), new Vector3(MASSIF.maxX, 175, MASSIF.maxZ));
    let minX = Math.min(BOTTOM.x, TOP.x), maxX = Math.max(BOTTOM.x, TOP.x), minZ = Math.min(BOTTOM.z, TOP.z), maxZ = Math.max(BOTTOM.z, TOP.z);
    for (let i = 0; i < RUN.length; i += 2) { minX = Math.min(minX, RUN[i]!); maxX = Math.max(maxX, RUN[i]!); minZ = Math.min(minZ, RUN[i + 1]!); maxZ = Math.max(maxZ, RUN[i + 1]!); }
    s.skiBox.set(new Vector3(minX - 25, -2, minZ - 25), new Vector3(maxX + 25, 135, maxZ + 25));
    // Started from the frame loop the first time the founder is outside; never indoors.
    d.request = () => {
      d.requested = true;
      worker = new Worker(new URL("./massifWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<{ positions: Float32Array; colors: Float32Array }>) => {
        massif.geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
        massif.geometry.setAttribute("color", new BufferAttribute(data.colors, 3));
        worker?.terminate(); worker = null;
      };
      worker.onerror = (e) => console.error("Ski massif worker failed", e.message);
      worker.postMessage({ office });
    };
    return () => {
      worker?.terminate();
      drawing.current = null;
      scene.remove(root);
      for (const m of [chairs, ...skiers]) m.dispose();
      for (const g of [massif.geometry, structure.geometry, cableGeometry, chairs.geometry, ...skiers.map((m) => m.geometry)]) g.dispose();
      for (const m of [solid, massifMaterial, dressed, cableMaterial]) m.dispose();
    };
  }, [scene, size]);

  useFrame(() => {
    const d = drawing.current;
    if (!d) return;
    const { x, z } = camera.position;
    const outside = away(office, x, z) > 4;
    skiStatus.outside = outside;
    if (!outside || document.visibilityState !== "visible") {
      d.root.visible = false;
      skiStatus.massif = skiStatus.lift = skiStatus.movers = skiStatus.animating = false;
      return;
    }
    if (!d.requested) d.request();
    const s = scratch.current;
    // The camera's own frustum ends at its far plane; the mountain is seen well beyond that.
    const probe = s.probe, lens = camera as PerspectiveCamera;
    if (probe.fov !== lens.fov || probe.aspect !== lens.aspect || probe.near !== lens.near || probe.far !== 5000) {
      probe.fov = lens.fov; probe.aspect = lens.aspect; probe.near = lens.near; probe.far = 5000; probe.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    s.frustum.setFromProjectionMatrix(s.m.multiplyMatrices(probe.projectionMatrix, camera.matrixWorldInverse));
    const box = s.skiBox, dx = Math.max(box.min.x - x, 0, x - box.max.x), dz = Math.max(box.min.z - z, 0, z - box.max.z);
    const distance = Math.hypot(dx, dz);
    const massifSeen = s.frustum.intersectsBox(s.massifBox), skiSeen = s.frustum.intersectsBox(box);
    d.massif.visible = massifSeen && d.massif.geometry.getAttribute("position") !== undefined;
    d.lift.visible = skiSeen && distance < LIFT_FAR;
    d.movers.visible = skiSeen && distance < SKI_NEAR;
    d.root.visible = d.massif.visible || d.lift.visible;
    skiStatus.massif = d.massif.visible; skiStatus.lift = d.lift.visible; skiStatus.movers = d.movers.visible;
    skiStatus.animating = d.movers.visible;
    if (!d.movers.visible) return;
    // Pure functions of the clock: nothing to catch up on after being out of view.
    const seconds = performance.now() / 1000, o = s.o, p = s.p;
    o.rotation.order = "YXZ";
    for (let i = 0; i < CHAIRS; i++) {
      d.area.chairAt(i, seconds, p);
      o.position.set(p.x, p.y, p.z); o.rotation.set(0, p.yaw, 0); o.updateMatrix();
      d.chairs.setMatrixAt(i, o.matrix);
    }
    for (let i = 0; i < SKIERS; i++) {
      d.area.skierAt(i, seconds, p);
      o.position.set(p.x, p.y, p.z); o.rotation.set(p.pitch, p.yaw, p.roll); o.updateMatrix();
      for (let k = 0; k < 3; k++) d.skiers[k]!.setMatrixAt(i, k === p.kind ? o.matrix : ZERO);
      if (skiStatus.skiers.length === SKIERS) Object.assign(skiStatus.skiers[i]!, p);
    }
    d.chairs.instanceMatrix.needsUpdate = true;
    for (const m of d.skiers) m.instanceMatrix.needsUpdate = true;
    skiStatus.frames++; skiStatus.seconds = seconds;
    // Watching the lift and the run is motion worth the 20 fps tier; never the outdoor 60 fps tier.
    pace?.moved(performance.now());
  }, -0.4);
  return null;
}
