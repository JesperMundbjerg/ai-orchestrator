// The flora's one material: bark, leaves and rock from one atlas, cut by alpha with the edge given to
// the multisample mask (no blending, no sorting). `_flora` (scripts/blender/flora.py) holds, per
// vertex, the light that reaches it, how much of the instance's tint it takes, how far it moves in
// the wind, and how much moss may grow there. Lambert: nothing here shines.
import { AddEquation, CustomBlending, DoubleSide, MeshLambertMaterial, OneFactor, ZeroFactor, type IUniform, type Texture } from "three";

/** Sway in the vertex shader on the caller's clock (the garden); without it nothing moves and nothing asks for frames. */
export interface Wind { time: IUniform<number>; reach: number }

/** Leaves nearer the eye than the first are not drawn, further than the second whole. */
export const NEAR_CLEAR: readonly [number, number] = [3.2, 6];

export function floraMaterial(map: Texture, normalMap: Texture, wind?: Wind): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ map, normalMap, side: DoubleSide });
  material.alphaToCoverage = true;
  // The colour is written as is and the alpha already there kept (the scene clears opaque), or the
  // page behind the canvas would show through the leaves' edges.
  material.blending = CustomBlending;
  material.blendEquation = material.blendEquationAlpha = AddEquation;
  material.blendSrc = OneFactor; material.blendDst = ZeroFactor;
  material.blendSrcAlpha = ZeroFactor; material.blendDstAlpha = OneFactor;
  material.onBeforeCompile = (shader) => {
    if (wind) shader.uniforms.floraTime = wind.time;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute vec4 _flora;
varying vec4 vFlora;
${wind ? "uniform float floraTime;" : ""}`).replace("#include <begin_vertex>", `#include <begin_vertex>
vFlora = _flora;
${wind ? `{
  #ifdef USE_INSTANCING
  vec3 root = instanceMatrix[3].xyz;
  #else
  vec3 root = vec3(0.0);
  #endif
  float phase = root.x * 0.63 + root.z * 0.41 + dot(position, vec3(0.5, 0.3, 0.4));
  float bend = _flora.z * ${wind.reach.toFixed(4)};
  transformed.x += (sin(floraTime * 1.6 + phase) * 0.65 + sin(floraTime * 0.7 + phase * 1.7) * 0.35) * bend;
  transformed.z += cos(floraTime * 1.3 + phase) * bend * 0.5;
}` : ""}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec4 vFlora;")
      .replace("#include <color_fragment>", `
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  diffuseColor.rgb *= mix(vec3(1.0), vColor.rgb, vFlora.y);
#endif
  float grain = dot(diffuseColor.rgb, vec3(0.33));
  float moss = smoothstep(0.45, 0.75, vFlora.w + (0.32 - grain) * 0.9);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.11, 0.155, 0.04) * (0.6 + grain * 1.6), moss * 0.9);
  diffuseColor.rgb *= vFlora.x;`)
      // Smaller mips average the leaves away: the cover grows with the mip so a far tree stays full.
      .replace("#include <alphatest_fragment>", `{
  vec2 dx = dFdx(vMapUv) * 1024.0, dy = dFdy(vMapUv) * 1024.0;
  float mip = clamp(0.5 * log2(max(dot(dx, dx), dot(dy, dy)) + 1e-6), 0.0, 3.0);
  float cover = diffuseColor.a * (1.0 + mip * 0.22);
  // A card seen edge-on would be a stray line: it thins out instead (bark and rock do not).
  vec3 facet = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  // And nothing stops the eye from going into a crown: leaves between it and the eagle (3.2 m ahead) open up.
  float open = smoothstep(0.04, 0.24, abs(dot(facet, normalize(vViewPosition)))) * smoothstep(${NEAR_CLEAR[0].toFixed(1)}, ${NEAR_CLEAR[1].toFixed(1)}, length(vViewPosition));
  cover *= mix(1.0, open, step(0.6, vFlora.y));
  #ifdef ALPHA_TO_COVERAGE
  diffuseColor.a = clamp((cover - 0.5) / max(fwidth(cover), 1e-3) + 0.5, 0.0, 1.0);
  if (diffuseColor.a < 0.05) discard;
  #else
  if (cover < 0.5) discard;
  diffuseColor.a = 1.0;
  #endif
}`)
      // A leaf is lit by where it is on the crown, from either side; bark and rock show no backs.
      .replace("#include <normal_fragment_begin>", `
vec3 normal = normalize(vNormal);
float faceDirection = 1.0;
mat3 tbn = getTangentFrame(-vViewPosition, normal, vNormalMapUv);
vec3 nonPerturbedNormal = normal;`);
  };
  material.customProgramCacheKey = () => `flora-v1${wind ? `:${wind.reach}` : ""}`;
  return material;
}
