// The simple shapes that cast a potted plant's shadow: a post for its pot and stem and a rounded crown,
// kept in the plants' own buffers behind what is seen, so that the shadows cost one draw and few triangles. Pure.
import type { Vec2 } from "../spatial.ts";
import type { PlantMesh } from "./plantMesh.ts";

export interface Caster { pos: Vec2; foot: number; crown: number; from: number; to: number }

const SIDES = 7;

/** The mesh with the casters behind it; `seen` is how many of its indices are the plants themselves. */
export function castShadows(m: PlantMesh, casters: readonly Caster[]): PlantMesh & { seen: number } {
  const seen = m.index.length, first = m.position.length / 3;
  if (!casters.length) return { ...m, seen };
  const position: number[] = [], index: number[] = [];
  for (const { pos: [x, z], foot, crown, from, to } of casters) {
    const middle = (from + to) / 2;
    const ring = (r: number, y: number) => {
      const at = first + position.length / 3;
      for (let k = 0; k < SIDES; k++) position.push(x + r * Math.sin((k / SIDES) * 2 * Math.PI), y, z + r * Math.cos((k / SIDES) * 2 * Math.PI));
      return at;
    };
    const join = (a: number, b: number) => {
      for (let k = 0; k < SIDES; k++) { const q = (k + 1) % SIDES; index.push(a + k, a + q, b + q, a + k, b + q, b + k); }
    };
    join(ring(foot, 0), ring(foot, 0.42));
    join(ring(0.03, 0.4), ring(0.03, middle));
    const rings = [ring(crown * 0.35, from), ring(crown, middle - (middle - from) * 0.3), ring(crown, middle + (to - middle) * 0.4), ring(crown * 0.3, to)];
    for (let i = 0; i < 3; i++) join(rings[i]!, rings[i + 1]!);
    for (let k = 1; k < SIDES - 1; k++) index.push(rings[3]!, rings[3]! + k, rings[3]! + k + 1);
  }
  const longer = <T extends Float32Array | Int8Array | Uint16Array | Uint8Array | Uint32Array>(a: T, more: number): T => {
    const out = new (a.constructor as new (n: number) => T)(a.length + more);
    out.set(a as never);
    return out;
  };
  const n = position.length / 3;
  const out = { position: longer(m.position, n * 3), normal: longer(m.normal, n * 4), uv: longer(m.uv, n * 2), plant: longer(m.plant, n * 4), dye: longer(m.dye, n * 4), index: longer(m.index, index.length), seen };
  out.position.set(position, first * 3);
  out.index.set(index, seen);
  return out;
}
