// All the garden's low plants as one mesh, so that however many species grow, they are one draw call
// and cost no JavaScript a frame. Each corner carries what the shader needs of its plant: where it
// stands (to sway together), how far up and out it is, its flower's colour and its own number. Pure.
import type { Growing, Species } from "./species.ts";

/** A species' shape: a unit tall and wide, its foot at the origin. */
export interface Shape {
  position: ArrayLike<number>;
  normal: ArrayLike<number>;
  uv: ArrayLike<number>;
  index: ArrayLike<number>;
}

export interface PlantMesh {
  position: Float32Array;
  normal: Int8Array;
  uv: Uint16Array;
  /** The plant's foot, x and z; then how open to the light a corner is and the plant's own number. */
  plant: Float32Array;
  /** Red, green, blue as the light adds up (not as the screen shows it); then how much it sways. */
  dye: Uint8Array;
  index: Uint32Array;
}

/** How open to the light a corner is, by its place in its species' own shape. */
function openness(species: Species, x: number, y: number, z: number): number {
  switch (species) {
    case "lily": case "lilyflower": case "thyme": case "clover": case "ivy": return 1;
    case "sproutstem": case "sproutleaf": case "sprouttip": case "sproutbloom": case "sproutmound": return 1;
    case "pottapered": case "potround": return 0.8 + 0.45 * Math.min(y, 0.44);
    case "bed": return 0.5;
    case "hedge": return Math.min(1, 0.5 + y * 2.2);
    case "monstera": case "rubber": case "fiddle": case "snake": case "olive": return Math.min(1, 0.45 + 0.4 * y + Math.hypot(x, z));
    // Darker towards its foot and its middle.
    default: return Math.min(1, Math.max(y, Math.hypot(x, z) * 1.5) * 1.25);
  }
}

/** The colours come as [r, g, b], 0 to 1, from `colour`. */
export function plantMesh(plants: Growing[], shapes: ReadonlyMap<string, Shape>, colour: (hex: string) => [number, number, number]): PlantMesh {
  const shapeOf = (s: Species) => {
    const shape = shapes.get(s);
    if (!shape) throw new Error(`the garden's model has no ${s}`);
    return shape;
  };
  const corners = plants.reduce((n, p) => n + shapeOf(p.species).position.length / 3, 0);
  const out: PlantMesh = {
    position: new Float32Array(corners * 3), normal: new Int8Array(corners * 4), uv: new Uint16Array(corners * 2), plant: new Float32Array(corners * 4), dye: new Uint8Array(corners * 4),
    index: new Uint32Array(plants.reduce((n, p) => n + shapeOf(p.species).index.length, 0)),
  };
  let v = 0;
  let t = 0;
  for (const p of plants) {
    const s = shapeOf(p.species);
    const [sin, cos] = [Math.sin(p.turn), Math.cos(p.turn)];
    const [r, g, b] = colour(p.dye).map((c) => Math.round(c * 255)) as [number, number, number];
    for (let i = 0; i < s.index.length; i++) out.index[t++] = v + s.index[i]!;
    for (let i = 0; i < s.position.length / 3; i++, v++) {
      const [x, y, z] = [s.position[i * 3]!, s.position[i * 3 + 1]!, s.position[i * 3 + 2]!];
      const [nx, ny, nz] = [s.normal[i * 3]!, s.normal[i * 3 + 1]!, s.normal[i * 3 + 2]!];
      out.position.set([p.x + (x * cos + z * sin) * p.width, p.y + y * p.height, p.z + (z * cos - x * sin) * p.width], v * 3);
      out.normal.set([(nx * cos + nz * sin) * 127, ny * 127, (nz * cos - nx * sin) * 127, 0], v * 4);
      out.uv.set([s.uv[i * 2]! * 65535, s.uv[i * 2 + 1]! * 65535], v * 2);
      out.plant.set([p.x, p.z, openness(p.species, x, y, z), p.own], v * 4);
      out.dye.set([r, g, b, p.still ? 0 : 255], v * 4);
    }
  }
  return out;
}
