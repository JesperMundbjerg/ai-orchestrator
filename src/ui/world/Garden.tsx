import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  DoubleSide,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  Matrix4,
  MeshStandardMaterial,
  Object3D,
  type InstancedMesh,
  type Material,
  type Mesh,
} from "three";
import type { Garden } from "./building.ts";
import type { Vec2 } from "./spatial.ts";
import { type Planting, type Tree } from "./planting.ts";
import { GardenGround } from "./garden/Ground.tsx";
import { GardenPlants } from "./garden/Plants.tsx";
import { TIME } from "./garden/materials.ts";

// The garden as it grows: every tree and rock is an instance of one of a few shared shapes, its low
// plants are one mesh (garden/Plants.tsx) and its ground, paving and pond five (garden/Ground.tsx), so
// the whole garden is a couple of dozen draw calls however much grows in it. Leaves sway in the vertex shader, on one clock; the ducks, birds,
// butterflies and the fountain's spray move by a handful of matrices a frame.

/**
 * A leafy material that sways: each vertex moves with the wind by how far it is up the shape
 * (or out along it, for fronds), each plant a little out of step with its neighbours.
 */
function swaying(amount: number, along: "y" | "z", from: number, doubleSided = false) {
  const m = new MeshStandardMaterial({ roughness: 0.85, flatShading: true, side: doubleSided ? DoubleSide : undefined });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = TIME;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTime;").replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      {
        vec3 root = vec3(0.0);
        #ifdef USE_INSTANCING
        root = instanceMatrix[3].xyz;
        #endif
        float phase = root.x * 0.63 + root.z * 0.41;
        float bend = max(position.${along} + ${from.toFixed(3)}, 0.0) * ${amount.toFixed(4)};
        float gust = sin(uTime * 1.6 + phase) * 0.65 + sin(uTime * 0.7 + phase * 1.7) * 0.35;
        transformed.x += gust * bend;
        transformed.z += cos(uTime * 1.3 + phase) * bend * 0.5;
      }`,
    );
  };
  m.customProgramCacheKey = () => `sway:${amount}:${along}:${from}:${doubleSided}`;
  return m;
}

const still = (roughness: number, flat = true, doubleSided = false) => new MeshStandardMaterial({ roughness, flatShading: flat, side: doubleSided ? DoubleSide : undefined });

/** A leaf or frond along +z from its stem to its tip: rising, then drooping, widest in its middle, folded a little along its rib. */
function leafShape() {
  const pos: number[] = [];
  const index: number[] = [];
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const w = Math.sin(Math.PI * Math.min(1, t * 1.05)) * 0.16 + 0.01;
    const y = 0.55 * t - 0.75 * t * t;
    pos.push(-w, y - 0.03, t, 0, y + 0.02, t, w, y - 0.03, t);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 3;
    const b = a + 3;
    index.push(a, b, a + 1, a + 1, b, b + 1, a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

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
  trunk: new CylinderGeometry(0.35, 0.5, 1, 7).translate(0, 0.5, 0),
  crown: new IcosahedronGeometry(0.5, 1),
  cone: new ConeGeometry(0.5, 1, 7).translate(0, 0.5, 0),
  leaf: leafShape(),
  bloom: new IcosahedronGeometry(0.5, 0),
  rock: new DodecahedronGeometry(0.5, 0),
  wing: wingShape(),
};
type Part = keyof typeof SHAPES;

const MATERIALS: Record<Exclude<Part, "wing">, Material> = {
  trunk: still(0.9),
  crown: swaying(0.05, "y", 0.5),
  cone: swaying(0.035, "y", 0),
  leaf: swaying(0.1, "z", 0, true),
  bloom: swaying(0.1, "y", 3),
  rock: still(0.95),
};
/** What casts a shadow: trees and rocks; the low planting only receives them. */
const CASTS = new Set<Part>(["trunk", "crown", "cone", "rock"]);

const PALETTE = {
  trunk: ["#6f5238", "#7a5a40", "#5f4630"],
  birchBark: "#ece8de",
  palmBark: "#9c7f5a",
  broadleaf: ["#4f8a3c", "#5e9b45", "#3f7a3a", "#6aa04a", "#77a83f"],
  shade: ["#3f7d3c", "#4c8a40", "#35703a", "#46823f"],
  birch: ["#8dbb4f", "#9cc25a", "#7fb04a", "#a8c65e"],
  conifer: ["#2f5d3a", "#35694a", "#2c5a44", "#3e6f4f"],
  palm: ["#5c9a3d", "#6aa844", "#4f8f3a"],
  rock: ["#9a968d", "#a8a39a", "#8c8983", "#b2aa9c", "#7f7c76"],
};

/** A number from 0 to 1 that stays the same for the same seed and key. */
const hash = (seed: number, k: number) => (Math.abs(Math.sin(seed * 12.9898 + k * 78.233 + 0.5)) * 43758.5453) % 1;
const pick = (colors: string[], s: number) => colors[Math.floor(s * colors.length) % colors.length]!;

type Batch = { m: number[]; c: number[] };

/** Collects the instances of each shape: where, how big, which way turned, and in what colour. */
class Parts {
  batches = Object.fromEntries(Object.keys(SHAPES).map((k) => [k, { m: [], c: [] }])) as unknown as Record<Part, Batch>;
  private o = new Object3D();
  private color = new Color();

  /** `turn` is [tilt, yaw, roll], the tilt and roll in the thing's own frame after its yaw. */
  add(part: Part, at: [number, number, number], size: [number, number, number], turn: [number, number, number], color: string, vary = 0) {
    this.o.position.set(...at);
    this.o.rotation.set(turn[0], turn[1], turn[2], "YXZ");
    this.o.scale.set(...size);
    this.o.updateMatrix();
    this.batches[part].m.push(...this.o.matrix.elements);
    this.color.set(color);
    if (vary) this.color.offsetHSL((vary - 0.5) * 0.03, (hash(vary, 7) - 0.5) * 0.12, (hash(vary, 9) - 0.5) * 0.1);
    this.batches[part].c.push(this.color.r, this.color.g, this.color.b);
  }
}

/** Where a leaning trunk is at a height: its foot plus the lean. */
const up = (foot: Vec2, yaw: number, lean: number, y: number): [number, number, number] => [foot[0] + Math.sin(yaw) * y * Math.sin(lean), y, foot[1] + Math.cos(yaw) * y * Math.sin(lean)];

function tree(parts: Parts, t: Tree) {
  const s = t.seed;
  const h = (k: number) => hash(s, k);
  const yaw = h(1) * Math.PI * 2;
  const lean = (h(2) - 0.5) * 0.1;
  const c = t.crown;
  const trunk = (color: string, height: number, radius = t.trunk) => parts.add("trunk", [t.pos[0], 0, t.pos[1]], [radius * 2, height, radius * 2], [lean, yaw, 0], color, h(3));
  const blob = (at: [number, number, number], size: [number, number, number], colors: string[], k: number) => parts.add("crown", at, size, [0, h(k) * 6, 0], pick(colors, h(k + 1)), h(k + 2));
  if (t.kind === "broadleaf") {
    trunk(pick(PALETTE.trunk, h(4)), t.base + c * 0.8);
    const top = up(t.pos, yaw, lean, t.base + c * 0.9);
    blob(top, [2 * c, 1.6 * c, 2 * c], PALETTE.broadleaf, 10);
    for (let k = 0; k < 4; k++) {
      const a = yaw + k * 2.1 + h(20 + k);
      blob([top[0] + Math.sin(a) * 0.55 * c, t.base + c * (0.75 + 0.3 * (k % 2)), top[2] + Math.cos(a) * 0.55 * c], [1.15 * c, 1.1 * c, 1.15 * c], PALETTE.broadleaf, 30 + k * 3);
    }
  } else if (t.kind === "shade") {
    trunk(pick(PALETTE.trunk, h(4)), t.base + 0.4);
    for (const side of [-1, 1]) parts.add("trunk", up(t.pos, yaw, lean, t.base * 0.75), [0.2, c * 0.8, 0.2], [0.6, yaw + side * 1.3 + h(5), 0], pick(PALETTE.trunk, h(6)), h(7));
    blob(up(t.pos, yaw, lean, t.base + 0.6 * c), [1.4 * c, 0.9 * c, 1.4 * c], PALETTE.shade, 10);
    for (let k = 0; k < 6; k++) {
      const a = yaw + (k / 6) * Math.PI * 2 + h(20 + k) * 0.4;
      blob([t.pos[0] + Math.sin(a) * 0.62 * c, t.base + c * (0.42 + (k % 2) * 0.15), t.pos[1] + Math.cos(a) * 0.62 * c], [1.05 * c, 0.72 * c, 1.05 * c], PALETTE.shade, 30 + k * 3);
    }
  } else if (t.kind === "birch") {
    const height = t.height * 0.92;
    trunk(PALETTE.birchBark, height);
    // The dark marks on its bark.
    for (let k = 0; k < 5; k++) parts.add("trunk", up(t.pos, yaw, lean, 0.4 + k * (t.base / 5) + h(40 + k) * 0.3), [t.trunk * 2.1, 0.05, t.trunk * 2.1], [lean, yaw, 0], "#2d2a26");
    for (let k = 0; k < 3; k++) {
      const w = 1.6 * c * (1 - k * 0.15);
      const at = up(t.pos, yaw, lean, t.base + c * (1.1 + k * 1.0));
      blob([at[0] + (h(50 + k) - 0.5) * 0.3 * c, at[1], at[2] + (h(60 + k) - 0.5) * 0.3 * c], [w, 2.2 * c, w], PALETTE.birch, 70 + k * 3);
    }
  } else if (t.kind === "palm") {
    // A curving trunk in three pieces, each leaning further, and a crown of drooping fronds.
    let foot: [number, number, number] = [t.pos[0], 0, t.pos[1]];
    const piece = t.height / 3;
    for (let k = 0; k < 3; k++) {
      const tilt = 0.06 + k * 0.08;
      parts.add("trunk", foot, [0.26 - k * 0.03, piece + 0.05, 0.26 - k * 0.03], [tilt, yaw, 0], PALETTE.palmBark, h(80 + k));
      foot = [foot[0] + Math.sin(yaw) * piece * Math.sin(tilt), foot[1] + piece * Math.cos(tilt), foot[2] + Math.cos(yaw) * piece * Math.sin(tilt)];
    }
    for (let k = 0; k < 10; k++) parts.add("leaf", foot, [c * 1.1, c * 0.9, c], [-0.25 + (k % 3) * 0.2, (k / 10) * Math.PI * 2 + h(90), 0], pick(PALETTE.palm, h(91 + k)), h(100 + k));
    for (let k = 0; k < 3; k++) parts.add("bloom", [foot[0] + Math.sin(k * 2.1) * 0.12, foot[1] - 0.12, foot[2] + Math.cos(k * 2.1) * 0.12], [0.14, 0.16, 0.14], [0, 0, 0], "#6b4a2a");
  } else {
    trunk("#4e3a2a", 0.6, 0.1);
    const tiers = 4;
    const tall = (t.height - 0.3) * 0.42;
    for (let k = 0; k < tiers; k++) {
      const r = c * (1 - k * 0.2);
      parts.add("cone", [t.pos[0], 0.3 + (k * (t.height - 0.3 - tall)) / (tiers - 1), t.pos[1]], [2 * r, tall, 2 * r], [0, h(110 + k) * 6, 0], pick(PALETTE.conifer, h(120)), h(121 + k));
    }
  }
}

/** The trees and the rocks, as instances. */
function grow(planting: Planting, outside: Tree[]): Record<Part, Batch> {
  const parts = new Parts();
  for (const t of [...planting.trees, ...outside]) tree(parts, t);
  for (const r of planting.rocks) {
    const h = (k: number) => hash(r.seed, k);
    parts.add("rock", [r.pos[0], r.height * 0.32, r.pos[1]], [2 * r.radius, r.height, 2 * r.radius * (0.75 + 0.2 * h(1))], [(h(2) - 0.5) * 0.3, h(3) * 6, (h(4) - 0.5) * 0.3], pick(PALETTE.rock, h(5)), h(6));
  }
  return parts.batches;
}

/** One shape's instances, drawn in one call. */
function Instances({ part, batch, material }: { part: Part; batch: Batch; material?: Material }) {
  const ref = useRef<InstancedMesh>(null);
  const count = batch.m.length / 16;
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    mesh.instanceMatrix.array.set(batch.m);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(batch.c), 3);
    mesh.computeBoundingSphere();
  }, [batch]);
  if (!count) return null;
  const shade = CASTS.has(part);
  return <instancedMesh key={count} ref={ref} args={[SHAPES[part], material ?? MATERIALS[part as Exclude<Part, "wing">], count]} castShadow={shade} receiveShadow />;
}

/** The garden: its ground, its paving, everything that grows in it and round the building, the pond, and what lives there. */
export function GardenScene({ garden, planting, outside }: { garden: Garden; planting: Planting; outside: Tree[] }) {
  const batches = useMemo(() => grow(planting, outside), [planting, outside]);
  return (
    <group>
      <GardenGround garden={garden} planting={planting} />
      <GardenPlants planting={planting} />
      {(Object.keys(batches) as Part[]).filter((p) => p !== "wing").map((p) => <Instances key={p} part={p} batch={batches[p]} />)}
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
      <instancedMesh ref={bodies} args={[SHAPES.crown, undefined, bodyCount]} castShadow frustumCulled={false}>
        <meshStandardMaterial roughness={0.7} />
      </instancedMesh>
      <instancedMesh ref={wings} args={[SHAPES.wing, undefined, wingCount]} frustumCulled={false}>
        <meshStandardMaterial roughness={0.7} side={DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={drops} args={[SHAPES.bloom, undefined, DROPS]} frustumCulled={false}>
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
