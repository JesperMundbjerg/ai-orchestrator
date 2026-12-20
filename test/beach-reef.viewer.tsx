// A viewer for the beach reef (test/beach-reef.browser.mjs builds and drives it): the real Player
// over the world's own ground round a deep meadow lake, the wilds' water surface, and the Reef there,
// so diving uses Player.tsx and dive.ts exactly as in the office. `window.__reef` reports the draw
// calls, the eye, the fog and background, and the reef's measured cost, and can unmount the reef.
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { BufferGeometry, Color, Float32BufferAttribute, Fog, MeshStandardMaterial, PlaneGeometry } from "three";
import { planBuilding } from "../src/ui/world/building.ts";
import { Player, type FlyTarget } from "../src/ui/world/Player.tsx";
import { Reef, REEF_BUDGET } from "../src/ui/world/regions/beach/Reef.tsx";
import { dive } from "../src/ui/world/regions/beach/dive.ts";
import { cost } from "../src/ui/world/regions/cost.ts";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";

const plan = planBuilding([], [], []);
const office = plan.bounds;
/** A deep meadow lake towards -z, opposite the front door: its bed lies about 6 m below the water. */
const CENTRE = { x: -128, z: -424 };
const RADIUS = 22;
const SPAN = 180, CELL = 2;

function Land() {
  const { geometry, material } = useMemo(() => {
    const n = SPAN / CELL, pos: number[] = [], col: number[] = [];
    const at = (i: number, j: number) => {
      const x = CENTRE.x - SPAN / 2 + i * CELL, z = CENTRE.z - SPAN / 2 + j * CELL, y = ground(x, z, office);
      return [x, y, z] as const;
    };
    const tint = (y: number) => (y < WATER + 0.5 ? [0.5, 0.45, 0.3] : [0.22, 0.34, 0.13]);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
      for (const [p, q, r] of [[a, c, b], [b, c, d]] as const) {
        const c3 = tint((p[1] + q[1] + r[1]) / 3);
        pos.push(...p, ...q, ...r); col.push(...c3, ...c3, ...c3);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    return { geometry: g, material: new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }) };
  }, []);
  // The wilds' water: one-sided planes at WATER facing up, opaque (wilds/Wilds.tsx).
  const water = useMemo(() => ({ g: new PlaneGeometry(SPAN, SPAN).rotateX(-Math.PI / 2), m: new MeshStandardMaterial({ color: "#659da7", roughness: 1 }) }), []);
  return (
    <group>
      <mesh geometry={geometry} material={material} name="viewer-land" />
      <mesh geometry={water.g} material={water.m} position={[CENTRE.x, WATER, CENTRE.z]} name="viewer-water" />
    </group>
  );
}

function Probe({ setReef }: { setReef: (on: boolean) => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    const hex = (c: unknown) => (c instanceof Color ? c.getHexString() : c === null ? null : "other");
    (window as unknown as { __reef: unknown }).__reef = {
      water: WATER, centre: CENTRE, radius: RADIUS,
      info: () => {
        const fog = scene.fog as Fog | null;
        const root = scene.getObjectByName("Beach reef");
        return {
          calls: gl.info.render.calls, triangles: gl.info.render.triangles, programs: gl.info.programs?.length ?? 0,
          eye: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
          fog: fog && { color: fog.color.getHexString(), near: fog.near, far: fog.far },
          background: hex(scene.background),
          backgroundIsOriginal: scene.background === original,
          reef: root ? { visible: root.visible, cost: cost(root), budget: REEF_BUDGET, parts: Object.fromEntries(root.children.flatMap((c) => c.children).map((m) => [m.name, cost(m)])) } : null,
          site: dive.site,
        };
      },
      setReef,
    };
    const original = scene.background;
  }, [gl, scene, camera]);
  return null;
}

const START: FlyTarget = { pos: [CENTRE.x, CENTRE.z + RADIUS + 6], yaw: 0, seq: 0 };

function App() {
  const [reef, setReef] = useState(true);
  return (
    <Canvas frameloop="always" dpr={1} camera={{ fov: 62, near: 0.1, far: 160 }}>
      <color attach="background" args={["#dde5ee"]} />
      <fog attach="fog" args={["#dde5ee", 48, 112]} />
      <hemisphereLight args={["#ffffff", "#aeb8c2", 1.1]} />
      <directionalLight position={[14, 24, 10]} intensity={1.7} />
      <Land />
      {reef ? <Reef centre={CENTRE} radius={RADIUS} water={WATER} active office={office} /> : null}
      <Player bounds={plan.bounds} outline={plan.outline} door={plan.frontDoor} start={START} fly={null} />
      <Probe setReef={setReef} />
    </Canvas>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
