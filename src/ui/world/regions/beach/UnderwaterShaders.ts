// GLSL shared by the reef and the underwater view: the caustic light pattern, and the patch that
// gives the reef's standard materials caustics (and, for soft corals and kelp, a sway in the swell,
// and for fish a wagging tail). The uniforms are one object shared by every patched material, so the
// drawing sets the time once per frame.
import type { Material, WebGLProgramParametersWithUniforms } from "three";

/** The uniforms every patched material shares: time (s), the water's level, and caustic strength (0 above water). */
export interface ReefUniforms { uTime: { value: number }; uWater: { value: number }; uCaustic: { value: number } }
export const reefUniforms = (water: number): ReefUniforms => ({ uTime: { value: 0 }, uWater: { value: water }, uCaustic: { value: 0 } });

/**
 * Bright caustic web on a plane (world metres), 0 to about 1: the light focused by the moving
 * surface. Tileable: every term is periodic in the wrapped coordinate. After a well-known
 * iterated-warp water caustic.
 */
export const CAUSTIC_GLSL = /* glsl */ `
float reefCaustic(vec2 world, float t) {
  vec2 p = mod(world * 0.55, 6.28318) - 250.0;
  vec2 i = p;
  float c = 1.0;
  const float inten = 0.005;
  for (int n = 0; n < 4; n++) {
    float tt = t * 0.45 * (1.0 - (3.5 / float(n + 1)));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
  }
  c /= 4.0;
  c = 1.17 - pow(c, 1.4);
  return clamp(pow(abs(c), 8.0), 0.0, 1.4);
}
`;

export type Motion = "still" | "sway" | "fish" | "brain";

/**
 * Patches a standard material for the reef: a world position varying, caustic light added to what
 * it reflects (strongest on faces turned up, fading with depth), and for "sway" a swell bending each
 * vertex by its `aSway` (0 at the root, 1 at the tip), or for "fish" a tail wag by `aSway` along the
 * body. `aSway` must be on the geometry for both. "brain" is still, with meandering grooves drawn
 * on its unit dome (by the shape's own position).
 */
export function reefMaterial<T extends Material>(material: T, uniforms: ReefUniforms, motion: Motion): T {
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    const head = `uniform float uTime;\nuniform float uWater;\nuniform float uCaustic;\nvarying vec3 vReefWorld;\nvarying vec3 vReefLocal;\n`;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${head}${motion === "sway" || motion === "fish" ? "attribute float aSway;\n" : ""}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vReefLocal = position;
{
  vec3 reefOrigin = vec3(0.0);
  #ifdef USE_INSTANCING
  reefOrigin = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  #endif
  float reefPhase = reefOrigin.x * 0.37 + reefOrigin.z * 0.23;
  ${motion === "sway" ? `float s = aSway * aSway;
  transformed.x += s * (sin(uTime * 0.9 + reefPhase) * 0.22 + sin(uTime * 2.1 + reefPhase * 1.7) * 0.06);
  transformed.z += s * (cos(uTime * 0.7 + reefPhase * 1.3) * 0.18);` : ""}
  ${motion === "fish" ? `transformed.z += aSway * aSway * sin(uTime * 11.0 + reefPhase * 9.0) * 0.28;` : ""}
}`)
      .replace("#include <project_vertex>", `#include <project_vertex>
{
  vec4 reefW = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  reefW = instanceMatrix * reefW;
  #endif
  vReefWorld = (modelMatrix * reefW).xyz;
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${head}${CAUSTIC_GLSL}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
${motion === "brain" ? `{
  vec3 q = normalize(vReefLocal + vec3(0.0, 0.2, 0.0));
  float u = atan(q.z, q.x), w = acos(clamp(q.y, -1.0, 1.0));
  float g = sin(u * 13.0 + sin(w * 17.0 + u * 3.0) * 2.2 + w * 9.0) * cos(w * 21.0 + sin(u * 9.0) * 1.8);
  float ridge = smoothstep(0.05, 0.45, abs(g));
  diffuseColor.rgb *= 0.45 + 0.7 * ridge;
}` : ""}`)
      .replace("#include <opaque_fragment>", `#include <opaque_fragment>
if (uCaustic > 0.0) {
  vec3 reefN = inverseTransformDirection(normal, viewMatrix);
  float reefUp = clamp(reefN.y * 0.65 + 0.35, 0.0, 1.0);
  float reefDepth = max(0.0, uWater - vReefWorld.y);
  float reefC = reefCaustic(vReefWorld.xz, uTime);
  gl_FragColor.rgb += diffuseColor.rgb * vec3(0.75, 1.0, 0.95) * reefC * reefUp * exp(-reefDepth * 0.11) * uCaustic * 1.1;
}`);
  };
  material.customProgramCacheKey = () => `beach-reef-${motion}`;
  return material;
}
