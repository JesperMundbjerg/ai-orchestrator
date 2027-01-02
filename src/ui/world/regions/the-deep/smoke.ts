// What the black smokers give off: dark billows that the glow lights from below, embers of light in them, and thin
// pale veils of warm water beside them. Two draws, moved by the shader alone.
import { AdditiveBlending, BufferAttribute, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, MeshBasicMaterial, MeshLambertMaterial, Sphere, Vector3, type Material } from "three";
import { deepMaterial } from "../deep/look/material.ts";
import { chance } from "./beasts.ts";

export interface Source { x: number; y: number; z: number; smoke: number }
const PUFFS = 34, EMBERS = 52, VEILS = 4;

/** Squares for `n` things, each with where it comes from and its own numbers; turned to the eye by the shader. */
function squares(rows: number[][], rows2: number[][], middle: Vector3, reach: number): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute("aFrom", new InstancedBufferAttribute(new Float32Array(rows.flat()), 4).setUsage(DynamicDrawUsage));
  g.setAttribute("aOwn", new InstancedBufferAttribute(new Float32Array(rows2.flat()), 4));
  g.instanceCount = rows.length;
  g.boundingSphere = new Sphere(middle, reach);
  return g;
}

const HEAD = "attribute vec4 aFrom; attribute vec4 aOwn; varying vec4 vPuff; varying vec2 vAge;\n";
const SIDES = "vec3 R = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), U = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);";
/** The plume's own line: up, spreading, bending with a slow current. */
const PLUME = /* glsl */ `
float rise = pow(age, 0.8) * (9.0 + 9.0 * aFrom.w);
vec3 c = aFrom.xyz + vec3(0.0, rise, 0.0);
float wide = 0.12 + 0.11 * rise;
c.x += sin(rise * 0.55 - uDeepTime * 0.35 + aFrom.x) * wide * 0.9 + 0.012 * rise * rise;
c.z += cos(rise * 0.47 - uDeepTime * 0.31 + aFrom.z) * wide * 0.9;`;

export function smoke(sources: readonly Source[]): { group: Group; dispose(): void } {
  const from: number[][] = [], own: number[][] = [], bright: number[][] = [], brightOwn: number[][] = [];
  const middle = new Vector3(), n = sources.length;
  for (const s of sources) middle.add(new Vector3(s.x / n, s.y / n + 6, s.z / n));
  const reach = Math.max(...sources.map((s) => Math.hypot(s.x - middle.x, s.z - middle.z))) + 16;
  sources.forEach((s, k) => {
    for (let i = 0; i < Math.round(PUFFS * (0.5 + 0.5 * s.smoke)); i++) { from.push([s.x, s.y, s.z, s.smoke]); own.push([(i + 0.6 * chance(i, k)) / PUFFS, chance(i, k + 20), chance(i, k + 40), 0]); }
    for (let i = 0; i < Math.round(EMBERS * s.smoke); i++) { bright.push([s.x, s.y, s.z, s.smoke]); brightOwn.push([chance(i, k + 60), chance(i, k + 80), chance(i, k + 100), 0]); }
    for (let i = 0; i < VEILS; i++) { const a = chance(i, k + 7) * 6.283, d = 0.9 + 1.4 * chance(i, k + 8); bright.push([s.x + Math.cos(a) * d, s.y - 3.2 * chance(i, k + 9) - 1, s.z + Math.sin(a) * d, s.smoke]); brightOwn.push([chance(i, k + 11), chance(i, k + 12), chance(i, k + 13), 1]); }
  });

  const dark = new MeshLambertMaterial({ color: "#a39a8c", transparent: true, depthWrite: false });
  dark.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec4 vPuff; varying vec2 vAge;").replace("#include <alphamap_fragment>", /* glsl */ `
{
  float r = length(vPuff.xy);
  // Billows: the noise's own rounds, turning over as they climb.
  vec3 q = vec3(vPuff.xy * 0.085 * (1.0 + 2.0 * vAge.x) + vPuff.zw, uDeepTime * 0.018 + vPuff.z * 3.0);
  float a = texture(uDeepNoise, q).w, b = texture(uDeepNoise, q * 2.7 + 0.3).w;
  float body = smoothstep(1.0, 0.05, r + (a - 0.5) * 1.1 + (b - 0.5) * 0.5) * (1.0 - smoothstep(0.75, 1.0, r));
  diffuseColor.rgb *= 0.25 + 2.6 * a * b;
  // The lower it is, the redder: lit through by the throat it came from.
  totalEmissiveRadiance += vec3(0.34, 0.04, 0.005) * vAge.y * pow(max(0.0, 1.0 - vAge.x * 7.0), 3.0) * b * b * 2.0;
  diffuseColor.a = body * smoothstep(0.0, 0.03, vAge.x) * pow(1.0 - vAge.x, 1.3) * 0.78;
  if (diffuseColor.a < 0.004) discard;
}`);
  };
  deepMaterial(dark, { key: "smoke", moveHead: HEAD, move: /* glsl */ `
float age = fract(aOwn.x + uDeepTime * (0.05 + 0.02 * aFrom.w)); ${PLUME} ${SIDES}
float s0 = (0.28 + 0.21 * rise) * (0.75 + 0.5 * aOwn.y), turn0 = aOwn.z * 6.28 + uDeepTime * (aOwn.y - 0.5) * 0.3;
c += (R * (aOwn.y - 0.5) + U * (aOwn.z - 0.5)) * wide * 1.4;
vPuff = vec4(position.xy, aOwn.yz); vAge = vec2(age, aFrom.w);
vec2 k0 = mat2(cos(turn0), sin(turn0), -sin(turn0), cos(turn0)) * position.xy;
transformed = c + (R * k0.x + U * k0.y) * s0;` });

  const light = new MeshBasicMaterial({ color: "#ffffff", transparent: true, depthWrite: false, blending: AdditiveBlending });
  light.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec4 vPuff; varying vec2 vAge;").replace("#include <alphamap_fragment>", /* glsl */ `
if (vPuff.w > 0.5) {
  // A veil of warm water: seen only where the torch or the glow is on it.
  float a = texture(uDeepNoise, vec3(vPuff.x * 0.16 + vPuff.z * 5.0, vPuff.y * 0.07 - uDeepTime * 0.05, vPuff.z)).w, b = texture(uDeepNoise, vec3(vPuff.x * 0.4 + a, vPuff.y * 0.15 - uDeepTime * 0.11, vPuff.z + 0.4)).w;
  vec3 to, lit = min(torchAt(vDeepWorld, to), vec3(6.0)) * 0.006 + glowAt(vDeepWorld, vec3(0.0, 1.0, 0.0)) * 0.05;
  diffuseColor.rgb = lit * smoothstep(0.42, 0.85, a * 0.6 + b * 0.55) * (1.0 - vPuff.x * vPuff.x) * (1.0 - vPuff.y * vPuff.y);
} else {
  float r = length(vPuff.xy);
  diffuseColor.rgb = vec3(3.4, 0.85, 0.16) * pow(max(0.0, 1.0 - r), 2.2) * vAge.y;
}`);
  };
  deepMaterial(light, { key: "embers", moveHead: HEAD, move: /* glsl */ `
float age = fract(aOwn.x + uDeepTime * (0.055 + 0.05 * aOwn.y)); ${PLUME} ${SIDES}
vPuff = vec4(position.xy, aOwn.y, aOwn.w);
if (aOwn.w > 0.5) {
  float up0 = 1.2 + 1.6 * aOwn.y;
  vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), cameraPosition - aFrom.xyz));
  transformed = aFrom.xyz + vec3(0.0, up0 * (1.0 + position.y), 0.0) + side * position.x * (0.35 + 0.25 * aOwn.z); vAge = vec2(0.0, 1.0);
} else {
  c += (vec3(aOwn.y, aOwn.z, fract(aOwn.y * 7.0 + aOwn.z)) - 0.5) * wide * 2.6 + 0.12 * vec3(sin(uDeepTime * 1.7 + aOwn.y * 50.0), 0.0, cos(uDeepTime * 1.3 + aOwn.z * 50.0));
  // It glimmers as it turns over, and dies on the way up.
  vAge = vec2(age, smoothstep(0.0, 0.04, age) * pow(1.0 - age, 2.5) * (0.35 + 0.65 * pow(0.5 + 0.5 * sin(uDeepTime * (2.0 + 4.0 * aOwn.z) + aOwn.y * 60.0), 2.0)));
  transformed = c + (R * position.x + U * position.y) * (0.035 + 0.05 * aOwn.z * aOwn.z);
}` });
  const group = new Group(), made: [InstancedBufferGeometry, Material, number, string][] = [[squares(from, own, middle, reach), dark, 20, "smoke"], [squares(bright, brightOwn, middle, reach), light, 21, "embers"]];
  for (const [g, m, order, name] of made) { const o = new Mesh(g, m); o.name = name; o.renderOrder = order; o.raycast = () => {}; group.add(o); }
  return { group, dispose() { for (const [g, m] of made) { g.dispose(); m.dispose(); } } };
}
