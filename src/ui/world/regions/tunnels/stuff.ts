// The dressing's one material: the painted stuffs (kit.ts) with silt and growth laid over them, a sway in
// the water, and what shines: crystals, lamps, signs, the tips of living things. Under the shared look
// (../deep/look), which brings the light and the water.
import { DoubleSide, MeshLambertMaterial } from "three";
import { deepMaterial } from "../deep/look/material.ts";
import type { Kit } from "./kit.ts";

/**
 * How far off a piece is drawn, metres; it dissolves into the water over the last fifth. What shines or is large is
 * seen to the end of the haze; what only the torch shows is lost in the dark long before.
 */
export const reachOf = (kind: string): number =>
  /^(crystal|lamp|lantern|arch|frame|ribs|mark|kelp)/.test(kind) ? 48 : /^(grass|moss|shrimp|bones|stone-c|bead|anemone)/.test(kind) ? 22 : /^(roots|knot)/.test(kind) ? 18 : /^lights/.test(kind) ? 26 : 30;
/** A tint's number and a reach as the one number an instance carries. */
export const tintAndReach = (tint: number, reach: number): number => tint + 16 * Math.round(reach);
/** What an instance carries: the daylight and the openness where it stands, its seed, and `tintAndReach`. */
export type Own = readonly [day: number, open: number, seed: number, tintAndReach: number];

const VARYINGS = /* glsl */ `
varying vec2 vDressUv;
varying vec4 vDressTint;
varying vec3 vDressNormal;
flat varying vec4 vDressOwn;
flat varying vec2 vDressStuff;
varying float vDressGone;
`;
// By plan.ts TINT: none, violet, aqua, rose, day, atlantis, glow-cavern, the-deep, warm.
const TINTS = /* glsl */ `const vec3 DRESS_TINTS[9] = vec3[9](vec3(1.0), vec3(0.46, 0.20, 1.0), vec3(0.10, 0.85, 0.95), vec3(1.0, 0.26, 0.56), vec3(1.0, 0.88, 0.62), vec3(1.0, 0.55, 0.14), vec3(0.10, 1.0, 0.76), vec3(1.0, 0.15, 0.13), vec3(1.0, 0.62, 0.28));`;

/** `rim`: in the lake too, so it stands in the scene's own light as well. `alive`: fish and the like, whose sway bends them along their length. */
export function dressMaterial(kit: Kit, { rim = false, alive = false } = {}): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ side: DoubleSide });
  m.name = alive ? "Tunnels — life" : rim ? "Tunnels — rims" : "Tunnels";
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uStuffs = { value: kit.stuffs };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nattribute vec4 aTint;\nattribute vec4 aStuff;\n${VARYINGS}`)
      .replace("#include <begin_vertex>", /* glsl */ `#include <begin_vertex>
{
  vec4 own = getBatchingColor(getIndirectIndex(gl_DrawID));
  mat4 stand = modelMatrix * batchingMatrix;
  float sway = aStuff.z * ${(kit.sway / 255).toFixed(6)}, phase = aStuff.w * ${(Math.PI * 2 / 255).toFixed(6)} + own.z * 40.0;
  ${alive
    ? `if (mod(own.w, 16.0) < 0.5) transformed.x += sin(uDeepTime * (6.0 + own.z * 3.0) - sway * 3.4 + own.z * 40.0) * sway * sway * ${(0.045 / kit.reach).toFixed(6)};
  else transformed.xz += vec2(sin(uDeepTime * 1.3 + phase), sin(uDeepTime * 0.9 + phase * 1.7)) * sway * ${(0.5 / kit.reach).toFixed(6)};`
    : `if (sway > 0.0) {
    vec3 p = stand[3].xyz;
    float slow = uDeepTime * 0.55 + p.x * 0.21 + p.z * 0.17;
    vec3 drift = vec3(sin(slow + phase * 0.3) + 0.35 * sin(slow * 2.3 + phase), 0.0, cos(slow * 0.83 + phase * 0.3) + 0.35 * sin(slow * 1.9 + phase));
    // What a swimmer near by pushes aside.
    vec3 at = (stand * vec4(transformed, 1.0)).xyz, away = at - cameraPosition;
    drift += normalize(away + 1e-4) * 1.1 * smoothstep(3.2, 0.4, length(away));
    transformed += transpose(mat3(stand)) * drift * sway / dot(stand[0].xyz, stand[0].xyz);
  }`}
  vDressUv = vec2(uv.x, -uv.y) * ${kit.uv.toFixed(1)};
  vDressTint = vec4(aTint.rgb * ${kit.tint.toFixed(1)}, aTint.a);
  vDressNormal = normalize(mat3(stand) * objectNormal);
  float reach = floor(own.w / 16.0);
  vDressOwn = vec4(own.xyz, own.w - reach * 16.0);
  vDressStuff = aStuff.xy;
  vDressGone = smoothstep(reach * 0.8, reach, distance(cameraPosition, stand[3].xyz));
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform highp sampler2DArray uStuffs;\n${TINTS}\n${VARYINGS}${HELP}`)
      .replace("#include <map_fragment>", STUFF)
      // (What the instances carry is not a colour.)
      .replace("#include <color_fragment>", "")
      .replace("#include <normal_fragment_maps>", "normal = dressBump(-vViewPosition, normal, dressRise, faceDirection);")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += dressShine(dressColor.rgb, normalize(vDressNormal) * (gl_FrontFacing ? 1.0 : -1.0));" + (alive ? "\n// A fish's side gives back a little of the water's own light, so that it is never a hole in it.\ntotalEmissiveRadiance += dressColor.rgb * vDressTint.rgb * uWaterLit * 0.28;" : ""));
  };
  deepMaterial(m, { both: rim, open: rim ? undefined : "vec2(vDressOwn.x, vDressOwn.y * mix(0.3, 1.0, vDressTint.a))", through: 0.35, key: `tunnels:${alive}:${kit.reach}:${kit.uv}:${kit.tint}:${kit.sway}` });
  if (rim) {
    // On a lake's bed it stands in the lake's light and fog, as the bed does, wherever the eye is; only its signs shine.
    const own = m.onBeforeCompile;
    m.onBeforeCompile = (shader, gl) => { own.call(m, shader, gl); shader.uniforms.uDeepInside = { value: 0 }; };
  }
  return m;
}

const HELP = /* glsl */ `
vec3 dressBump(vec3 at, vec3 n, vec2 rise, float face) {
  vec3 dx = dFdx(at), dy = dFdy(at), r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1) * face;
  return normalize(abs(det) * n - sign(det) * (rise.x * r1 + rise.y * r2));
}
// What shines by itself. Kinds (aStuff.y): 1 crystal, 2 a lamp's globe, 3 a sign, 4 the tip of something living.
vec3 dressShine(vec3 stuff, vec3 n) {
  float kind = vDressStuff.y;
  if (kind < 0.5) return vec3(0.0);
  vec3 tint = DRESS_TINTS[int(vDressOwn.w + 0.5)], eye = normalize(cameraPosition - vDeepWorld);
  float facing = clamp(dot(n, eye), 0.0, 1.0), own = vDressOwn.z;
  if (kind < 1.5) {
    // Into the crystal: its flaws seen at two depths behind the face, brighter at the rims and towards the point.
    vec2 slide = vec2(dot(eye, normalize(cross(n, vec3(0.31, 0.9, 0.2)))), dot(eye, normalize(cross(n, vec3(0.9, 0.1, 0.4)))));
    float a = texture(uStuffs, vec3(vDressUv + slide * 0.22, 9.0)).r, b = texture(uStuffs, vec3(vDressUv * 0.7 + slide * 0.6 + own, 9.0)).r;
    float rim = pow(1.0 - facing, 2.5), breath = 0.85 + 0.15 * sin(uDeepTime * 0.6 + own * 30.0);
    // (Its tint darkens towards its foot.)
    float lit = vDressTint.r * vDressTint.r;
    vec3 c = tint * lit * (0.03 + 0.55 * a * a * a + 1.5 * b * b * b * b) * breath + mix(tint, vec3(1.0), 0.35) * rim * 0.38 * lit;
    // The torch flashes back off its faces and lights it from inside.
    if (uTorchAt.w > 0.001) {
      vec3 to, beam = torchAt(vDeepWorld, to);
      c += beam * (mix(tint, vec3(1.0), 0.5) * pow(max(0.0, dot(n, normalize(to + eye))), 45.0) * 1.1 + tint * b * b * 0.22);
    }
    return c;
  }
  if (kind < 2.5) return tint * mix(vec3(0.9, 0.55, 0.32), vec3(1.25, 1.1, 0.85), facing * facing) * 2.6 * (0.93 + 0.07 * sin(uDeepTime * 2.1 + own * 50.0));
  if (kind < 3.5) return tint * tint * (0.95 + 0.2 * sin(uDeepTime * 1.1 + own * 9.0));
  return tint * tint * (0.35 + 0.75 * facing) * (1.15 + 0.6 * sin(uDeepTime * 0.9 + own * 40.0 + vDeepWorld.y * 2.0));
}
`;

/** In place of <map_fragment>. Layers by number: scripts/blender/tunnels_paint.py LAYERS. */
const STUFF = /* glsl */ `
if (vDressGone > 0.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) < vDressGone) discard;
float dressLayer = floor(vDressStuff.x + 0.5), dressEye = distance(vDeepWorld, cameraPosition);
vec4 dressColor = texture(uStuffs, vec3(vDressUv, dressLayer));
vec2 dressRise = vec2(0.0);
float dressDeep = (dressLayer == 1.0 || dressLayer == 0.0 ? 0.05 : dressLayer == 4.0 ? 0.035 : 0.022) * (1.0 - smoothstep(10.0, 30.0, dressEye));
if (dressDeep > 0.0) dressRise = (vec2(texture(uStuffs, vec3(vDressUv + dFdx(vDressUv), dressLayer)).a, texture(uStuffs, vec3(vDressUv + dFdy(vDressUv), dressLayer)).a) - dressColor.a) * dressDeep;
{
  vec3 P = vDeepWorld, color = dressColor.rgb * vDressTint.rgb;
  if (vDressStuff.y > 0.5) color *= vDressStuff.y < 1.5 ? DRESS_TINTS[int(vDressOwn.w + 0.5)] * 0.5 : vec3(0.06);
  else {
    color *= 0.82 + vDressOwn.z * 0.36;
    // Stone, metal, bone and bark gather silt on top, and growth in patches; what is alive keeps itself clean.
    bool old = dressLayer < 1.5 || (dressLayer > 2.5 && dressLayer < 7.5);
    if (old) {
      vec4 mid = texture(uDeepNoise, P / 2.7) * 2.0 - 1.0, grit = texture(uDeepNoise, P.zxy / 0.46) * 2.0 - 1.0;
      float up = normalize(vDressNormal).y * (gl_FrontFacing ? 1.0 : -1.0);
      float felt = smoothstep(0.05, 0.5, mid.w * 0.9 + grit.w * 0.35 + (1.0 - vDressTint.a) * 0.25) * (dressLayer == 7.0 ? 0.35 : dressLayer == 6.0 ? 0.15 : 0.6);
      color = mix(color, vec3(0.09, 0.115, 0.05) * (0.6 + dressColor.a), felt);
      float crust = smoothstep(0.38, 0.5, mid.x * 0.8 + grit.w * 0.6) * 0.65;
      color = mix(color, mix(vec3(0.52, 0.19, 0.12), vec3(0.5, 0.36, 0.42), smoothstep(-0.2, 0.3, mid.y)) * (0.4 + dressColor.a * 0.7), crust);
      float lies = smoothstep(0.45, 0.95, up + mid.w * 0.35 - dressColor.a * 0.3) * (dressLayer == 1.0 || dressLayer == 6.0 ? 0.4 : 0.8);
      if (dressLayer == 6.0) color *= 1.45;
      color = mix(color, vec3(0.45, 0.39, 0.29) * (0.85 + mid.w * 0.4), lies);
      dressRise *= 1.0 - lies * 0.7;
    }
  }
  diffuseColor.rgb = color;
}
`;
