// The reef fish's material: a standard material patched per species (one program each) with
//  - the body's undulation in the vertex shader: a wave travelling from behind the head to the tail,
//    its sweep growing towards the tail (the head stays steady), strength and phase per fish from the
//    `aSwim` instance attribute; the pectoral fins rowing; the normals bent with the body;
//  - the species' pattern from the shape's `aFish` coordinates (fishShape.ts): bands, bars, eye
//    spots, the blue tang's palette, the parrotfish's scales; fins with their own colours and rays;
//    eyes with a dark pupil and a ringed iris;
//  - counter-shading (dark back, pale belly), scales, and a thin iridescent sheen at grazing angles;
//  - the reef's caustics (the shared uniforms of UnderwaterShaders.ts), so the fish sit in the same light.
import { MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { FORMS, SPECIES, type Species } from "./fish.ts";
import { CAUSTIC_GLSL, type ReefUniforms } from "./UnderwaterShaders.ts";

/** How strongly each species shimmers at grazing angles, and how glossy its body is. */
const SHEEN: Record<Species, number> = { chromis: 0.6, clownfish: 0.12, blueTang: 0.32, yellowTang: 0.15, butterfly: 0.22, sergeant: 0.3, parrot: 0.4 };
/** Light of its own colour, so the colour holds through the green water (the yellow tang would turn olive, the chromis vanish into the blue). */
const GLOW: Record<Species, number> = { chromis: 0.22, clownfish: 0.06, blueTang: 0.06, yellowTang: 0.3, butterfly: 0.05, sergeant: 0.12, parrot: 0.05 };
const ROUGH: Record<Species, number> = { chromis: 0.32, clownfish: 0.45, blueTang: 0.38, yellowTang: 0.42, butterfly: 0.36, sergeant: 0.34, parrot: 0.4 };

const PATTERN_GLSL = /* glsl */ `
vec3 fishCounter(vec3 c, float v) {
  vec3 belly = mix(c, vec3(0.96, 0.97, 0.95), 0.5);
  vec3 k = mix(belly, c, smoothstep(-0.95, -0.15, v));
  return k * mix(1.0, 0.72, smoothstep(0.25, 1.0, v));
}
// 0 inside a scale, 1 on its edge: overlapping rows, offset every other column.
float fishScales(float b, float v, float n) {
  vec2 q = vec2(b * n, v * n * 0.24);
  q.y += floor(q.x) * 0.5;
  vec2 f = fract(q) - 0.5;
  return smoothstep(0.3, 0.5, length(f * vec2(1.3, 1.0)));
}
float fishBand(float b, float c, float w) { return 1.0 - smoothstep(w - 0.006, w + 0.006, abs(b - c)); }
float fishLine(float b, float c, float w, float edge) { float d = abs(b - c); return smoothstep(w - 0.004, w + 0.002, d) * (1.0 - smoothstep(w + edge - 0.003, w + edge + 0.003, d)); }

// Body colour at body coordinate b (0 tail base, 1 nose) and v (-1 belly, 1 back).
vec3 fishBody(float b, float v) {
  vec3 c;
#if FISH_SPECIES == 0
  // Chromis: green-blue, bluer above, finely scaled.
  c = mix(vec3(0.42, 0.95, 0.72), vec3(0.12, 0.5, 1.0), smoothstep(-0.3, 1.0, v));
  c = fishCounter(c, v) * (1.0 - 0.12 * fishScales(b, v, 26.0));
  // A dark edge along the back, so the shape reads against the water.
  c = mix(c, vec3(0.04, 0.16, 0.32), smoothstep(0.82, 0.97, v));
#elif FISH_SPECIES == 1
  // Clownfish: orange, three white bands edged in black (the head band curving, the middle one bulging forward at the top).
  c = fishCounter(vec3(1.0, 0.36, 0.02), v * 0.6);
  float c1 = 0.73 + 0.03 * v * v, c2 = 0.45 + 0.05 * max(v, 0.0), c3 = 0.07;
  float w1 = 0.055, w2 = 0.05 + 0.012 * max(v, 0.0), w3 = 0.028;
  float white = max(max(fishBand(b, c1, w1), fishBand(b, c2, w2)), fishBand(b, c3, w3));
  float black = max(max(fishLine(b, c1, w1, 0.018), fishLine(b, c2, w2, 0.018)), fishLine(b, c3, w3, 0.014));
  c = mix(c, vec3(0.98, 0.97, 0.94), white);
  c = mix(c, vec3(0.03, 0.02, 0.02), black);
#elif FISH_SPECIES == 2
  // Blue tang: royal blue with the black "palette" from the eye back along the upper body to the tail,
  // its lower loop closing round a blue oval behind the pectoral fin.
  c = fishCounter(vec3(0.07, 0.24, 0.88), v * 0.5);
  float t = clamp((b - 0.04) / 0.82, 0.0, 1.0);
  float upper = mix(0.02, 0.3, b) + 0.48 * sin(3.14159 * t);
  float onUpper = (1.0 - smoothstep(0.1, 0.16, abs(v - upper))) * step(0.04, b) * step(b, 0.86);
  float tl = clamp((b - 0.28) / 0.44, 0.0, 1.0);
  float lower = 0.22 - 0.24 * sin(3.14159 * tl);
  float onLower = (1.0 - smoothstep(0.05, 0.09, abs(v - lower))) * step(0.28, b) * step(b, 0.72);
  float top = smoothstep(0.86, 0.95, v);
  c = mix(c, vec3(0.02, 0.03, 0.07), max(max(onUpper, onLower), top));
#elif FISH_SPECIES == 3
  // Yellow tang: bright yellow all over, a white spine by the tail.
  c = fishCounter(vec3(1.0, 0.86, 0.0), v * 0.25) * (1.0 - 0.05 * fishScales(b, v, 24.0));
  float spine = 1.0 - smoothstep(0.02, 0.035, length(vec2(b - 0.08, v * 0.08)));
  c = mix(c, vec3(1.0), spine);
#elif FISH_SPECIES == 4
  // Butterflyfish: pearly white with fine dark chevrons, a black band through the eye, and a black eye
  // spot ringed in white near the tail.
  c = mix(vec3(0.94, 0.93, 0.88), vec3(0.96, 0.86, 0.45), smoothstep(0.3, 1.0, v));
  float lines = max(1.0 - smoothstep(0.06, 0.14, fract((b * 2.2 - v * 0.5) * 8.0)), 1.0 - smoothstep(0.06, 0.14, fract((b * 2.2 + v * 0.5) * 8.0)) * step(v, 0.0));
  c = mix(c, vec3(0.45, 0.43, 0.42), lines * 0.6);
  c = fishCounter(c, v * 0.4);
  float eyeBand = fishBand(b, ${FORMS.butterfly.eye.at.toFixed(3)} + 0.01 * v, 0.035);
  c = mix(c, vec3(0.03, 0.03, 0.03), eyeBand);
  float d = length(vec2((b - 0.2) * 0.84, (v - 0.38) * 0.26));
  c = mix(c, vec3(1.0), 1.0 - smoothstep(0.045, 0.05, d));
  c = mix(c, vec3(0.02, 0.02, 0.03), 1.0 - smoothstep(0.034, 0.038, d));
#elif FISH_SPECIES == 5
  // Sergeant major: silver, yellow on the back, five black bars fading below.
  c = mix(vec3(0.86, 0.9, 0.88), vec3(1.0, 0.8, 0.08), smoothstep(-0.05, 0.55, v));
  c = fishCounter(c, v * 0.5) * (1.0 - 0.1 * fishScales(b, v, 24.0));
  float bars = 0.0;
  for (int i = 0; i < 5; i++) bars = max(bars, fishBand(b, 0.24 + 0.135 * float(i), 0.032));
  c = mix(c, vec3(0.05, 0.06, 0.07), bars * smoothstep(-0.75, -0.35, v));
#else
  // Parrotfish: teal-green, each large scale edged in salmon pink, pink lines round the beak.
  c = mix(vec3(0.12, 0.62, 0.5), vec3(0.1, 0.5, 0.62), smoothstep(-0.5, 1.0, v));
  c = mix(c, vec3(0.95, 0.52, 0.48), fishScales(b, v, 17.0) * 0.55);
  c = fishCounter(c, v);
  float head = smoothstep(0.84, 0.88, b);
  float lines = 1.0 - smoothstep(0.08, 0.2, abs(fract(v * 2.5 + b * 4.0) - 0.5) * 2.0);
  c = mix(c, vec3(0.98, 0.58, 0.55), head * lines * 0.8);
  c = mix(c, vec3(0.75, 0.92, 0.88), smoothstep(0.96, 0.99, b));
#endif
  return c;
}

// Fin colour: e 0 at the root to 1 at the edge, v across (the tail fin's span), tail whether the tail fin.
vec3 fishFin(float e, float v, float tail, float u) {
  vec3 c;
  // Rays: fine lines along each fin, from root to edge.
  float rays = 0.9 + 0.1 * sin((tail > 0.5 ? v * 40.0 : u * 160.0));
#if FISH_SPECIES == 0
  c = mix(vec3(0.5, 0.82, 0.86), vec3(0.18, 0.32, 0.45), smoothstep(0.75, 1.0, e) * tail);
#elif FISH_SPECIES == 1
  c = mix(vec3(1.0, 0.42, 0.05), vec3(0.03, 0.02, 0.02), smoothstep(0.68, 0.76, e));
  c = mix(c, vec3(0.98, 0.95, 0.9), smoothstep(0.93, 0.98, e) * 0.8);
#elif FISH_SPECIES == 2
  c = tail > 0.5 ? mix(vec3(1.0, 0.8, 0.08), vec3(0.03, 0.03, 0.08), smoothstep(0.72, 0.8, abs(v))) : mix(vec3(0.04, 0.08, 0.3), vec3(0.4, 0.75, 1.0), smoothstep(0.86, 0.94, e));
#elif FISH_SPECIES == 3
  c = vec3(1.0, 0.86, 0.04);
#elif FISH_SPECIES == 4
  c = tail > 0.5 ? mix(vec3(0.95, 0.92, 0.8), vec3(0.2, 0.2, 0.2), fishBand(e, 0.55, 0.05)) : mix(vec3(1.0, 0.86, 0.2), vec3(0.15, 0.12, 0.08), fishBand(e, 0.82, 0.04));
#elif FISH_SPECIES == 5
  c = mix(vec3(0.75, 0.78, 0.76), vec3(1.0, 0.82, 0.12), (1.0 - tail) * smoothstep(-0.2, 0.6, v) * 0.7);
#else
  c = mix(vec3(0.1, 0.58, 0.52), vec3(0.98, 0.55, 0.4), smoothstep(0.72, 0.84, e));
  c = mix(c, vec3(0.3, 0.45, 0.95), smoothstep(0.9, 0.97, e));
#endif
  return c * rays;
}
`;

/** A material for one species' fish, sharing the reef's uniforms (time, water, caustics). */
export function fishMaterial(species: Species, uniforms: ReefUniforms): MeshStandardMaterial {
  const form = FORMS[species];
  const m = new MeshStandardMaterial({ roughness: ROUGH[species], metalness: species === "sergeant" || species === "chromis" ? 0.25 : 0.08 });
  m.defines = { FISH_SPECIES: SPECIES.indexOf(species) };
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    const head = `uniform float uTime;\nuniform float uWater;\nuniform float uCaustic;\nvarying vec3 vFish;\nvarying float vPart;\nvarying vec3 vFishN;\nvarying vec3 vFishWorld;\n`;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${head}attribute vec3 aFish;\nattribute float aPart;\nattribute vec3 aSwim;\n`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
// The travelling wave: from just behind the head to the tail, sweeping more towards the tail.
float fishU = aFish.x;
float fishW = pow(clamp((0.72 - fishU) / 0.72, 0.0, 1.0), 1.5);
float fishK = 5.5;
float fishWave = sin(aSwim.x - (1.0 - fishU) * fishK);
float fishLat = aSwim.y * 0.1 * fishW * fishWave;
// Its slope along the body, to bend the normals with it (d/dx = d/du).
float fishDW = -1.5 / 0.72 * pow(clamp((0.72 - fishU) / 0.72, 0.0, 1.0), 0.5) * step(fishU, 0.72);
float fishSlope = aSwim.y * 0.1 * (fishDW * fishWave + fishW * cos(aSwim.x - (1.0 - fishU) * fishK) * fishK);
objectNormal = normalize(vec3(objectNormal.x - fishSlope * objectNormal.z, objectNormal.y, objectNormal.z));
vFishN = normal;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
transformed.z += fishLat;
// The pectoral fins row: back and forth and out, more towards their edges.
if (aPart > 2.5) {
  float row = sin(aSwim.z);
  transformed.y += aFish.z * 0.035 * row;
  transformed.z += sign(position.z) * aFish.z * 0.03 * (0.5 + 0.5 * cos(aSwim.z));
}
vFish = aFish;
vPart = aPart;`)
      .replace("#include <project_vertex>", `#include <project_vertex>
{
  vec4 w = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  w = instanceMatrix * w;
  #endif
  vFishWorld = (modelMatrix * w).xyz;
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${head}${CAUSTIC_GLSL}${PATTERN_GLSL}`)
      .replace("#include <color_fragment>", `{
  float b = (vFish.x - ${form.caudalLen.toFixed(3)}) / ${(1 - form.caudalLen).toFixed(3)};
  if (vPart < 0.5) diffuseColor.rgb = fishBody(b, vFish.y);
  else if (vPart > 1.5 && vPart < 2.5) {
    // The eye: a black pupil looking out to the side, a ringed iris, dark round it.
    float look = abs(vFishN.z);
    diffuseColor.rgb = mix(vec3(0.06, 0.05, 0.04), vec3(0.85, 0.7, 0.3), smoothstep(0.45, 0.6, look));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.01), smoothstep(0.8, 0.86, look));
  } else diffuseColor.rgb = fishFin(vFish.z, vFish.y, step(vFish.x, ${(form.caudalLen + 0.02).toFixed(3)}) * step(vPart, 1.5), vFish.x);
}
#include <color_fragment>`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
if (vPart > 1.5 && vPart < 2.5) roughnessFactor = 0.12;`)
      .replace("#include <opaque_fragment>", `#include <opaque_fragment>
{
  // A thin sheen at grazing angles, its hue turning with the angle (the body only).
  vec3 fishV = normalize(vViewPosition);
  float fres = pow(1.0 - clamp(abs(dot(normal, fishV)), 0.0, 1.0), 2.2);
  vec3 irid = 0.5 + 0.5 * cos(6.28318 * (fres * 1.3 + vec3(0.0, 0.33, 0.67)) + vFish.x * 3.0);
  gl_FragColor.rgb += irid * fres * ${SHEEN[species].toFixed(2)} * 0.45 * step(vPart, 0.5);
  gl_FragColor.rgb += diffuseColor.rgb * ${GLOW[species].toFixed(2)} * step(vPart, 1.5);
}
if (uCaustic > 0.0) {
  vec3 n = inverseTransformDirection(normal, viewMatrix);
  float up = clamp(n.y * 0.65 + 0.35, 0.0, 1.0);
  float depth = max(0.0, uWater - vFishWorld.y);
  gl_FragColor.rgb += diffuseColor.rgb * vec3(0.75, 1.0, 0.95) * reefCaustic(vFishWorld.xz, uTime) * up * exp(-depth * 0.11) * uCaustic * 0.9;
}`);
  };
  m.customProgramCacheKey = () => `beach-fish-${species}`;
  return m;
}
