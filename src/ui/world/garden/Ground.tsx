import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { BufferAttribute, BufferGeometry, Color, Euler, InstancedBufferAttribute, Matrix4, Quaternion, Vector3, type InstancedMesh } from "three";
import type { Garden } from "../building.ts";
import { pondEdge, type Planting } from "../planting.ts";
import { groundMesh } from "./ground.ts";
import { gardenMaterials } from "./materials.ts";
import { gardenModel } from "./model.ts";
import { layCobbles, layFlags } from "./paving.ts";

// The garden's ground, stones and pond: six draw calls however big the garden is. The ground and the
// water are a mesh each, the flat stones one instanced shape cut to size in the shader, the cobbles another.

const MATERIALS = gardenModel && gardenMaterials(gardenModel);
const FLAG_TINTS = ["#bfb39e", "#aea698", "#c8bca4", "#a5a19b", "#b9aa95", "#9f9c97", "#c0b7a9", "#b3a48e"];
const COBBLE_TINTS = ["#a39d92", "#8a857d", "#b8ab97", "#75726e", "#9a8872", "#c4bdb0"];
const pick = (list: string[], s: number) => list[Math.floor(s * 997) % list.length]!;

const SIDES = 3;
/** A flagstone before it is cut: a fan over its top and a sloping side, SIDES pieces to an edge. */
const FLAG = (() => {
  const round: Array<[number, number]> = [];
  for (const [ax, az, bx, bz] of [[-1, -1, -1, 1], [-1, 1, 1, 1], [1, 1, 1, -1], [1, -1, -1, -1]] as const)
    for (let k = 0; k < SIDES; k++) round.push([ax + ((bx - ax) * k) / SIDES, az + ((bz - az) * k) / SIDES]);
  const n = round.length;
  const position = [0, 1, 0, ...round.flatMap(([x, z]) => [x, 1, z]), ...round.flatMap(([x, z]) => [x, 0, z])];
  const index: number[] = [];
  for (let k = 0; k < n; k++) {
    const [a, b] = [1 + k, 1 + ((k + 1) % n)];
    index.push(0, a, b, a, a + n, b, b, a + n, b + n);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Int8Array(position), 3));
  g.setAttribute("normal", new BufferAttribute(new Int8Array(position.length), 3));
  g.setIndex(index);
  return g;
})();

const colours = (hexes: string[], lift: (i: number) => number) => {
  const out = new Float32Array(hexes.length * 3);
  const c = new Color();
  hexes.forEach((hex, i) => c.set(hex).multiplyScalar(lift(i)).toArray(out, i * 3));
  return new InstancedBufferAttribute(out, 3);
};

/** Flagstones, edging and stepping stones, all of one shape. */
function Flags({ garden, planting }: { garden: Garden; planting: Planting }) {
  const ref = useRef<InstancedMesh>(null);
  const flags = useMemo(() => layFlags(garden, planting.steps), [garden, planting]);
  const shape = useMemo(() => {
    const g = FLAG.clone();
    g.setAttribute("flag", new InstancedBufferAttribute(new Float32Array(flags.flatMap((f) => [f.w, f.d, f.top, f.round])), 4));
    return g;
  }, [flags]);
  useEffect(() => () => shape.dispose(), [shape]);
  useLayoutEffect(() => {
    const mesh = ref.current!;
    const m = new Matrix4();
    // The stone's own number rides in its height, which the shader takes off again.
    flags.forEach((f, i) => mesh.setMatrixAt(i, m.makeTranslation(f.x, f.seed, f.z)));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = colours(flags.map((f) => pick(FLAG_TINTS, f.seed)), (i) => 0.88 + 0.24 * ((flags[i]!.seed * 31) % 1));
    // Always in view when the garden is: its bounds would be those of the uncut stones.
    mesh.frustumCulled = false;
  }, [flags]);
  return <instancedMesh key={flags.length} ref={ref} args={[shape, MATERIALS!.flag, flags.length]} receiveShadow />;
}

function Cobbles({ garden }: { garden: Garden }) {
  const ref = useRef<InstancedMesh>(null);
  const cobbles = useMemo(() => layCobbles(garden), [garden]);
  useLayoutEffect(() => {
    const mesh = ref.current!;
    const [m, q, e] = [new Matrix4(), new Quaternion(), new Euler()];
    cobbles.forEach((c, i) => {
      q.setFromEuler(e.set((c.seed - 0.5) * 0.7, c.turn, ((c.seed * 7) % 1) * 0.5 - 0.25));
      mesh.setMatrixAt(i, m.compose(new Vector3(c.x, c.y, c.z), q, new Vector3(c.size, c.size, c.size)));
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = colours(cobbles.map((c) => pick(COBBLE_TINTS, c.seed)), (i) => 0.8 + 0.3 * ((cobbles[i]!.seed * 13) % 1));
    mesh.computeBoundingSphere();
  }, [cobbles]);
  return <instancedMesh key={cobbles.length} ref={ref} args={[gardenModel!.shapes.get("cobble"), MATERIALS!.cobble, cobbles.length]} receiveShadow />;
}

const WATER_Y = 0.05;
/** The pond's water and the water in the fountain's bowl, as one mesh, each point knowing how deep it is. */
function waterShape(radius: number): BufferGeometry {
  const [around, rings] = [64, 7];
  const position: number[] = [];
  const deep: number[] = [];
  const index: number[] = [];
  const disc = (y: number, edge: (a: number) => number, depth: (fromEdge: number) => number) => {
    const first = position.length / 3;
    for (let q = 0; q <= rings; q++) for (let k = 0; k <= around; k++) {
      const a = (k / around) * Math.PI * 2;
      const r = edge(a) * Math.sin(((q / rings) * Math.PI) / 2);
      position.push(Math.sin(a) * r, y, Math.cos(a) * r);
      deep.push(depth(edge(a) - r));
    }
    for (let q = 0; q < rings; q++) for (let k = 0; k < around; k++) {
      const a = first + q * (around + 1) + k;
      index.push(a, a + around + 1, a + 1, a + 1, a + around + 1, a + around + 2);
    }
  };
  // Shelving gently from the bank, then falling to its floor.
  disc(WATER_Y, (a) => radius * pondEdge(a) + 0.03, (e) => 0.6 * Math.min(1, e / 0.75) ** 1.25);
  disc(0.632, () => 0.4, (e) => 0.09 * Math.min(1, e / 0.2));
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(position), 3));
  g.setAttribute("normal", new BufferAttribute(new Int8Array(position.map((_, i) => (i % 3 === 1 ? 127 : 0))), 3, true));
  g.setAttribute("deep", new BufferAttribute(new Float32Array(deep), 1));
  g.setIndex(index);
  return g;
}

/** Everything underfoot in the garden, its pond and the stone fountain. */
export function GardenGround({ garden, planting }: { garden: Garden; planting: Planting }) {
  const ground = useMemo(() => {
    const m = groundMesh(garden, planting);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(m.position, 3));
    g.setAttribute("normal", new BufferAttribute(m.normal, 4, true));
    g.setAttribute("kind", new BufferAttribute(m.kind, 4, true));
    g.setIndex(new BufferAttribute(m.index, 1));
    return g;
  }, [garden, planting]);
  const { center: [x, z], radius } = garden.pond;
  const water = useMemo(() => waterShape(radius), [radius]);
  useEffect(() => () => ground.dispose(), [ground]);
  useEffect(() => () => water.dispose(), [water]);
  if (!MATERIALS) return null;
  return (
    <group>
      <mesh geometry={ground} material={MATERIALS.ground} receiveShadow />
      <Flags garden={garden} planting={planting} />
      <Cobbles garden={garden} />
      <mesh geometry={water} material={MATERIALS.water} position={[x, 0, z]} receiveShadow />
      <mesh geometry={gardenModel!.shapes.get("fountain")} material={MATERIALS.fountain} position={[x, 0, z]} castShadow receiveShadow />
    </group>
  );
}
