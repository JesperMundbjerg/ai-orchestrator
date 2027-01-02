// A crowd of people in one draw call: a BatchedMesh whose every vertex is skinned in the shader from one float texture,
// a row a person (their bones, then their colours). Each person is a few assemblies of parts (model.ts), shared by all
// who wear the same, at three sizes: the smaller ones are used only from so far away that the difference is under a
// pixel. Whoever poses them (the rally, the sunbathers, the skiers, the fishermen) writes a Figure's bones and asks for frames.
import { BatchedMesh, Color, DataTexture, FloatType, MeshStandardMaterial, NearestFilter, RGBAFormat, ShaderChunk, Sphere, Frustum, Matrix4, PerspectiveCamera, Vector3, type Camera, type Object3D, type WebGLRenderer } from "three";
import { hazed } from "../wilds/haze.ts";
import { BONES, Figure } from "./figure.ts";
import { assemble, type PeopleModel, type Who } from "./model.ts";

/** The colours a person has, in the model's order (people.py TINT): `fixed` is a part's painted colour as it is. */
export const COLOURS = ["fixed", "skin", "hair", "main", "accent", "lower", "hat", "gear", "trim", "glass", "iris"] as const;
export type Colours = Partial<Record<(typeof COLOURS)[number], string>>;

export interface Person {
  who: Who;
  /** What they are made of, in groups that others may share: a body in its clothes, a head with its hair and hat. */
  wears: readonly (readonly string[])[];
  colours: Colours;
}

/** A head of hair's parts, without what `under` (":cap", ":ski") covers: its close base and the locks over it. */
export const cut = (hair: "short" | "curly" | "tied", under = ""): string[] => [`hair_${hair}${under}`, `locks_${hair}${under}`];

const BONE_TEXELS = BONES.length * 3;
const ROW = BONE_TEXELS + COLOURS.length;
/** A pixel this many metres across at a person: nearer, the full model; then the middle one; past the second, the smallest. */
export const SIZES = [0.008, 0.026] as const;
/** Coming nearer, the larger model is back a little before the smaller one was taken. */
const KEEP = 0.9;

export class Crowd {
  readonly mesh: BatchedMesh;
  readonly people: readonly Person[];
  readonly figures: Record<string, Figure>;
  private readonly texels: Float32Array;
  private readonly bones: DataTexture;
  /** Each person's instances, each group's geometry at each size, and the size drawn now. */
  private readonly drawn: { ids: number[]; sizes: number[][]; size: number; shown: boolean }[];
  private readonly sphere = new Sphere();
  private readonly frustum = new Frustum();
  private readonly far = new PerspectiveCamera();
  private readonly view = new Matrix4();
  private readonly eye = new Vector3();
  private pixel = 0.001;

  constructor(model: PeopleModel, people: readonly Person[], name: string, adapt: (m: MeshStandardMaterial) => MeshStandardMaterial = (m) => m) {
    this.people = people;
    const groups = new Map<string, readonly string[]>();
    for (const p of people) for (const g of p.wears) groups.set(g.join(), g);
    const shapes = [...groups].map(([key, parts]) => ({ key, sizes: [0, 1, 2].map((s) => assemble(model, parts, s)) }));
    const sum = (f: (g: ReturnType<typeof assemble>) => number) => shapes.reduce((n, s) => n + s.sizes.reduce((m, g) => m + f(g), 0), 0);
    this.texels = new Float32Array(ROW * people.length * 4);
    this.bones = new DataTexture(this.texels, ROW, people.length, RGBAFormat, FloatType);
    this.bones.magFilter = this.bones.minFilter = NearestFilter;
    this.bones.generateMipmaps = false;
    const c = new Color(), plain = new Color().setRGB(model.plain, model.plain, model.plain, "srgb");
    people.forEach((p, i) => COLOURS.forEach((slot, k) => {
      if (slot === "fixed") c.copy(plain); else c.set(p.colours[slot] ?? "#808080");
      // Divided by the grey the parts are painted round.
      this.texels.set([c.r / plain.r, c.g / plain.g, c.b / plain.b, 1], (i * ROW + BONE_TEXELS + k) * 4);
    }));
    const instances = people.reduce((n, p) => n + p.wears.length, 0);
    const owner: number[] = [];
    this.mesh = new BatchedMesh(instances, sum((g) => g.getAttribute("position").count), sum((g) => g.index!.count), adapt(material(model, this.bones, owner)));
    this.mesh.name = name;
    this.mesh.sortObjects = this.mesh.frustumCulled = this.mesh.perObjectFrustumCulled = false;
    this.mesh.raycast = () => {};
    const ids = new Map(shapes.map(({ key, sizes }) => [key, sizes.map((g) => this.mesh.addGeometry(g))]));
    this.drawn = people.map((p, i) => {
      const sizes = p.wears.map((g) => ids.get(g.join())!);
      return { sizes, size: 2, shown: false, ids: sizes.map((s) => { const id = this.mesh.addInstance(s[2]!); owner[id] = i; this.mesh.setVisibleAt(id, false); return id; }) };
    });
    (this.mesh.material as MeshStandardMaterial).defines!.PEOPLE = instances;
    this.figures = Object.fromEntries(Object.entries(model.rest).map(([who, rest]) => [who, new Figure(rest)]));
  }

  /** The body to pose for person `i` before `write`: one for everyone of their build. */
  figure(i: number): Figure { return this.figures[this.people[i]!.who]!; }

  /** Person `i` as their figure is posed, `frame` from where they stand to the mesh's own frame. */
  write(i: number, frame: Matrix4): void {
    this.figure(i).write(frame, this.texels, i * ROW * 4);
    this.bones.needsUpdate = true;
  }

  /** Draws person `i` or not. */
  show(i: number, shown: boolean): void {
    const d = this.drawn[i]!;
    if (d.shown === shown) return;
    d.shown = shown;
    for (const id of d.ids) this.mesh.setVisibleAt(id, shown);
  }

  /** From where this frame's `look`s are made; `gl` gives the canvas's height in device pixels. */
  from(camera: PerspectiveCamera, gl: WebGLRenderer): void {
    // The camera's own frustum may end before the last of the world that is drawn.
    const far = this.far;
    far.fov = camera.fov; far.aspect = camera.aspect; far.near = camera.near; far.zoom = camera.zoom; far.far = 5000;
    far.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.mesh.updateWorldMatrix(true, false);
    this.frustum.setFromProjectionMatrix(this.view.multiplyMatrices(far.projectionMatrix, camera.matrixWorldInverse));
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.pixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / (camera.zoom * gl.domElement.height);
  }

  /**
   * Whether person `i`, with their middle at (x, y, z) in the mesh's frame and within `reach` of it, is in the view: if so
   * they are drawn, at the size that distance asks for, and are to be posed.
   */
  look(i: number, x: number, y: number, z: number, reach: number): boolean {
    const at = this.sphere.center.set(x, y, z).applyMatrix4(this.mesh.matrixWorld);
    this.sphere.radius = reach;
    const seen = this.frustum.intersectsSphere(this.sphere), d = this.drawn[i]!;
    this.show(i, seen);
    if (!seen) return false;
    const pixel = Math.max(0.1, this.eye.distanceTo(at) - reach) * this.pixel;
    const size = pixel < SIZES[0] * (d.size > 0 ? KEEP : 1) ? 0 : pixel < SIZES[1] * (d.size > 1 ? KEEP : 1) ? 1 : 2;
    if (size !== d.size) {
      d.size = size;
      d.ids.forEach((id, k) => this.mesh.setGeometryIdAt(id, d.sizes[k]![size]!));
    }
    return true;
  }

  /** Its shader made ready before anybody is shown, so the first frame with them in it is not late. */
  async warm(gl: WebGLRenderer, camera: Camera, scene: Object3D): Promise<this> { await gl.compileAsync(this.mesh, camera, scene as never); return this; }

  /** Everybody at size `size` (for looking at each: test/people.viewer.ts). */
  sized(size: number): void {
    for (const d of this.drawn) { d.size = size; d.ids.forEach((id, k) => this.mesh.setGeometryIdAt(id, d.sizes[k]![size]!)); }
  }

  dispose(): void {
    (this.mesh.material as MeshStandardMaterial).dispose();
    this.mesh.dispose();
    this.bones.dispose();
  }
}

/** The people's one material: skinned from `bones`, each part in its owner's colours, glass and shells reflecting a plain sky. */
function material(model: PeopleModel, bones: DataTexture, owner: number[]): MeshStandardMaterial {
  const out = new MeshStandardMaterial({ map: model.map, normalMap: model.normalMap });
  out.defines = { ...out.defines };
  out.customProgramCacheKey = () => "people";
  out.onBeforeCompile = (shader) => {
    shader.uniforms.peopleBones = { value: bones };
    shader.uniforms.peopleOwner = { value: owner };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", /* glsl */ `#include <common>
attribute vec4 bones;
attribute vec4 shares;
attribute vec4 look;
uniform highp sampler2D peopleBones;
uniform int peopleOwner[ PEOPLE ];
varying vec3 vFirst;
varying vec3 vSecond;
varying float vRough;
varying float vCrisp;
mat4 personBone( int row, float bone ) {
  int x = int( bone + 0.5 ) * 3;
  vec4 a = texelFetch( peopleBones, ivec2( x, row ), 0 ), b = texelFetch( peopleBones, ivec2( x + 1, row ), 0 ), c = texelFetch( peopleBones, ivec2( x + 2, row ), 0 );
  return mat4( a.x, b.x, c.x, 0.0, a.y, b.y, c.y, 0.0, a.z, b.z, c.z, 0.0, a.w, b.w, c.w, 1.0 );
}`)
      .replace("#include <beginnormal_vertex>", /* glsl */ `
int person = peopleOwner[ int( getIndirectIndex( gl_DrawID ) ) ];
mat4 personSkin = personBone( person, bones.x ) * shares.x;
if ( shares.y > 0.0 ) personSkin += personBone( person, bones.y ) * shares.y;
if ( shares.z > 0.0 ) personSkin += personBone( person, bones.z ) * shares.z;
if ( shares.w > 0.0 ) personSkin += personBone( person, bones.w ) * shares.w;
vec3 objectNormal = normalize( mat3( personSkin ) * normal );
vFirst = texelFetch( peopleBones, ivec2( ${BONE_TEXELS} + int( look.x + 0.5 ), person ), 0 ).rgb;
vSecond = texelFetch( peopleBones, ivec2( ${BONE_TEXELS} + int( look.y + 0.5 ), person ), 0 ).rgb;
vRough = look.z / 255.0;
vCrisp = look.y == ${COLOURS.indexOf("hair").toFixed(1)} ? 0.0 : 1.0;`)
      .replace("#include <begin_vertex>", `vec3 transformed = ( personSkin * vec4( position * ${model.reach.toFixed(3)}, 1.0 ) ).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vFirst;\nvarying vec3 vSecond;\nvarying float vRough;\nvarying float vCrisp;")
      .replace("#include <map_fragment>", /* glsl */ `#include <map_fragment>
// Where the second colour goes is the picture's alpha. In skin it fades (brows); on cloth its edge is drawn sharp at any distance.
float personSecond = diffuseColor.a;
if ( vCrisp > 0.5 ) personSecond = saturate( ( personSecond - 0.5 ) / max( fwidth( personSecond ), 0.08 ) + 0.5 );
diffuseColor = vec4( diffuseColor.rgb * mix( vFirst, vSecond, personSecond ), 1.0 );`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vRough;")
      .replace("#include <normal_fragment_maps>", ShaderChunk.normal_fragment_maps.replace("mapN.xy *= normalScale;", "mapN.xy *= normalScale;\n\tmapN.z = sqrt( saturate( 1.0 - dot( mapN.xy, mapN.xy ) ) );"))
      .replace("#include <aomap_fragment>", /* glsl */ `
vec3 personSee = inverseTransformDirection( reflect( - normalize( vViewPosition ), normal ), viewMatrix );
vec3 personSky = mix( vec3( 0.42, 0.44, 0.46 ), mix( vec3( 0.86, 0.92, 1.0 ), vec3( 0.36, 0.56, 0.86 ), smoothstep( 0.05, 0.7, personSee.y ) ), smoothstep( -0.08, 0.06, personSee.y ) );
float personGloss = ( 1.0 - roughnessFactor ) * ( 1.0 - roughnessFactor );
float personEdge = pow( 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) ), 5.0 );
reflectedLight.indirectSpecular += personSky * ( mix( vec3( 0.04 ), diffuseColor.rgb, 0.55 * smoothstep( 0.8, 0.9, personGloss ) ) + 0.35 * personEdge ) * personGloss;`);
  };
  return hazed(out, "any");
}
