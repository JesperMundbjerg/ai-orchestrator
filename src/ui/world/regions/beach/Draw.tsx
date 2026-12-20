// The beach's drawing: everything built once round CENTRE (docs/REGIONS.md, rule 2) and disposed on
// unmount, in three meshes (the region's budget, SCENERY_BUDGET): the solids (courts, stands,
// palms, everything else: one merged vertex-coloured geometry), the two nets' see-through mesh, and
// the draped, painted sand. Each court's rally (Players.tsx's Rally) is mounted under the same root,
// so the headless budget check measures it with the rest. Hidden, and the rallies told to stop,
// indoors, with the tab hidden and beyond NEAR; a rally runs only while its court is near and in view.
// Nothing here moves, so it never asks for frames itself (the rallies do while active).
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { DoubleSide, Frustum, Group, Matrix4, Mesh, MeshStandardMaterial, Sphere, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Rect } from "../../building.ts";
import { away, ground } from "../../wilds/land.ts";
import { hazed } from "../../wilds/haze.ts";
import { cost } from "../cost.ts";
import { beach, CENTRE, COURT_YAW, COURTS, LEVEL, PAD, RALLY_SHARE } from "./region.ts";
import { courtNet, courtSolids, netTexture, type CourtLook } from "./court.ts";
import { Rally, RALLY_BUDGET } from "./courtRally.tsx";
import { Parts } from "./sceneryParts.ts";
import { scenery } from "./scenery.ts";
import { sandGeometry, sandTexture } from "./scenerySand.ts";

/** Drawn only within this plan distance of the pad (the fog ends at 112 m). */
const NEAR = 140;
/** A rally plays only within this distance of its court, and while the court is in view. */
const RALLY_NEAR = 95;
/** The courts' looks: blue tapes by the water, red ones towards the dune. */
const LOOKS: readonly CourtLook[] = [
  { tape: "#1f6fd1", pad: "#1d5fb8", outer: -1 },
  { tape: "#e0462f", pad: "#c7392a", outer: 1 },
];
/** Each court as Rally takes it: in the root's frame (the root stands at CENTRE, y 0). */
const RALLY_COURTS = COURTS.map((c) => ({ x: c.x - CENTRE.x, y: LEVEL, z: c.z - CENTRE.z, yaw: COURT_YAW }));

if (["calls", "triangles", "instances"].some((k) => RALLY_BUDGET[k as keyof typeof RALLY_BUDGET] > RALLY_SHARE[k as keyof typeof RALLY_SHARE])) {
  console.error(`Beach volley: a rally declares ${JSON.stringify(RALLY_BUDGET)}, more than the ${JSON.stringify(RALLY_SHARE)} region.ts keeps for it`);
}

/** Read by `window.__wilds.beach()` (`?wildsMeasure=1`). */
export const beachStatus = { built: false, buildMs: 0, visible: false, active: [false, false], solids: 0, sand: 0 };

export function Draw({ office }: { office: Rect }) {
  const { scene, camera } = useThree();
  const [root, setRoot] = useState<Group | null>(null);
  const [active, setActive] = useState<readonly boolean[]>([false, false]);
  const scratch = useRef({ frustum: new Frustum(), m: new Matrix4(), sphere: new Sphere(), centre: new Vector3() });
  const size = JSON.stringify(office);
  useEffect(() => {
    const started = performance.now();
    const group = new Group();
    group.name = beach.scene!.root;
    group.visible = false;
    group.position.set(CENTRE.x, 0, CENTRE.z);
    const at = (x: number, z: number) => ground(CENTRE.x + x, CENTRE.z + z, office);

    const parts = new Parts();
    COURTS.forEach((c, i) => parts.at([c.x - CENTRE.x, LEVEL, c.z - CENTRE.z], COURT_YAW, () => courtSolids(parts, LOOKS[i]!)));
    scenery(parts, at);
    const casters = parts.casters;
    const solidsGeometry = parts.finish();
    const solidsMaterial = hazed(new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, side: DoubleSide }), "near");
    const solids = new Mesh(solidsGeometry, solidsMaterial);
    solids.name = "Beach volley — solids";

    const nets = COURTS.map((c) => courtNet().applyMatrix4(new Matrix4().makeRotationY(COURT_YAW).setPosition(c.x - CENTRE.x, LEVEL, c.z - CENTRE.z)));
    const netGeometry = mergeGeometries(nets)!;
    nets.forEach((g) => g.dispose());
    netGeometry.computeBoundingSphere();
    const netMap = netTexture();
    const netMaterial = hazed(new MeshStandardMaterial({ map: netMap, transparent: true, depthWrite: false, side: DoubleSide, roughness: 1, alphaTest: 0.04 }), "near");
    const net = new Mesh(netGeometry, netMaterial);
    net.name = "Beach volley — nets";
    net.renderOrder = 2;

    const sandMap = sandTexture(casters);
    const sandGeom = sandGeometry(at);
    const sandMaterial = hazed(new MeshStandardMaterial({ map: sandMap, bumpMap: sandMap, bumpScale: 1.2, vertexColors: true, transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), "near");
    const sand = new Mesh(sandGeom, sandMaterial);
    sand.name = "Beach volley — sand";
    sand.renderOrder = 1;

    group.add(sand, solids, net);
    scene.add(group);
    beachStatus.built = true; beachStatus.buildMs = Math.round(performance.now() - started);
    beachStatus.solids = cost(solids).triangles; beachStatus.sand = cost(sand).triangles;
    setRoot(group);
    return () => {
      scene.remove(group);
      solidsGeometry.dispose(); solidsMaterial.dispose();
      netGeometry.dispose(); netMaterial.dispose(); netMap.dispose();
      sandGeom.dispose(); sandMaterial.dispose(); sandMap.dispose();
      beachStatus.built = false; beachStatus.visible = false;
      setRoot(null);
    };
  }, [scene, size]);

  useFrame(() => {
    if (!root) return;
    const { x, z } = camera.position;
    const dx = Math.max(Math.abs(x - CENTRE.x) - PAD.x, 0), dz = Math.max(Math.abs(z - CENTRE.z) - PAD.z, 0);
    const visible = document.visibilityState === "visible" && away(office, x, z) > 4 && Math.hypot(dx, dz) < NEAR;
    root.visible = beachStatus.visible = visible;
    let a0 = false, a1 = false;
    if (visible) {
      const s = scratch.current;
      camera.updateMatrixWorld();
      s.frustum.setFromProjectionMatrix(s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      COURTS.forEach((c, i) => {
        s.sphere.set(s.centre.set(c.x, LEVEL + 1.5, c.z), 11);
        const on = Math.hypot(x - c.x, z - c.z) < RALLY_NEAR && s.frustum.intersectsSphere(s.sphere);
        if (i === 0) a0 = on; else a1 = on;
      });
    }
    beachStatus.active[0] = a0; beachStatus.active[1] = a1;
    // A state change only when a court starts or stops: no render per frame.
    if (a0 !== active[0] || a1 !== active[1]) setActive([a0, a1]);
  });

  return root ? createPortal(<>{RALLY_COURTS.map((court, i) => <Rally key={i} court={court} seed={i + 1} active={active[i]!} />)}</>, root) : null;
}

/** `window.__wilds.beach()`, for the headless check. */
export function measure() {
  return { beach: () => ({ ...beachStatus, active: [...beachStatus.active] }) };
}
