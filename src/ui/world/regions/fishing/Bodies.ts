// The three fishermen as drawn: the world's shared person (until src/ui/world/people/ is in, the
// beach's volleyball players), one instanced mesh whose bones figure.ts places each frame, read from
// a small float texture. This file is all that knows which body it is.
import { Color, DataTexture, FloatType, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, NearestFilter, RGBAFormat, Vector3, type BufferGeometry } from "three";
import { BODY, BONE, BONES, PARENT } from "../beach/athlete.ts";
import { athleteGeometry, PAINT, PAINTS } from "../beach/athleteShapes.ts";
import { hazed } from "../../wilds/haze.ts";
import type { Who } from "./angler.ts";
import type { Bone, Figure, Rest } from "./figure.ts";

const ROW = BONES * 4 + PAINTS;
export const PEOPLE: readonly Who[] = ["jetty", "wader", "rower"];
const LOOK: Record<Who, { skin: string; kit: string; trim: string; hair: string; cap: boolean; pony: boolean; scale: number }> = {
  jetty: { skin: "#d9a184", kit: "#9a3b2f", trim: "#4a5563", hair: "#dcd8d0", cap: true, pony: false, scale: 0.95 },
  wader: { skin: "#e0ab8b", kit: "#8fb0c0", trim: "#5d6148", hair: "#6d4226", cap: true, pony: true, scale: 0.92 },
  rower: { skin: "#c08862", kit: "#e0a92e", trim: "#33402f", hair: "#3a2618", cap: false, pony: false, scale: 0.97 },
};
/** Which of figure.ts's bones each of the body's rides. */
const RIDES: Record<keyof typeof BONE, Bone | null> = {
  pelvis: "pelvis", chest: "chest", head: "head", hair: "head", ponytail: "head", cap: "head", visor: null, glasses: null,
  lUpper: "upper_L", lFore: "fore_L", lHand: "hand_L", rUpper: "upper_R", rFore: "fore_R", rHand: "hand_R",
  lThigh: "thigh_L", lShin: "shin_L", lFoot: "foot_L", rThigh: "thigh_R", rShin: "shin_R", rFoot: "foot_R", number1: null, number2: null,
};

/** A person's joints at rest (figure.ts's), from the body's own lengths: standing straight, arms hanging. */
export function restOf(who: Who): Rest {
  const k = LOOK[who].scale, b = BODY, p = (x: number, y: number, z = 0) => new Vector3(x * k, y * k, z * k), chest = b.hip + b.waist, sh = chest + b.shoulderY;
  const side = (s: number) => ({ upper: p(s * b.shoulderX, sh), fore: p(s * b.shoulderX, sh - b.upper), hand: p(s * b.shoulderX, sh - b.upper - b.fore), fingers: p(s * b.shoulderX, sh - b.upper - b.fore - 0.088), tips: p(s * b.shoulderX, sh - b.upper - b.fore - 0.13), thumb: p(s * b.shoulderX, sh - b.upper - b.fore - 0.03, 0.03), thigh: p(s * b.hipX, b.hip - 0.04), shin: p(s * b.hipX, b.hip - 0.04 - b.thigh), foot: p(s * b.hipX, b.ankle) });
  const L = side(1), R = side(-1);
  const rest = { pelvis: p(0, b.hip), spine: p(0, chest), chest: p(0, chest), neck: p(0, chest + b.neck, 0.01), head: p(0, chest + b.neck, 0.01) } as Rest;
  for (const [n, q] of [["L", L], ["R", R]] as const) for (const [part, at] of Object.entries(q)) rest[`${part}_${n}` as Bone] = at;
  return rest;
}

export class Bodies {
  readonly mesh: InstancedMesh;
  /** The wader's legs as they show through the water. */
  readonly wet: Mesh<BufferGeometry, MeshStandardMaterial>;
  private readonly texels = new Float32Array(ROW * PEOPLE.length * 4);
  private readonly bones: DataTexture;
  constructor(dissolve: <T extends MeshStandardMaterial>(m: T) => T) {
    this.bones = new DataTexture(this.texels, ROW, PEOPLE.length, RGBAFormat, FloatType);
    this.bones.magFilter = this.bones.minFilter = NearestFilter;
    const c = new Color();
    PEOPLE.forEach((w, i) => {
      for (const [paint, hex] of [[PAINT.skin, LOOK[w].skin], [PAINT.kit, LOOK[w].kit], [PAINT.trim, LOOK[w].trim], [PAINT.hair, LOOK[w].hair]] as const) this.texels.set([...c.set(hex).toArray(), 1], (i * ROW + BONES * 4 + paint - 1) * 4);
    });
    const bones = this.bones, shape = athleteGeometry();
    // `only`: one person alone, drawn as what of them is under water is seen through its surface.
    const skinned = (only?: number) => {
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, transparent: only !== undefined }), who = only === undefined ? "gl_InstanceID" : String(only);
    material.onBeforeCompile = (shader) => {
      shader.uniforms.personBones = { value: bones };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
attribute float bone;
attribute float paint;
uniform highp sampler2D personBones;
mat4 personBone(int b) { int x = b * 4; return mat4(texelFetch(personBones, ivec2(x, ${who}), 0), texelFetch(personBones, ivec2(x + 1, ${who}), 0), texelFetch(personBones, ivec2(x + 2, ${who}), 0), texelFetch(personBones, ivec2(x + 3, ${who}), 0)); }`)
        .replace("#include <beginnormal_vertex>", "mat4 personM = personBone(int(bone + 0.5));\nvec3 objectNormal = mat3(personM) * normal;")
        .replace("#include <begin_vertex>", "vec3 transformed = (personM * vec4(position, 1.0)).xyz;")
        .replace("#include <color_vertex>", `#include <color_vertex>\nif (paint > 0.5) vColor.rgb *= texelFetch(personBones, ivec2(${BONES * 4} + int(paint + 0.5) - 1, ${who}), 0).rgb;`);
      if (only === undefined) return;
      // Where the sight line meets the surface: the same pixel, at the water's own depth, so whatever
      // stands before the water still hides it, and the water does not.
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying float vDeep;").replace("#include <project_vertex>", `{
  vec3 eye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  vDeep = -transformed.y;
  if (transformed.y < 0.012 && eye.y > 0.02) transformed = mix(eye, transformed, (eye.y - 0.012) / (eye.y - transformed.y));
}
#include <project_vertex>`);
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vDeep;").replace("#include <color_fragment>", `#include <color_fragment>
if (vDeep < 0.0) discard;
diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.50, 0.66, 0.68), vec3(0.13, 0.34, 0.39), smoothstep(0.0, 0.5, vDeep) * 0.75);
diffuseColor.a = 0.78 * (1.0 - smoothstep(0.05, 0.50, vDeep));`);
    };
    material.customProgramCacheKey = () => `fishing-people-${who}`;
    return dissolve(hazed(material, "any"));
    };
    this.wet = new Mesh(shape, skinned(PEOPLE.indexOf("wader")));
    this.wet.name = "Fishing spot — wet legs"; this.wet.frustumCulled = false; this.wet.renderOrder = 1;
    this.mesh = new InstancedMesh(shape, skinned(), PEOPLE.length);
    this.mesh.name = "Fishing spot — people";
    this.mesh.frustumCulled = false;
  }
  /** Person `i` as posed, `frame` from where they stand to the world. */
  write(i: number, who: Who, figure: Figure, frame: Matrix4): void {
    const look = LOOK[who];
    for (const [name, b] of Object.entries(BONE) as [keyof typeof BONE, number][]) {
      const rides = RIDES[name], at = (i * ROW + b * 4) * 4;
      if (!rides || (name === "cap" && !look.cap) || (name === "ponytail" && !look.pony)) { M.makeScale(0, 0, 0); M.toArray(this.texels, at); continue; }
      M.compose(figure.at[rides], figure.turn[rides], S.setScalar(look.scale));
      if (name === "ponytail") M.multiply(T.makeTranslation(0, 0.2, -0.1));
      M.premultiply(frame).toArray(this.texels, at);
    }
    this.bones.needsUpdate = true;
  }
  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as MeshStandardMaterial).dispose(); this.wet.material.dispose(); this.bones.dispose(); this.mesh.dispose(); }
}
const M = new Matrix4(), T = new Matrix4(), S = new Vector3();
void PARENT;
