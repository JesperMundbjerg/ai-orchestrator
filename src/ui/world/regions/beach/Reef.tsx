// The coral reef in the beach sea, and the view from under the water there. Mounted by the beach's
// drawing (Draw.tsx) with the reef's centre, radius and the water's level; it registers its dive site
// (dive.ts) so the eagle may dive here and nowhere else. Everything is built once and costs nothing
// while the eye is above the water: the reef, its fish (fish.ts, fishShape.ts, fishMaterial.ts), the caustics and the underwater view are
// hidden and not ticked unless the eye is under the water (or within a metre above it) over the site.
// Under the water it asks for frames (the fish and kelp move) and swaps the fog for the water's,
// putting the scene's own back exactly on surfacing.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  BufferGeometry, CanvasTexture, Color, ConeGeometry, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group, IcosahedronGeometry,
  InstancedBufferAttribute, InstancedMesh, LatheGeometry, Matrix4, MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, SphereGeometry, Vector2, Vector3,
  type Material,
} from "three";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Rect } from "../../building.ts";
import { ground } from "../../wilds/land.ts";
import { usePace } from "../../Pace.tsx";
import { awake, dive, nearing, SITE_BEYOND, submerged, type DiveSite } from "./dive.ts";
import { FISH, FISH_CAPS, FISH_TRIANGLES, fishGroups, FORMS, newSwim, SPECIES, swimAt, type Group as FishGroup, type Species } from "./fish.ts";
import { fishMaterial } from "./fishMaterial.ts";
import { fishGeometry } from "./fishShape.ts";
import { CAPS, KINDS, layoutReef, PALETTE, rand, type Kind, type Piece } from "./reef.ts";
import { buildUnderwater, BUBBLES, SHAFTS, TRAIL } from "./Underwater.ts";
import { reefMaterial, reefUniforms, type Motion } from "./UnderwaterShaders.ts";

/** The fish at full capacity: every species' mesh, each fish at its most triangles (fishShape.ts, tested). */
const FISH_DRAWN = SPECIES.reduce((n, s) => n + FISH_CAPS[s] * FISH_TRIANGLES[s], 0);
/**
 * What the reef draws at most (regions/cost.ts, everything in view at once): one call per kind of
 * piece, one per species of fish, the seabed overlay, and the underwater view's surface, shafts, two
 * bubble meshes and tint. The beach region adds it to its own budget. Measured by
 * test/beach-reef.browser.mjs.
 */
export const REEF_BUDGET = { calls: 17 + SPECIES.length, triangles: 160000 + FISH_DRAWN, instances: Object.values(CAPS).reduce((n, c) => n + c, 0) + FISH + SHAFTS + BUBBLES + TRAIL };

/** The office's plan rectangle when none is given: the reef lies far from the office, where only the meadow's hills matter. */
const NO_OFFICE: Rect = { minX: -20, maxX: 20, minZ: -20, maxZ: 20 };

export interface ReefProps {
  /** The reef's middle, world metres. */
  centre: { x: number; z: number };
  /** Its radius in metres: corals grow within it. */
  radius: number;
  /** The water's level (WATER). */
  water: number;
  /** Whether the beach is near and shown at all; false keeps everything hidden whatever the eye. */
  active: boolean;
  /** The office's plan rectangle, for the world's ground (land.ts); the beach's drawing has it. */
  office?: Rect;
  /** The seabed under the reef; by default the world's ground. A viewer passes its own. */
  floor?: (x: number, z: number) => number;
}

// --- shapes: each a unit shape, base at y = 0, with position, normal, a colour gradient and `aSway`.

/** Strips a geometry to what every reef shape has, non-indexed, with a uniform colour and sway unless given. */
function prep(g: BufferGeometry, color: (x: number, y: number, z: number) => number = () => 1, sway: (x: number, y: number, z: number) => number = () => 0): BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  for (const name of Object.keys(out.attributes)) if (name !== "position" && name !== "normal") out.deleteAttribute(name);
  const p = out.getAttribute("position");
  const c = new Float32Array(p.count * 3), s = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const v = color(p.getX(i), p.getY(i), p.getZ(i));
    c[i * 3] = v; c[i * 3 + 1] = v; c[i * 3 + 2] = v;
    s[i] = sway(p.getX(i), p.getY(i), p.getZ(i));
  }
  out.setAttribute("color", new Float32BufferAttribute(c, 3));
  out.setAttribute("aSway", new Float32BufferAttribute(s, 1));
  if (out !== g) g.dispose();
  return out;
}
/** A geometry set along `dir` from `from` (a cylinder or cone made along +y from 0 to 1). */
const along = (g: BufferGeometry, from: Vector3, dir: Vector3, len: number) => {
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.clone().normalize());
  return g.applyMatrix4(new Matrix4().compose(from, q, new Vector3(1, len, 1)));
};
const merge = (parts: BufferGeometry[]) => {
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  g.computeBoundingSphere();
  return g;
};

/** Staghorn: a branching thicket of tapering cylinders, pale at the tips. */
function staghorn(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  let n = 0;
  const grow = (from: Vector3, dir: Vector3, len: number, r: number, depth: number) => {
    const seg = new CylinderGeometry(r * 0.7, r, 1, 4, 1, true).translate(0, 0.5, 0);
    const tipY = from.y + dir.y * len;
    parts.push(prep(along(seg, from, dir, len), (_x, y) => 0.55 + 0.45 * Math.min(1, (from.y + y * (tipY - from.y)) / 1.1), () => 0));
    const to = from.clone().addScaledVector(dir, len);
    if (depth === 0) { parts.push(prep(new SphereGeometry(r * 0.8, 4, 2).translate(to.x, to.y, to.z), () => 1.15)); return; }
    const kids = 3;
    for (let k = 0; k < kids; k++) {
      n++;
      const a = (k / kids) * Math.PI * 2 + rand(n, depth, 51) * 1.2;
      const tiltBy = 0.35 + rand(n, depth, 52) * 0.45;
      const d = new Vector3(Math.cos(a) * Math.sin(tiltBy), Math.cos(tiltBy), Math.sin(a) * Math.sin(tiltBy)).lerp(dir, 0.35).normalize();
      grow(to, d, len * (0.68 + rand(n, depth, 53) * 0.2), r * 0.72, depth - 1);
    }
  };
  grow(new Vector3(0, 0, 0), new Vector3(0, 1, 0), 0.28, 0.07, 3);
  return merge(parts);
}

/** Brain coral: a squat dome grooved in meanders, the grooves darker. */
function brain(): BufferGeometry {
  // Shared vertices, so its normals are smooth across the dome.
  const ico = new IcosahedronGeometry(1, 3);
  ico.deleteAttribute("normal"); ico.deleteAttribute("uv");
  const g = mergeVertices(ico);
  ico.dispose();
  const p = g.getAttribute("position");
  const groove = (x: number, y: number, z: number) => {
    const u = Math.atan2(z, x), v = Math.acos(Math.max(-1, Math.min(1, y)));
    return Math.abs(Math.sin(u * 7 + Math.sin(v * 9) * 1.6 + v * 3) * Math.cos(v * 10 + Math.sin(u * 5) * 1.3));
  };
  const shade = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = groove(x, y, z), r = 1 - 0.07 * (1 - k);
    p.setXYZ(i, x * r, Math.max(y, -0.15) * r * 0.62, z * r);
    shade[i] = 0.5 + 0.55 * k;
  }
  g.computeVertexNormals();
  // The grooves darker: shaded per vertex before prep makes it non-indexed (prep keeps the order of the index).
  const index = g.index;
  const out = prep(g.translate(0, 0.08, 0));
  const c = out.getAttribute("color");
  for (let i = 0; i < c.count; i++) { const v = shade[index ? index.getX(i) : i]!; c.setXYZ(i, v, v, v); }
  return out;
}

/** Table coral: a broad plate, slightly cupped, on a short stalk; pale above, dark below. */
function table(): BufferGeometry {
  const rings = 5, segs = 22, top: number[] = [], bottom: number[] = [];
  const point = (ri: number, si: number, y0: number) => {
    const r = (ri / rings) * 1.0 * (0.88 + 0.12 * Math.sin(si * 2.3) * Math.cos(si * 0.9));
    const a = (si / segs) * Math.PI * 2;
    return [Math.cos(a) * r, y0 + 0.12 * (ri / rings) ** 2 + 0.03 * Math.sin(si * 3.1 + ri), Math.sin(a) * r] as const;
  };
  for (let ri = 0; ri < rings; ri++) for (let si = 0; si < segs; si++) {
    const a = point(ri, si, 0.62), b = point(ri + 1, si, 0.62), c = point(ri + 1, si + 1, 0.62), d = point(ri, si + 1, 0.62);
    top.push(...a, ...c, ...b, ...a, ...d, ...c);
    bottom.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  const plate = (arr: number[], y: number, shade: number) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(arr.map((v, i) => (i % 3 === 1 ? v + y : v)), 3));
    g.computeVertexNormals();
    return prep(g, (x, _y, z) => shade * (0.8 + 0.3 * Math.hypot(x, z)));
  };
  const stalk = prep(new CylinderGeometry(0.07, 0.14, 0.64, 6, 1, true).translate(0, 0.32, 0), () => 0.5);
  return merge([plate(top, 0.03, 1), plate(bottom, -0.01, 0.45), stalk]);
}

/** A sea fan: a flat lattice (a cut-out texture) on a short stem; sways with the swell. */
function fan(): BufferGeometry {
  const g = new PlaneGeometry(1.2, 1, 6, 6).translate(0, 0.52, 0);
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 2.2) * 0.06);
  g.computeVertexNormals();
  // The lattice needs its uv, which prep drops: take it from the same plane made non-indexed (the same order).
  const flat = new PlaneGeometry(1.2, 1, 6, 6).toNonIndexed();
  const out = prep(g, (_x, y) => 0.75 + 0.3 * y, (_x, y) => Math.max(0, y) * 0.9);
  out.setAttribute("uv", flat.getAttribute("uv"));
  flat.dispose();
  return out;
}
/** The lattice of a fan: branching veins drawn once on a canvas (white on clear, tinted per piece). */
function fanTexture(): CanvasTexture {
  const size = 256, canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  g.strokeStyle = "#fff"; g.lineCap = "round";
  let n = 0;
  const vein = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
    const x2 = x + Math.sin(a) * len, y2 = y - Math.cos(a) * len;
    g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke();
    if (depth === 0) return;
    for (const s of [-1, 1]) { n++; vein(x2, y2, a + s * (0.25 + rand(n, depth, 61) * 0.35), len * (0.72 + rand(n, depth, 62) * 0.15), w * 0.75, depth - 1); }
  };
  vein(size / 2, size, 0, 60, 7, 6);
  // Cross-links between the veins: the fan's mesh.
  g.lineWidth = 1.2; g.globalAlpha = 0.9;
  for (let i = 0; i < 260; i++) {
    const x = rand(i, 1, 63) * size, y = rand(i, 2, 63) * size * 0.95, a = rand(i, 3, 63) * Math.PI;
    const dx = x - size / 2, dy = size - y;
    if (Math.hypot(dx * 0.85, dy) > size * 0.92) continue;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 9, y + Math.sin(a) * 9); g.stroke();
  }
  const t = new CanvasTexture(canvas);
  t.anisotropy = 4;
  return t;
}

/** A sea anemone: a short column, a ring of tentacles swaying, tips paler. */
function anemone(): BufferGeometry {
  const parts: BufferGeometry[] = [prep(new CylinderGeometry(0.3, 0.36, 0.3, 10, 1, false).translate(0, 0.15, 0), () => 0.55)];
  const count = 30;
  for (let i = 0; i < count; i++) {
    const ring = i % 3, a = (i / count) * Math.PI * 2 * 3 + ring * 0.4;
    const r = 0.1 + ring * 0.09;
    const out = 0.25 + ring * 0.25;
    const len = 0.42 + rand(i, 1, 64) * 0.18 - ring * 0.04;
    const dir = new Vector3(Math.cos(a) * out, 1, Math.sin(a) * out).normalize();
    const g = along(new ConeGeometry(0.04, 1, 4, 1, true).translate(0, 0.5, 0), new Vector3(Math.cos(a) * r, 0.29, Math.sin(a) * r), dir, len);
    parts.push(prep(g, (_x, y) => 0.75 + 0.55 * Math.max(0, (y - 0.29) / len), (_x, y) => Math.min(1, Math.max(0, (y - 0.29) / 0.5))));
  }
  return merge(parts);
}

/** Finger coral: a clump of stubby, rounded fingers. */
function finger(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const a = rand(i, 1, 65) * Math.PI * 2, r = rand(i, 2, 65) * 0.28, h = 0.35 + rand(i, 3, 65) * 0.45;
    const dir = new Vector3(Math.cos(a) * 0.25, 1, Math.sin(a) * 0.25).normalize();
    const from = new Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
    parts.push(prep(along(new CylinderGeometry(0.06, 0.08, 1, 5, 1, true).translate(0, 0.5, 0), from, dir, h), (_x, y) => 0.6 + 0.5 * (y / 0.8), (_x, y) => y * 0.25));
    const tip = from.clone().addScaledVector(dir, h);
    parts.push(prep(new SphereGeometry(0.06, 5, 3).translate(tip.x, tip.y, tip.z), () => 1.1, () => 0.25));
  }
  return merge(parts);
}

/** Tube sponges: a clump of open tubes, dark inside. */
function tube(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const a = rand(i, 1, 66) * Math.PI * 2, r = i === 0 ? 0 : 0.12 + rand(i, 2, 66) * 0.1, h = 0.5 + rand(i, 3, 66) * 0.7, w = 0.07 + rand(i, 4, 66) * 0.04;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    parts.push(prep(new CylinderGeometry(w * 1.15, w, h, 9, 2, true).translate(x, h / 2, z), (_x, y) => 0.7 + 0.35 * (y / h)));
    // The inside: a slightly smaller tube turned inside out, in shadow.
    const inner = new CylinderGeometry(w * 1.0, w * 0.85, h * 0.98, 9, 1, true).translate(x, h / 2, z);
    const ip = inner.getAttribute("normal");
    for (let k = 0; k < ip.count; k++) ip.setXYZ(k, -ip.getX(k), -ip.getY(k), -ip.getZ(k));
    const idx = inner.index!;
    for (let k = 0; k < idx.count; k += 3) { const t = idx.getX(k); idx.setX(k, idx.getX(k + 1)); idx.setX(k + 1, t); }
    parts.push(prep(inner, () => 0.25));
  }
  return merge(parts);
}

/** A barrel sponge: a ribbed vase, open at the top, dark inside. */
function barrel(): BufferGeometry {
  // A tall vase, narrow at the foot and widening to a thin, open lip, deeply ribbed.
  const profile: Vector2[] = [];
  for (let i = 0; i <= 10; i++) { const t = i / 10; profile.push(new Vector2(0.16 + 0.3 * Math.pow(t, 0.7) + 0.04 * Math.sin(t * 9), t * 1.35)); }
  const outer = new LatheGeometry(profile, 24);
  const p = outer.getAttribute("position");
  const rib = (x: number, z: number) => Math.pow(Math.abs(Math.cos(Math.atan2(z, x) * 7)), 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), k = 1 + 0.16 * rib(x, z);
    p.setX(i, x * k); p.setZ(i, z * k);
  }
  outer.computeVertexNormals();
  const inner = new LatheGeometry(profile.map((v) => new Vector2(v.x * 0.86, v.y + 0.03)).reverse(), 24);
  return merge([prep(outer, (x, y, z) => (0.55 + 0.35 * (y / 1.35)) * (0.8 + 0.3 * rib(x, z))), prep(inner, () => 0.22)]);
}

/** A rock: a lumpy, flattened stone, mossy where it faces up (by its shade). */
function rock(): BufferGeometry {
  const g = new IcosahedronGeometry(1, 1);
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.75 + 0.45 * rand(Math.round(x * 10), Math.round(z * 10) + Math.round(y * 10) * 31, 67);
    p.setXYZ(i, x * k, Math.max(-0.2, y) * k * 0.55, z * k);
  }
  const out = prep(g);
  out.computeVertexNormals();
  const n = out.getAttribute("normal"), c = out.getAttribute("color");
  for (let i = 0; i < c.count; i++) { const v = 0.65 + 0.4 * Math.max(0, n.getY(i)); c.setXYZ(i, v * 0.95, v, v * 0.9); }
  return out.translate(0, 0.05, 0);
}

/** Kelp: three tall, twisting blades rising from a holdfast, swaying more towards their tops. */
function kelp(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (let b = 0; b < 3; b++) {
    const segs = 10, rows: number[] = [];
    const a0 = (b / 3) * Math.PI * 2;
    const ox = Math.cos(a0) * 0.06, oz = Math.sin(a0) * 0.06;
    const tall = 0.8 + rand(b, 1, 68) * 0.2;
    for (let s = 0; s < segs; s++) {
      const quad = (t: number) => {
        const y = t * tall, w = 0.05 + 0.06 * Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.9), twist = a0 + t * 2.2;
        const bend = t * t * 0.12;
        return [[ox + Math.cos(twist) * w + bend, y, oz + Math.sin(twist) * w], [ox - Math.cos(twist) * w + bend, y, oz - Math.sin(twist) * w]] as const;
      };
      const [a, b2] = quad(s / segs), [c, d] = quad((s + 1) / segs);
      rows.push(...a, ...c, ...b2, ...b2, ...c, ...d);
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(rows, 3));
    g.computeVertexNormals();
    parts.push(prep(g, (_x, y) => 0.65 + 0.45 * y, (_x, y) => y));
  }
  return merge(parts);
}

const SHAPES: Record<Kind, () => BufferGeometry> = { staghorn, brain, table, fan, anemone, tube, barrel, rock, kelp, finger };
const MOTION: Record<Kind, Motion> = { staghorn: "still", brain: "brain", table: "still", fan: "sway", anemone: "sway", tube: "still", barrel: "still", rock: "still", kelp: "sway", finger: "sway" };

/** What one built reef holds, to tick and to dispose. */
interface Built {
  root: Group;
  reef: Group;
  /** One mesh per species, its groups, and each group's first instance in its mesh. */
  fish: { mesh: InstancedMesh; swim: InstancedBufferAttribute; groups: FishGroup[]; offsets: number[] }[];
  under: ReturnType<typeof buildUnderwater>;
  dispose(): void;
}

function build(scene: Parameters<typeof buildUnderwater>[0], camera: Parameters<typeof buildUnderwater>[1], centre: { x: number; z: number }, radius: number, water: number, floor: (x: number, z: number) => number, uniforms: ReturnType<typeof reefUniforms>): Built {
  const root = new Group();
  root.name = "Beach reef";
  root.visible = false;
  const reef = new Group();
  reef.name = "Beach reef — corals";
  root.add(reef);
  const pieces = layoutReef(centre, radius);
  const geometries: BufferGeometry[] = [], materials: Material[] = [];
  const texture = fanTexture();
  const o = new Object3D(), color = new Color();
  const meshes: InstancedMesh[] = [];
  for (const kind of KINDS) {
    const mine = pieces.filter((p) => p.kind === kind);
    const g = SHAPES[kind]();
    geometries.push(g);
    const m = reefMaterial(new MeshStandardMaterial({
      vertexColors: true, roughness: kind === "rock" ? 1 : 0.75, metalness: 0,
      flatShading: kind === "rock",
      side: kind === "fan" || kind === "kelp" || kind === "table" ? DoubleSide : undefined,
      ...(kind === "fan" ? { map: texture, alphaTest: 0.5 } : {}),
    }), uniforms, MOTION[kind]);
    materials.push(m);
    const mesh = new InstancedMesh(g, m, CAPS[kind]);
    mesh.name = `Beach reef — ${kind}`;
    mesh.count = mine.length;
    mine.forEach((p: Piece, i) => {
      // Set a little into the floor, so no piece floats over a slope.
      o.position.set(p.x - centre.x, floor(p.x, p.z) - 0.06 * p.scale, p.z - centre.z);
      o.rotation.set(p.lean, p.yaw, p.lean * 0.5, "YXZ");
      o.scale.setScalar(p.scale);
      if (kind === "kelp") o.scale.set(p.scale * 0.6, p.scale, p.scale * 0.6);
      if (kind === "fan") o.rotation.set(p.lean * 0.4, p.yaw, 0, "YXZ");
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
      color.setHex(PALETTE[kind][p.tint]!);
      mesh.setColorAt(i, color);
    });
    if (!mine.length) mesh.setColorAt(0, color.setHex(0xffffff));
    // The reef never moves: one bounding sphere round all of it (so the whole is culled when out of view).
    mesh.computeBoundingSphere();
    meshes.push(mesh);
    reef.add(mesh);
  }

  // The fish: one mesh per species, every fish's matrix and beat set while the eye is down.
  const groups = fishGroups(pieces, centre, radius, water, floor);
  const fish = SPECIES.map((species: Species) => {
    const g = fishGeometry(FORMS[species]);
    const swim = new InstancedBufferAttribute(new Float32Array(FISH_CAPS[species] * 3), 3);
    g.setAttribute("aSwim", swim);
    geometries.push(g);
    const m = fishMaterial(species, uniforms);
    materials.push(m);
    const mesh = new InstancedMesh(g, m, FISH_CAPS[species]);
    mesh.name = `Beach reef — fish (${species})`;
    mesh.frustumCulled = false;
    const mine = groups.filter((q) => q.species === species), offsets: number[] = [];
    let at = 0;
    for (const q of mine) {
      offsets.push(at);
      // Each fish a little lighter or darker than its group.
      for (let i = 0; i < q.count; i++) mesh.setColorAt(at + i, color.setHex(q.tint).multiplyScalar(0.88 + 0.24 * rand(i, q.seed, 44)));
      at += q.count;
    }
    mesh.count = at;
    reef.add(mesh);
    return { mesh, swim, groups: mine, offsets };
  });

  // Vents for the bubbles: among the anemones, rocks and sponges.
  const vents = pieces.filter((p) => p.kind === "anemone" || p.kind === "rock" || p.kind === "barrel").map((p) => ({ x: p.x, z: p.z }));
  const under = buildUnderwater(scene, camera, centre, radius, water, radius + SITE_BEYOND, uniforms, floor, vents);
  reef.add(under.seabed);
  root.add(under.group);
  under.group.visible = false;
  return {
    root, reef, fish, under,
    dispose() {
      under.dispose();
      meshes.forEach((m) => m.dispose()); fish.forEach((f) => f.mesh.dispose());
      geometries.forEach((g) => g.dispose()); materials.forEach((m) => m.dispose());
      texture.dispose();
    },
  };
}

/** The coral reef and the underwater view there (see the top of this file). */
export function Reef({ centre, radius, water, active, office = NO_OFFICE, floor }: ReefProps) {
  const { scene, camera, gl, invalidate } = useThree();
  const pace = usePace();
  const holder = useRef<Group>(null);
  const built = useRef<Built | null>(null);
  const uniforms = useMemo(() => reefUniforms(water), [water]);
  const site = useMemo<DiveSite>(() => ({ x: centre.x, z: centre.z, reach: radius + SITE_BEYOND, water }), [centre.x, centre.z, radius, water]);
  const officeKey = JSON.stringify(office);
  useEffect(() => {
    const anchor = holder.current;
    if (!anchor) return;
    const seabed = floor ?? ((x: number, z: number) => ground(x, z, office));
    const b = build(scene, camera, centre, radius, water, seabed, uniforms);
    // Built round the reef's centre and placed there (docs/REGIONS.md, rule 2), whatever the parent's own place.
    anchor.add(b.root);
    anchor.updateWorldMatrix(true, false);
    b.root.position.set(centre.x, 0, centre.z);
    anchor.worldToLocal(b.root.position);
    built.current = b;
    // While mounted, the eagle may dive here (dive.ts; Player.tsx reads it).
    dive.site = site;
    return () => {
      if (dive.site === site) dive.site = null;
      anchor.remove(b.root);
      b.dispose();
      built.current = null;
      tick.current.awake = false; tick.current.under = false; tick.current.warmed = false; tick.current.warming = false;
    };
  }, [scene, camera, site, uniforms, floor, officeKey]);

  // Scratch for the frame: nothing allocated per frame.
  const tick = useRef({ awake: false, under: false, warmed: false, warming: false, swim: newSwim(), e: new Object3D(), bird: { x: 0, y: 0, z: 0 }, ahead: new Vector3() });
  useFrame(() => {
    const t = tick.current, b = built.current, eye = camera.position;
    if (!b) return;
    const shown = active && document.visibilityState === "visible";
    // Nearing a dive for the first time (resting on the water over the site): compile its programs once,
    // off the main thread where the browser can, so the first dive doesn't stall. Nothing is drawn.
    if (shown && !t.warming && nearing(site, eye.x, eye.y, eye.z)) {
      t.warming = true;
      b.root.visible = true; b.under.group.visible = true;
      gl.compileAsync(b.root, camera, scene).catch(() => {}).finally(() => { if (built.current === b) { t.warmed = true; invalidate(); } });
      b.root.visible = false; b.under.group.visible = false;
    }
    const wake = shown && t.warmed && awake(site, eye.x, eye.y, eye.z);
    if (!wake) {
      if (t.awake) { t.awake = false; t.under = false; b.root.visible = false; b.under.group.visible = false; b.under.surface(); uniforms.uCaustic.value = 0; }
      return;
    }
    t.awake = true;
    b.root.visible = true;
    const now = performance.now();
    const seconds = now / 1000;
    uniforms.uTime.value = seconds;
    const under = submerged(site, eye.x, eye.y, eye.z);
    // The caustics come in over the first metre down.
    uniforms.uCaustic.value = under ? Math.min(1, (water - eye.y) / 0.6 + 0.3) : 0;
    b.under.group.visible = under;
    if (under) {
      // The eagle is drawn ahead of the eye; its bubbles trail from about there.
      t.ahead.set(0, -0.6, -3.2).applyQuaternion(camera.quaternion).add(eye);
      t.bird.x = t.ahead.x; t.bird.y = t.ahead.y; t.bird.z = t.ahead.z;
      b.under.under(water - eye.y, t.bird);
    } else if (t.under) b.under.surface();
    t.under = under;
    // The fish, relative to the reef's centre: place, turn (heading, then pitch, then roll into turns), size, beat.
    const sw = t.swim, e = t.e;
    for (const f of b.fish) {
      const beat = f.swim.array as Float32Array;
      for (let k = 0; k < f.groups.length; k++) {
        const g = f.groups[k]!, base = f.offsets[k]!;
        for (let i = 0; i < g.count; i++) {
          swimAt(g, i, seconds, sw);
          e.position.set(sw.x - centre.x, sw.y, sw.z - centre.z);
          e.rotation.set(sw.roll, sw.yaw, sw.pitch, "YZX");
          e.scale.setScalar(g.size * sw.scale);
          e.updateMatrix();
          f.mesh.setMatrixAt(base + i, e.matrix);
          beat[(base + i) * 3] = sw.beat; beat[(base + i) * 3 + 1] = sw.amp; beat[(base + i) * 3 + 2] = sw.flap;
        }
      }
      f.mesh.instanceMatrix.needsUpdate = true;
      f.swim.needsUpdate = true;
    }
    // Something visibly moves (fish, kelp, light): the normal pace, never the flight tier.
    pace?.moved(now);
  });
  return <group ref={holder} name="Beach reef — anchor" />;
}
