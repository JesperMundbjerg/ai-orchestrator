// The garden's surfaces: the ground, its stones and the water, each a standard material (so the
// office's light, shadows and fog fall on them) that takes its colour and relief from the garden's
// atlas in the shader. Nothing here runs per frame but the one clock the garden sways by.
import { CustomBlending, DoubleSide, MeshStandardMaterial, OneFactor, ZeroFactor, type Texture, type WebGLProgramParametersWithUniforms } from "three";

/** The clock everything in the garden moves by. */
export const TIME = { value: 0 };

/** Reads the atlas's four tiling grounds (scripts/blender/garden_paint.py) and makes cheap noise. */
const COMMON = /* glsl */ `
uniform sampler2D uAtlas;
uniform sampler2D uRelief;
varying vec3 vAt;
const float SOFT = 1.3;
const float GRASS = 0.0, MULCH = 1.0, GRAVEL = 2.0, STONE = 3.0;
// A tile repeats inside its own square of the atlas; its padding holds for four mip levels, so no
// further ones are asked for.
void tile(vec2 uv, vec2 dx, vec2 dy, out vec2 at, out vec2 gx, out vec2 gy) {
  float far = max(dot(dx, dx), dot(dy, dy)) * 50176.0;
  float keep = min(1.0, 14.0 / sqrt(max(far, 1e-6))) * 0.21875;
  at = fract(uv) * 0.21875 + vec2(0.015625, 0.765625);
  gx = dx * keep * SOFT; gy = dy * keep * SOFT;
}
vec4 paint(float kind, vec2 uv, vec2 dx, vec2 dy) {
  vec2 at, gx, gy;
  tile(uv, dx, dy, at, gx, gy);
  return textureGrad(uAtlas, at + vec2(kind * 0.25, 0.0), gx, gy);
}
vec2 relief(float kind, vec2 uv, vec2 dx, vec2 dy) {
  vec2 at, gx, gy;
  tile(uv, dx, dy, at, gx, gy);
  return textureGrad(uRelief, at + vec2(kind * 0.25, 0.0), gx, gy).xy * 2.0 - 1.0;
}
float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1137)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float bright(vec3 c) { return dot(c, vec3(0.3, 0.6, 0.1)); }
`;

const AT = /* glsl */ `
  vec4 gardenAt = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  gardenAt = instanceMatrix * gardenAt;
  #endif
  vAt = (modelMatrix * gardenAt).xyz;`;

interface Surface {
  name: string;
  roughness: number;
  colour?: string;
  /** Declarations, then code moving the vertex, in the vertex shader. */
  vertex?: [declare: string, normal: string, move: string];
  /** Declarations, then code setting `diffuseColor` and `gardenNormal` (in the world), then code adding light of its own. */
  fragment: [declare: string, colour: string, glow?: string];
}

function surface(atlas: { colour: Texture; normal: Texture }, s: Surface): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ roughness: s.roughness });
  m.name = `Garden ${s.name}`;
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, { uAtlas: { value: atlas.colour }, uRelief: { value: atlas.normal }, uTime: TIME });
    const [declare, normal, move] = s.vertex ?? ["", "", ""];
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vAt;\nvarying vec3 vUp;\n${declare}`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>\n${normal}\nvUp = objectNormal;\n#ifdef USE_INSTANCING\nvUp = mat3(instanceMatrix) * vUp;\n#endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${move}`)
      .replace("#include <project_vertex>", `#include <project_vertex>\n${AT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vUp;\nuniform float uTime;\n${COMMON}\n${s.fragment[0]}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\nvec3 gardenNormal = normalize(vUp);\nfloat gardenRough = 1.0;\n{\n${s.fragment[1]}\n}`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor *= gardenRough;")
      .replace("#include <normal_fragment_maps>", "normal = normalize((viewMatrix * vec4(gardenNormal, 0.0)).xyz);")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${s.fragment[2] ?? ""}`);
  };
  m.customProgramCacheKey = () => `garden-${s.name}`;
  if (s.colour) m.color.set(s.colour);
  return m;
}

/** Grass, mulch, gravel and the earth between the flagstones, ending raggedly in one another. */
const GROUND: Surface = {
  name: "ground",
  roughness: 1,
  vertex: ["attribute vec4 kind;\nvarying vec4 vKind;", "", "vKind = kind;"],
  fragment: ["varying vec4 vKind;", /* glsl */ `
  vec2 p = vAt.xz;
  vec2 dx = dFdx(p), dy = dFdy(p);
  float broad = noise(p * 0.45), mid = noise(p * 2.3 + 7.0), small = noise(p * 8.0);
  float ragged = (mid - 0.5) * 0.2 + (small - 0.5) * 0.09;
  // Grass, its repeats hidden by a second, turned and larger reading of itself.
  vec4 g = paint(GRASS, p * 0.95, dx * 0.95, dy * 0.95);
  mat2 turn = mat2(0.36, 0.2, -0.2, 0.36);
  float other = bright(paint(GRASS, turn * p, turn * dx, turn * dy).rgb);
  vec3 lawn = g.rgb * (0.62 + other * 3.4) * mix(vec3(0.86, 0.95, 0.8), vec3(1.16, 1.1, 0.92), broad);
  lawn *= vec3(1.42, 1.32, 1.3);
  lawn = mix(lawn, vec3(0.3, 0.42, 0.14) * (0.72 + 0.28 * bright(lawn) / 0.16), clamp(-vKind.w, 0.0, 1.0) * 0.8);
  vec3 c = lawn;
  float h = g.a;
  vec2 n = vec2(0.0);
  float onGrass = 1.0;
  // Earth in the beds, mossy where trees shade it.
  float bed = vKind.x + ragged;
  // Between the stones: dark earth, moss, and grass where a stone is missing.
  float joint = smoothstep(-0.04, 0.03, vKind.z + ragged * 0.25);
  if (bed > -0.12 || joint > 0.0) {
    vec4 s = paint(MULCH, p * 0.9, dx * 0.9, dy * 0.9);
    vec3 earth = s.rgb * mix(0.72, 1.12, mid);
    float moss = smoothstep(0.62, 0.8, noise(p * 1.7 + 3.0) + (small - 0.5) * 0.35 + (s.a - 0.5) * 0.2 + max(vKind.w, 0.0) * 0.3 - 0.12);
    earth = mix(earth, vec3(0.13, 0.19, 0.045) * (0.6 + other * 4.0), moss * 0.85);
    float on = clamp((bed + (s.a - h) * 0.09) / 0.035 + 0.5, 0.0, 1.0);
    // Darkest right at the cut edge of the turf.
    earth *= mix(0.6, 1.0, smoothstep(0.0, 0.14, bed));
    c = mix(c, earth, on);
    h = mix(h, s.a, on);
    n = relief(MULCH, p * 0.9, dx * 0.9, dy * 0.9) * on;
    onGrass -= on;
    float tuft = smoothstep(0.42, 0.62, mid + (g.a - 0.5) * 0.5);
    // Dry, sandy earth: dark joints would draw a net over the whole clearing.
    vec3 seam = mix(mix(s.rgb, vec3(0.3, 0.25, 0.18), 0.5) * mix(0.8, 1.05, mid), lawn * 0.85, tuft);
    c = mix(c, seam, joint);
    n *= 1.0 - joint;
    onGrass = mix(onGrass, tuft, joint);
  }
  float pebbled = vKind.y + ragged * 0.55;
  if (pebbled > -0.1) {
    vec4 s = paint(GRAVEL, p * 1.25, dx * 1.25, dy * 1.25);
    float on = clamp((pebbled + (s.a - h) * 0.1) / 0.03 + 0.5, 0.0, 1.0);
    c = mix(c, s.rgb * mix(0.86, 1.1, broad), on);
    n = mix(n, relief(GRAVEL, p * 1.25, dx * 1.25, dy * 1.25), on);
    onGrass *= 1.0 - on;
    gardenRough = mix(1.0, 0.82, on);
  }
  if (onGrass > 0.02) n = mix(n, relief(GRASS, p * 0.95, dx * 0.95, dy * 0.95) * 0.8, onGrass);
  diffuseColor.rgb = c;
  gardenNormal = normalize(gardenNormal + vec3(n.x, 0.0, -n.y));`],
};

/** Stone seen from any side: the atlas's stone laid over it from whichever side it faces most. */
const STONE_FACE = /* glsl */ `
  vec3 up = abs(gardenNormal);
  vec2 q = up.y > 0.6 ? vAt.xz : up.x > up.z ? vAt.zy : vAt.xy;
  q = q * STONE_SCALE + vOwn * vec2(17.3, 5.7);
  vec2 dx = dFdx(q), dy = dFdy(q);
  // Where the side it is read from changes, the reading jumps; that is no reason to blur it.
  dx = clamp(dx, -0.2, 0.2); dy = clamp(dy, -0.2, 0.2);
  vec4 s = paint(STONE, q, dx, dy);
  vec2 n = relief(STONE, q, dx, dy) * 0.9;
  diffuseColor.rgb *= s.rgb * 1.7;
  gardenNormal = normalize(gardenNormal + (up.y > 0.6 ? vec3(n.x, 0.0, -n.y) : up.x > up.z ? vec3(0.0, n.y, n.x) : vec3(n.x, n.y, 0.0)));`;

/**
 * Flagstones and stepping stones: one shape, cut to each stone's size and roundness here, its edges
 * worn and a little crooked. The crookedness is the place's, not the stone's, so neighbours still fit.
 * `position` is (across, 1 at the top edge or 0 at the foot, along); the middle is (0, 1, 0).
 */
const FLAG: Surface = {
  name: "flagstone",
  roughness: 0.88,
  vertex: [
    /* glsl */ `attribute vec4 flag;
    varying float vOwn;
    varying float vEdge;
    float lumpy(vec2 p) { return sin(p.x * 3.1 + sin(p.y * 2.3) * 1.4) * 0.5 + sin(p.y * 4.3 + p.x * 1.7) * 0.5; }
    vec2 flagOut(vec2 side) { return normalize(side * (0.25 + 0.75 * step(0.99, abs(side))) + 1e-5); }`,
    /* glsl */ `bool middle = dot(position.xz, position.xz) < 0.01;
    vec2 outward = middle ? vec2(0.0) : flagOut(position.xz);
    objectNormal = normalize(vec3(outward.x, position.y > 0.5 ? 2.4 : 0.7, outward.y));`,
    /* glsl */ `vec2 middleAt = instanceMatrix[3].xz;
    float own = instanceMatrix[3].y;
    vec2 half2 = flag.xy * 0.5 - 0.009;
    vec2 square = position.xz * half2;
    float corner = min(min(half2.x, half2.y), 0.045 + 0.05 * fract(own * 7.7));
    vec2 inner = clamp(square, -half2 + corner, half2 - corner);
    vec2 past = square - inner;
    vec2 cut = inner + past * min(1.0, corner / max(length(past), 1e-4));
    vec2 oval = normalize(position.xz + 1e-6) * half2 * (1.0 + 0.09 * lumpy(position.xz * 1.6 + own * 40.0));
    vec2 flat2 = middle ? vec2(0.0) : mix(cut, oval, flag.w);
    vec2 lie = middleAt + flat2;
    // Joints wander with the ground; each stone's own edge is chipped a little besides.
    flat2 += vec2(lumpy(lie * 1.15), lumpy(lie.yx * 1.3 + 9.0)) * 0.035 * (1.0 - flag.w);
    if (!middle) flat2 -= outward * (0.003 + 0.010 * abs(lumpy(lie * 7.0 + own * 30.0)) + (position.y > 0.5 ? 0.014 : 0.0));
    // Laid by hand: a little out of level.
    vec2 lean = (vec2(fract(own * 13.1), fract(own * 29.7)) - 0.5) * 0.014 * (1.0 - flag.w);
    transformed = vec3(flat2.x, position.y > 0.5 ? flag.z + dot(lean, flat2) : 0.0, flat2.y);
    transformed.y -= own;
    vOwn = own;
    vEdge = middle ? 0.0 : position.y > 0.5 ? 0.55 : 1.0;`,
  ],
  fragment: [/* glsl */ `varying float vOwn;\nvarying float vEdge;\n#define STONE_SCALE 0.8`, /* glsl */ `
  ${STONE_FACE}
  // Damp earth and moss creep in from the joints; the middle is walked clean.
  float grime = smoothstep(0.5, 1.0, vEdge + (noise(vAt.xz * 9.0) - 0.5) * 0.35);
  float green = smoothstep(0.35, 0.7, noise(vAt.xz * 1.3 + 4.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.2, 0.165, 0.115), vec3(0.15, 0.18, 0.07), green), grime * 0.5);
  diffuseColor.rgb *= 0.86 + 0.24 * noise(vAt.xz * 0.6 + 11.0);`],
};

/** The pond's cobbles, wet and dark at the waterline. */
const COBBLE: Surface = {
  name: "cobble",
  roughness: 0.75,
  vertex: ["varying float vOwn;", "", "vOwn = fract(instanceMatrix[3].x * 7.13 + instanceMatrix[3].z * 3.71);"],
  fragment: ["varying float vOwn;\n#define STONE_SCALE 2.6", /* glsl */ `${STONE_FACE}
  float wet = smoothstep(0.085, 0.05, vAt.y);
  diffuseColor.rgb *= mix(1.0, 0.42, wet);
  gardenRough = mix(1.0, 0.45, wet);`],
};

/** The fountain's stone: darker in its hollows, green where the water laps its foot. */
const FOUNTAIN: Surface = {
  name: "fountain",
  colour: "#b9ae9a",
  roughness: 0.8,
  vertex: ["varying float vOwn;", "", "vOwn = 0.37;"],
  fragment: ["varying float vOwn;\n#define STONE_SCALE 1.1", /* glsl */ `${STONE_FACE}
  float streak = noise(vec2(atan(vAt.x, vAt.z) * 260.0, vAt.y * 3.0));
  diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(-0.9, 0.35, vUp.y)) * (0.86 + 0.2 * streak);
  float algae = smoothstep(0.17, 0.06, vAt.y + (noise(vAt.xz * 24.0) - 0.5) * 0.07);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.085, 0.1, 0.04), algae * 0.85);`],
};

/**
 * Water, drawn opaque in one pass: the pebbles on its floor seen bent through the surface, dimmer
 * and greener with depth, and over them the sky as the ripples tilt it. `deep` is the depth under a point.
 */
const WATER: Surface = {
  name: "water",
  roughness: 0.14,
  vertex: ["attribute float deep;\nvarying float vDeep;", "", "vDeep = deep;"],
  fragment: ["varying float vDeep;", /* glsl */ `
  vec2 p = vAt.xz;
  vec2 dx = dFdx(p), dy = dFdy(p);
  // The slope of a few small waves crossing.
  vec2 slope = vec2(0.0);
  for (int i = 0; i < 5; i++) {
    float k = float(i), f = 5.0 + k * 4.3, a = k * 2.4 + 0.5;
    vec2 d = vec2(cos(a), sin(a));
    slope += d * cos(dot(p, d) * f + uTime * (1.1 + k * 0.37) + 1.7 * sin(dot(p, d.yx) * f * 0.37 + k)) * 0.016;
  }
  gardenNormal = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 eye = normalize(cameraPosition - vAt);
  vec3 bent = refract(-eye, gardenNormal, 0.752);
  vec2 floorAt = p + bent.xz / max(0.25, -bent.y) * vDeep;
  float path = vDeep / max(0.4, -bent.y);
  vec3 bed = paint(GRAVEL, floorAt * 1.1, dx * 1.1, dy * 1.1).rgb * vec3(0.8, 0.86, 0.68);
  // Light gathered by the waves, wandering over the floor.
  float web = 1.0 - abs(noise(floorAt * 5.0 + uTime * 0.16) + noise(floorAt * 6.3 - uTime * 0.13 + 5.0) - 1.0);
  bed *= 0.72 + 0.9 * pow(web, 7.0) * smoothstep(0.02, 0.16, vDeep);
  vec3 clear = exp(-path * vec3(4.6, 2.5, 2.9));
  diffuseColor.rgb = mix(vec3(0.018, 0.05, 0.04), bed, clear);
  diffuseColor.rgb *= mix(0.6, 1.0, smoothstep(0.0, 0.08, vDeep));
  if (vAt.y > 0.3) diffuseColor.rgb = paint(STONE, floorAt * 1.7, dx, dy).rgb * vec3(0.42, 0.5, 0.48) * (0.8 + 0.7 * pow(web, 5.0));`, /* glsl */ `
  {
    vec3 eye = normalize(cameraPosition - vAt);
    float facing = max(dot(eye, gardenNormal), 0.0);
    vec3 seen = reflect(-eye, gardenNormal);
    vec3 sky = mix(vec3(0.72, 0.78, 0.84), vec3(0.2, 0.4, 0.68), smoothstep(0.05, 0.85, seen.y));
    totalEmissiveRadiance += sky * (0.03 + 0.97 * pow(1.0 - facing, 5.0)) * 0.95;
  }`],
};

/**
 * Leaves and petals: cards cut out of the atlas, softened at their edge by the canvas's multisampling
 * and never blended. A plant is a unit tall and wide before its instance sizes it. What is painted
 * without a colour of its own, the petals, takes the instance's; leaves only vary a little from plant to plant.
 */
const PLANT: Surface = {
  name: "plant",
  roughness: 0.78,
  vertex: ["uniform float uTime;\nattribute vec4 plant;\nattribute vec4 dye;\nvarying vec2 vLeaf;\nvarying float vOpen;\nvarying float vOwn;\nvarying vec3 vDye;", "", /* glsl */ `
    vLeaf = uv;
    vOpen = plant.z;
    vOwn = plant.w;
    vDye = dye.rgb;
    // The whole plant sways together, further the higher it stands; indoors nothing does.
    float phase = plant.x * 0.63 + plant.y * 0.41 + (position.x - plant.x) * 1.5;
    float bend = position.y * position.y * 0.07 * dye.a;
    transformed.x += (sin(uTime * 1.6 + phase) * 0.65 + sin(uTime * 0.7 + phase * 1.7) * 0.35) * bend;
    transformed.z += cos(uTime * 1.3 + phase) * bend * 0.5;`],
  fragment: ["varying vec2 vLeaf;\nvarying float vOpen;\nvarying float vOwn;\nvarying vec3 vDye;", /* glsl */ `
  vec3 dye = vDye;
  // Read a little softer than sharpest: fine leaves would glitter as the view moves.
  vec4 s = texture2D(uAtlas, vLeaf, 0.7);
  // Cut-outs thin out in small mips; this gives them their cover back further off.
  vec2 span = fwidth(vLeaf) * 1024.0;
  diffuseColor.a = clamp((s.a - 0.5) * (1.0 + 0.2 * max(0.0, log2(max(span.x, span.y)))) + 0.5, 0.0, 1.0);
  float high = max(s.r, max(s.g, s.b)), low = min(s.r, min(s.g, s.b));
  float petal = 1.0 - smoothstep(0.08, 0.2, (high - low) / max(high, 0.02));
  vec3 leaf = s.rgb * mix(vec3(0.82, 0.95, 0.92), vec3(1.28, 1.12, 0.86), vOwn) * 1.25;
  // Petals: the dye, deeper where the painting is dark, paler at its brightest.
  vec3 flower = mix(dye * (0.12 + s.r * 1.45), vec3(1.0), smoothstep(0.75, 1.0, s.r) * 0.12);
  diffuseColor.rgb = mix(leaf, flower, petal) * mix(0.34, 1.0, vOpen);
  vec2 n = texture2D(uRelief, vLeaf, 1.0).xy * 2.0 - 1.0;
  vec3 px = dFdx(vAt), py = dFdy(vAt);
  vec2 ux = dFdx(vLeaf), uy = dFdy(vLeaf);
  float turned = ux.x * uy.y - ux.y * uy.x;
  if (abs(turned) > 1e-12) {
    vec3 along = normalize((px * uy.y - py * ux.y) / turned + 1e-6), down = normalize((py * ux.x - px * uy.x) / turned + 1e-6);
    gardenNormal = normalize(gardenNormal + (along * n.x - down * n.y) * 0.55 / max(1.0, max(span.x, span.y)));
  }`, /* glsl */ `
  // The sun shining through a leaf seen against it.
  #if NUM_DIR_LIGHTS > 0
  totalEmissiveRadiance += diffuseColor.rgb * directionalLights[0].color * 0.07 * vOpen * max(0.0, dot(normalize(vViewPosition), -directionalLights[0].direction) + 0.35);
  #endif`],
};

export function gardenMaterials(atlas: { colour: Texture; normal: Texture }) {
  const plant = surface(atlas, PLANT);
  Object.assign(plant, {
    side: DoubleSide, alphaTest: 0.5, alphaToCoverage: true,
    // The alpha only says how much of a pixel an edge covers. Kept out of the canvas's own alpha, or
    // the page behind the canvas shines through every leaf's edge as a pale, glittering dot.
    blending: CustomBlending, blendSrc: OneFactor, blendDst: ZeroFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
  });
  return { plant, ground: surface(atlas, GROUND), flag: surface(atlas, FLAG), cobble: surface(atlas, COBBLE), fountain: surface(atlas, FOUNTAIN), water: surface(atlas, WATER) };
}
