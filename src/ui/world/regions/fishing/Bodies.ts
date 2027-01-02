// The three fishermen as drawn: the world's shared people (people/, docs/PEOPLE.md) from a file of their
// own, which has their clothes. One crowd is the three; a second, in the same skeleton, is the wader's
// legs once more as they show through the water. What each wears is people.ts's.
import type { Matrix4, MeshStandardMaterial, PerspectiveCamera, WebGLRenderer } from "three";
import { Crowd } from "../../people/crowd.ts";
import type { Figure, Rest } from "../../people/figure.ts";
import { PeopleStore, type PeopleModel } from "../../people/model.ts";
import type { Who } from "./angler.ts";
import { BUILD, FISHERS, LEGS, PEOPLE } from "./people.ts";

export const FISHER_MODEL = new PeopleStore(new URL("../../models/people_fishing.glb", import.meta.url).href);
/** Each fisherman's joints at rest. */
export const rests = (rest: Record<string, Rest>): Record<Who, Rest> => ({ jetty: rest[BUILD.jetty]!, wader: rest[BUILD.wader]!, rower: rest[BUILD.rower]! });

/** What stands under the water as its surface shows it. */
function wetted(m: MeshStandardMaterial): MeshStandardMaterial {
  const before = m.onBeforeCompile.bind(m), key = m.customProgramCacheKey.bind(m);
  m.transparent = true;
  m.onBeforeCompile = (shader, gl) => {
    before(shader, gl);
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
  m.customProgramCacheKey = () => `${key()}|fishing-wet`;
  return m;
}

export class Bodies {
  readonly people: Crowd;
  readonly wet: Crowd;
  /** `figures`: each fisherman's skeleton, posed by their angler. */
  constructor(model: PeopleModel, figures: Record<Who, Figure>, dissolve: (m: MeshStandardMaterial) => MeshStandardMaterial) {
    this.people = new Crowd(model, PEOPLE.map((w) => FISHERS[w]), "Fishing spot — people", dissolve);
    this.wet = new Crowd(model, [LEGS], "Fishing spot — wet legs", (m) => dissolve(wetted(m)));
    this.wet.mesh.renderOrder = 1;
    for (const c of [this.people, this.wet]) for (const w of PEOPLE) c.figures[BUILD[w]] = figures[w];
    PEOPLE.forEach((_, i) => this.people.show(i, true));
    this.wet.show(0, true);
    // Dim and under water: the middle size does from any distance.
    this.wet.sized(1);
  }
  /** Which of them are in the view, and how finely each is drawn from here; `middles` are in the meshes' frame. */
  look(camera: PerspectiveCamera, gl: WebGLRenderer, middles: readonly { x: number; y: number; z: number }[]): void {
    this.people.from(camera, gl);
    PEOPLE.forEach((w, i) => {
      const p = middles[i]!;
      const seen = this.people.look(i, p.x, p.y, p.z, 1.3);
      if (w === "wader") this.wet.show(0, seen);
    });
  }
  /** Person `i` as their angler has posed them, `frame` from where they stand to the meshes' frame. */
  write(i: number, frame: Matrix4): void {
    this.people.write(i, frame);
    if (PEOPLE[i] === "wader") this.wet.write(0, frame);
  }
  dispose(): void { this.people.dispose(); this.wet.dispose(); }
}
