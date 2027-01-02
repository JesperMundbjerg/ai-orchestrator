import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Box3, BufferAttribute, BufferGeometry, Frustum, Group, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } from "three";
import type { Rect } from "../../building.ts";
import { usePace } from "../../Pace.tsx";
import { away } from "../../wilds/land.ts";
import { hazed } from "../../wilds/haze.ts";
import { showSurface, terrainMaterial } from "../../wilds/terrain.ts";
import type { FarMesh } from "../far.ts";
import { BOTTOM, MASSIF, RUN, TOP } from "./mountain.ts";
import { Crowd } from "../../people/crowd.ts";
import { newPose } from "../../people/figure.ts";
import { PEOPLE } from "../../people/model.ts";
import { shadowDisc, shadowMaterial } from "../../people/shadow.ts";
import { CHAIRS, HANGER, POSE, SKIERS, STATION_CABLE, SkiArea, placement, stance, type Placement } from "./ski.ts";
import { manner, skier } from "./skiPeople.ts";
import { held, poles } from "./skiPose.ts";
import { lift as owlLift, skisHere, skisReady } from "./liftRide.ts";
import { board, riding, type Ride } from "./ride.ts";
import type { Riding } from "./liftRide.ts";
import { descend, descendHere, pairAt, skiing, type Descent, type Steered } from "./descent.ts";
import { skiSpot, spot } from "./anywhere.ts";
import { runPoint, type Run } from "./steer.ts";
import { cablePoints, chair, liftStructure, offPisteObstacles, owlSkis, snowClod } from "./skiShapes.ts";
import { mountain } from "./region.ts";
import { OffPisteFlora } from "./offPisteFlora.ts";
import { loadFlora } from "../../flora/model.ts";
import { viewOf } from "../../flora/stand.ts";

/** Chairs and skiers are drawn and animated only within this plan distance of the ski area, in view. */
export const SKI_NEAR = 420;
/** The lift's towers and cable are drawn within this distance; beyond, only the haze-softened massif. */
export const LIFT_FAR = 1200;
/** Everyone's own way of skiing (skiPeople.ts). */
const MANNERS = Array.from({ length: SKIERS }, (_, i) => manner(i));
/** The waiting pair stands on its tails, this far of each sunk in the snow, leaning back a little. */
const SUNK = 0.12, LEAN = 0.1;
/** A crash throws up CLODS clods of snow that fly out and fall back over PUFF seconds. */
const CLODS = 10, PUFF = 1.1;
/** Skidding, the clods spray from the skis, each flying SPRAY_FOR seconds: from SPRAY_FROM m/s and a skid of sine SPRAY_SKID, fully at twice those. */
const SPRAY_FOR = 0.45, SPRAY_FROM = 3, SPRAY_SKID = 0.2;
/** How much snow a skid sprays (0 none, 1 most): faster and more square across, more. */
const sprayOf = (v: number, skid: number) => Math.min(1, Math.max(0, v / SPRAY_FROM - 1)) * Math.min(1, Math.max(0, Math.abs(Math.sin(skid)) / SPRAY_SKID - 1));
/**
 * Everything is built round the region's own corner and the root placed there (docs/REGIONS.md,
 * rule 2), so a floating origin only has to move the root. The rules (ski.ts and the rest) and the
 * clicks stay in world metres: raycast hits come back in world space.
 */
const OX = mountain.bounds.minX, OZ = mountain.bounds.minZ, FAR = mountain.far!.bounds;

/** Read by the opt-in wilds measurement hook only. */
export const skiStatus = { outside: false, massif: false, lift: false, movers: false, animating: false, riding: false, skiing: false, ridingSkis: false, descent: null as Descent | null, steered: null as Steered | null, line: null as { since: number; start: number; top: number; boards: number; chair: number; seat: number } | null, frames: 0, seconds: 0, skiers: [] as Placement[] };
/** The steered state of the descent last put on (null before its first pose), for the measurement hook. */
export const steeredRun = (): Run | null => skiStatus.steered?.run() ?? null;
/**
 * For the opt-in measurement hook only: where on screen (CSS pixels) a chair that can be boarded
 * is, and the pair of skis waiting at the top station, if in view.
 */
export const skiProbe: { boardable: () => { x: number; y: number } | null; skis: () => { x: number; y: number } | null } = { boardable: () => null, skis: () => null };

interface Drawing {
  root: Group;
  massif: Mesh;
  lift: Group;
  /** The off-piste's trees and rocks, once the flora is loaded, and the stand-ins' box they are seen in. */
  flora: OffPisteFlora | null;
  offPiste: Box3;
  movers: Group;
  chairs: InstancedMesh;
  /** The skiers, once the people's model is loaded, and the soft shadow under each. */
  skiers: Crowd | null;
  shadows: InstancedMesh;
  /** The founder's pair of skis, standing at the top station; hidden while the owl wears them. */
  skis: Mesh;
  /** The snow a crash throws up (drawn only just after one). */
  puff: InstancedMesh;
  area: SkiArea;
  requested: boolean;
  request: () => void;
}

/**
 * The ski mountain's drawing: a coarse massif past the resident chunks (built once, off-thread, the
 * first time anyone goes outside), the lift's static structure and cable, and fixed-capacity
 * instanced chairs and the skiers, a crowd of the world's people (people/). Indoors, behind you or far away it is hidden and does no work.
 */
export function Ski({ office }: { office: Rect }) {
  const { scene, camera, gl, invalidate } = useThree();
  const pace = usePace();
  const drawing = useRef<Drawing | null>(null);
  const scratch = useRef({ stance: stance(), pose: newPose(), o: new Object3D(), p: placement(), here: spot(), frustum: new Frustum(), m: new Matrix4(), probe: new PerspectiveCamera(), massifBox: new Box3(), skiBox: new Box3() });
  const size = JSON.stringify(office);
  useEffect(() => {
    const root = new Group();
    root.name = "Ski mountain";
    root.visible = false;
    root.position.set(OX, 0, OZ);
    scene.add(root);
    const area = new SkiArea(office);
    const solid = hazed(new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 }), "any");
    const massifMaterial = terrainMaterial("far");
    const cableMaterial = hazed(new LineBasicMaterial({ color: "#24282e" }), "any");

    const massif = new Mesh(new BufferGeometry(), massifMaterial);
    massif.frustumCulled = false; massif.visible = false; massif.name = "Ski mountain — far massif";
    massif.position.set(FAR.minX - OX, 0, FAR.minZ - OZ); // farMesh builds it round its far bounds' corner
    const lift = new Group();
    const structure = new Mesh(liftStructure(area).translate(-OX, 0, -OZ), solid);
    const cableGeometry = new BufferGeometry();
    cableGeometry.setAttribute("position", new BufferAttribute(cablePoints(area), 3));
    cableGeometry.translate(-OX, 0, -OZ);
    const cable = new LineSegments(cableGeometry, cableMaterial);
    for (const m of [structure, cable]) { m.frustumCulled = false; lift.add(m); }
    // The off-piste's trees, rocks and stumps: one merged mesh, one draw call, culled out of view;
    // only the stumps once the flora draws the trees and rocks.
    const obstacles = new Mesh(offPisteObstacles(area).translate(-OX, 0, -OZ), solid);
    obstacles.name = "Ski mountain — off-piste obstacles";
    lift.add(obstacles);
    const offPiste = new Box3().setFromBufferAttribute(obstacles.geometry.getAttribute("position") as BufferAttribute).translate(new Vector3(OX, 0, OZ)).expandByScalar(1);
    const movers = new Group();
    const chairs = new InstancedMesh(chair(), solid, CHAIRS);
    const shade = shadowMaterial("#33415c", 0.55), shadows = new InstancedMesh(shadowDisc(), shade.material, SKIERS);
    shadows.name = "Ski mountain — skiers' shadows"; shadows.renderOrder = 1;
    for (const m of [chairs, shadows]) { m.frustumCulled = false; movers.add(m); }
    // One more mesh, one draw call (none when out of view or worn: the owl then draws them on its feet).
    const pair = pairAt(area), skis = new Mesh(owlSkis(), solid);
    skis.name = "Ski mountain — the founder's skis";
    movers.add(skis);
    skis.position.set(pair.x - OX, pair.y + 0.43 - SUNK, pair.z - OZ); skis.rotation.set(-Math.PI / 2 + LEAN, pair.yaw, 0, "YXZ");
    const waiting = new Sphere(new Vector3(pair.x, pair.y + 0.45, pair.z), 0.6);
    const puff = new InstancedMesh(snowClod(), solid, CLODS);
    puff.name = "Ski mountain — crash snow"; puff.frustumCulled = false; puff.visible = false;
    movers.add(puff);
    root.add(massif, lift, movers);
    const d: Drawing = { root, massif, lift, flora: null, offPiste, movers, chairs, skiers: null, shadows, skis, puff, area, requested: false, request: () => {} };
    drawing.current = d;
    let gone = false;
    loadFlora(gl).then((model) => gone || !model ? null : new OffPisteFlora(model, area, OX, OZ).warm(gl, camera, scene)).then((flora) => {
      if (!flora || gone) { flora?.dispose(); return; }
      d.flora = flora;
      lift.add(flora.group);
      obstacles.geometry.dispose();
      obstacles.geometry = offPisteObstacles(area, true).translate(-OX, 0, -OZ);
      invalidate();
    }, (error: unknown) => console.error("the flora model did not load; the off-piste keeps its simple trees", error));
    // Laps: skied into the lift line (or a chair clicked on skis), the chair takes the eagle up with
    // its skis on; at the top it glides off onto the pair's spot (the pair is the one on its feet)
    // and steers on from there, as from a click on the pair.
    const skiFrom = (descent: Descent) => {
      const steered = skiing(area, descent, lap);
      skiStatus.descent = descent; skiStatus.steered = steered; skiStatus.line = null;
      return steered;
    };
    const lap = (ride: Ride): Riding => riding(area, ride, { off: (seconds) => skiFrom(descend(area, seconds)) });
    // A click (not a drag) on a chair or on the lift's towers and stations puts the owl on a chair
    // going up; on the waiting skis (a generous sphere round them), puts them on and skis down.
    const el = gl.domElement, raycaster = new Raycaster(), ndc = new Vector2(), at = new Vector3();
    raycaster.far = LIFT_FAR;
    let pressed: { x: number; y: number } | null = null;
    const press = (e: PointerEvent) => void (pressed = e.button === 0 ? { x: e.clientX, y: e.clientY } : null);
    const release = (e: PointerEvent) => {
      const from = pressed;
      pressed = null;
      if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 6 || owlLift.riding || !root.visible || !lift.visible) return;
      const rect = el.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(movers.visible ? [chairs, structure] : [structure], false)[0];
      const toSkis = movers.visible && !owlLift.skiing && raycaster.ray.intersectSphere(waiting, at) ? at.distanceTo(raycaster.ray.origin) : Infinity;
      if (toSkis < (hit?.distance ?? Infinity)) {
        owlLift.skiing = skiFrom(descend(area, performance.now() / 1000));
        invalidate();
        return;
      }
      if (!hit) return;
      const ride = board(area, performance.now() / 1000, hit.point.x, hit.point.z, hit.object === chairs ? hit.instanceId ?? null : null);
      if (!ride) return;
      // From the skis straight onto a chair: they stay on, and at the top it skis off.
      const worn = owlLift.skiing !== null;
      owlLift.skiing = null;
      owlLift.riding = worn ? lap(ride) : riding(area, ride);
      invalidate();
    };
    el.addEventListener("pointerdown", press);
    el.addEventListener("pointerup", release);
    // "Put on skis" (WorldView's button, or K): on where the eagle is, or the nearest skiable snow.
    // The pair at the top station hides while they are worn, as when clicked, and is back once off.
    const here = spot();
    skisHere.putOn = () => {
      if (!skisHere.ready || owlLift.riding || owlLift.skiing) return false;
      const e = skisHere.eagle, at = skiSpot(area, e.x, e.z, e.yaw, here);
      if (!at) return false;
      owlLift.skiing = skiFrom(descendHere(area, performance.now() / 1000, at));
      skisReady(false);
      invalidate();
      return true;
    };
    if (new URLSearchParams(location.search).has("wildsMeasure")) {
      skiProbe.boardable = () => {
        const seconds = performance.now() / 1000, rect = el.getBoundingClientRect(), p = placement(), v = new Vector3();
        for (let c = 0; c < CHAIRS; c++) {
          area.chairAt(c, seconds, p);
          v.set(p.x, p.y - 2.2, p.z).project(camera);
          const r = board(area, seconds, p.x, p.z, c);
          if (r?.chair !== c || Math.abs(v.x) >= 0.9 || Math.abs(v.y) >= 0.9 || v.z >= 1) continue;
          // Only where a click there reaches this chair first, not the station or another chair in front.
          raycaster.setFromCamera(ndc.set(v.x, v.y), camera);
          const hit = raycaster.intersectObjects([chairs, structure], false)[0];
          if (hit?.object === chairs && hit.instanceId === c) return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
        }
        return null;
      };
      skiProbe.skis = () => {
        if (owlLift.skiing || owlLift.riding?.skis || !root.visible || !movers.visible) return null;
        const rect = el.getBoundingClientRect(), v = new Vector3(pair.x, pair.y + 0.45, pair.z).project(camera);
        return Math.abs(v.x) < 0.95 && Math.abs(v.y) < 0.95 && v.z < 1 ? { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height } : null;
      };
    }
    let worker: Worker | null = null;
    const s = scratch.current;
    s.massifBox.set(new Vector3(MASSIF.minX, -2, MASSIF.minZ), new Vector3(MASSIF.maxX, 175, MASSIF.maxZ));
    let minX = Math.min(BOTTOM.x, TOP.x), maxX = Math.max(BOTTOM.x, TOP.x), minZ = Math.min(BOTTOM.z, TOP.z), maxZ = Math.max(BOTTOM.z, TOP.z);
    for (let i = 0; i < RUN.length; i += 2) { minX = Math.min(minX, RUN[i]!); maxX = Math.max(maxX, RUN[i]!); minZ = Math.min(minZ, RUN[i + 1]!); maxZ = Math.max(maxZ, RUN[i + 1]!); }
    s.skiBox.set(new Vector3(minX - 25, -2, minZ - 25), new Vector3(maxX + 25, 135, maxZ + 25));
    // Started from the frame loop the first time the founder is outside; never indoors.
    d.request = () => {
      d.requested = true;
      PEOPLE.use(gl).then((model) => gone ? null : new Crowd(model, Array.from({ length: SKIERS }, (_, i) => skier(i)), "Ski mountain — skiers").warm(gl, camera, scene)).then((crowd) => {
        if (!crowd || gone) { crowd?.dispose(); return; }
        d.skiers = crowd;
        movers.add(crowd.mesh);
        invalidate();
      }, (error: unknown) => console.error("the people model did not load; nobody skis", error));
      worker = new Worker(new URL("../farWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<FarMesh>) => {
        showSurface(massif.geometry, data, new BufferAttribute(data.index, 1));
        worker?.terminate(); worker = null;
      };
      worker.onerror = (e) => console.error("Ski massif worker failed", e.message);
      worker.postMessage({ office, region: "mountain" });
    };
    return () => {
      el.removeEventListener("pointerdown", press);
      el.removeEventListener("pointerup", release);
      skisHere.putOn = null;
      skisReady(false);
      skiProbe.boardable = () => null;
      skiProbe.skis = () => null;
      owlLift.riding = null;
      owlLift.skiing = null;
      worker?.terminate();
      gone = true;
      d.flora?.dispose();
      d.skiers?.dispose();
      if (d.requested) PEOPLE.release();
      shade.material.dispose(); shade.alpha.dispose();
      drawing.current = null;
      scene.remove(root);
      for (const m of [chairs, puff, shadows]) m.dispose();
      for (const g of [massif.geometry, structure.geometry, cableGeometry, obstacles.geometry, chairs.geometry, skis.geometry, puff.geometry, shadows.geometry]) g.dispose();
      for (const m of [solid, massifMaterial, cableMaterial]) m.dispose();
    };
  }, [scene, size, gl, camera, invalidate]);

  useFrame(() => {
    const d = drawing.current;
    if (!d) return;
    const { x, z } = camera.position;
    const outside = away(office, x, z) > 4;
    skiStatus.outside = outside;
    skiStatus.riding = owlLift.riding !== null;
    skiStatus.skiing = owlLift.skiing !== null;
    skiStatus.ridingSkis = owlLift.riding?.skis === true;
    const line = owlLift.skiing !== null && owlLift.skiing === skiStatus.steered ? skiStatus.steered.line() : null;
    if (line && skiStatus.line?.since !== line.since) skiStatus.line = { since: line.since, start: line.start, top: line.top, boards: line.ride.since, chair: line.ride.chair, seat: line.ride.seat };
    if (!outside || document.visibilityState !== "visible") {
      skisReady(false);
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
    // Whether the eagle is on the mountain, free to put its skis on (not on them, not on the lift).
    const e = skisHere.eagle, at = !owlLift.riding && !owlLift.skiing ? skiSpot(d.area, e.x, e.z, e.yaw, s.here) : null;
    skisReady(at !== null, at?.moved);
    const massifSeen = s.frustum.intersectsBox(s.massifBox), skiSeen = s.frustum.intersectsBox(box);
    d.massif.visible = massifSeen && d.massif.geometry.getAttribute("position") !== undefined;
    d.lift.visible = skiSeen && distance < LIFT_FAR;
    d.movers.visible = skiSeen && distance < SKI_NEAR;
    if (d.flora) {
      d.flora.group.visible = d.lift.visible && s.frustum.intersectsBox(d.offPiste);
      if (d.flora.group.visible) d.flora.look(x, camera.position.y, z, viewOf(camera as PerspectiveCamera));
    }
    d.root.visible = d.massif.visible || d.lift.visible;
    skiStatus.massif = d.massif.visible; skiStatus.lift = d.lift.visible; skiStatus.movers = d.movers.visible;
    skiStatus.animating = d.movers.visible;
    if (!d.movers.visible) return;
    // Pure functions of the clock: nothing to catch up on after being out of view.
    const seconds = performance.now() / 1000, o = s.o, p = s.p;
    o.rotation.order = "YXZ";
    for (let i = 0; i < CHAIRS; i++) {
      d.area.chairAt(i, seconds, p);
      o.position.set(p.x - OX, p.y, p.z - OZ); o.rotation.set(0, p.yaw, 0); o.updateMatrix();
      d.chairs.setMatrixAt(i, o.matrix);
    }
    const people = d.skiers;
    people?.from(lens, gl);
    for (let i = 0; i < SKIERS; i++) {
      d.area.skierAt(i, seconds, p);
      const me = MANNERS[i]!, x0 = p.x - OX, z0 = p.z - OZ;
      o.position.set(x0, p.y + 0.02, z0); o.rotation.set(p.pitch, p.yaw, 0);
      // Nobody's shadow while on the chair, and none under nobody.
      o.scale.set(0.6, 1, 1.05); if (!people || p.kind === POSE.sit) o.scale.setScalar(0);
      o.updateMatrix(); d.shadows.setMatrixAt(i, o.matrix); o.scale.setScalar(1);
      if (people?.look(i, x0, p.y + (p.kind === POSE.sit ? 0 : 0.9), z0, 1.7)) {
        d.area.stanceAt(i, seconds, s.stance);
        const body = people.figure(i);
        body.solve(held(s.pose, me, s.stance, -p.roll, seconds, d.area.skiers[i]!.seat > 0 ? -1 : 1, (STATION_CABLE - HANGER) / me.scale));
        poles(body);
        o.position.y = p.y; o.rotation.z = p.roll; o.scale.setScalar(me.scale); o.updateMatrix(); o.scale.setScalar(1);
        people.write(i, o.matrix);
      }
      if (skiStatus.skiers.length === SKIERS) Object.assign(skiStatus.skiers[i]!, p);
    }
    // On the owl's feet while it skis or rides with them on, the owl draws them (Bird, in its
    // bindings); back at the top once off.
    d.skis.visible = owlLift.skiing === null && owlLift.riding?.skis !== true;
    // Just after a crash: clods of snow fly out round the eagle and fall back. Skidding at speed, the
    // same clods spray from its skis the way it goes, as many and as far as it skids.
    const run = owlLift.skiing !== null && owlLift.skiing === skiStatus.steered ? skiStatus.steered.run() : null, since = run && run.hit >= 0 ? seconds - run.hitAt : Infinity;
    const crashed = since >= 0 && since < PUFF, spray = run && !crashed && run.fallen <= 0 ? sprayOf(run.v, run.skid) : 0;
    d.puff.visible = crashed || spray > 0;
    if (d.puff.visible && run) {
      const at = run, ground = d.area.groundAt(at.x, at.z);
      const travel = run.yaw + run.skid, fx = Math.sin(travel), fz = Math.cos(travel);
      for (let i = 0; i < CLODS; i++) {
        if (crashed) {
          const t = since / PUFF, angle = i * 2.39996 + run.crashes, out = (0.6 + 0.25 * (i % 3)) * (0.4 + 2.2 * t), up = (0.8 + 0.3 * (i % 4)) * t - 1.4 * t * t;
          o.position.set(at.x - OX + Math.sin(angle) * out, ground + 0.25 + Math.max(0, up * 1.8), at.z - OZ + Math.cos(angle) * out);
          o.rotation.set(angle, angle * 2, 0); o.scale.setScalar(0.45 * (1 - t) * (0.7 + 0.15 * (i % 3)));
        } else {
          // Each clod's own short flight, staggered round the loop: out ahead and a little to either side, up off the snow under it and back down.
          const t = (seconds / SPRAY_FOR + i / CLODS) % 1, across = ((i % 5) - 2) * 0.22, out = (0.4 + 1.4 * t) * spray, up = (1.2 * t - 1.3 * t * t) * spray;
          const x = at.x + (fx + fz * across) * out, z = at.z + (fz - fx * across) * out;
          o.position.set(x - OX, d.area.groundAt(x, z) + 0.06 + Math.max(0, up), z - OZ);
          o.rotation.set(i + t * 3, i * 2, 0); o.scale.setScalar(0.22 * spray * (1 - 0.7 * t) * (0.7 + 0.15 * (i % 3)));
        }
        o.updateMatrix();
        d.puff.setMatrixAt(i, o.matrix);
      }
      o.scale.setScalar(1);
      d.puff.instanceMatrix.needsUpdate = true;
    }
    d.chairs.instanceMatrix.needsUpdate = true;
    d.shadows.instanceMatrix.needsUpdate = true;
    skiStatus.frames++; skiStatus.seconds = seconds;
    // Watching the lift and the run is motion worth the 20 fps tier; never the outdoor 60 fps tier.
    pace?.moved(performance.now());
  }, -0.4);
  return null;
}
