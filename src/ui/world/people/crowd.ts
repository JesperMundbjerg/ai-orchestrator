// A crowd of people in one draw call: a BatchedMesh whose every vertex is skinned in the shader from one float texture,
// a row a person (their bones, then their colours). Each person is a few assemblies of parts (model.ts), shared by all
// who wear the same, at three sizes: the smaller ones are used only from so far away that the difference is under a
// pixel. Whoever poses them (the rally, the sunbathers, the skiers, the fishermen) writes a Figure's bones and asks for frames.
import { BatchedMesh, Color, MeshDepthMaterial, DataTexture, FloatType, type BufferGeometry, MeshStandardMaterial, NearestFilter, RGBAFormat, ShaderChunk, Sphere, Frustum, Matrix4, PerspectiveCamera, Vector3, type Camera, type Object3D, type WebGLRenderer } from "three";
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
  /** What sets their face apart from others on the same head, each about -1 to 1; `size` is the head's in the model. */
  face?: { nose: number; jaw: number; cheeks: number; width: number; size: number };
}

/** A head of hair's parts, without what `under` (":cap", ":ski") covers: its close base and the locks over it. */
export const cut = (hair: "short" | "curly" | "tied", under = ""): string[] => [`hair_${hair}${under}`, `locks_${hair}${under}`];

const BONE_TEXELS = BONES.length * 3;
/** After the colours, the face: its four measures, then where the head is at rest and its size. */
const FACE = BONE_TEXELS + COLOURS.length, ROW = FACE + 2;
/** A pixel this many metres across at a person: nearer, the full model; then the middle one; past the second, the smallest. */
export const SIZES = [0.008, 0.026] as const;
/** Coming nearer, the larger model is back a little before the smaller one was taken. */
const KEEP = 0.9;

/** Somebody drawn: their instances, each group's geometry at each size, and the size drawn now. */
interface Drawn { person: Person; sizes: number[][]; size: number; shown: boolean }
/** What one group of parts is in the mesh, and how many wear it. */
interface Shape { ids: number[]; vertices: number; indices: number; worn: number }

export class Crowd {
  readonly mesh: BatchedMesh;
  readonly figures: Record<string, Figure>;
  private readonly model: PeopleModel;
  private texels: Float32Array;
  private bones: DataTexture;
  private readonly uniform: { value: DataTexture };
  /** Instances a person: person i's are i * groups and on, so the shader knows whose each is. */
  private readonly groups: number;
  private readonly drawn: (Drawn | null)[] = [];
  private readonly shapes = new Map<string, Shape>();
  /** Room for so many people, and the vertices and indices in use and made room for. */
  private room: number;
  private used = { vertices: 3, indices: 3 };
  /** A triangle of no size, for the instances nobody uses: whatever a deleted shape's instances are goes with it. */
  private readonly nothing: number;
  private made: { vertices: number; indices: number };
  private readonly sphere = new Sphere();
  private readonly frustum = new Frustum();
  private readonly far = new PerspectiveCamera();
  private readonly view = new Matrix4();
  private readonly eye = new Vector3();
  private pixel = 0.001;

  /** `people` are there from the start, the i-th as person i; others may `join` and `leave`, with up to `groups` groups of parts each. */
  constructor(model: PeopleModel, people: readonly Person[], name: string, adapt: (m: MeshStandardMaterial) => MeshStandardMaterial = (m) => m, groups = Math.max(1, ...people.map((p) => p.wears.length))) {
    this.model = model;
    this.groups = groups;
    this.room = Math.max(1, people.length);
    this.texels = new Float32Array(ROW * this.room * 4);
    this.bones = this.texture();
    this.uniform = { value: this.bones };
    const wanted = new Map(people.flatMap((p) => p.wears.map((g) => [g.join(), g] as const)));
    const shapes = [...wanted].map(([key, parts]) => ({ key, sizes: [0, 1, 2].map((s) => assemble(model, parts, s)) }));
    const sum = (f: (g: BufferGeometry) => number) => shapes.reduce((n, s) => n + s.sizes.reduce((m, g) => m + f(g), 0), 0);
    this.made = { vertices: 3 + sum((g) => g.getAttribute("position").count), indices: 3 + sum((g) => g.index!.count) };
    const look = material(model, this.uniform);
    look.defines!.PEOPLE_GROUPS = groups;
    this.mesh = new BatchedMesh(this.room * groups, this.made.vertices, this.made.indices, adapt(look));
    this.mesh.name = name;
    this.mesh.sortObjects = this.mesh.frustumCulled = this.mesh.perObjectFrustumCulled = false;
    this.mesh.raycast = () => {};
    this.nothing = this.mesh.addGeometry(assemble(model, [], 0));
    for (const { key, sizes } of shapes) this.add(key, sizes);
    this.figures = Object.fromEntries(Object.entries(model.rest).map(([who, rest]) => [who, new Figure(rest)]));
    for (const p of people) this.join(p);
  }

  /** Everybody casts a shadow, drawn from the smallest shapes whatever size is shown. */
  castShadows(): this {
    const mesh = this.mesh, set = (size?: number) => this.drawn.forEach((d, i) => { if (d?.shown) d.sizes.forEach((ids, k) => mesh.setGeometryIdAt(i * this.groups + k, ids[size ?? d.size]!)); });
    const depth = new MeshDepthMaterial();
    depth.defines = { PEOPLE_GROUPS: this.groups };
    depth.customProgramCacheKey = () => "people-shadow";
    depth.onBeforeCompile = (shader) => {
      shader.uniforms.peopleBones = this.uniform;
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${SKIN}`).replace("#include <begin_vertex>", `${POSED}\nvec3 transformed = ( personSkin * vec4( position * ${this.model.reach.toFixed(3)}, 1.0 ) ).xyz;`);
    };
    mesh.customDepthMaterial = depth;
    mesh.castShadow = true;
    let small = false;
    mesh.onBeforeShadow = (gl, object, camera, shadowCamera, geometry, material, group) => {
      if (!small) set(2);
      small = true;
      BatchedMesh.prototype.onBeforeShadow.call(mesh, gl, object, camera, shadowCamera, geometry, material, group);
    };
    mesh.onBeforeRender = (gl, scene, camera, geometry, material, group) => {
      // The shadow's own call comes here too, for its depth material.
      if (small && material !== depth) { set(); small = false; }
      BatchedMesh.prototype.onBeforeRender.call(mesh, gl, scene, camera, geometry, material, group);
    };
    return this;
  }

  private texture(): DataTexture {
    const t = new DataTexture(this.texels, ROW, this.room, RGBAFormat, FloatType);
    t.magFilter = t.minFilter = NearestFilter;
    t.generateMipmaps = false;
    return t;
  }

  private add(key: string, sizes: BufferGeometry[]): Shape {
    const shape = { ids: sizes.map((g) => this.mesh.addGeometry(g)), vertices: sizes.reduce((n, g) => n + g.getAttribute("position").count, 0), indices: sizes.reduce((n, g) => n + g.index!.count, 0), worn: 0 };
    this.used.vertices += shape.vertices;
    this.used.indices += shape.indices;
    this.shapes.set(key, shape);
    return shape;
  }

  /** The shape for a group of parts, made room for if it is new: first where nobody wears what is there any more. */
  private shape(parts: readonly string[]): Shape {
    const key = parts.join(), have = this.shapes.get(key);
    if (have) return have;
    const sizes = [0, 1, 2].map((s) => assemble(this.model, parts, s));
    const vertices = sizes.reduce((n, g) => n + g.getAttribute("position").count, 0), indices = sizes.reduce((n, g) => n + g.index!.count, 0);
    const fits = () => this.used.vertices + vertices <= this.made.vertices && this.used.indices + indices <= this.made.indices;
    if (!fits()) {
      for (const [old, s] of this.shapes) if (!s.worn) {
        for (const id of s.ids) this.mesh.deleteGeometry(id);
        this.used.vertices -= s.vertices; this.used.indices -= s.indices;
        this.shapes.delete(old);
      }
      this.mesh.optimize();
      if (!fits()) {
        this.made = { vertices: Math.ceil((this.used.vertices + vertices) * 1.5), indices: Math.ceil((this.used.indices + indices) * 1.5) };
        this.mesh.setGeometrySize(this.made.vertices, this.made.indices);
      }
    }
    return this.add(key, sizes);
  }

  /** One more person, not drawn until `look` or `show` says so: their number. */
  join(p: Person): number {
    if (p.wears.length > this.groups) throw new Error(`${p.wears.length} groups of parts in a crowd of ${this.groups}`);
    const sizes: number[][] = [];
    // Counted as worn one by one, so making room for the next does not take the last.
    for (const g of p.wears) { const s = this.shape(g); s.worn++; sizes.push(s.ids); }
    let i = this.drawn.indexOf(null);
    if (i < 0) i = this.drawn.length;
    if (i >= this.room) {
      this.room = Math.ceil((i + 1) * 1.5);
      const old = this.texels;
      this.texels = new Float32Array(ROW * this.room * 4);
      this.texels.set(old);
      this.bones.dispose();
      this.uniform.value = this.bones = this.texture();
      this.mesh.setInstanceCount(this.room * this.groups);
    }
    // Instances are numbered in the order they are made and never given back.
    while (this.mesh.instanceCount < (i + 1) * this.groups) this.mesh.setVisibleAt(this.mesh.addInstance(this.nothing), false);
    this.drawn[i] = { person: p, sizes, size: 2, shown: false };
    sizes.forEach((s, k) => this.mesh.setGeometryIdAt(i * this.groups + k, s[2]!));
    const c = new Color(), plain = new Color().setRGB(this.model.plain, this.model.plain, this.model.plain, "srgb");
    COLOURS.forEach((slot, k) => {
      if (slot === "fixed") c.copy(plain); else c.set(p.colours[slot] ?? "#808080");
      // Divided by the grey the parts are painted round.
      this.texels.set([c.r / plain.r, c.g / plain.g, c.b / plain.b, 1], (i * ROW + BONE_TEXELS + k) * 4);
    });
    const f = p.face, head = this.model.rest[p.who]!.head;
    this.texels.set(f ? [f.nose, f.jaw, f.cheeks, f.width, head.x, head.y, head.z, f.size] : [0, 0, 0, 0, 0, 0, 0, 0], (i * ROW + FACE) * 4);
    this.bones.needsUpdate = true;
    return i;
  }

  /** Person `i` is gone; their number may be given to the next who joins. */
  leave(i: number): void {
    const d = this.drawn[i];
    if (!d) return;
    this.show(i, false);
    d.person.wears.forEach((g, k) => { this.shapes.get(g.join())!.worn--; this.mesh.setGeometryIdAt(i * this.groups + k, this.nothing); });
    this.drawn[i] = null;
  }

  /** The body to pose for person `i` before `write`: one for everyone of their build. */
  figure(i: number): Figure { return this.figures[this.drawn[i]!.person.who]!; }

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
    d.sizes.forEach((_, k) => this.mesh.setVisibleAt(i * this.groups + k, shown));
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
   * they are drawn, at the size that distance asks for, and are to be posed. `shadow` is how much further off theirs may fall.
   */
  look(i: number, x: number, y: number, z: number, reach: number, shadow = 0): boolean {
    const at = this.sphere.center.set(x, y, z).applyMatrix4(this.mesh.matrixWorld);
    this.sphere.radius = reach + shadow;
    const seen = this.frustum.intersectsSphere(this.sphere), d = this.drawn[i]!;
    this.show(i, seen);
    if (!seen) return false;
    const pixel = Math.max(0.1, this.eye.distanceTo(at) - reach) * this.pixel;
    const size = pixel < SIZES[0] * (d.size > 0 ? KEEP : 1) ? 0 : pixel < SIZES[1] * (d.size > 1 ? KEEP : 1) ? 1 : 2;
    if (size !== d.size) {
      this.size(i, size);
    }
    return true;
  }

  /** Its shader made ready before anybody is shown, so the first frame with them in it is not late. */
  async warm(gl: WebGLRenderer, camera: Camera, scene: Object3D): Promise<this> { await gl.compileAsync(this.mesh, camera, scene as never); return this; }

  /** Everybody at size `size` (for looking at each: test/people.viewer.ts). */
  sized(size: number): void {
    this.drawn.forEach((_, i) => this.size(i, size));
  }

  private size(i: number, size: number): void {
    const d = this.drawn[i];
    if (!d) return;
    d.size = size;
    d.sizes.forEach((ids, k) => this.mesh.setGeometryIdAt(i * this.groups + k, ids[size]!));
  }

  dispose(): void {
    (this.mesh.material as MeshStandardMaterial).dispose();
    (this.mesh.customDepthMaterial as MeshDepthMaterial | undefined)?.dispose();
    this.mesh.dispose();
    this.bones.dispose();
  }
}

/** A vertex on its owner's bones, for the shaders of the people and of their shadows. */
const SKIN = /* glsl */ `attribute vec4 bones;
attribute vec4 shares;
uniform highp sampler2D peopleBones;
mat4 personBone( int row, float bone ) {
  int x = int( bone + 0.5 ) * 3;
  vec4 a = texelFetch( peopleBones, ivec2( x, row ), 0 ), b = texelFetch( peopleBones, ivec2( x + 1, row ), 0 ), c = texelFetch( peopleBones, ivec2( x + 2, row ), 0 );
  return mat4( a.x, b.x, c.x, 0.0, a.y, b.y, c.y, 0.0, a.z, b.z, c.z, 0.0, a.w, b.w, c.w, 1.0 );
}`;
const POSED = /* glsl */ `int person = int( getIndirectIndex( gl_DrawID ) ) / PEOPLE_GROUPS;
mat4 personSkin = personBone( person, bones.x ) * shares.x;
if ( shares.y > 0.0 ) personSkin += personBone( person, bones.y ) * shares.y;
if ( shares.z > 0.0 ) personSkin += personBone( person, bones.z ) * shares.z;
if ( shares.w > 0.0 ) personSkin += personBone( person, bones.w ) * shares.w;`;

/** The people's one material: skinned from `bones`, each part in its owner's colours, glass and shells reflecting a plain sky. */
function material(model: PeopleModel, bones: { value: DataTexture }): MeshStandardMaterial {
  const out = new MeshStandardMaterial({ map: model.map, normalMap: model.normalMap });
  out.defines = { ...out.defines };
  out.customProgramCacheKey = () => "people";
  out.onBeforeCompile = (shader) => {
    shader.uniforms.peopleBones = bones;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", /* glsl */ `#include <common>
${SKIN}
attribute vec4 look;
varying vec3 vFirst;
varying vec3 vSecond;
varying float vRough;
varying float vCrisp;`)
      .replace("#include <beginnormal_vertex>", /* glsl */ `
${POSED}
vec3 objectNormal = normalize( mat3( personSkin ) * normal );
vFirst = texelFetch( peopleBones, ivec2( ${BONE_TEXELS} + int( look.x + 0.5 ), person ), 0 ).rgb;
vSecond = texelFetch( peopleBones, ivec2( ${BONE_TEXELS} + int( look.y + 0.5 ), person ), 0 ).rgb;
vRough = look.z / 255.0;
vCrisp = look.y == ${COLOURS.indexOf("hair").toFixed(1)} ? 0.0 : 1.0;`)
      .replace("#include <begin_vertex>", /* glsl */ `vec3 atRest = position * ${model.reach.toFixed(3)};
vec4 personHead = texelFetch( peopleBones, ivec2( ${FACE + 1}, person ), 0 );
if ( personHead.w > 0.0 && int( bones.x + 0.5 ) == ${BONES.indexOf("head")} ) {
  // Small differences between faces, over millimetres: in the head's own measures, its eyes 0.084 up and the tip of its nose 0.055.
  vec4 face = texelFetch( peopleBones, ivec2( ${FACE}, person ), 0 ) * shares.x;
  vec3 q = ( atRest - personHead.xyz ) / personHead.w;
  float front = smoothstep( -0.02, 0.06, q.z ), side = sign( q.x ), x = abs( q.x );
  float tip = exp( - q.x * q.x / 0.0003 - ( q.y - 0.056 ) * ( q.y - 0.056 ) / 0.0005 ) * smoothstep( 0.085, 0.102, q.z );
  q.z += 0.0075 * face.x * tip;
  q.x *= 1.0 + 0.30 * face.x * tip;
  float low = 1.0 - smoothstep( 0.0, 0.060, q.y );
  q.x *= 1.0 + 0.085 * face.y * low;
  q.y -= 0.006 * face.y * front * ( 1.0 - smoothstep( -0.01, 0.022, q.y ) );
  float cheek = exp( - ( x - 0.046 ) * ( x - 0.046 ) / 0.0005 - ( q.y - 0.046 ) * ( q.y - 0.046 ) / 0.0006 ) * front;
  q.xz += vec2( side * 0.0052, 0.0030 ) * face.z * cheek;
  q.x *= 1.0 + 0.045 * face.w;
  atRest = personHead.xyz + q * personHead.w;
}
vec3 transformed = ( personSkin * vec4( atRest, 1.0 ) ).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vFirst;\nvarying vec3 vSecond;\nvarying float vRough;\nvarying float vCrisp;")
      .replace("#include <map_fragment>", /* glsl */ `#include <map_fragment>
// Where the second colour goes is the picture's alpha. In skin it fades (brows); on cloth its edge is drawn sharp at any distance.
float personSecond = diffuseColor.a;
if ( vCrisp > 0.5 ) personSecond = saturate( ( personSecond - 0.5 ) / max( fwidth( personSecond ), 0.08 ) + 0.5 );
diffuseColor = vec4( diffuseColor.rgb * mix( vFirst, vSecond, personSecond ), 1.0 );
// The inside of a sleeve, a skirt or a shoe, where the material draws it, is in shade.
if ( ! gl_FrontFacing ) diffuseColor.rgb *= 0.5;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vRough;")
      .replace("#include <normal_fragment_maps>", ShaderChunk.normal_fragment_maps.replace("mapN.xy *= normalScale;", "mapN.xy *= normalScale;\n\tmapN.z = sqrt( saturate( 1.0 - dot( mapN.xy, mapN.xy ) ) );"))
      .replace("#include <aomap_fragment>", /* glsl */ `
vec3 personSee = inverseTransformDirection( reflect( - normalize( vViewPosition ), normal ), viewMatrix );
vec3 personSky = mix( vec3( 0.42, 0.44, 0.46 ), mix( vec3( 0.86, 0.92, 1.0 ), vec3( 0.36, 0.56, 0.86 ), smoothstep( 0.05, 0.7, personSee.y ) ), smoothstep( -0.08, 0.06, personSee.y ) );
float personGloss = gl_FrontFacing ? ( 1.0 - roughnessFactor ) * ( 1.0 - roughnessFactor ) : 0.0;
float personEdge = pow( 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) ), 5.0 );
reflectedLight.indirectSpecular += personSky * ( mix( vec3( 0.04 ), diffuseColor.rgb, 0.55 * smoothstep( 0.8, 0.9, personGloss ) ) + 0.35 * personEdge ) * personGloss;`);
  };
  return hazed(out, "any");
}
