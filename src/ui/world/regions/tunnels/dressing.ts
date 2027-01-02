// The dressing in three.js: the whole plan as three batches and the mouths' bubbles, one draw each. What stands in the tunnels,
// the mouths' rims (which the lakes see too), and what swims, moved here each frame.
import { BatchedMesh, Group, Matrix4, Vector3, Vector4, type Material } from "three";
import { bakeDeep } from "../deep/look/bake.ts";
import { openings } from "../deep/look/daylight.ts";
import { glows, type Glow } from "../deep/look/glow.ts";
import { distance, MOUTHS } from "../deep/network.ts";
import type { Kit } from "./kit.ts";
import { dice, type Piece, type Plan, type Shoal } from "./plan.ts";
import { buildBubbles } from "./bubbles.ts";
import { dressMaterial, reachOf, tintAndReach } from "./stuff.ts";

/** Above this the eye is in a lake: the mouths' beds lie at about it. */
const LAKE = Math.max(...MOUTHS.map((k) => k.bed)) + 0.6;
const LIFE = ["fish-a", "fish-b", "eel", "shrimp"];
/** Further off than this no animal is drawn. */
const LIFE_REACH = 34;

export interface Dressing {
  group: Group;
  /** Each frame under water: shows what the haze lets through and moves the fish. */
  update(eye: Vector3, seconds: number): void;
  measure(): { pieces: number; shown: number; triangles: number };
  dispose(): void;
}

const m = new Matrix4(), x = new Vector3(), y = new Vector3(), z = new Vector3(), own = new Vector4();

/** A batch of these pieces, drawn with `material`; the slow part (the light where each stands) a slice at a time. */
function* batch(kit: Kit, pieces: readonly Piece[], material: Material): Generator<void, { mesh: BatchedMesh; spots: Float32Array; far: Float32Array; ids: Int32Array }, void> {
  const kinds = [...new Set(pieces.map((p) => p.kind))].filter((k) => kit.pieces.has(k)), used = pieces.filter((p) => kit.pieces.has(p.kind));
  let vertices = 0, indices = 0;
  for (const k of kinds) { const g = kit.pieces.get(k)!; vertices += g.getAttribute("position").count; indices += g.index!.count; }
  const mesh = new BatchedMesh(Math.max(1, used.length), vertices, indices, material), ids = new Map(kinds.map((k) => [k, mesh.addGeometry(kit.pieces.get(k)!)]));
  mesh.sortObjects = true;
  mesh.perObjectFrustumCulled = true;
  mesh.frustumCulled = false;
  const spots = new Float32Array(used.length * 3), far = new Float32Array(used.length), made = new Int32Array(used.length), light = new Float32Array(2);
  for (let i = 0; i < used.length; i++) {
    const p = used[i]!;
    const id = made[i] = mesh.addInstance(ids.get(p.kind)!), s = p.size * kit.reach;
    y.set(...p.up); z.set(...p.ahead); x.crossVectors(y, z);
    m.makeBasis(x.multiplyScalar(s), y.multiplyScalar(s), z.multiplyScalar(s)).setPosition(...p.at);
    mesh.setMatrixAt(id, m);
    // A little out of the wall, where most of it is.
    const hangs = /^(roots|moss|chain|lantern)/.test(p.kind), off = /^(arch|ribs|frame)/.test(p.kind) ? -2 : 0.5;
    bakeDeep(distance, openings.list, [p.at[0] + (hangs ? 0 : p.up[0] * off), p.at[1] + (hangs ? -0.6 : p.up[1] * off), p.at[2] + (hangs ? 0 : p.up[2] * off)], hangs ? [0, -1, 0] : p.up, light);
    mesh.setColorAt(id, own.set(light[0]!, Math.max(0.45, light[1]!), p.seed, tintAndReach(p.tint, reachOf(p.kind))));
    spots.set(p.at, i * 3);
    far[i] = reachOf(p.kind) ** 2;
    if (i % 40 === 39) yield;
  }
  return { mesh, spots, far, ids: made };
}

/** Who lives in a niche: an eel that draws back into its hole, or a shrimp that picks its way about. */
interface Dweller { id: number; home: Piece; in: number }
interface Swimmer { id: number; shoal: Shoal; side: Vector3; up: Vector3; phase: number; lane: number; high: number; speed: number; size: number; shy: number }

/** Builds the whole dressing a slice at a time: call it until it is done. */
export function* building(kit: Kit, plan: Plan): Generator<void, Dressing, void> {
  const group = new Group(), still = dressMaterial(kit), rims = dressMaterial(kit, { rim: true }), alive = dressMaterial(kit, { alive: true });
  const a = yield* batch(kit, plan.pieces.filter((p) => !LIFE.includes(p.kind)), still), b = yield* batch(kit, plan.rims, rims);
  a.mesh.name = "Tunnels — dressing"; b.mesh.name = "Tunnels — rims";
  // --- What swims.
  const homes = plan.pieces.filter((p) => LIFE.includes(p.kind)), many = plan.shoals.reduce((n, s) => n + s.many, 0) + homes.length, g = LIFE.map((k) => kit.pieces.get(k)!);
  const life = new BatchedMesh(many, g.reduce((n, k) => n + k.getAttribute("position").count, 0), g.reduce((n, k) => n + k.index!.count, 0), alive);
  life.name = "Tunnels — life";
  life.sortObjects = false; life.frustumCulled = false;
  const kinds = g.map((k) => life.addGeometry(k)), fish: Swimmer[] = [], light = new Float32Array(2);
  for (const s of plan.shoals) {
    const roll = dice(`shoal ${s.seed}`), along = new Vector3(...s.along), side = new Vector3().crossVectors(along, new Vector3(0, 1, 0)).normalize(), up = new Vector3().crossVectors(side, along);
    if (side.lengthSq() < 0.5) { side.set(1, 0, 0); up.crossVectors(side, along).normalize(); }
    bakeDeep(distance, openings.list, s.at, [0, 1, 0], light);
    for (let i = 0; i < s.many; i++) {
      const id = life.addInstance(kinds[LIFE.indexOf(s.kind)]!);
      life.setColorAt(id, own.set(light[0]!, 1, roll(), tintAndReach(0, LIFE_REACH)));
      life.setVisibleAt(id, false);
      fish.push({ id, shoal: s, side, up, phase: s.seed * 6.28 + (roll() - 0.5) * 1.5, lane: 0.45 + roll() * 0.55, high: (roll() - 0.5) * 2, speed: 0.16 + s.seed * 0.06, size: 0.8 + roll() * 0.6, shy: 0 });
    }
  }
  yield;
  const dwellers: Dweller[] = homes.map((p) => {
    const id = life.addInstance(kinds[LIFE.indexOf(p.kind)]!);
    bakeDeep(distance, openings.list, [p.at[0] + p.up[0] * 0.4, p.at[1] + p.up[1] * 0.4, p.at[2] + p.up[2] * 0.4], p.up, light);
    life.setColorAt(id, own.set(light[0]!, 0.9, p.seed, tintAndReach(9, 26)));
    life.setVisibleAt(id, false);
    return { id, home: p, in: 0 };
  });
  yield;
  const bubbles = buildBubbles();
  group.add(a.mesh, b.mesh, life, bubbles.points);
  const lights: Glow[] = plan.lights.map((l) => glows.add(l));
  const p = new Vector3(), q = new Vector3(), ahead = new Vector3(), shown = { n: 0 };
  /** Where a fish is at a time, into `out`: a long loop along the tunnel, each in its own lane, rising and sinking a little. */
  const swim = (f: Swimmer, t: number, out: Vector3) => {
    const s = f.shoal, k = t * f.speed + f.phase, along = Math.sin(k) * s.long, across = Math.cos(k) * s.wide * f.lane;
    return out.set(...s.at).addScaledVector(ahead.set(...s.along), along).addScaledVector(f.side, across).addScaledVector(f.up, f.high * s.wide * 0.45 + Math.sin(k * 2.3 + f.phase * 5) * 0.25);
  };
  return {
    group,
    update(eye, seconds) {
      shown.n = 0;
      // From the lake only the shaft's first stretch can be seen down a mouth; from well inside, nothing of its rim.
      const lake = eye.y > LAKE, buried = eye.y < LAKE - 14;
      b.mesh.visible = !buried;
      for (const { mesh, spots, far, ids } of buried ? [a] : [a, b]) for (let i = 0; i < ids.length; i++) {
        const dx = spots[i * 3]! - eye.x, dy = spots[i * 3 + 1]! - eye.y, dz = spots[i * 3 + 2]! - eye.z, near = dx * dx + dy * dy + dz * dz < far[i]! && !(lake && spots[i * 3 + 1]! < LAKE - 9);
        mesh.setVisibleAt(ids[i]!, near);
        if (near) shown.n++;
      }
      for (const f of fish) {
        const at = f.shoal.at, near = Math.hypot(at[0] - eye.x, at[1] - eye.y, at[2] - eye.z) < LIFE_REACH;
        life.setVisibleAt(f.id, near);
        if (!near) continue;
        swim(f, seconds, p); swim(f, seconds + 0.12, q);
        // They draw back from a swimmer who comes close.
        const d = p.distanceTo(eye), shy = Math.max(0, 1 - d / 3.2);
        f.shy += (shy - f.shy) * 0.08;
        if (f.shy > 0.01) { y.subVectors(p, eye).normalize().multiplyScalar(f.shy * 1.3); p.add(y); q.add(y); }
        // (The fish's nose is its -z.)
        z.subVectors(p, q).normalize(); x.crossVectors(y.set(0, 1, 0), z).normalize(); y.crossVectors(z, x);
        const s = f.size * kit.reach;
        m.makeBasis(x.multiplyScalar(s), y.multiplyScalar(s), z.multiplyScalar(s)).setPosition(p);
        life.setMatrixAt(f.id, m);
      }
      for (const w of dwellers) {
        const { at, up, ahead: to, kind, seed, size } = w.home, d = Math.hypot(at[0] - eye.x, at[1] - eye.y, at[2] - eye.z), near = d < 26;
        life.setVisibleAt(w.id, near);
        if (!near) continue;
        p.set(...at); y.set(...up); z.set(...to);
        if (kind === "eel") {
          w.in += ((d < 3 ? 1 : 0) - w.in) * (d < 3 ? 0.2 : 0.015);
          p.addScaledVector(y, (-0.62 * w.in + 0.05 * Math.sin(seconds * 0.5 + seed * 20)) * size);
        } else {
          // A few steps, a stop, a few steps back.
          const k = seconds * 0.35 + seed * 30, step = Math.sin(k) + 0.3 * Math.sin(k * 3.7);
          z.applyAxisAngle(y, 0.9 * Math.sin(k * 0.6));
          p.addScaledVector(z, step * 0.09);
        }
        x.crossVectors(y, z).normalize(); z.crossVectors(x, y);
        const s = size * kit.reach;
        m.makeBasis(x.multiplyScalar(s), y.multiplyScalar(s), z.multiplyScalar(s)).setPosition(p);
        life.setMatrixAt(w.id, m);
      }
      bubbles.look(eye);
    },
    measure: () => ({ pieces: a.ids.length + b.ids.length, shown: shown.n, triangles: 0 }),
    dispose() {
      for (const l of lights) glows.remove(l);
      for (const o of [a.mesh, b.mesh, life]) o.dispose();
      for (const o of [still, rims, alive]) o.dispose();
      bubbles.dispose();
      group.removeFromParent();
    },
  };
}
