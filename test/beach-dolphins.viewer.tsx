// Test-only page for test/beach-dolphins.viewer.mjs: the pod over a water plane drawn as the wilds
// draw theirs (a flat opaque quad, #659da7, roughness 1) under WorldView's sky, fog and lights, before
// the beach region mounts it. The clock is the page's own (window.__view.shot sets it), so frames are
// the same in every run. ?clear=1 makes the water see-through and draws the pod as from under it (submerged), to look at it; ?under=1
// is the eye under water (the eagle diving): Dolphins submerged, a stand-in underwater fog, the surface
// seen from below and a sandy bottom (reef will draw the real underwater look).
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { DoubleSide, type InstancedMesh, PerspectiveCamera } from "three";
import { Pacer } from "../src/ui/world/pace.ts";
import { PaceContext } from "../src/ui/world/Pace.tsx";
import { cost } from "../src/ui/world/regions/cost.ts";
import { Dolphins, DOLPHINS_BUDGET, DOLPHINS_ROOT } from "../src/ui/world/regions/beach/Dolphins.tsx";

const params = new URLSearchParams(location.search);
const under = params.has("under"), clear = params.has("clear") || under;
const SEA = { centre: { x: 0, z: -60 }, water: -0.8, radius: 45 };
let clock = 0;
performance.now = () => clock;
const pacer = new Pacer();

type Shot = { t: number; cam: [number, number, number]; look: [number, number, number]; fov?: number; water?: boolean };
declare global { interface Window { __view?: { shot(s: Shot): Promise<void>; budget(): unknown; moved(): number; drawn(): number; ready: boolean } } }

function Rig() {
  const { gl, scene, camera, advance } = useThree();
  useEffect(() => {
    window.__view = {
      ready: true,
      async shot(s) {
        clock = s.t * 1000;
        const cam = camera as PerspectiveCamera;
        cam.fov = s.fov ?? 62; cam.updateProjectionMatrix();
        cam.position.set(...s.cam); cam.lookAt(...s.look); cam.updateMatrixWorld();
        const water = scene.getObjectByName("viewer-water");
        if (water) water.visible = s.water !== false;
        // Each shot says only whether it asked for frames.
        advance(clock); pacer.lastMotion = -Infinity; advance(clock);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      },
      budget() {
        const root = scene.getObjectByName(DOLPHINS_ROOT);
        return { declared: DOLPHINS_BUDGET, measured: root ? cost(root) : null, calls: gl.info.render.calls, triangles: gl.info.render.triangles };
      },
      moved: () => pacer.lastMotion,
      drawn: () => (scene.getObjectByName(DOLPHINS_ROOT)?.children[0] as InstancedMesh | undefined)?.count ?? -1,
    };
  }, [gl, scene, camera, advance]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <Canvas frameloop="never" dpr={1.5} camera={{ fov: 62, near: 0.1, far: 160 }} gl={{ preserveDrawingBuffer: true }}>
    <PaceContext value={pacer}>
      <color attach="background" args={[under ? "#3f7f8a" : "#dde5ee"]} />
      <fog attach="fog" args={under ? ["#3f7f8a", 2, 38] : ["#dde5ee", 48, 112]} />
      <hemisphereLight args={["#ffffff", "#aeb8c2", 1.1]} />
      <directionalLight position={[14, 24, 10]} intensity={1.7} />
      <mesh name="viewer-water" position={[SEA.centre.x, SEA.water, SEA.centre.z]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[400, 400]} />
        <meshStandardMaterial color="#659da7" roughness={1} transparent={clear} opacity={clear ? 0.55 : 1} depthWrite={!clear} side={under ? DoubleSide : undefined} />
      </mesh>
      {clear && (
        <mesh position={[SEA.centre.x, SEA.water - 6, SEA.centre.z]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[400, 400]} />
          <meshStandardMaterial color="#c9b98f" roughness={1} />
        </mesh>
      )}
      <Dolphins centre={SEA.centre} water={SEA.water} radius={SEA.radius} active submerged={clear} />
      <Rig />
    </PaceContext>
  </Canvas>,
);
