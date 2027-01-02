// A space's walls as three.js meshes, made in a worker and added one chunk a frame, nearest first,
// so no frame stalls (docs/UNDERWATER.md). Dispose on unmount.
import { BufferAttribute, BufferGeometry, Group, Mesh, type Material } from "three";
import type { SpaceId } from "./network.ts";
import type { WallChunk } from "./networkWalls.ts";

export interface Walls {
  /** Every chunk's mesh, each culled by its own sphere. Add it to your root; positions are the world's. */
  group: Group;
  /** Resolves once the last chunk is in. */
  done: Promise<void>;
  readonly complete: boolean;
  /** Draws only the chunks that come within `see` metres of the eye: call it each frame with how far the water lets you see there. */
  within(eye: { x: number; y: number; z: number }, see: number): void;
  dispose(): void;
}
export interface WallsOptions {
  /** The cell size in metres; by default the space's own (networkWalls.ts CELL_OF). */
  cell?: number;
  /** Chunks nearest this point come first. */
  near?: [number, number, number];
  /** A change to a chunk's geometry before it is first drawn (an attribute of your own). */
  each?: (geometry: BufferGeometry, chunk: WallChunk) => void;
  /** A chunk was added: ask for a frame. */
  added?: () => void;
}

/** The walls of a space in `material` (yours to dispose). */
export function buildWalls(space: SpaceId, material: Material, { cell, near, each, added }: WallsOptions = {}): Walls {
  const group = new Group();
  group.name = `Deep walls — ${space}`;
  const worker = new Worker(new URL("./networkWorker.ts", import.meta.url), { type: "module" });
  const geometries: BufferGeometry[] = [];
  let frame = 0, complete = false, finish = () => {};
  const done = new Promise<void>((r) => { finish = r; });
  const end = () => { complete = true; worker.terminate(); finish(); };
  worker.onmessage = ({ data }: MessageEvent<WallChunk | null>) => {
    if (!data) { end(); added?.(); return; }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(data.positions, 3));
    g.setAttribute("normal", new BufferAttribute(data.normals, 3));
    g.setIndex(new BufferAttribute(data.index, 1));
    each?.(g, data);
    g.computeBoundingSphere();
    geometries.push(g);
    const mesh = new Mesh(g, material);
    mesh.position.set(...data.at);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    added?.();
    // The next one is asked for after this one's frame (and, in a tab that draws none, not at all).
    frame = requestAnimationFrame(() => worker.postMessage({}));
  };
  worker.onerror = (e) => { console.error(`the walls of ${space} failed`, e.message); end(); };
  worker.postMessage({ space, cell, near });
  return {
    group, done,
    get complete() { return complete; },
    within(eye, see) {
      for (const m of group.children) {
        const s = (m as Mesh).geometry.boundingSphere!, p = m.position;
        m.visible = Math.hypot(p.x + s.center.x - eye.x, p.y + s.center.y - eye.y, p.z + s.center.z - eye.z) - s.radius < see;
      }
    },
    dispose() {
      cancelAnimationFrame(frame);
      worker.terminate();
      group.removeFromParent();
      for (const g of geometries) g.dispose();
      finish();
    },
  };
}
