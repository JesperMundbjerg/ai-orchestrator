// Dev-only viewer for the beach rally (test/beach-rally.viewer.mjs bundles and opens it): the real
// <Rally> on a bare sand court with a net, lit like a sunny afternoon, before the beach region
// exists. Not part of the app. The camera comes from the query: ?cam=x,y,z&at=x,y,z&seed=n.
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Color, Fog } from "three";
import { Rally } from "../src/ui/world/regions/beach/Players.tsx";
import { COURT } from "../src/ui/world/regions/beach/rally.ts";

const q = new URLSearchParams(location.search);
const vec = (s: string | null, d: [number, number, number]) => (s ? (s.split(",").map(Number) as [number, number, number]) : d);
const cam = vec(q.get("cam"), [11, 6.5, 13]);
const at = vec(q.get("at"), [0, 1.2, 0]);
const seed = Number(q.get("seed") ?? 7);

function Camera() {
  const { camera, scene } = useThree();
  useEffect(() => {
    camera.position.set(...cam);
    camera.lookAt(...at);
    scene.background = new Color("#9fc8e8");
    scene.fog = new Fog("#b9d4e6", 60, 160);
  }, [camera, scene]);
  return null;
}

const LINE = 0.06;
function Court() {
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[80, 80]} />
        <meshStandardMaterial color="#e3c79a" roughness={1} />
      </mesh>
      {[-1, 1].map((s) => (
        <mesh key={`side${s}`} position={[s * (COURT.halfWidth - LINE / 2), 0.004, 0]}>
          <boxGeometry args={[LINE, 0.008, COURT.half * 2]} />
          <meshStandardMaterial color="#2f6fd0" />
        </mesh>
      ))}
      {[-1, 1].map((s) => (
        <mesh key={`end${s}`} position={[0, 0.004, s * (COURT.half - LINE / 2)]}>
          <boxGeometry args={[COURT.halfWidth * 2, 0.008, LINE]} />
          <meshStandardMaterial color="#2f6fd0" />
        </mesh>
      ))}
      {[-1, 1].map((s) => (
        <mesh key={`post${s}`} position={[s * 4.6, 1.3, 0]}>
          <cylinderGeometry args={[0.05, 0.05, 2.6, 10]} />
          <meshStandardMaterial color="#d8dde2" metalness={0.4} roughness={0.4} />
        </mesh>
      ))}
      <mesh position={[0, COURT.net - 0.5, 0]}>
        <boxGeometry args={[8.5, 1, 0.01]} />
        <meshStandardMaterial color="#1a1a1a" transparent opacity={0.35} />
      </mesh>
      <mesh position={[0, COURT.net - 0.03, 0]}>
        <boxGeometry args={[8.5, 0.07, 0.02]} />
        <meshStandardMaterial color="#2f6fd0" />
      </mesh>
      {[-1, 1].map((s) => (
        <mesh key={`ant${s}`} position={[s * COURT.halfWidth, COURT.net + 0.2, 0]}>
          <cylinderGeometry args={[0.01, 0.01, 1.6, 6]} />
          <meshStandardMaterial color="#e33" />
        </mesh>
      ))}
    </group>
  );
}

createRoot(document.getElementById("root")!).render(
  <Canvas camera={{ fov: 45, near: 0.1, far: 400 }} gl={{ antialias: true }} dpr={1}>
    <Camera />
    <hemisphereLight args={["#dfefff", "#b89a6a", 1.1]} />
    <directionalLight position={[8, 14, 6]} intensity={2.4} />
    <Court />
    <Rally court={{ x: 0, y: 0, z: 0, yaw: 0 }} seed={seed} active />
  </Canvas>,
);
