// The beach's drawing, loaded lazily (regions/draw.ts mounts it only once the camera nears the
// beach, so nothing of it loads anywhere else). Everything of its own is built once round CENTRE
// (docs/REGIONS.md, rule 2) and disposed on unmount, in four meshes (SCENERY_BUDGET): the solids
// (courts, stands, palms, loungers, everything else: one merged vertex-coloured geometry), the two
// nets' see-through mesh, the draped painted sand, and the lake's surface off the beach. The crew's
// parts are mounted under the same root, so the headless budget check measures them with the rest:
// a Rally per court and the Sunbathers on the loungers (Players.tsx), the Dolphins (Dolphins.tsx)
// and the Reef (Reef.tsx). They sit in a child group at the world's origin and are given world
// coordinates. Hidden, and the crew's parts told to stop, indoors, with the tab hidden and beyond
// NEAR of the region; each part runs only while near and in view. Nothing of its own asks for
// frames: the surf moves only in frames something else asks for.
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { DoubleSide, FrontSide, Frustum, Group, Matrix4, Mesh, MeshStandardMaterial, Sphere, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Budget } from "../types.ts";
import type { Rect } from "../../building.ts";
import { away, ground } from "../../wilds/land.ts";
import { hazed } from "../../wilds/haze.ts";
import { cost } from "../cost.ts";
import { beach, CENTRE, COURT_YAW, COURTS, DOLPHINS, DOLPHINS_SHARE, FRAME_YAW, frameU, frameV, LEVEL, LOUNGERS, REEF, REEF_SHARE, toWorldX, toWorldZ } from "./region.ts";
import { courtNet, courtSolids, netTexture, type CourtLook } from "./court.ts";
import { Rally, Sunbathers } from "./Players.tsx";
import { Dolphins, DOLPHINS_BUDGET } from "./Dolphins.tsx";
import { dive, submerged } from "./dive.ts";
import { Reef, REEF_BUDGET } from "./Reef.tsx";
import { Turtles } from "./Turtles.tsx";
import { Benches } from "./Bench.tsx";
import { Parts } from "./sceneryParts.ts";
import { scenery } from "./scenery.ts";
import { sandGeometry, sandTexture } from "./scenerySand.ts";
import { rippleTexture, seaGeometry, withSurf } from "./scenerySea.ts";

const WATER = -0.8;
/** Drawn only within this plan distance of the region's bounds (the fog ends at 112 m). */
const NEAR = 115;
/** A crew part plays only within this distance of where it is, and while it is in view. */
const PLAY_NEAR = 95;
/** The courts' looks: blue tapes by the water, red ones inland. */
const LOOKS: readonly CourtLook[] = [
  { tape: "#1f6fd1", pad: "#1d5fb8", outer: -1 },
  { tape: "#e0462f", pad: "#c7392a", outer: 1 },
];
/** Each court as Rally takes it, in world coordinates. */
const RALLY_COURTS = COURTS.map((c) => ({ x: c.x, y: LEVEL, z: c.z, yaw: COURT_YAW }));
/** Where each part is, for its activity: the two courts, the loungers, the dolphins, the reef. */
const PLACES = [
  { x: COURTS[0].x, z: COURTS[0].z, r: 11 },
  { x: COURTS[1].x, z: COURTS[1].z, r: 11 },
  { x: CENTRE.x, z: LOUNGERS[0]!.z, r: 18 },
  { x: DOLPHINS.x, z: DOLPHINS.z, r: DOLPHINS.radius + 4 },
  { x: REEF.x, z: REEF.z, r: REEF.radius + 4 },
] as const;
const OFF = [false, false, false, false, false] as const;

const over = (a: Budget, b: Budget) => a.calls > b.calls || a.triangles > b.triangles || a.instances > b.instances;
for (const [name, part, share] of [["The dolphins", DOLPHINS_BUDGET, DOLPHINS_SHARE], ["The reef", REEF_BUDGET, REEF_SHARE]] as const) {
  if (over(part, share)) console.error(`Beach volley: ${name} declares ${JSON.stringify(part)}, more than the ${JSON.stringify(share)} region.ts keeps for it`);
}

/** Read by `window.__wilds.beach()` (`?wildsMeasure=1`), once the drawing has loaded. */
export const beachStatus = { built: false, buildMs: 0, visible: false, active: [false, false, false, false, false], own: { calls: 0, triangles: 0, instances: 0 } };

export function Draw({ office }: { office: Rect }) {
  const { scene, camera } = useThree();
  const [built, setBuilt] = useState<{ root: Group; crew: Group; spots: { x: number; y: number; z: number; yaw: number }[] } | null>(null);
  const [active, setActive] = useState<readonly boolean[]>(OFF);
  /** The eye under the water in the reef's dive site (dive.ts), for the dolphins. */
  const [under, setUnder] = useState(false);
  const scratch = useRef({ frustum: new Frustum(), m: new Matrix4(), sphere: new Sphere(), centre: new Vector3(), time: { value: 0 }, sea: null as MeshStandardMaterial | null, flags: [false, false, false, false, false] });
  const size = JSON.stringify(office);
  useEffect(() => {
    const started = performance.now();
    const root = new Group();
    root.name = beach.scene!.root;
    root.visible = false;
    // Built in the region's frame (region.ts): turned so its −x (the water) is the world's −z.
    root.position.set(CENTRE.x, 0, CENTRE.z);
    root.rotation.y = FRAME_YAW;
    root.updateMatrix();
    const at = (u: number, v: number) => ground(toWorldX(u, v), toWorldZ(u, v), office);

    const parts = new Parts();
    COURTS.forEach((c, i) => parts.at([frameU(c.x, c.z), LEVEL, frameV(c.x, c.z)], COURT_YAW - FRAME_YAW, () => courtSolids(parts, LOOKS[i]!)));
    scenery(parts, at);
    const casters = parts.casters;
    const solidsGeometry = parts.finish();
    const solidsMaterial = hazed(new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, side: DoubleSide }), "near");
    const solids = new Mesh(solidsGeometry, solidsMaterial);
    solids.name = "Beach volley — solids";

    const nets = COURTS.map((c) => courtNet().applyMatrix4(new Matrix4().makeRotationY(COURT_YAW - FRAME_YAW).setPosition(frameU(c.x, c.z), LEVEL, frameV(c.x, c.z))));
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

    const s = scratch.current;
    const seaGeom = seaGeometry(at);
    const ripples = rippleTexture();
    const seaMaterial = hazed(withSurf(new MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false, roughness: 0.28, metalness: 0, bumpMap: ripples, bumpScale: 0.6, side: FrontSide }), s.time), "near");
    const sea = new Mesh(seaGeom, seaMaterial);
    sea.name = "Beach volley — sea";
    sea.renderOrder = 1;
    s.sea = seaMaterial;

    // The crew's parts are given world coordinates: their group undoes the root's place and turn.
    const crew = new Group();
    crew.name = "Beach volley — crew";
    crew.matrixAutoUpdate = false;
    crew.matrix.copy(root.matrix).invert();
    // The taken loungers as Sunbathers takes them, in world coordinates, y the lounger's base on the
    // ground: made once with the drawing, so the array keeps its identity.
    const spots = LOUNGERS.filter((l) => l.taken).map((l) => ({ x: l.x, y: ground(l.x, l.z, office), z: l.z, yaw: l.yaw }));

    root.add(sand, sea, solids, net, crew);
    scene.add(root);
    beachStatus.built = true; beachStatus.buildMs = Math.round(performance.now() - started);
    beachStatus.own = cost(root);
    setBuilt({ root, crew, spots });
    return () => {
      scene.remove(root);
      solidsGeometry.dispose(); solidsMaterial.dispose();
      netGeometry.dispose(); netMaterial.dispose(); netMap.dispose();
      sandGeom.dispose(); sandMaterial.dispose(); sandMap.dispose();
      seaGeom.dispose(); seaMaterial.dispose(); ripples.dispose();
      s.sea = null;
      beachStatus.built = false; beachStatus.visible = false;
      setBuilt(null);
    };
  }, [scene, size]);

  useFrame((_, delta) => {
    if (!built) return;
    const { x, z } = camera.position, b = beach.bounds;
    const dx = Math.max(b.minX - x, 0, x - b.maxX), dz = Math.max(b.minZ - z, 0, z - b.maxZ);
    const visible = document.visibilityState === "visible" && away(office, x, z) > 4 && Math.hypot(dx, dz) < NEAR;
    built.root.visible = beachStatus.visible = visible;
    const s = scratch.current, flags = s.flags;
    if (visible) {
      camera.updateMatrixWorld();
      s.frustum.setFromProjectionMatrix(s.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      PLACES.forEach((p, i) => {
        s.sphere.set(s.centre.set(p.x, LEVEL + 1.5, p.z), p.r);
        // The reef shows itself only when the eye is under the water there (Reef.tsx): it needs to
        // know only that the beach is near and shown.
        flags[i] = Math.hypot(x - p.x, z - p.z) < PLAY_NEAR + p.r && (i === 4 || s.frustum.intersectsSphere(s.sphere));
      });
      // The surf and the ripples move in whatever frames are drawn; this asks for none.
      s.time.value += Math.min(delta, 0.1);
      const map = s.sea?.bumpMap;
      if (map) map.offset.set(s.time.value * 0.012, s.time.value * 0.007);
    } else flags.fill(false);
    for (let i = 0; i < flags.length; i++) beachStatus.active[i] = flags[i]!;
    const site = dive.site, eye = !!site && visible && submerged(site, x, camera.position.y, z);
    if (eye !== under) setUnder(eye);
    // A state change only when a part starts or stops: no render per frame.
    if (flags.some((f, i) => f !== active[i])) setActive([...flags]);
  });

  if (!built) return null;
  return createPortal(
    <>
      {RALLY_COURTS.map((court, i) => <Rally key={i} court={court} seed={i + 1} outer={LOOKS[i]!.outer} active={active[i]!} />)}
      <Sunbathers spots={built.spots} active={active[2]!} />
      <Dolphins centre={DOLPHINS} water={WATER} radius={DOLPHINS.radius} active={active[3]!} submerged={under} />
      <Turtles centre={REEF} radius={REEF.radius + 14} water={WATER} active={active[4]!} submerged={under} />
      <Reef centre={REEF} radius={REEF.radius} water={WATER} active={active[4]!} office={office} />
      <Benches />
    </>,
    built.crew,
  );
}

/** `window.__wilds.beach()`, for the headless check. */
export function measure() {
  return { beach: () => ({ ...beachStatus, active: [...beachStatus.active], own: { ...beachStatus.own } }) };
}
