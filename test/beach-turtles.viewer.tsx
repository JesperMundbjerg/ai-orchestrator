// Test-only page for test/beach-turtles.viewer.mjs: the turtles round the beach's reef over the
// world's own ground there (flat-shaded, sandy under the water) under WorldView's sky, fog and lights,
// with the wilds' opaque water plane, to look at the turtles' shape, paint and stroke up close. The
// clock is the page's own (window.__view.shot sets it), so frames are the same in every run. ?under=1
// is the eye under the water (the eagle diving): Turtles submerged, a stand-in underwater fog and the
// water plane seen from below (the reef draws the real underwater look in the office).
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { BufferGeometry, DoubleSide, Float32BufferAttribute, type InstancedMesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry } from "three";
import { planBuilding } from "../src/ui/world/building.ts";
import { Pacer } from "../src/ui/world/pace.ts";
import { PaceContext } from "../src/ui/world/Pace.tsx";
import { cost } from "../src/ui/world/regions/cost.ts";
import { REEF } from "../src/ui/world/regions/beach/region.ts";
import { Turtles, TURTLES_BUDGET, TURTLES_ROOT } from "../src/ui/world/regions/beach/Turtles.tsx";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";

const params = new URLSearchParams(location.search);
const under = params.has("under");
const office = planBuilding([], [], []).bounds;
const SEA = { centre: { x: REEF.x, z: REEF.z }, radius: REEF.radius + 14 };
const SPAN = 120, CELL = 2;
let clock = 0;
performance.now = () => clock;
const pacer = new Pacer();

type Shot = { t: number; cam: [number, number, number]; look: [number, number, number]; fov?: number; water?: boolean };
declare global { interface Window { __view?: { shot(s: Shot): Promise<void>; budget(): unknown; moved(): number; drawn(): number; ready: boolean } } }

function Land() {
  const geometry = useMemo(() => {
    const n = SPAN / CELL, pos: number[] = [], col: number[] = [];
    const at = (i: number, j: number) => { const x = SEA.centre.x - SPAN / 2 + i * CELL, z = SEA.centre.z - SPAN / 2 + j * CELL; return [x, ground(x, z, office), z] as const; };
    const tint = (y: number) => (y < WATER + 0.5 ? [0.55, 0.47, 0.3] : [0.22, 0.34, 0.13]);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
      for (const [p, q, r] of [[a, c, b], [b, c, d]] as const) { const c3 = tint((p[1] + q[1] + r[1]) / 3); pos.push(...p, ...q, ...r); col.push(...c3, ...c3, ...c3); }
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  }, []);
  const material = useMemo(() => new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }), []);
  const water = useMemo(() => new PlaneGeometry(SPAN * 2, SPAN * 2).rotateX(-Math.PI / 2), []);
  return (
    <group>
      <mesh geometry={geometry} material={material} />
      <mesh name="viewer-water" geometry={water} position={[SEA.centre.x, WATER, SEA.centre.z]}>
        <meshStandardMaterial color="#659da7" roughness={0.3} transparent opacity={under ? 0.8 : 0.72} depthWrite={false} side={under ? DoubleSide : undefined} />
      </mesh>
    </group>
  );
}

function Rig() {
  const { gl, scene, camera, advance } = useThree();
  useEffect(() => {
    window.__view = {
      ready: true,
      async shot(s) {
        clock = s.t * 1000;
        const cam = camera as PerspectiveCamera;
        cam.fov = s.fov ?? 50; cam.updateProjectionMatrix();
        cam.position.set(...s.cam); cam.lookAt(...s.look); cam.updateMatrixWorld();
        const water = scene.getObjectByName("viewer-water");
        if (water) water.visible = s.water !== false;
        advance(clock); pacer.lastMotion = -Infinity; advance(clock);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      },
      budget() {
        const root = scene.getObjectByName(TURTLES_ROOT);
        return { declared: TURTLES_BUDGET, measured: root ? cost(root) : null };
      },
      moved: () => pacer.lastMotion,
      drawn: () => (scene.getObjectByName(TURTLES_ROOT)?.children[0] as InstancedMesh | undefined)?.count ?? -1,
    };
  }, [gl, scene, camera, advance]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <Canvas frameloop="never" dpr={1.5} camera={{ fov: 50, near: 0.05, far: 160 }} gl={{ preserveDrawingBuffer: true }}>
    <PaceContext value={pacer}>
      <color attach="background" args={[under ? "#1f5f6c" : "#dde5ee"]} />
      <fog attach="fog" args={under ? ["#1f5f6c", 1.2, 34] : ["#dde5ee", 48, 112]} />
      <hemisphereLight args={["#ffffff", "#aeb8c2", 1.1]} />
      <directionalLight position={[14, 24, 10]} intensity={1.7} />
      <Land />
      <Turtles centre={SEA.centre} radius={SEA.radius} water={WATER} active submerged={under} />
      <Rig />
    </PaceContext>
  </Canvas>,
);
