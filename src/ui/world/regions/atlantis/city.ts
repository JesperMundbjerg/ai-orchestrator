// The city as one batch: every piece of the plan, near and simple forms, and the parts that stand in one place only
// (the rings of land, the hill, the temple …), drawn in one stuff (stone.ts): once all that is whole, once the few pieces
// with holes in them, which are the lace, the sand that thins out, and whatever is just changing its form. Which form of a piece is drawn goes by
// its distance; round the hand-over both are, dissolving into each other, so nothing is seen to change.
import { BatchedMesh, Group, Matrix4, Quaternion, Euler, Vector3, Vector4, type Camera, type MeshStandardMaterial, type Scene, type Texture, type WebGLRenderer } from "three";
import type { Kit } from "./kit.ts";
import { lamplightMap } from "./lamplight.ts";
import { ORIGIN, PIECES, RINGS, VAULT } from "./plan.ts";
import { cityMaterial, instanceCode } from "./stone.ts";

/** Metres at which a kind hands over to its simple form: the larger it is, the further. */
const HAND_OVER: Record<string, number> = { statue: 34, "statue-queen": 34, "statue-fallen": 30, tower: 33, "tower-broken": 33, beacon: 42, gate: 36, facade: 30, lamp: 22, crystal: 22, drum: 22, block: 400, mound: 34, bank: 21, weed: 20, kelp: 22, staghorn: 17, fan: 22, brain: 24, table: 26, sponge: 20 };
/** What grows, in the colours its kind comes in (over pale stuffs). */
const CORAL = [[1.05, 0.52, 0.5], [0.78, 0.62, 0.8], [1.1, 0.86, 0.6], [1.1, 0.66, 0.34], [0.56, 0.82, 0.66], [0.68, 0.74, 0.86], [1.05, 0.98, 0.86]];
const WEED = [[1, 1, 1], [1.25, 0.85, 0.62], [0.75, 1.1, 0.85], [1.3, 1.2, 0.75]];
const GROWN = { bank: [[1, 1, 1], [0.9, 1.05, 0.85]], weed: WEED, kelp: WEED, staghorn: CORAL, fan: CORAL, brain: CORAL, table: CORAL, sponge: CORAL } as Record<string, number[][]>;
const handOver = (kind: string) => HAND_OVER[kind] ?? 31;
/** What grows is gone altogether beyond this, dissolved in the haze. */
const LOST = 64;
/** A piece goes back to its full form this much nearer than it left it, so one on the border does not flicker. */
const BACK = 4;
/** Seconds the two forms take to dissolve into each other. */
const DISSOLVE = 0.9;

export interface City {
  group: Group;
  /** What is whole, and what has holes. */
  mesh: BatchedMesh; cut: BatchedMesh;
  /** Shows each piece in the form its distance from the eye asks for. At once without `seconds` (an arrival). True while any is changing. */
  look(eye: Vector3, seconds?: number): boolean;
  /**
   * Just before the frame is drawn, the camera where it will be: works out which pieces it sees and gives the GPU the list.
   * Left to three.js that happens in the middle of the drawing, where an upload breaks the GPU's work in two: 5 ms.
   */
  ready(gl: WebGLRenderer, camera: Camera): void;
  dispose(): void;
}
/** What three.js keeps to itself: the list of what is drawn, and each piece's colour. */
type Lists = { _indirectTexture: Texture; _colorsTexture: Texture | null };

export function buildCity(kit: Kit): City {
  const lamps = lamplightMap(), [material, holed] = [false, true].map((cut) => cityMaterial(kit.stuffs, lamps, kit.uv, kit.tint, kit.reach, cut)) as [MeshStandardMaterial, MeshStandardMaterial];
  const fixed = [...kit.pieces.keys()].filter((name) => name.startsWith("at-"));
  const many = fixed.length + PIECES.reduce((n, p) => n + (kit.pieces.get(p.kind)?.far ? 2 : 1), 0);
  const mesh = new BatchedMesh(many, kit.vertices, kit.indices, material);
  mesh.name = "Atlantis — city";
  // (not sorted: with nothing cut, the GPU shades only what is in front)
  mesh.sortObjects = false;
  mesh.perObjectFrustumCulled = true;
  mesh.frustumCulled = false;
  const ids = new Map<string, [number, number]>();
  for (const [name, { near, far }] of kit.pieces) ids.set(name, [mesh.addGeometry(near), far ? mesh.addGeometry(far) : -1]);
  const m = new Matrix4(), at = new Vector3(), turn = new Quaternion(), size = new Vector3(), e = new Euler(), own = new Vector4();
  const pairs: { near: number; far: number; x: number; y: number; z: number; over: number; lost: number; lace: boolean; simple: boolean; away: boolean; gone: number; seed: number; tint: number[] }[] = [];
  let vault = -1;
  for (const name of fixed) {
    const id = mesh.addInstance(ids.get(name)![0]);
    if (name === "at-vault") vault = id;
    mesh.setMatrixAt(id, m.makeScale(kit.reach, kit.reach, kit.reach));
    mesh.setColorAt(id, own.set(1, 1, 1, instanceCode(0, false, 0.37)));
  }
  for (const p of PIECES) {
    const g = ids.get(p.kind);
    if (!g) continue;
    turn.setFromEuler(e.set(p.lean?.[0] ?? 0, p.yaw, p.lean?.[1] ?? 0, "YXZ"));
    m.compose(at.set(p.x, p.y, p.z), turn, size.set(p.size[0], p.size[1], p.size[2]).multiplyScalar(kit.reach));
    // Houses are each washed a little differently.
    const s = p.seed, house = p.kind.startsWith("house"), warm = house ? [[1.06, 0.98, 0.86], [0.92, 0.97, 1], [1.08, 0.86, 0.74], [0.8, 0.92, 0.94], [1, 1, 1]][Math.floor(s * 5)]! : GROWN[p.kind]?.[Math.floor(s * GROWN[p.kind]!.length)] ?? [1, 1, 1];
    const over = g[1] < 0 ? 0 : handOver(p.kind), near = mesh.addInstance(g[0]), far = g[1] < 0 ? -1 : mesh.addInstance(g[1]);
    for (const [id, simple] of [[near, false], [far, true]] as const) {
      if (id < 0) continue;
      mesh.setMatrixAt(id, m);
      mesh.setColorAt(id, own.set(warm[0]!, warm[1]!, warm[2]!, instanceCode(0, simple, s)));
    }
    if (far >= 0) pairs.push({ near, far, x: ORIGIN.x + p.x, y: ORIGIN.y + p.y, z: ORIGIN.z + p.z, over, lost: GROWN[p.kind] ? LOST : Infinity, lace: p.kind === "fan" || p.kind === "bank", simple: false, away: false, gone: -1, seed: s, tint: warm });
  }
  for (const { near, far } of kit.pieces.values()) { near.dispose(); far?.dispose(); }
  // The same pieces again over the same geometry, none of them shown until it has holes.
  const cut = new BatchedMesh(1, 1, 1, holed).copy(mesh);
  cut.geometry = mesh.geometry; // (copy makes its own, of which the GPU never hears)
  cut.material = holed;
  cut.setInstanceCount(many + 1); // (makes its lists its own: a copy writes in the same ones)
  cut.name = "Atlantis — cut";
  // (set again, or the GPU is never told where they stand; coloured already now, or its program is made a second time at the first drawing, which can hold a frame for half a second)
  for (let id = 0; id < many; id++) { cut.setMatrixAt(id, mesh.getMatrixAt(id, m)); cut.setColorAt(id, mesh.getColorAt(id, own) as Vector4); cut.setVisibleAt(id, false); }
  const list = mesh.onBeforeRender;
  for (const b of [mesh, cut]) b.onBeforeRender = () => {};
  const group = new Group();
  group.position.set(ORIGIN.x, ORIGIN.y, ORIGIN.z);
  group.add(mesh, cut);
  return {
    group, mesh, cut,
    look(eye, seconds) {
      let changing = false;
      // The treasure room is seen from the inner canal through its passage in the south, and down its shaft: from nowhere else.
      const ex = eye.x - ORIGIN.x, ey = eye.y - ORIGIN.y, ez = eye.z - ORIGIN.z;
      mesh.setVisibleAt(vault, ey < RINGS.a.top + 1 ? Math.hypot(ex, ez) < (ez > 14 ? 46 : 16) : Math.hypot(ex - VAULT.shaft.x, ez - VAULT.shaft.z) < 9);
      for (const p of pairs) {
        const d = Math.hypot(eye.x - p.x, eye.y - p.y, eye.z - p.z);
        p.simple = d > p.over - (p.simple ? BACK : 0);
        p.away = d > p.lost - (p.away ? BACK : 0);
        // 0 the full form, 1 the simple one, 2 none.
        const to = p.away ? 2 : Number(p.simple), was = p.gone;
        if (was === to) continue;
        p.gone = seconds === undefined || was < 0 ? to : to > was ? Math.min(to, was + seconds / DISSOLVE) : Math.max(to, was - seconds / DISSOLVE);
        changing ||= p.gone !== to;
        const near = p.gone < 1, far = p.gone > 0 && p.gone < 2, holes = p.lace || p.gone % 1 > 0;
        mesh.setVisibleAt(p.near, near && !holes); mesh.setVisibleAt(p.far, far && !holes);
        cut.setVisibleAt(p.near, near && holes); cut.setVisibleAt(p.far, far && holes);
        cut.setColorAt(p.near, own.set(p.tint[0]!, p.tint[1]!, p.tint[2]!, instanceCode(Math.min(1, p.gone), false, p.seed)));
        // The simple form comes in the other way round, and goes as the full one does.
        cut.setColorAt(p.far, own.set(p.tint[0]!, p.tint[1]!, p.tint[2]!, p.gone > 1 ? instanceCode(p.gone - 1, false, p.seed) : instanceCode(1 - p.gone, true, p.seed)));
      }
      return changing;
    },
    ready(gl, camera) {
      camera.updateMatrixWorld();
      for (const b of [mesh, cut]) {
        b.updateWorldMatrix(true, false);
        list.call(b, gl, null as unknown as Scene, camera, b.geometry, b.material as MeshStandardMaterial, group);
        const { _indirectTexture, _colorsTexture } = b as unknown as Lists;
        gl.initTexture(_indirectTexture);
        if (_colorsTexture) gl.initTexture(_colorsTexture);
      }
    },
    dispose() { mesh.dispose(); cut.dispose(); material.dispose(); holed.dispose(); lamps.dispose(); kit.dispose(); group.removeFromParent(); },
  };
}
