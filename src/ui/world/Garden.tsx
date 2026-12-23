import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  Matrix4,
  Object3D,
  type InstancedMesh,
  type Mesh,
  type MeshStandardMaterial,
} from "three";
import type { Garden } from "./building.ts";
import type { Vec2 } from "./spatial.ts";
import type { Planting, Tree } from "./planting.ts";
import { GardenGround } from "./garden/Ground.tsx";
import { GardenPlants } from "./garden/Plants.tsx";
import { GardenTrees } from "./garden/Trees.tsx";
import { TIME } from "./garden/materials.ts";

// The garden as it grows. Its trees and rocks, and the trees round the building, are drawn with the
// flora model the forest uses (garden/Trees.tsx), its low plants are one mesh (garden/Plants.tsx) and
// its ground, paving and pond five (garden/Ground.tsx), so it is a couple of dozen draw calls however
// much grows in it. Leaves sway in the vertex shader, on one clock; the ducks, birds, butterflies and
// the fountain's spray, below, move by a handful of matrices a frame.

/** A wing, from its root at the body out along +x: birds and butterflies alike. */
function wingShape() {
  const p: Vec2[] = [[0, 0.45], [0.8, 0.5], [1, 0.05], [0.55, -0.45], [0, -0.3]];
  const pos: number[] = [];
  for (let i = 1; i < p.length - 1; i++) for (const q of [p[0]!, p[i]!, p[i + 1]!]) pos.push(q[0], 0, q[1]);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

const SHAPES = {
  body: new IcosahedronGeometry(0.5, 1),
  drop: new IcosahedronGeometry(0.5, 0),
  wing: wingShape(),
};

/** The garden: its ground, its paving, everything that grows in it and round the building, the pond, and what lives there. */
export function GardenScene({ garden, planting, outside }: { garden: Garden; planting: Planting; outside: Tree[] }) {
  return (
    <group>
      <GardenGround garden={garden} planting={planting} />
      <GardenPlants planting={planting} />
      <GardenTrees planting={planting} outside={outside} />
      <Life garden={garden} planting={planting} />
    </group>
  );
}

const DROPS = 40;
/** Ducks, one behind another: a drake, a duck and a duckling. */
const DUCKS = [
  { body: "#8a7d6b", head: "#2f6b3a", size: 1, behind: 0 },
  { body: "#8b6f4e", head: "#7a5f42", size: 0.95, behind: 0.7 },
  { body: "#a08a62", head: "#8a7250", size: 0.6, behind: 1.25 },
];
const BIRDS = 4;
const BUTTERFLIES = ["#f2b134", "#ffffff", "#6f8fe8", "#e8604c", "#f4e9d8", "#c46bd1"];
const smooth = (a: number, b: number, t: number) => {
  const x = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};

/**
 * What lives in the garden, moved a little every frame: three ducks paddling round the pond, the
 * fountain's spray and the rings it sends out, birds circling overhead (one now and then comes
 * down to sit on the fountain's bowl), and butterflies going from flower to flower.
 */
function Life({ garden, planting }: { garden: Garden; planting: Planting }) {
  const bodies = useRef<InstancedMesh>(null);
  const wings = useRef<InstancedMesh>(null);
  const drops = useRef<InstancedMesh>(null);
  const rings = useRef<Array<Mesh | null>>([]);
  const [px, pz] = garden.pond.center;
  const R = garden.pond.radius;
  const flowers = useMemo(() => planting.plants.filter((p) => p.kind === "flowers").sort((a, b) => a.pos[0] - b.pos[0]), [planting]);
  const middle: Vec2 = [(garden.area.minX + garden.area.maxX) / 2, (garden.area.minZ + garden.area.maxZ) / 2];
  const bodyCount = DUCKS.length * 4 + BIRDS * 2 + BUTTERFLIES.length;
  const wingCount = (BIRDS + BUTTERFLIES.length) * 2;

  useLayoutEffect(() => {
    const colors = [
      ...DUCKS.flatMap((d) => [d.body, d.head, "#e8a23a", d.body]),
      ...Array.from({ length: BIRDS }, (_, i) => [i === 0 ? "#6b4a3a" : "#3b3a40", i === 0 ? "#d0643a" : "#2f2e33"]).flat(),
      ...BUTTERFLIES.map(() => "#2a2622"),
    ];
    const wingColors = [...Array.from({ length: BIRDS * 2 }, (_, i) => (i < 2 ? "#5a4032" : "#34333a")), ...BUTTERFLIES.flatMap((c) => [c, c])];
    const tint = (list: string[]) => {
      const out = new Float32Array(list.length * 3);
      const c = new Color();
      list.forEach((hex, i) => c.set(hex).toArray(out, i * 3));
      return new InstancedBufferAttribute(out, 3);
    };
    bodies.current!.instanceColor = tint(colors);
    wings.current!.instanceColor = tint(wingColors);
  }, []);

  const o = useMemo(() => new Object3D(), []);
  const m = useMemo(() => new Matrix4(), []);
  useFrame((state) => {
    const t = state.clock.elapsedTime;
    TIME.value = t;
    const body = bodies.current;
    const wing = wings.current;
    const drop = drops.current;
    if (!body || !wing || !drop) return;
    let b = 0;
    let w = 0;
    const put = (mesh: InstancedMesh, i: number, at: [number, number, number], size: [number, number, number], yaw: number, pitch = 0, roll = 0) => {
      o.position.set(...at);
      o.rotation.set(pitch, yaw, roll, "YXZ");
      o.scale.set(...size);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    };
    /** A point in a creature's own frame (+z ahead), on the floor. */
    const local = (at: [number, number, number], yaw: number, [x, y, z]: [number, number, number]): [number, number, number] => [at[0] + x * Math.cos(yaw) + z * Math.sin(yaw), at[1] + y, at[2] - x * Math.sin(yaw) + z * Math.cos(yaw)];

    // Ducks: in a line round the front of the pond, between the fountain and the bank, clear of the stones at its back.
    DUCKS.forEach((d, i) => {
      const round = (s: number) => {
        const a = s * 0.3 - d.behind;
        return [px + Math.sin(a) * R * 0.57, pz + R * 0.17 + Math.cos(a) * R * 0.43] as const;
      };
      const [x, z] = round(t);
      const [nx, nz] = round(t + 0.2);
      const yaw = Math.atan2(nx - x, nz - z);
      const at: [number, number, number] = [x, 0.08 + Math.sin(t * 2.6 + i) * 0.008, z];
      const k = d.size;
      put(body, b++, at, [0.22 * k, 0.14 * k, 0.34 * k], yaw);
      put(body, b++, local(at, yaw, [0, 0.13 * k, 0.14 * k]), [0.12 * k, 0.12 * k, 0.13 * k], yaw);
      put(body, b++, local(at, yaw, [0, 0.12 * k, 0.22 * k]), [0.05 * k, 0.03 * k, 0.08 * k], yaw);
      put(body, b++, local(at, yaw, [0, 0.05 * k, -0.17 * k]), [0.1 * k, 0.07 * k, 0.1 * k], yaw, -0.5);
    });

    // Birds: circling high over the garden; the first comes down to the fountain's bowl for a while every half minute.
    for (let i = 0; i < BIRDS; i++) {
      const dir = i % 2 ? -1 : 1;
      const fly = (s: number): [number, number, number] => {
        const a = dir * s * (0.22 + i * 0.04) + i * 1.7;
        const r = 5 + i * 1.6;
        return [middle[0] + Math.sin(a) * r, 6.5 + i * 0.7 + Math.sin(s * 0.3 + i) * 0.6, middle[1] + Math.cos(a) * r];
      };
      const cycle = (t + 8) % 30;
      const down = i === 0 ? smooth(12, 16, cycle) * (1 - smooth(22, 26, cycle)) : 0;
      const perch: [number, number, number] = [px + 0.4, 0.66, pz];
      const mix = (s: number): [number, number, number] => {
        const f = fly(s);
        const d = i === 0 ? smooth(12, 16, (s + 8) % 30) * (1 - smooth(22, 26, (s + 8) % 30)) : 0;
        return [f[0] + (perch[0] - f[0]) * d, f[1] + (perch[1] - f[1]) * d, f[2] + (perch[2] - f[2]) * d];
      };
      const at = mix(t);
      const ahead = mix(t + 0.1);
      const moving = Math.hypot(ahead[0] - at[0], ahead[2] - at[2]) > 1e-4;
      const yaw = moving ? Math.atan2(ahead[0] - at[0], ahead[2] - at[2]) : Math.sin(t * 0.8) * 1.2 - Math.PI / 2;
      const sitting = down > 0.98;
      const hop = sitting ? Math.max(0, Math.sin(t * 5)) * 0.02 : 0;
      const body0: [number, number, number] = [at[0], at[1] + 0.05 + hop, at[2]];
      put(body, b++, body0, [0.09, 0.08, 0.18], yaw, sitting ? -0.3 : 0);
      put(body, b++, local(body0, yaw, [0, sitting ? 0.07 : 0.03, 0.09]), [0.07, 0.07, 0.07], yaw);
      const flap = sitting ? 0.9 : Math.sin(t * (down > 0 ? 14 : 9) + i) * 0.7 * (1 - down * 0.5) + (down > 0 ? 0 : 0.1);
      const span = sitting ? 0.13 : 0.26;
      put(wing, w++, body0, [span, 1, 0.16], yaw, 0, flap);
      put(wing, w++, body0, [-span, 1, 0.16], yaw, 0, -flap);
    }

    // Butterflies: from one flower to another every few seconds, dancing a little on the way.
    BUTTERFLIES.forEach((_, i) => {
      const period = 7 + i;
      const s = t / period + i * 0.37;
      const leg = Math.floor(s);
      const f = s - leg;
      const n = flowers.length;
      const at: [number, number, number] = [middle[0], 1, middle[1]];
      if (n) {
        const from = flowers[(i * 11 + leg * 5) % n]!;
        const to = flowers[(i * 11 + (leg + 1) * 5) % n]!;
        const e = smooth(0.25, 0.85, f);
        at[0] = from.pos[0] + (to.pos[0] - from.pos[0]) * e + Math.sin(t * 1.9 + i) * 0.25;
        at[1] = from.height + 0.08 + Math.sin(Math.PI * e) * 0.9 + Math.sin(t * 4.3 + i) * 0.06;
        at[2] = from.pos[1] + (to.pos[1] - from.pos[1]) * e + Math.cos(t * 1.4 + i) * 0.25;
      }
      const yaw = t * 0.6 + i * 2;
      put(body, b++, at, [0.02, 0.02, 0.07], yaw);
      const flap = 0.2 + Math.abs(Math.sin(t * 16 + i * 3)) * 1.1;
      put(wing, w++, at, [0.08, 1, 0.1], yaw, 0, flap);
      put(wing, w++, at, [-0.08, 1, 0.1], yaw, 0, -flap);
    });
    body.instanceMatrix.needsUpdate = true;
    wing.instanceMatrix.needsUpdate = true;

    // The fountain: drops thrown up and out of the jet, falling back into its bowl.
    for (let j = 0; j < DROPS; j++) {
      const phase = (t * 0.9 + j / DROPS) % 1;
      const a = j * 2.39996;
      const out = 0.36 + (j % 5) * 0.02;
      drop.setMatrixAt(j, m.makeScale(0.035, 0.05, 0.035).setPosition(px + Math.cos(a) * out * phase, 1.05 + 0.9 * phase - 1.5 * phase * phase, pz + Math.sin(a) * out * phase));
    }
    drop.instanceMatrix.needsUpdate = true;
    // Rings spreading over the water from under the bowl.
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const f = (t / 3.2 + i / 3) % 1;
      const r = 0.5 + f * R * 0.45;
      ring.scale.set(r, r, 1);
      (ring.material as MeshStandardMaterial).opacity = 0.35 * (1 - f);
    });
  });

  return (
    <group>
      <instancedMesh ref={bodies} args={[SHAPES.body, undefined, bodyCount]} castShadow frustumCulled={false}>
        <meshStandardMaterial roughness={0.7} />
      </instancedMesh>
      <instancedMesh ref={wings} args={[SHAPES.wing, undefined, wingCount]} frustumCulled={false}>
        <meshStandardMaterial roughness={0.7} side={DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={drops} args={[SHAPES.drop, undefined, DROPS]} frustumCulled={false}>
        <meshStandardMaterial color="#d8eefa" transparent opacity={0.75} roughness={0.1} depthWrite={false} />
      </instancedMesh>
      <mesh position={[px, 0.85, pz]}>
        <cylinderGeometry args={[0.03, 0.07, 0.5, 8]} />
        <meshStandardMaterial color="#d8eefa" transparent opacity={0.7} roughness={0.1} depthWrite={false} />
      </mesh>
      {[0, 1, 2].map((i) => (
        <mesh key={i} ref={(r) => void (rings.current[i] = r)} position={[px, 0.055, pz]} rotation-x={-Math.PI / 2}>
          <ringGeometry args={[0.94, 1, 40]} />
          <meshStandardMaterial color="#e6f4fb" transparent opacity={0.3} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}
