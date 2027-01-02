// What lies still in the deep besides the wreck: chimneys, the whale's bones, what fell from the ship, chains,
// boulders and the squid's crag, and the small blue lamps that grow along every way out.
import { Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, Quaternion, SphereGeometry, Vector3, type BufferGeometry, type Material } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { deepMaterial } from "../deep/look/material.ts";
import type { Glow } from "../deep/look/glow.ts";
import { distance, LINES } from "../deep/network.ts";
import { chance } from "./beasts.ts";
import type { Model } from "./model.ts";
import { at, bedAt, BONES, CHAINS, CRAG, LOST, ROCKS, VENTS } from "./plan.ts";
import type { Source } from "./smoke.ts";
import type { Stuffs } from "./stuff.ts";
import { inMetres, piece, stand } from "./wreck.ts";

/** A chain's points, every `step` metres: through its given ones, on the ground where they say so. */
export function chainPoints(way: (typeof CHAINS)[number], step: number): Vector3[] {
  const given = way.map(([u, v, h]) => { const g = h ?? bedAt(u, v, v < -9.5 ? 3 : -2) + 0.07, o = at(u, v, g); return new Vector3(o.x, o.y, o.z); }), out: Vector3[] = [];
  let left = 0;
  for (let i = 0; i < given.length - 1; i++) {
    const [u0, v0, h0] = way[i]!, [u1, v1, h1] = way[i + 1]!, a = given[i]!, b = given[i + 1]!, long = a.distanceTo(b);
    for (let d = left; d < long; d += step) {
      const t = d / long, lies = h0 === null && h1 === null, p = a.clone().lerp(b, t);
      if (lies) { const u = u0 + (u1 - u0) * t, v = v0 + (v1 - v0) * t, o = at(u, v, 0); p.y = o.y + bedAt(u, v, v < -9.5 ? 3 : -2) + 0.07; }
      out.push(p); left = d + step - long;
    }
  }
  return out;
}

/** The lamps along the last stretch of each way out: on the tunnel's wall, closer together towards the hall. */
export function lamps(): { at: Vector3; size: number }[] {
  const out: { at: Vector3; size: number }[] = [], dir = new Vector3(), a = new Vector3(), b = new Vector3(), side = new Vector3(), up = new Vector3();
  LINES.forEach((l, k) => {
    if (l.from !== "the-deep" && l.to !== "the-deep") return;
    const n = l.at.length / 4, from = l.from === "the-deep";
    for (let i = 0; i < 15; i++) {
      const j = Math.min(n - 2, 1 + i), x = (from ? j : n - 1 - j) * 4, y = (from ? j + 1 : n - 2 - j) * 4;
      a.fromArray(l.at, x); b.fromArray(l.at, y); dir.copy(b).sub(a).normalize();
      side.set(-dir.z, 0, dir.x).normalize(); up.crossVectors(side, dir);
      for (let c = 0; c < 2; c++) {
        const turn = (c ? Math.PI : 0) + (chance(i * 2 + c, k) - 0.5) * 1.5 - 0.35 * (c ? -1 : 1), w = side.clone().multiplyScalar(Math.cos(turn)).addScaledVector(up, Math.sin(turn)), p = a.clone().addScaledVector(dir, chance(i * 2 + c, k + 50) * 1.6);
        let d = distance(p.x, p.y, p.z);
        for (let s = 0; s < 60 && d > 0.05; s++) { p.addScaledVector(w, Math.max(0.04, d * 0.7)); d = distance(p.x, p.y, p.z); if (p.distanceTo(a) > 9) break; }
        if (d < 0.1) out.push({ at: p, size: 0.05 + 0.07 * chance(i * 2 + c, k + 90) });
      }
    }
  });
  return out;
}

export interface Floor { group: Group; sources: Source[]; glows: Glow[]; dispose(): void }

export function floor(model: Model, s: Stuffs, rock: Material, cabin: Vector3): Floor {
  const group = new Group(), made: { dispose(): void }[] = [], sources: Source[] = [], glows: Glow[] = [];
  const M = new Matrix4(), q = new Quaternion(), e = new Vector3(), Y = new Vector3(0, 1, 0);

  VENTS.forEach((v) => {
    const h = bedAt(v.u, v.v, -3), g = stand(new Group(), { u: v.u, v: v.v, h, turn: v.turn, pitch: 0, list: 0 }), m = piece(model, `vent${v.model}`, s.vent);
    g.add(m); group.add(g);
    if (!v.smoke) return;
    const o = at(v.u, v.v, h);
    sources.push({ x: o.x, y: o.y + m.position.y + m.scale.y * (model.meshes.get(`vent${v.model}`)!.geometry.boundingBox?.max.y ?? 0.9) - 0.35, z: o.z, smoke: v.smoke });
    glows.push({ at: { x: o.x, y: o.y + 1.7, z: o.z }, color: [2.1 * v.smoke, 0.27 * v.smoke, 0.04 * v.smoke], reach: 14 });
  });
  glows.push({ at: { x: cabin.x, y: cabin.y, z: cabin.z }, color: [0.1, 0.55, 0.42], reach: 11 });

  const bones = stand(new Group(), { ...BONES, h: bedAt(BONES.u, BONES.v) - 0.12 });
  bones.add(piece(model, "bones", s.bare)); group.add(bones);
  for (const l of LOST) { const g = stand(new Group(), { ...l, h: bedAt(l.u, l.v, l.v < 9 && l.v > -9 ? -3 : 3) + l.lift }); g.add(piece(model, l.what, l.what === "planks" ? s.old : s.bare)); group.add(g); }

  // Chains: one link, every other turned a quarter; each chain by itself, drawn when in view.
  const link = inMetres(model, "link"), X = new Vector3(1, 0, 0), d = new Vector3(), turn = new Quaternion();
  made.push(link);
  for (const c of CHAINS) {
    const p = chainPoints(c, 0.5), at0 = p.slice(0, -1).map((a, i) => [a, p[i + 1]!] as const), chain = new InstancedMesh(link, s.bare, at0.length);
    at0.forEach(([a, b], i) => { q.setFromUnitVectors(X, d.subVectors(b, a).normalize()); q.multiply(turn.setFromAxisAngle(X, i % 2 ? Math.PI / 2 + 0.2 : 0.15)); chain.setMatrixAt(i, M.compose(e.addVectors(a, b).multiplyScalar(0.5), q, new Vector3(1, 1, 1))); });
    chain.name = "chain"; chain.raycast = () => {}; chain.computeBoundingSphere();
    group.add(chain); made.push(chain);
  }

  // Boulders and the crag in the walls' own stone: one mesh for each stretch of the floor, drawn when in view.
  const shapes = [0, 1, 2].map((i) => inMetres(model, `rock${i}`)), crag = inMetres(model, "crag");
  for (const g of [...shapes, crag]) for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  const all: BufferGeometry[] = ROCKS.map(([u, v, size, i], k) => { const h = bedAt(u, v, Math.abs(v) < 8 ? -3 : 3), o = at(u, v, h - 0.12 * size); return shapes[i]!.clone().applyMatrix4(M.compose(new Vector3(o.x, o.y, o.z), q.setFromAxisAngle(Y, k * 2.4), e.set(size, size * (0.8 + 0.5 * chance(k, 2)), size))); });
  const den = stand(new Group(), CRAG);
  all.push(crag.clone().applyMatrix4(den.matrixWorld));
  const stretches = new Map<string, BufferGeometry[]>();
  all.forEach((g, k) => { const [u, v] = ROCKS[k] ?? [CRAG.u, CRAG.v], key = `${Math.floor((u + 30) / 20)} ${Math.round(v / 14)}`; stretches.set(key, [...(stretches.get(key) ?? []), g]); });
  for (const some of stretches.values()) {
    const stones = new Mesh(mergeGeometries(some), rock);
    stones.name = "stones"; stones.raycast = () => {};
    group.add(stones); made.push(stones.geometry);
  }
  for (const g of [...shapes, crag, ...all]) g.dispose();

  // The lamps on the ways out.
  const spots = lamps(), bead = new SphereGeometry(1, 5, 3), shine = deepMaterial(new MeshLambertMaterial({ color: "#0b2030", emissive: "#3aa0ff", emissiveIntensity: 1.5 }), { key: "lamp", move: "transformed *= 0.85 + 0.25 * sin(uDeepTime * 0.9 + float(gl_InstanceID) * 2.3);" }), beads = new InstancedMesh(bead, shine, spots.length);
  spots.forEach((l, i) => beads.setMatrixAt(i, M.compose(l.at, q.identity(), e.setScalar(l.size))));
  beads.name = "lamps"; beads.raycast = () => {}; beads.computeBoundingSphere();
  group.add(beads); made.push(bead, shine, beads);
  for (const l of LINES) { const i = l.from === "the-deep" ? 3 : l.to === "the-deep" ? l.at.length / 4 - 4 : -1; if (i >= 0) glows.push({ at: { x: l.at[i * 4]!, y: l.at[i * 4 + 1]! - 1, z: l.at[i * 4 + 2]! }, color: [0.05, 0.3, 0.8], reach: 9 }); }
  return { group, sources, glows, dispose() { for (const g of made) g.dispose(); } };
}
