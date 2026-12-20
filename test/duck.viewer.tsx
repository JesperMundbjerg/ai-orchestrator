// Test-only page for test/duck.viewer.mjs: the wilds' birds (models/duck.glb, models/woodbirds.glb)
// drawn by avianFlock.ts as the wilds draw them, under WorldView-like sky, fog and lights, on a flat
// water plane like the wilds' (#659da7), before Wilds.tsx mounts them. window.__birds.shot places
// birds (model, clip, phase, variant, sex, where, heading, pitch, roll) and the camera; ?night=1 dims
// the lights as the wilds' night does.
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Group, PerspectiveCamera } from "three";
import type { AvianClip, Model } from "../src/ui/world/wilds/avianGait.ts";
import { Flock, loadFlock } from "../src/ui/world/wilds/avianFlock.ts";

const params = new URLSearchParams(location.search);
const night = params.has("night");
export type Bird = { model: Model; clip: AvianClip; t: number; from?: AvianClip; fromT?: number; fade?: number; variant?: number; female?: boolean; at: [number, number, number]; yaw?: number; pitch?: number; roll?: number; scale?: number; lod?: number };
type Shot = { birds: Bird[]; cam: [number, number, number]; look: [number, number, number]; fov?: number; water?: boolean };
declare global { interface Window { __birds?: { shot(s: Shot): Promise<{ calls: number; triangles: number }>; ready: boolean; error?: string } } }

const URLS: Record<Model, string> = {
  duck: new URL("../src/ui/world/models/duck.glb", import.meta.url).href,
  woodbird: new URL("../src/ui/world/models/woodbirds.glb", import.meta.url).href,
};

function Rig() {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    const group = new Group();
    scene.add(group);
    const flocks: Partial<Record<Model, Flock>> = {};
    const want = (params.get("models") ?? "duck").split(",") as Model[];
    Promise.all(want.map(async (m) => { flocks[m] = new Flock(await loadFlock(m, URLS[m]), 64, group); })).then(() => {
      window.__birds = {
        ready: true,
        async shot(s) {
          const cam = camera as PerspectiveCamera;
          cam.fov = s.fov ?? 40; cam.updateProjectionMatrix();
          cam.position.set(...s.cam); cam.lookAt(...s.look); cam.updateMatrixWorld();
          const water = scene.getObjectByName("viewer-water");
          if (water) water.visible = s.water !== false;
          for (const f of Object.values(flocks)) f!.begin();
          for (const b of s.birds) {
            flocks[b.model]!.add(b.lod ?? 0, ...b.at, b.yaw ?? 0, b.pitch ?? 0, b.roll ?? 0, b.scale ?? 1, b.clip, b.t, b.from ?? b.clip, b.fromT ?? 0, b.fade ?? 0, b.variant ?? 0, b.female ?? false);
          }
          for (const f of Object.values(flocks)) f!.end();
          gl.info.reset();
          gl.render(scene, camera);
          return { calls: gl.info.render.calls, triangles: gl.info.render.triangles };
        },
      };
    }, (e) => { window.__birds = { ready: false, error: String(e), shot: async () => ({ calls: 0, triangles: 0 }) }; });
    return () => { for (const f of Object.values(flocks)) f!.dispose(); group.removeFromParent(); };
  }, [gl, scene, camera]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <Canvas frameloop="never" dpr={1.5} camera={{ fov: 40, near: 0.02, far: 160 }} gl={{ preserveDrawingBuffer: true, autoClear: true }}>
    <color attach="background" args={[night ? "#0d1420" : "#dde5ee"]} />
    <fog attach="fog" args={night ? ["#0d1420", 20, 80] : ["#dde5ee", 48, 112]} />
    <hemisphereLight args={night ? ["#5a6e9a", "#141a24", 0.35] : ["#ffffff", "#aeb8c2", 1.1]} />
    <directionalLight position={[14, 24, 10]} intensity={night ? 0.35 : 1.7} color={night ? "#9fb4e0" : "#ffffff"} />
    <mesh name="viewer-water" position={[0, -0.8, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[400, 400]} />
      <meshStandardMaterial color="#659da7" roughness={1} />
    </mesh>
    <Rig />
  </Canvas>,
);
