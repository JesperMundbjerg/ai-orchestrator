// A space's walls as three.js meshes, made in a worker and added one chunk a frame, nearest the eye
// first and only as far ahead as asked, so no frame stalls and nothing far off is made
// (docs/UNDERWATER.md). Call `near` each frame, and dispose on unmount.
import { BufferAttribute, BufferGeometry, Group, Mesh, type Material } from "three";
import type { SpaceId } from "./network.ts";
import type { Grain, WallChunk } from "./networkWalls.ts";

export interface Walls {
  /** Every chunk's mesh, each culled by its own sphere. Add it to your root; positions are the world's. */
  group: Group;
  /** Resolves once every chunk within `ahead` of the eye is in, the first time. */
  done: Promise<void>;
  readonly complete: boolean;
  /**
   * Each frame: where the eye is, how far the water lets it see (chunks further off are not drawn),
   * and how far ahead to build, which should be more.
   */
  near(eye: { x: number; y: number; z: number }, see: number, ahead?: number): void;
  dispose(): void;
}
export interface WallsOptions extends Grain {
  /** A change to a chunk's geometry before it is first drawn (an attribute of your own). */
  each?: (geometry: BufferGeometry, chunk: WallChunk) => void;
  /** A chunk was added: ask for a frame. */
  added?: () => void;
}
/** Nothing being near enough, the worker is asked again this much later. */
const AGAIN_MS = 250;

/** The walls of a space in `material` (yours to dispose), with `aDeep` for `rockMaterial(…, { baked: true })`. Nothing is built until the first `near`. */
export function buildWalls(space: SpaceId, material: Material, { cell, ledges, each, added }: WallsOptions = {}): Walls {
  const group = new Group();
  group.name = `Deep walls — ${space}`;
  const geometries: BufferGeometry[] = [], eye: [number, number, number] = [0, 0, 0];
  let worker: Worker | null = null, reach = 0, frame = 0, complete = false, busy = false, next = 0, over = false, finish = () => {};
  const done = new Promise<void>((r) => { finish = r; });
  const grain: Grain = { ...(cell ? { cell } : {}), ...(ledges !== undefined ? { ledges } : {}) };
  const enough = () => { if (!complete) { complete = true; finish(); added?.(); } };
  const ask = (first = false) => { busy = true; worker!.postMessage({ ...(first ? { space, grain } : {}), eye, ahead: reach }); };
  const start = () => {
    worker = new Worker(new URL("./networkWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<WallChunk | "later" | null>) => {
      busy = false;
      if (data === "later") { next = performance.now() + AGAIN_MS; enough(); return; }
      if (!data) { over = true; worker!.terminate(); enough(); return; }
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(data.positions, 3));
      g.setAttribute("normal", new BufferAttribute(data.normals, 3));
      g.setAttribute("aDeep", new BufferAttribute(data.deep, 2));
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
      busy = true;
      frame = requestAnimationFrame(() => ask());
    };
    worker.onerror = (e) => { console.error(`the walls of ${space} failed`, e.message); over = true; worker!.terminate(); enough(); };
    ask(true);
  };
  return {
    group, done,
    get complete() { return complete; },
    near(at, see, ahead = see + 25) {
      eye[0] = at.x; eye[1] = at.y; eye[2] = at.z; reach = ahead;
      if (!worker) start();
      else if (!busy && !over && performance.now() > next) ask();
      for (const m of group.children) {
        const s = (m as Mesh).geometry.boundingSphere!, p = m.position;
        m.visible = Math.hypot(p.x + s.center.x - at.x, p.y + s.center.y - at.y, p.z + s.center.z - at.z) - s.radius < see;
      }
    },
    dispose() {
      cancelAnimationFrame(frame);
      over = true;
      worker?.terminate();
      group.removeFromParent();
      for (const g of geometries) g.dispose();
      finish();
    },
  };
}
