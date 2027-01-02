// What swims in Atlantis: schools of small fish over the canals and through the light above the temple, three rays
// sailing between the towers, two sea turtles. Every one goes round the city on a closed way that the vertex shader works
// out from the clock alone: nothing is computed or uploaded per frame. One call a kind. The fish part before the eye.
import { BufferAttribute, BufferGeometry, DoubleSide, FrontSide, Frustum, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshLambertMaterial, Sphere, type Camera, type Vector3 } from "three";
import { buildTurtle, PIVOTS } from "../beach/turtleShape.ts";
import { deepMaterial } from "../deep/look/material.ts";
import { uniforms } from "../deep/look/uniforms.ts";
import { ORIGIN } from "./plan.ts";

/** A way round the city's middle, or round `at` (x and z): its radius and height (metres over the floor) and how far each swings, a phase, and the speed along it (metres a second, negative: clockwise seen from above). */
export interface Way { at?: readonly [number, number]; r: number; out: number; y: number; up: number; phase: number; speed: number }
export const SCHOOLS: readonly (Way & { many: number; size: number; wide: number; color: readonly [number, number, number] })[] = [
  // Before the balcony, over the grand canal and its gate.
  { at: [-46, 0], r: 9, out: 1, y: 21.5, up: 1.5, phase: 2.6, speed: 1, many: 72, size: 0.6, wide: 2.4, color: [0.85, 0.92, 1] },
  { at: [-22, 0], r: 24, out: 1.5, y: 25.5, up: 1, phase: 4, speed: -1.2, many: 54, size: 0.55, wide: 2, color: [1, 0.7, 0.26] },
  { r: 11, out: 3, y: 34, up: 1.5, phase: 0.4, speed: -0.9, many: 72, size: 0.46, wide: 2.6, color: [0.9, 0.95, 1] },
  { r: 28, out: 0.8, y: 13.6, up: 0.9, phase: 4.4, speed: 0.8, many: 48, size: 0.4, wide: 1.6, color: [1, 0.66, 0.2] },
  { r: 60, out: 1, y: 16, up: 2.4, phase: 1.2, speed: -1.2, many: 56, size: 0.55, wide: 2.6, color: [0.6, 0.78, 0.95] },
];
export const RAYS: readonly (Way & { size: number })[] = [
  { at: [-27, 0], r: 17, out: 1.5, y: 33, up: 0.8, phase: 2.9, speed: 1.5, size: 2.3 }, { r: 43, out: 2.2, y: 28, up: 3, phase: 5.2, speed: -1.3, size: 1.7 }, { r: 30, out: 2.5, y: 21.5, up: 2, phase: 1.5, speed: 1.4, size: 1.5 },
];
export const TURTLES: readonly (Way & { size: number })[] = [
  { r: 43.5, out: 0.9, y: 18, up: 2.5, phase: 3.3, speed: -0.55, size: 1.5 }, { r: 27, out: 1.2, y: 15.5, up: 1.6, phase: 0.9, speed: 0.5, size: 1.3 },
];
/** Where on its way one is after `t` seconds, its angle from the east: local metres. The shader's twin (WAY below). */
export function wayAt(w: Way, t: number): [number, number, number] {
  const a = w.phase + (evenSpeed(w) * t) / w.r, r = w.r + w.out * Math.sin(a * 3 + w.phase);
  return [(w.at?.[0] ?? 0) + Math.cos(a) * r, w.y + w.up * Math.sin(a * 2 + w.phase * 1.7), (w.at?.[1] ?? 0) + Math.sin(a) * r];
}

/** The look's clock starts over every hour (uDeepTime): whole rounds in it, so nothing jumps. */
export const evenSpeed = (w: Way): number => { const round = 2 * Math.PI * w.r; return ((Math.round((w.speed * 3600) / round) || Math.sign(w.speed)) * round) / 3600; };

const WAY = /* glsl */ `
attribute vec4 aWay;
attribute vec4 aOwn;
attribute vec2 aMid;
uniform vec3 uShy;
vec3 wayPoint(float a) {
  float r = aWay.x + aWay.y * sin(a * 3.0 + aOwn.x);
  return vec3(aMid.x + cos(a) * r, aWay.z + aWay.w * sin(a * 2.0 + aOwn.x * 1.7), aMid.y + sin(a) * r);
}
// Its frame on the way: nose along x, back up y, right z.
mat3 wayFrame(float a, float lean) {
  float e = sign(aOwn.y) * 0.02;
  vec3 f = normalize(wayPoint(a + e) - wayPoint(a - e));
  vec3 side = normalize(cross(f, vec3(0.0, 1.0, 0.0)));
  vec3 up = normalize(cross(side, f) + side * lean);
  return mat3(f, up, cross(f, up));
}
mat3 turnX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 turnY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 turnZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }`;
/** The city's own fill of day on them as on its stones (stone.ts). */
const OPEN = "vec2(max(deepDayHere, 0.46), 1.0)";

interface Look { key: string; head: string; normal: string; place: string; fragmentHead: string; color: string; glow?: string; through: number; both?: boolean }
function swimMaterial(o: Look, shy: { value: Vector3 }): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ side: o.both ? DoubleSide : FrontSide });
  m.name = `Atlantis ${o.key}`;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uShy = shy;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${WAY}\n${o.head}`)
      .replace("#include <beginnormal_vertex>", o.normal).replace("#include <begin_vertex>", `vec3 transformed;\n{\n${o.place}\n}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${o.fragmentHead}`).replace("#include <color_fragment>", o.color).replace("#include <emissivemap_fragment>", o.glow ?? "");
  };
  return deepMaterial(m, { key: `atlantis ${o.key}`, open: OPEN, through: o.through });
}

/** One kind: its shape, one way each, drawn wherever they are. */
function swarm(name: string, shape: BufferGeometry, material: MeshLambertMaterial, ways: readonly Way[], own: (i: number) => readonly [number, number]): InstancedMesh {
  const n = ways.length, way = new Float32Array(n * 4), mine = new Float32Array(n * 4), mid = new Float32Array(n * 2);
  ways.forEach((w, i) => { way.set([w.r, w.out, w.y, w.up], i * 4); mine.set([w.phase, evenSpeed(w), ...own(i)], i * 4); mid.set(w.at ?? [0, 0], i * 2); });
  shape.setAttribute("aMid", new InstancedBufferAttribute(mid, 2));
  shape.setAttribute("aWay", new InstancedBufferAttribute(way, 4));
  shape.setAttribute("aOwn", new InstancedBufferAttribute(mine, 4));
  const mesh = new InstancedMesh(shape, material, n), still = new Matrix4();
  for (let i = 0; i < n; i++) mesh.setMatrixAt(i, still);
  mesh.name = name; mesh.frustumCulled = false; mesh.raycast = () => {};
  return mesh;
}

/** A small fish, a metre long, nose at +x: a flat body of four-sided rings, a forked tail, a fin on its back. */
function fishShape(): BufferGeometry {
  const rings = [[0.5, 0, 0], [0.38, 0.085, 0.045], [0.14, 0.15, 0.07], [-0.14, 0.12, 0.05], [-0.34, 0.035, 0.014]] as const, round = 4;
  const P: number[] = [], N: number[] = [], I: number[] = [];
  for (const [x, h, w] of rings) for (let k = 0; k < round; k++) {
    const a = (k / round) * Math.PI * 2 + Math.PI / 2, c = Math.cos(a), s = Math.sin(a), l = Math.hypot(c * 2, s, 0.4);
    P.push(x, s * h, c * w); N.push(x > 0.4 ? 0.9 : x < -0.1 ? -0.3 : 0.2, s / l, (c * 2) / l);
  }
  for (let r = 0; r < rings.length - 1; r++) for (let k = 0; k < round; k++) {
    const a = r * round + k, b = r * round + ((k + 1) % round);
    if (r > 0) I.push(a, b, a + round); I.push(b, b + round, a + round);
  }
  const fin = (...p: number[][]) => { const at = P.length / 3; for (const q of p) { P.push(q[0]!, q[1]!, 0); N.push(0, 0.3, 0.95); } for (let i = 1; i < p.length - 1; i++) I.push(at, at + i, at + i + 1); };
  fin([-0.3, 0, 0], [-0.52, 0.15, 0], [-0.44, 0, 0], [-0.52, -0.15, 0]);
  fin([0.16, 0.13, 0], [-0.02, 0.22, 0], [-0.2, 0.09, 0]);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(P), 3)); g.setAttribute("normal", new BufferAttribute(new Float32Array(N), 3)); g.setIndex(I);
  return g;
}

/** A ray, two metres from wing tip to wing tip (x -1 to 1 here is its z), nose at +x: two skins over one outline, head fins and a whip of a tail. */
function rayShape(): BufferGeometry {
  const across = 16, along = 6, P: number[] = [], N: number[] = [], I: number[] = [];
  for (const face of [1, -1]) {
    const at = P.length / 3;
    for (let i = 0; i <= across; i++) for (let j = 0; j <= along; j++) {
      const s = (i / across) * 2 - 1, w = Math.abs(s), v = j / along;
      // Leading edge swept back to a pointed tip, the trailing edge hollow.
      const front = 0.5 - 0.1 * w - 0.5 * w ** 2.2 - 0.06 * Math.exp(-((s / 0.1) ** 2)), back = -0.42 + 0.2 * Math.sin(w * Math.PI * 0.9) - 0.12 * w ** 3;
      const thick = (0.15 * Math.exp(-((w / 0.3) ** 2)) + 0.022 * (1 - w)) * Math.sin(Math.PI * Math.min(0.999, v ** 0.75)) ** 0.7;
      P.push(front + (back - front) * v, face * thick * (face > 0 ? 1 : 0.7), s);
      const nx = (0.5 - v) * 0.5, nz = s * 0.8 * Math.exp(-((w / 0.4) ** 2)), l = Math.hypot(nx, 1, nz);
      N.push(nx / l, face / l, nz / l);
    }
    for (let i = 0; i < across; i++) for (let j = 0; j < along; j++) {
      const a = at + i * (along + 1) + j, b = a + along + 1;
      if (face > 0) I.push(a, a + 1, b, b, a + 1, b + 1); else I.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const strip = (pts: readonly (readonly [number, number, number, number])[], flat: boolean) => {
    const at = P.length / 3;
    for (const [x, y, z, w] of pts) { P.push(x, y + (flat ? 0 : w), z + (flat ? w : 0), x, y - (flat ? 0 : w), z - (flat ? w : 0)); N.push(0, flat ? 1 : 0, flat ? 0 : Math.sign(z || 1), 0, flat ? 1 : 0, flat ? 0 : Math.sign(z || 1)); }
    for (let i = 0; i < pts.length - 1; i++) { const a = at + i * 2; I.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  };
  strip([[-0.4, 0, 0, 0.03], [-0.8, 0, 0, 0.014], [-1.35, 0, 0, 0.004]], true);
  for (const s of [-1, 1]) strip([[0.42, 0, s * 0.13, 0.05], [0.56, -0.02, s * 0.16, 0.05], [0.68, -0.05, s * 0.13, 0.02]], false);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(P), 3)); g.setAttribute("normal", new BufferAttribute(new Float32Array(N), 3)); g.setIndex(I);
  return g;
}

function turtleGeometry(): BufferGeometry {
  const t = buildTurtle(), g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(t.positions, 3)); g.setAttribute("normal", new BufferAttribute(t.normals, 3));
  g.setAttribute("aPart", new BufferAttribute(t.part, 1)); g.setAttribute("aLimb", new BufferAttribute(t.limb, 2)); g.setAttribute("aPlan", new BufferAttribute(t.plan, 3));
  g.setIndex(new BufferAttribute(t.indices, 1));
  return g;
}

const ANGLE = "float a = aOwn.x + aOwn.y * uDeepTime / aWay.x;";
const FISH: Look = {
  key: "fish", through: 0.2, both: true,
  head: "attribute vec3 aTint;\nvarying vec3 vFish;\nvarying vec3 vTint;\nconst float SIZE = 1.0;",
  // aOwn: phase, speed, its own number, its size; the school's width comes with the tint's strength in place.
  normal: `vec3 objectNormal; mat3 swim; vec3 fishAt;
{
  ${ANGLE}
  float n = aOwn.z, h1 = fract(n * 7.13), h2 = fract(n * 13.77), h3 = fract(n * 29.31), wide = 1.0 + floor(n) * 0.1, t = uDeepTime;
  a -= sign(aOwn.y) * (h1 * 2.0 - 1.0) * wide * 2.1 / aWay.x;
  swim = wayFrame(a, 0.0);
  // Its place in the school, which breathes and turns over; then the eye in its way.
  float round = h2 * 6.283 + sin(t * 0.21 + h3 * 6.0) * 0.8, far = sqrt(h3) * wide * (1.0 + 0.25 * sin(t * 0.37 + aOwn.x * 9.0));
  fishAt = wayPoint(a) + swim[1] * sin(round) * far * 0.6 + swim[2] * cos(round) * far + swim[0] * 0.5 * sin(t * 0.5 + h2 * 20.0);
  vec3 off = fishAt - uShy; float d = length(off);
  fishAt += off / max(d, 0.2) * 3.2 * smoothstep(5.0, 0.6, d);
  swim = swim * turnY(0.25 * sin(t * 0.6 + h1 * 30.0));
  objectNormal = swim * normal;
}`,
  place: `  float back = 0.5 - position.x, beat = uDeepTime * (6.5 + fract(aOwn.z * 3.7) * 3.0) + aOwn.z * 50.0;
  vec3 p = position; p.z += sin(beat - back * 4.5) * 0.085 * back * back;
  transformed = fishAt + swim * p * aOwn.w;
  vFish = position; vTint = aTint;`,
  fragmentHead: "varying vec3 vFish;\nvarying vec3 vTint;",
  // Dark along the back, silver down the flank, an eye.
  color: `{
  float h = vFish.y / 0.15, eye = distance(vFish.xy, vec2(0.37, 0.025));
  vec3 c = mix(vTint * 0.95, vTint * vec3(0.16, 0.22, 0.28), smoothstep(0.15, 0.75, h));
  c = mix(c, vec3(0.9), smoothstep(-0.1, -0.7, h) * 0.5) * (0.9 + 0.1 * sin(vFish.x * 90.0) * sin(vFish.y * 110.0));
  if (vFish.x > 0.2) c = mix(vec3(0.01), mix(vec3(0.7, 0.6, 0.3), c, smoothstep(0.022, 0.028, eye)), smoothstep(0.01, 0.015, eye));
  diffuseColor.rgb = c;
}`,
};
const RAY: Look = {
  key: "ray", through: 0.12, both: true,
  head: "varying vec3 vRay;\nvarying float vUnder;",
  normal: `vec3 objectNormal; mat3 swim; vec3 rayAt; float beat;
{
  ${ANGLE}
  swim = wayFrame(a, sign(aOwn.y) * (0.16 + 0.1 * sin(a * 5.0))); rayAt = wayPoint(a);
  beat = uDeepTime * (0.95 + aOwn.z * 0.2) + aOwn.z * 9.0;
  float w = abs(position.z);
  objectNormal = swim * normalize(normal + vec3(0.0, 0.0, -sign(position.z) * cos(beat - w * 1.5) * w * 0.5 * normal.y));
}`,
  place: `  vec3 p = position; float w = abs(p.z), lift = 0.5 * pow(w, 1.7) * sin(beat - w * 1.5 - (0.3 - p.x) * 0.5) + 0.1 * w * w;
  p.y += lift + (p.x < -0.45 ? 0.07 * sin(beat * 0.6 + p.x * 3.0) * (-0.45 - p.x) : 0.0);
  p.z *= 1.0 - 0.12 * abs(lift);
  transformed = rayAt + swim * p * aOwn.w; vRay = position; vUnder = normal.y;`,
  fragmentHead: "varying vec3 vRay;\nvarying float vUnder;",
  color: `{
  float w = abs(vRay.z), grain = texture(uDeepNoise, vRay * 0.9).w;
  vec3 top = mix(vec3(0.05, 0.075, 0.1), vec3(0.09, 0.12, 0.15), grain);
  // Pale shoulders, like two hands laid on its back.
  top = mix(top, vec3(0.5, 0.55, 0.55), smoothstep(0.05, 0.0, abs(vRay.x - 0.2 + 0.25 * w + (grain - 0.5) * 0.12) - 0.045) * smoothstep(0.08, 0.16, w) * smoothstep(0.55, 0.35, w) * 0.8);
  vec3 under = mix(vec3(0.8, 0.83, 0.82), vec3(0.3, 0.34, 0.36), smoothstep(0.55, 0.95, w));
  float gill = smoothstep(0.35, 0.5, abs(fract(vRay.x * 15.0) - 0.5) * 2.0);
  if (vRay.x > -0.08 && vRay.x < 0.25 && w > 0.1 && w < 0.17) under *= mix(0.35, 1.0, gill);
  under *= 1.0 - 0.7 * smoothstep(0.72, 0.8, grain + 0.1 * sin(vRay.x * 40.0) * sin(vRay.z * 37.0)) ;
  diffuseColor.rgb = vUnder < 0.0 ? under : top;
}`,
};
const pivots = PIVOTS.map((p) => `vec3(${p.map((v) => v.toFixed(4)).join(", ")})`).join(", ");
const TURTLE: Look = {
  key: "turtle", through: 0,
  head: `attribute float aPart; attribute vec2 aLimb; attribute vec3 aPlan;\nvarying float vPart; varying vec3 vPlan; varying vec3 vBody; varying float vBelow;
const vec3 PIVOTS[6] = vec3[6](${pivots});`,
  // The front flippers fly: down and back, feathered up again, a glide after every few strokes; the rear ones steer.
  normal: `vec3 objectNormal; mat3 swim, limb; vec3 turtleAt, pivot;
{
  ${ANGLE}
  swim = wayFrame(a, sign(aOwn.y) * 0.1); turtleAt = wayPoint(a); pivot = PIVOTS[int(aLimb.x + 0.5)]; limb = mat3(1.0);
  float ph = uDeepTime * 1.45 + aOwn.z * 11.0, amp = 0.3 + 0.35 * smoothstep(-0.4, 0.4, sin(uDeepTime * 0.21 + aOwn.z * 5.0)), w = aLimb.y, k = aLimb.x;
  float side = (k > 0.5 && k < 1.5) || (k > 2.5 && k < 3.5) ? 1.0 : -1.0;
  if (k > 4.5) limb = turnY(0.18 * sin(uDeepTime * 0.31 + aOwn.z) * w) * turnZ(0.1 * sin(uDeepTime * 0.23) * w);
  else if (k > 2.5) limb = turnX(-side * 0.14 * amp * sin(ph + 2.0) * w) * turnY(side * (0.12 + 0.16 * amp * sin(ph + 1.3)) * w);
  else if (k > 0.5) limb = turnX(-side * (amp * sin(ph) + 0.05) * w) * turnY(side * (amp * 0.42 * sin(ph - 0.7) - 0.1) * w) * turnZ(-amp * 0.55 * cos(ph) * w);
  objectNormal = swim * (limb * normal);
}`,
  place: `  transformed = turtleAt + swim * (pivot + limb * (position - pivot)) * aOwn.w; vPart = aPart; vPlan = aPlan; vBody = position; vBelow = normal.y;`,
  fragmentHead: `varying float vPart; varying vec3 vPlan; varying vec3 vBody; varying float vBelow;
float cellHash(vec2 p) { return fract(sin(dot(p, vec2(12.98, 78.23))) * 43758.5); }
// The nearest and the next of a loose grid's points: plates and scales.
vec3 plates(vec2 p) {
  vec2 i = floor(p), f = fract(p); float d1 = 9.0, d2 = 9.0, who = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y)), r = g + 0.5 + 0.34 * (vec2(cellHash(i + g), cellHash(i + g + 7.7)) - 0.5) - f; float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; who = cellHash(i + g + 3.1); } else if (d < d2) d2 = d;
  }
  return vec3(sqrt(d1), sqrt(d2), who);
}`,
  color: `{
  vec3 c; vec4 n = texture(uDeepNoise, vBody * 1.3);
  if (vPart < 0.5) {
    vec3 q = plates(vec2(vPlan.x * 2.6, abs(vPlan.y) * 2.1 + 0.5)); float seam = smoothstep(0.02, 0.1, q.y - q.x), rays = texture(uDeepNoise, vec3(vBody.xz * 2.4, q.z)).w;
    c = mix(vec3(0.11, 0.085, 0.035), vec3(0.34, 0.25, 0.09), smoothstep(0.35, 0.75, rays + 0.25 * q.x)) * (0.75 + 0.5 * q.z);
    c = mix(vec3(0.035, 0.028, 0.018), c, seam);
  } else if (vPart < 1.5) c = vec3(0.72, 0.6, 0.34) * (0.8 + 0.4 * n.w);
  else if (vPart > 3.5) c = vec3(0.012);
  else {
    vec3 q = plates(vBody.xz * 27.0 + vBody.y * 9.0);
    c = mix(vec3(0.46, 0.38, 0.2), vec3(0.075, 0.06, 0.035) * (0.6 + n.w), smoothstep(0.05, 0.22, q.y - q.x));
    c = mix(c, vec3(0.55, 0.47, 0.3), smoothstep(0.1, -0.7, vBelow) * 0.7);
  }
  diffuseColor.rgb = c * 3.0;
}`,
};

export interface Swimmers {
  group: Group;
  /** The camera where it will be for this frame: fish give way before it, and the turtles and rays out of its sight are not drawn. */
  shy(camera: Camera): void;
  dispose(): void;
}

export function buildSwimmers(shyOf: Vector3): Swimmers {
  const group = new Group(), shy = { value: shyOf }, sight = new Frustum(), seen = new Matrix4(), ball = new Sphere();
  group.position.set(ORIGIN.x, ORIGIN.y, ORIGIN.z);
  const fish = SCHOOLS.flatMap((s, k) => Array.from({ length: s.many }, (_, i) => ({ ...s, own: Math.round((s.wide - 1) * 10) + ((i * 0.61803 + k * 0.37) % 0.998) })));
  const shape = fishShape(), tint = new Float32Array(fish.length * 3);
  fish.forEach((f, i) => tint.set(f.color, i * 3));
  shape.setAttribute("aTint", new InstancedBufferAttribute(tint, 3));
  const meshes = [
    swarm("Atlantis — fish", shape, swimMaterial(FISH, shy), fish, (i) => [fish[i]!.own, fish[i]!.size * (0.75 + 0.5 * ((i * 0.377) % 1))]),
    swarm("Atlantis — rays", rayShape(), swimMaterial(RAY, shy), RAYS, (i) => [i * 0.7, RAYS[i]!.size]),
    swarm("Atlantis — turtles", turtleGeometry(), swimMaterial(TURTLE, shy), TURTLES, (i) => [i * 0.7, TURTLES[i]!.size]),
  ];
  group.add(...meshes);
  return {
    group,
    shy(camera) {
      shyOf.copy(camera.position).sub(group.position);
      camera.updateMatrixWorld();
      sight.setFromProjectionMatrix(seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      // (the shader's clock moves on by a frame at most before they are drawn: half a metre of room covers it)
      for (const [m, ways] of [[meshes[1]!, RAYS], [meshes[2]!, TURTLES]] as const) m.visible = ways.some((w) => { ball.center.fromArray(wayAt(w, uniforms.uDeepTime.value)).add(group.position); ball.radius = w.size * 1.8 + 0.5; return sight.intersectsSphere(ball); });
    },
    dispose() { for (const m of meshes) { m.geometry.dispose(); (m.material as MeshLambertMaterial).dispose(); m.dispose(); } group.removeFromParent(); },
  };
}
