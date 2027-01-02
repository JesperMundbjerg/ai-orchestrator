// What the deep's things are made of: one material for timber, iron and gilding, by each vertex's own share of them
// (scripts/blender/thedeep_mesh.py), and the years over it: silt on what faces up, weed and pale crusts in patches, rust.
// The patches come from the shared noise (look/noise.ts), so nothing of them is downloaded and nothing repeats.
import { DoubleSide, MeshLambertMaterial, MeshStandardMaterial, type Side, type Texture } from "three";
import { deepMaterial, type DeepOptions } from "../deep/look/material.ts";
import { SLOPE } from "../deep/look/noise.ts";

const NOISE = /* glsl */ `vec4 oldNoise(vec3 p) { vec4 t = texture(uDeepNoise, p) * 2.0 - 1.0; return vec4(t.xyz * ${SLOPE.toFixed(1)}, t.w); }`;
const HEAD = `varying vec4 vStuff;\nvarying float vOpen;\n${NOISE}`;
const YEARS = /* glsl */ `
{
  vec3 P = vDeepWorld, up = inverseTransformDirection(normal, viewMatrix);
  vec4 broad = oldNoise(P / 11.3 + 0.17), mid = oldNoise(P.zxy / 2.9 + broad.w * 0.2), fine = oldNoise(P.yzx / 0.62);
  float metal = vStuff.x, gilt = vStuff.y, grown = vStuff.z, bare = vStuff.w;
  vec3 tint = vColor.rgb * 2.0;
  #ifdef USE_MAP
  float grain = dot(diffuseColor.rgb, vec3(0.333));
  #else
  float grain = 0.5;
  diffuseColor.rgb *= 0.15;
  #endif
  // Iron: pitted, rust running down it; gilding: worn through to the wood.
  float pits = fine.w * 0.6 + mid.w * 0.5;
  vec3 rust = mix(vec3(0.16, 0.062, 0.03), vec3(0.42, 0.16, 0.05), smoothstep(-0.3, 0.5, pits));
  vec3 iron = mix(tint * 0.5 * (0.8 + pits), rust, smoothstep(-0.25, 0.25, mid.w + broad.w * 0.6));
  float left = smoothstep(-0.28, 0.02, mid.w * 0.8 + fine.w * 0.5 + 0.12) * gilt;
  // Timber weathers in broad stretches, drawn out along the planks: bleached here, black with water there.
  vec4 wide = oldNoise(P.yzx * vec3(1.5, 0.8, 0.8) / 17.0 + 0.41);
  float bleached = smoothstep(-0.3, 0.45, wide.w + broad.w * 0.55 + mid.w * 0.16 + (up.y - 0.2) * 0.12);
  vec3 wood = tint * diffuseColor.rgb * mix(vec3(0.5, 0.42, 0.34), vec3(1.06, 1.08, 1.05), bleached);
  vec3 self = mix(wood, tint * (0.55 + grain * 0.8), left);
  self = mix(self, iron, metal);
  self = mix(self, tint * 0.5 * (0.85 + 0.3 * fine.w), bare);
  // Weed and crusts.
  float where = mid.w * 0.75 + broad.w * 0.7 + fine.w * 0.3 + (grown - 0.5) * 1.3;
  float weed = smoothstep(0.12, 0.34, where) * (1.0 - bare);
  vec3 green = mix(vec3(0.05, 0.075, 0.03), vec3(0.14, 0.15, 0.06), smoothstep(-0.4, 0.5, fine.w));
  green = mix(green, vec3(0.2, 0.075, 0.055), smoothstep(0.05, 0.3, broad.w));
  // Crusts keep together in colonies, thick in the middle and scattered at the edges, with clean timber between.
  float colony = smoothstep(0.02, 0.45, -wide.w * 0.6 - broad.w * 0.8 + (grown - 0.5) * 0.5);
  float crust = smoothstep(0.34, 0.44, mid.w * 0.35 + fine.w * 0.55 + colony * 0.5) * colony * (1.0 - bare);
  vec3 pale = vec3(0.5, 0.47, 0.38) * (0.75 + 0.5 * fine.w);
  self = mix(self, green * (0.4 + 1.1 * grain), weed * 0.66);
  self = mix(self, pale * (0.45 + grain), crust * 0.42);
  // Silt.
  float lies = smoothstep(0.55, 0.9, up.y + mid.w * 0.25 + fine.w * 0.1) * (1.0 - 0.9 * bare) * (0.35 + 0.65 * vOpen);
  self = mix(self, vec3(0.36, 0.34, 0.29) * (0.85 + 0.3 * fine.w), lies * 0.78);
  // Crusts and weed stand up from the face.
  vec3 raised = (fine.xyz.zxy * 0.016 + mid.xyz * 0.02) * max(max(weed, crust), metal * 0.7);
  normal = normalize((viewMatrix * vec4(normalize(up - (raised - up * dot(raised, up))), 0.0)).xyz);
  diffuseColor.rgb = self * mix(0.28, 1.0, vOpen);
}`;

/** Gives a lit material the vertices' stuff and openness, and lays the years over it. */
function years<T extends MeshLambertMaterial | MeshStandardMaterial>(m: T, options: DeepOptions = {}): T {
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 _stuff;\nvarying vec4 vStuff;\nvarying float vOpen;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvStuff = _stuff; vOpen = color.a;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${HEAD}`).replace("#include <color_fragment>", "").replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${YEARS}`);
  };
  deepMaterial(m, { key: "years", ...options });
  return m;
}

/** The chimneys: black sulphide with pale crusts, red in the cracks where stuff.x says it is hot. */
function vent(): MeshLambertMaterial {
  const m = new MeshLambertMaterial();
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 _stuff;\nvarying vec4 vStuff;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvStuff = _stuff;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nvarying vec4 vStuff;\n${NOISE}`).replace("#include <normal_fragment_maps>", /* glsl */ `#include <normal_fragment_maps>
{
  vec3 P = vDeepWorld, up = inverseTransformDirection(normal, viewMatrix);
  vec3 tall = P * vec3(1.0, 0.3, 1.0);
  vec4 broad = oldNoise(P / 5.1), mid = oldNoise(P.zxy / 1.35 + broad.w * 0.3), fine = oldNoise(P.yzx / 0.36), run = oldNoise(tall / 0.8);
  vec3 self = mix(vec3(0.016, 0.014, 0.015), vec3(0.075, 0.064, 0.056), smoothstep(-0.5, 0.6, run.w * 0.8 + fine.w * 0.5));
  // Rust in runs, and a thin pale bloom where the water leaves them.
  self = mix(self, vec3(0.14, 0.05, 0.014), smoothstep(0.0, 0.7, run.w * 0.7 + broad.w * 0.9) * 0.75);
  self = mix(self, vec3(0.24, 0.215, 0.17), smoothstep(0.1, 0.75, run.w * 0.55 + fine.w * 0.4 + mid.w * 0.35 + vStuff.y * 0.3) * 0.7);
  vec3 raised = fine.xyz.zxy * 0.03 + mid.xyz * 0.04 + run.xyz * 0.035;
  normal = normalize((viewMatrix * vec4(normalize(up - (raised - up * dot(raised, up))), 0.0)).xyz);
  diffuseColor.rgb = self * (0.75 + fine.w * 0.5);
  // Cracks: where the noise crosses nothing, thin lines; they breathe slowly.
  float crack = smoothstep(0.075, 0.0, abs(mid.w + fine.w * 0.3)) * smoothstep(-0.2, 0.25, broad.w + 0.1);
  float heat = vStuff.x * (0.75 + 0.25 * sin(uDeepTime * 0.9 + broad.w * 20.0));
  totalEmissiveRadiance += vec3(2.6, 0.26, 0.03) * heat * (crack * 2.2 + 0.05 * heat) + vec3(2.2, 0.5, 0.08) * smoothstep(0.86, 1.0, vStuff.x) * 0.5;
}`);
  };
  return deepMaterial(m, { key: "vent" });
}

/** An animal's skin: its painted colours, its own light (stuff.y, but for the crabs, whose legs walk by it), eyes and teeth that throw the torch back (stuff.z). */
export function skin(key: string, move: string, { through = 0, head = "" } = {}): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uLure = lure;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec4 vStuff;\nvarying vec3 vSelf;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvStuff = _stuff; vSelf = position;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform float uLure;\nvarying vec4 vStuff;\nvarying vec3 vSelf;\n${NOISE}`).replace("#include <emissivemap_fragment>", /* glsl */ `
{
  vec4 a = oldNoise(vSelf * 1.7), b = oldNoise(vSelf.zxy * 6.0);
  diffuseColor.rgb *= 1.0 + (a.w * 0.5 + b.w * 0.45) * (1.0 - vStuff.z);
${key === "squid" ? `  // Loose skin: wrinkled and blotched, but not over the eye.
  vec4 c = oldNoise(vSelf * vec3(1.0, 1.0, 0.45) / 0.34);
  float loose = 1.0 - smoothstep(0.2, 0.34, vStuff.z);
  normal = normalize(normal - (viewMatrix * vec4(c.xyz * 0.03 + b.xyz * 0.012, 0.0)).xyz * loose);
  diffuseColor.rgb *= mix(1.0, 0.45 + 0.9 * smoothstep(-0.35, 0.4, c.w + a.w * 0.6), loose);
` : ""}  vec3 to, ray = normalize(cameraPosition - vDeepWorld), lit = torchAt(vDeepWorld, to);
  totalEmissiveRadiance += vColor.rgb * vStuff.y * ${key === "angler" ? "2.2 * uLure" : key === "crab" ? "0.0" : "2.2"} + lit * vec3(0.5, 0.62, 0.5) * vColor.rgb * vStuff.z * (0.06 + 0.5 * pow(max(dot(ray, to), 0.0), 24.0)) * pow(max(dot(inverseTransformDirection(normalize(vNormal), viewMatrix), ray), 0.0), 2.0);
}`);
  };
  return deepMaterial(m, { key: `skin ${key}`, through, moveHead: `attribute vec4 _stuff;\n${head}`, move });
}
/** How bright the anglerfish's lure burns now. */
export const lure = { value: 1 };

export interface Stuffs {
  /** Timber, iron, gilding. */
  old: MeshLambertMaterial;
  /** The sails' rags and the weed. */
  rag: MeshLambertMaterial;
  glass: MeshLambertMaterial;
  gold: MeshStandardMaterial;
  /** Bone, loose iron and links: as `old`, without the timber's picture. */
  bare: MeshLambertMaterial;
  vent: MeshLambertMaterial;
  dispose(): void;
}

export function stuffs({ timber, slope, sails }: { timber: Texture; slope: Texture; sails: Texture }): Stuffs {
  const old = years(new MeshLambertMaterial({ map: timber, normalMap: slope, vertexColors: true }));
  old.normalScale.setScalar(1.3);
  const rag = new MeshLambertMaterial({ map: sails, vertexColors: true, side: DoubleSide as Side, alphaTest: 0.42 });
  rag.onBeforeCompile = (shader) => {
    // Weed (stuff.z) has no picture: its own colour, whole.
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying float vWeed;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvWeed = _stuff.z;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vWeed;").replace("#include <color_fragment>", "diffuseColor = vWeed > 0.5 ? vec4(vColor.rgb, 1.0) : vec4(diffuseColor.rgb * vColor.rgb * 1.7, diffuseColor.a);");
  };
  deepMaterial(rag, {
    key: "rag", through: 0.45, moveHead: "attribute vec4 _stuff;\n",
    // Slow water: the further from what it hangs by, the more it goes with it.
    move: "float free0 = _stuff.x * _stuff.x, t0 = uDeepTime * 0.42 + _stuff.y * 40.0; vec3 w0 = (modelMatrix * vec4(transformed, 1.0)).xyz; float s0 = length(modelMatrix[0].xyz); transformed += vec3(sin(t0 + w0.y * 0.5), 0.25 * sin(t0 * 0.7 + w0.x), cos(t0 * 0.83 + w0.y * 0.6)) * free0 * 0.3 / s0;",
  });
  // Panes, silted over, that still let out a little of what lives inside the cabin: brighter here, nearly blind there.
  const glass = new MeshLambertMaterial({ color: "#25302c", side: DoubleSide as Side });
  glass.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 _stuff;\nvarying vec4 vStuff;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvStuff = _stuff;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nvarying vec4 vStuff;\n${NOISE}`).replace("#include <emissivemap_fragment>", /* glsl */ `
{
  vec4 a = oldNoise(vDeepWorld / 5.3), b = oldNoise(vDeepWorld.zxy / 0.9);
  float clear = smoothstep(-0.25, 0.35, a.w + b.w * 0.5 + (vStuff.z - 0.5) * 0.7), breath = 0.8 + 0.2 * sin(uDeepTime * 0.5 + a.w * 9.0);
  diffuseColor.rgb *= 0.6 + 0.9 * (1.0 - clear);
  totalEmissiveRadiance += vec3(0.05, 0.34, 0.25) * clear * clear * breath * mix(0.8, 0.3, vStuff.y);
}`);
  };
  deepMaterial(glass, { key: "glass" });
  const bare = years(new MeshLambertMaterial({ vertexColors: true }), { key: "bare" });
  // Not quite metal: with no sky to mirror, pure metal would be black wherever the torch does not glance off it.
  const gold = years(new MeshStandardMaterial({ metalness: 0.55, roughness: 0.3, vertexColors: true }), { key: "gold" });
  const hot = vent();
  return { old, rag, glass, gold, bare, vent: hot, dispose() { for (const m of [old, rag, glass, gold, bare, hot]) m.dispose(); } };
}
