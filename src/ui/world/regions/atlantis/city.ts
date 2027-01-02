// The city as one batch: every piece of the plan, near and simple forms, and the parts that stand in one place only
// (the rings of land, the hill, the temple …), drawn with one material (stone.ts). Which form of a piece is drawn goes by
// its distance; round the hand-over both are, dissolving into each other, so nothing is seen to change.
import { BatchedMesh, Group, Matrix4, Quaternion, Euler, Vector3, Vector4 } from "three";
import type { Kit } from "./kit.ts";
import { lamplightMap } from "./lamplight.ts";
import { ORIGIN, PIECES } from "./plan.ts";
import { BLEND, cityMaterial, instanceCode } from "./stone.ts";

/** Metres at which a kind hands over to its simple form: the larger it is, the further. */
const HAND_OVER: Record<string, number> = { statue: 62, "statue-queen": 62, "statue-fallen": 58, tower: 72, "tower-broken": 62, beacon: 84, gate: 62, facade: 46, lamp: 26, crystal: 26, drum: 26, block: 400, mound: 40 };
const handOver = (kind: string) => HAND_OVER[kind] ?? 42;

export interface City {
  group: Group;
  mesh: BatchedMesh;
  /** Shows each piece in the form its distance from the eye asks for. */
  look(eye: Vector3): void;
  dispose(): void;
}

export function buildCity(kit: Kit): City {
  const lamps = lamplightMap(), material = cityMaterial(kit.stuffs, lamps, kit.uv, kit.tint);
  const fixed = [...kit.pieces.keys()].filter((name) => name.startsWith("at-"));
  const many = fixed.length + PIECES.reduce((n, p) => n + (kit.pieces.get(p.kind)?.far ? 2 : 1), 0);
  const mesh = new BatchedMesh(many, kit.vertices, kit.indices, material);
  mesh.name = "Atlantis — city";
  mesh.sortObjects = true;
  mesh.perObjectFrustumCulled = true;
  mesh.frustumCulled = false;
  const ids = new Map<string, [number, number]>();
  for (const [name, { near, far }] of kit.pieces) ids.set(name, [mesh.addGeometry(near), far ? mesh.addGeometry(far) : -1]);
  const m = new Matrix4(), at = new Vector3(), turn = new Quaternion(), size = new Vector3(), e = new Euler(), own = new Vector4();
  const pairs: { near: number; far: number; x: number; y: number; z: number; over: number }[] = [];
  for (const name of fixed) {
    const id = mesh.addInstance(ids.get(name)![0]);
    mesh.setMatrixAt(id, m.makeScale(kit.reach, kit.reach, kit.reach));
    mesh.setColorAt(id, own.set(1, 1, 1, instanceCode(0, false, 0.37)));
  }
  for (const p of PIECES) {
    const g = ids.get(p.kind);
    if (!g) continue;
    turn.setFromEuler(e.set(p.lean?.[0] ?? 0, p.yaw, p.lean?.[1] ?? 0, "YXZ"));
    m.compose(at.set(p.x, p.y, p.z), turn, size.set(p.size[0], p.size[1], p.size[2]).multiplyScalar(kit.reach));
    // Houses are each washed a little differently.
    const s = p.seed, house = p.kind.startsWith("house"), warm = house ? [[1.06, 0.98, 0.86], [0.92, 0.97, 1], [1.08, 0.86, 0.74], [0.8, 0.92, 0.94], [1, 1, 1]][Math.floor(s * 5)]! : [1, 1, 1];
    const over = g[1] < 0 ? 0 : handOver(p.kind), near = mesh.addInstance(g[0]), far = g[1] < 0 ? -1 : mesh.addInstance(g[1]);
    for (const [id, simple] of [[near, false], [far, true]] as const) {
      if (id < 0) continue;
      mesh.setMatrixAt(id, m);
      mesh.setColorAt(id, own.set(warm[0]!, warm[1]!, warm[2]!, instanceCode(over, simple, s)));
    }
    if (far >= 0) pairs.push({ near, far, x: ORIGIN.x + p.x, y: ORIGIN.y + p.y, z: ORIGIN.z + p.z, over });
  }
  for (const { near, far } of kit.pieces.values()) { near.dispose(); far?.dispose(); }
  const group = new Group();
  group.position.set(ORIGIN.x, ORIGIN.y, ORIGIN.z);
  group.add(mesh);
  return {
    group, mesh,
    look(eye) {
      for (const p of pairs) {
        const d = Math.hypot(eye.x - p.x, eye.y - p.y, eye.z - p.z);
        mesh.setVisibleAt(p.near, d < p.over + BLEND);
        mesh.setVisibleAt(p.far, d > p.over - BLEND);
      }
    },
    dispose() { mesh.dispose(); material.dispose(); lamps.dispose(); kit.dispose(); group.removeFromParent(); },
  };
}
