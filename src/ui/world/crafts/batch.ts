// The craft stations' models, and the one mesh that draws every station and piece in the office (docs/CRAFTS.md):
// a BatchedMesh, so whatever stands where, it is one draw call with one material over one atlas, and one more for the
// shadows. A piece that grows a stage changes which part of the shared geometry it draws; nothing is built again.
import { BatchedMesh, BufferAttribute, BufferGeometry, Color, Frustum, Matrix4, Mesh, MeshStandardMaterial, ShaderChunk, Sphere, Vector3, Vector4, type BufferAttribute as Attribute, type Camera, type InterleavedBufferAttribute, type Texture, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { LATHE, onFloor, PICTURES, type Model, type PaintingStyle } from "../crafts.ts";
import type { Desk } from "../spatial.ts";

/** Further than this from the eye (m) a station is drawn by its simple version; nearer than NEAR again in full. */
const FAR = 11;
const NEAR = 10;

/** Where a model lies in the file's buffers: first vertex, vertices, first index, indices; then the same for its simple version. */
type Range = [number, number, number, number, number, number, number, number];

export interface Pack { geometry: BufferGeometry | null; models: Record<string, Range>; reach: number; uv: number; map: Texture; normalMap: Texture; pictures: Texture }

/** What makers hold in their hands: one geometry a tool and one material for everyone who holds one. */
export interface Tools { material: MeshStandardMaterial; geometry: Map<string, BufferGeometry> }
let tools: Tools | null = null;
export const loadTools = (): Promise<Tools | null> => (tools ? Promise.resolve(tools) : loadCrafts().then(() => tools));

/** The file as it comes: the models in one mesh, and its material's three images. */
async function read() {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../models/crafts.glb", import.meta.url).href);
  let found: Mesh | null = null;
  gltf.scene.traverse((o) => { if (o instanceof Mesh) found = o; });
  const mesh = found! as Mesh, { map, normalMap, emissiveMap } = mesh.material as MeshStandardMaterial;
  return { mesh, images: [map!, normalMap!, emissiveMap!] as const };
}

let loading: Promise<Pack | null> | null = null;
/** Fetches the models once while the office is open; null when they did not arrive, and the plain shapes stay. */
export function loadCrafts(): Promise<Pack | null> {
  loading ??= read().then(({ mesh, images: [map, normalMap, pictures] }) => {
    const { models, reach, uv } = mesh.userData as { models: Record<string, Range>; reach: number; uv: number };
    map.anisotropy = pictures.anisotropy = 4;
    const pack: Pack = { geometry: mesh.geometry, models, reach, uv, map, normalMap, pictures };
    tools = { material: craftMaterial(pack, false), geometry: new Map(Object.entries(models).filter(([name]) => name.startsWith("tool-")).map(([name, r]) => [name, part(pack, r.slice(0, 4))])) };
    return pack;
  }).catch((error: unknown) => {
    console.error("the craft models did not load", error);
    return null;
  });
  return loading;
}

const texturesOf = (pack: Pack) => [pack.map, pack.normalMap, pack.pictures];

/** Uploads the textures one at a time and lets their decoded images go: only the GPU has them then. */
export async function settleCrafts(pack: Pack, gl: WebGLRenderer): Promise<void> {
  for (const t of texturesOf(pack)) {
    gl.initTexture(t);
    if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
    await new Promise((r) => setTimeout(r, 30));
  }
}

/** The browser lost the GPU's memory: the images are fetched again and uploaded anew. */
export async function restoreCrafts(gl: WebGLRenderer): Promise<void> {
  const mine = loading, pack = await mine;
  if (!pack) return;
  // Until they are back there is nothing to upload.
  for (const t of texturesOf(pack)) t.version = 0;
  try {
    const { images } = await read();
    if (loading !== mine) return;
    texturesOf(pack).forEach((t, i) => { t.source.data = images[i]!.image; t.needsUpdate = true; });
    await settleCrafts(pack, gl);
  } catch (error) {
    console.error("the crafts' textures did not load again", error);
  }
}

/** The office has closed: whatever is still held of them goes, and the next one fetches them again (from the browser's cache). */
export function forgetCrafts() {
  void loading?.then((pack) => { for (const t of pack ? texturesOf(pack) : []) t.dispose(); });
  loading = null;
  if (!tools) return;
  tools.material.dispose();
  for (const geometry of tools.geometry.values()) geometry.dispose();
  tools = null;
}

/** One model's part of the file as a geometry of its own, for BatchedMesh to copy in; positions back in metres. */
function part(pack: Pack, [firstVertex, vertices, firstIndex, indices]: number[]): BufferGeometry {
  const out = new BufferGeometry();
  const copy = (name: string, from: Attribute | InterleavedBufferAttribute, array: Float32Array | Int8Array | Uint8Array | Uint16Array, size: number, scale: number, normalized: boolean) => {
    const read = Math.min(from.itemSize, size);
    for (let i = 0; i < vertices!; i++) for (let c = 0; c < read; c++) array[i * size + c] = from.getComponent(firstVertex! + i, c) * scale;
    out.setAttribute(name, new BufferAttribute(array, size, normalized));
  };
  const { attributes: a, index: all } = pack.geometry!;
  const n = vertices!;
  copy("position", a.position!, new Float32Array(n * 3), 3, pack.reach, false);
  copy("normal", a.normal!, new Int8Array(n * 4), 4, 127 * 2, true);
  copy("uv", a.uv!, new Uint16Array(n * 2), 2, 65535 * pack.uv, true);
  copy("color", a.color!, new Uint8Array(n * 4), 4, 255, true);
  copy("stuff", a._stuff!, new Uint8Array(n * 4), 4, 255, true);
  const index = all!.array.subarray(firstIndex!, firstIndex! + indices!);
  out.setIndex(new BufferAttribute(Uint16Array.from(index, (i) => i - firstVertex!), 1));
  return out;
}

const STYLES: PaintingStyle[] = ["oil", "abstract", "flat", "wash", "master"];

/**
 * A painting as far as it has come, from the finished picture on its sheet: 0 the bare canvas, 6 done. In between each style
 * grows its own way. Oil: a charcoal drawing, then dabs from the top down, broad ones and smaller. Abstract: a coloured
 * ground, then the whole of it at once, ever more definite. Flat: a pencil outline, then colour by colour, the lightest
 * first and the black last. Wash: faint pencil on paper, then the pale washes and darker over them. Master: a drawing on a brown
 * ground, the whole in browns, and the colours glazed over it.
 */
const PAINTING = /* glsl */ `
  uniform sampler2D pictures;
  const int STYLE[ ${PICTURES.length} ] = int[]( ${PICTURES.map((p) => STYLES.indexOf(p.style)).join(", ")} );
  vec2 pictureAt( vec2 cell, vec2 at, float pad ) { return ( cell + clamp( at, pad, 1.0 - pad ) ) * 0.25; }
  vec3 seen( vec2 cell, vec2 at, float lod ) { return textureLod( pictures, pictureAt( cell, at, 0.5 * exp2( min( lod, 7.0 ) ) / 256.0 ), lod ).rgb; }
  float tone( vec3 c ) { return dot( sqrt( c ), vec3( 0.3, 0.6, 0.1 ) ); }
  float speck( vec2 p ) { return fract( sin( dot( floor( p ), vec2( 12.99, 78.23 ) ) ) * 43758.5 ); }
  vec3 dabs( vec2 cell, vec2 at, float across, float lod ) {
    vec2 n = vec2( across, across * 1.25 );
    vec2 p = at * n;
    p += 0.33 * vec2( sin( p.y * 2.1 + p.x * 0.7 ), sin( p.x * 1.7 + p.y * 0.9 ) );
    float row = floor( p.y ), shift = 0.5 * mod( row, 2.0 );
    vec2 q = vec2( floor( p.x + shift ) + 0.5 - shift, row + 0.5 ) / n;
    return seen( cell, q, lod ) * ( 0.94 + 0.1 * speck( vec2( p.x + shift, row ) ) );
  }
  /** How much of a drawn line runs here: where the picture's tone changes. */
  float drawnLine( vec2 cell, vec2 at, float wide, float lod ) {
    vec2 d = vec2( wide, 0.0 );
    return abs( tone( seen( cell, at + d.xy, lod ) ) - tone( seen( cell, at - d.xy, lod ) ) ) + abs( tone( seen( cell, at + d.yx, lod ) ) - tone( seen( cell, at - d.yx, lod ) ) );
  }
  vec3 painting( vec2 at, float shown, float relief, inout float bump, inout float sheen ) {
    float picture = floor( shown / 16.0 ), stage = shown - picture * 16.0;
    vec2 cell = vec2( mod( picture, 4.0 ), floor( picture * 0.25 ) );
    int style = STYLE[ int( picture ) ];
    vec2 dx = dFdx( at ), dy = dFdy( at );
    float pad = min( 0.06, 128.0 * max( length( dx ), length( dy ) ) / 256.0 + 0.002 );
    // Finished: the strokes' own light and dark add what 256 pixels cannot hold.
    vec3 done = textureGrad( pictures, pictureAt( cell, at, pad ), dx * 0.25, dy * 0.25 ).rgb;
    float thick = style == 2 ? 0.12 : style == 3 ? 0.18 : style == 4 ? 0.35 : 1.0;
    done *= 1.0 + ( relief - 0.8 ) * 0.7 * thick;
    vec3 primed = vec3( 0.93, 0.91, 0.85 );
    bump *= thick * smoothstep( 1.5, 5.0, stage );
    sheen = style == 4 ? 0.62 : style == 3 ? 1.5 : 1.0;
    if ( stage > 5.5 ) return done;
    if ( stage < 0.5 ) return primed;
    float ragged = 0.07 * sin( at.x * 17.0 + 3.0 * sin( at.y * 23.0 ) ) + 0.04 * sin( at.x * 41.0 );
    float grain = 0.6 + 0.4 * speck( at * vec2( 260.0, 210.0 ) );
    if ( style == 0 ) {
      vec3 wash = mix( primed, vec3( 0.72, 0.50, 0.30 ), 0.22 + 0.08 * sin( at.x * 9.0 + 4.0 * sin( at.y * 7.0 ) ) );
      vec3 drawn = mix( wash, vec3( 0.09, 0.08, 0.08 ), smoothstep( 0.05, 0.15, drawnLine( cell, at, 0.007, 2.5 ) ) * grain * 0.8 );
      if ( stage < 1.5 ) return drawn;
      float turn = at.y + ragged;
      if ( stage < 2.5 ) return turn < 0.52 ? dabs( cell, at, 11.0, 3.0 ) : drawn;
      if ( stage < 3.5 ) return turn < 0.52 ? dabs( cell, at, 19.0, 2.5 ) : dabs( cell, at, 11.0, 3.0 );
      if ( stage < 4.5 ) return turn < 0.6 ? dabs( cell, at, 44.0, 1.5 ) : dabs( cell, at, 24.0, 2.0 );
      return turn < 0.62 ? done : dabs( cell, at, 44.0, 1.5 );
    }
    if ( style == 1 ) {
      vec3 ground = seen( cell, vec2( 0.5 ), 8.0 ) * ( 0.85 + 0.3 * relief );
      if ( stage < 1.5 ) return mix( ground, vec3( 0.93, 0.88, 0.76 ), smoothstep( 0.10, 0.24, drawnLine( cell, at, 0.007, 2.6 ) ) * grain * 0.75 );
      // Its masses, each a sweep of a wide brush, more of them a stage.
      vec2 sweep = vec2( at.x + at.y * 0.35, at.y - at.x * 0.2 );
      float order = speck( sweep * vec2( 3.0, 11.0 ) + 3.0 );
      if ( stage < 2.5 ) return order < 0.55 ? dabs( cell, at, 7.0, 3.5 ) : ground;
      if ( stage < 3.5 ) return order < 0.55 ? dabs( cell, at, 14.0, 2.5 ) : dabs( cell, at, 7.0, 3.5 );
      if ( stage < 4.5 ) return dabs( cell, at, 26.0, 1.8 );
      return order < 0.55 ? done : dabs( cell, at, 26.0, 1.8 );
    }
    if ( style == 2 ) {
      vec3 drawn = mix( primed, vec3( 0.20, 0.27, 0.42 ), smoothstep( 0.07, 0.16, drawnLine( cell, at, 0.004, 0.5 ) ) * 0.75 );
      float light = tone( seen( cell, at, 0.0 ) );
      float reached = stage < 1.5 ? 2.0 : stage < 2.5 ? 0.7 : stage < 3.5 ? 0.5 : stage < 4.5 ? 0.26 : 0.12;
      return light > reached ? done : drawn;
    }
    if ( style == 3 ) {
      vec3 paper = vec3( 0.88, 0.84, 0.74 );
      vec3 drawn = paper * ( 1.0 - 0.35 * smoothstep( 0.10, 0.3, drawnLine( cell, at, 0.004, 1.2 ) ) * grain );
      if ( stage < 1.5 ) return drawn;
      // No wash yet darker than this; still wet, the first ones have run a little.
      float deepest = stage < 2.5 ? 0.78 : stage < 3.5 ? 0.62 : stage < 4.5 ? 0.44 : 0.27;
      vec3 c = seen( cell, at + 0.004 * ragged, max( 0.0, 3.4 - stage * 0.7 ) );
      float light = tone( c ), lift = max( light, deepest ) / max( light, 0.05 );
      return min( mix( c * lift * lift, vec3( deepest * deepest ) * vec3( 1.02, 1.0, 0.97 ), light < deepest ? 0.35 : 0.0 ), paper ) * mix( drawn / paper, vec3( 1.0 ), stage * 0.18 );
    }
    vec3 brown = vec3( 0.30, 0.17, 0.08 ) * ( 0.8 + 0.35 * relief );
    if ( stage < 1.5 ) return mix( brown, vec3( 0.03, 0.02, 0.01 ), smoothstep( 0.05, 0.18, drawnLine( cell, at, 0.005, 1.8 ) ) * grain * 0.9 );
    float soft = stage < 2.5 ? 3.0 : stage < 3.5 ? 1.5 : 1.0;
    vec3 c = seen( cell, at, soft );
    float light = tone( c );
    vec3 browns = mix( vec3( 0.035, 0.02, 0.012 ), vec3( 0.80, 0.62, 0.38 ), light * light * 1.15 );
    if ( stage < 3.5 ) return browns;
    if ( stage < 4.5 ) return mix( browns, c, 0.45 );
    return mix( mix( browns, c, 0.45 ), done, smoothstep( 0.05, -0.05, at.y + ragged - 0.6 ) );
  }
`;

/**
 * The crafts' one material. Each vertex carries its tint (stored as its square root) and how open it is to the light,
 * and its stuff: how far the instance's colour tints it, roughness, metalness and how deep the normal map reads. The world
 * has no environment map, so what shines (glaze, wet clay, steel) reflects a room worked out here: a bright ceiling and windows
 * over a warm floor.
 */
function craftMaterial(pack: Pack, batched: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ map: pack.map, normalMap: pack.normalMap, vertexColors: true });
  material.name = "crafts";
  material.customProgramCacheKey = () => `crafts-${batched}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.pictures = { value: pack.pictures };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 stuff;\nvarying vec4 vStuff;\nvarying vec4 vPiece;\nvarying vec2 vPainted;\nvarying vec2 vOnCanvas;")
      .replace("#include <color_vertex>", /* glsl */ `
        vColor = color;
        vStuff = stuff;
        vPiece = ${batched ? "getBatchingColor( getIndirectIndex( gl_DrawID ) )" : "vec4( 1.0 )"};
        // A canvas (0.75) shows a picture, so far painted; its place in the atlas is only the paint's relief.
        vPainted = vec2( 0.0 );
        vOnCanvas = vec2( uv.x, uv.y / 0.203125 );
        if ( stuff.r > 0.4 && stuff.r < 0.9 ) {
          vPainted = vec2( 1.0, vPiece.a );
          vStuff.r = 0.0;
        } else if ( stuff.r > 0.9 && vPiece.a > 0.5 ) vStuff.g *= 0.36; // Oiled wood shines.`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vStuff;\nvarying vec4 vPiece;\nvarying vec2 vPainted;\nvarying vec2 vOnCanvas;")
      .replace("#include <map_pars_fragment>", `#include <map_pars_fragment>\n${PAINTING}`)
      .replace("#include <color_fragment>", /* glsl */ `
        float craftBump = vStuff.a;
        float craftSheen = 1.0;
        if ( vPainted.x > 0.5 ) diffuseColor.rgb = painting( vOnCanvas, floor( vPainted.y + 0.5 ), sqrt( diffuseColor.r ), craftBump, craftSheen );
        float craftTone = dot( diffuseColor.rgb, vec3( 0.3, 0.6, 0.1 ) );
        diffuseColor.rgb *= vColor.rgb * vColor.rgb * mix( vec3( 1.0 ), vPiece.rgb, vStuff.r );`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp( ( vStuff.g + ( 0.45 - craftTone ) * 0.18 * vStuff.g ) * craftSheen, 0.06, 1.0 );")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vStuff.b;")
      .replace("#include <normal_fragment_maps>", ShaderChunk.normal_fragment_maps.replace("mapN.xy *= normalScale;", "mapN.xy *= normalScale * craftBump;"))
      .replace("#include <aomap_fragment>", /* glsl */ `
        float craftOpen = mix( 0.3, 1.0, vColor.a );
        reflectedLight.indirectDiffuse *= craftOpen;
        reflectedLight.directDiffuse *= mix( 1.0, craftOpen, 0.35 );
        vec3 craftSee = inverseTransformDirection( reflect( - normalize( vViewPosition ), normal ), viewMatrix );
        float craftWindow = smoothstep( 0.05, 0.3, craftSee.y ) * ( 0.55 + 0.45 * smoothstep( -0.2, 0.2, sin( atan( craftSee.z, craftSee.x ) * 5.0 ) ) );
        vec3 craftRoom = mix( vec3( 0.2, 0.18, 0.16 ), vec3( 0.95, 1.0, 1.05 ), craftWindow );
        float craftGrazing = pow( 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) ), 5.0 );
        float craftGloss = ( 1.0 - roughnessFactor ) * ( 1.0 - roughnessFactor );
        reflectedLight.indirectSpecular += craftRoom * ( mix( vec3( 0.04 ), diffuseColor.rgb, metalnessFactor ) + 0.5 * craftGrazing ) * craftGloss * craftOpen;`);
  };
  return material;
}

/** Something standing on a station, drawn by the batch. */
export interface Standing { id: number; near: number; far: number; x: number; z: number; simple: boolean; visible: boolean; model: Model; desk: Desk }

const matrix = new Matrix4();
const color = new Color();
const tint = new Vector4();
const frustum = new Frustum();
/** Round a station, a lead's too, and what stands on it. */
const sphere = new Sphere(new Vector3(), 1.5);

export class CraftBatch extends BatchedMesh {
  readonly models: Record<string, Range>;
  readonly standing: Standing[] = [];
  /** The view look() last sorted them by. */
  private readonly seen = new Matrix4();
  private casting = false;
  private readonly ids = new Map<string, [near: number, far: number]>();

  constructor(pack: Pack) {
    const drawn = Object.entries(pack.models).filter(([name]) => !name.startsWith("tool-")), ranges = drawn.map(([, r]) => r);
    const sum = (a: number, b: number) => ranges.reduce((n, r) => n + r[a]! + r[b]!, 0);
    super(64, sum(1, 5), sum(3, 7), craftMaterial(pack, true));
    this.name = "crafts";
    this.models = pack.models;
    this.castShadow = this.receiveShadow = true;
    // Opaque and few: sorting them would cost more than it saves.
    this.sortObjects = false;
    // They stand all over the office: look() tests each against the view, and only when the view has moved.
    this.frustumCulled = this.perObjectFrustumCulled = false;
    this.raycast = () => {};
    for (const [name, r] of drawn) this.ids.set(name, [this.addGeometry(part(pack, r.slice(0, 4))), this.addGeometry(part(pack, r.slice(4)))]);
    // They are all in this mesh's own buffers now.
    pack.geometry = null;
  }

  /** Takes everything off the stations. */
  clearStations() {
    for (const s of this.standing) this.deleteInstance(s.id);
    this.standing.length = 0;
  }

  /** Stands a model on a station. */
  stand(model: Model, desk: Desk): Standing {
    if (this.instanceCount >= this.maxInstanceCount) this.setInstanceCount(this.maxInstanceCount * 2);
    const [near, far] = this.ids.get(model.name)!;
    const s: Standing = { id: this.addInstance(near), near, far, x: desk.pos[0], z: desk.pos[1], simple: false, visible: true, model, desk };
    this.seen.elements[15] = NaN;
    this.standing.push(s);
    this.turn(s, 0);
    this.paint(s);
    return s;
  }

  /** Another model in its place: the piece has grown a stage. */
  become(s: Standing, model: Model) {
    [s.near, s.far] = this.ids.get(model.name)!;
    s.model = model;
    this.setGeometryIdAt(s.id, s.simple ? s.far : s.near);
    this.paint(s);
  }

  private paint(s: Standing) {
    color.set(s.model.tint ?? "#ffffff");
    this.setColorAt(s.id, tint.set(color.r, color.g, color.b, s.model.oiled ? 1 : (s.model.variant ?? 0) * 16 + (s.model.stage ?? 0)));
  }

  /** Turned `angle` round its station's middle, as the potter's wheel turns, or round the lathe's line. */
  turn(s: Standing, angle: number) {
    const { desk } = s;
    const [x, z] = onFloor(desk, [0, 0]);
    const k = desk.scale;
    if (s.model.turns === "lathe") {
      // Turned about x at the lathe's height and depth, then stood on the floor as the station is.
      const c = Math.cos(desk.facing) * k, n = Math.sin(desk.facing) * k, C = Math.cos(angle), S = Math.sin(angle);
      const up = LATHE.y * (1 - C) + LATHE.z * S, away = LATHE.z * (1 - C) - LATHE.y * S;
      this.setMatrixAt(s.id, matrix.set(c, n * S, n * C, x + n * away, 0, C, -S, up, -n, c * S, c * C, z + c * away, 0, 0, 0, 1));
      return;
    }
    const yaw = desk.facing + angle, c = Math.cos(yaw), n = Math.sin(yaw);
    this.setMatrixAt(s.id, matrix.set(c * k, 0, n * k, x, 0, 1, 0, 0, -n * k, 0, c * k, z, 0, 0, 0, 1));
  }

  /** What this view shows of them, and which are far enough from the eye to be drawn simply; nothing to do while it stays put. */
  private look(camera: Camera) {
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (matrix.equals(this.seen)) return;
    this.seen.copy(matrix);
    frustum.setFromProjectionMatrix(matrix);
    const eye = camera.matrixWorld.elements;
    for (const s of this.standing) {
      sphere.center.set(s.x, 0.9, s.z);
      const visible = frustum.intersectsSphere(sphere);
      if (visible !== s.visible) this.setVisibleAt(s.id, (s.visible = visible));
      const d = Math.hypot(s.x - eye[12]!, 1 - eye[13]!, s.z - eye[14]!);
      if (s.simple ? d >= NEAR : d <= FAR) continue;
      s.simple = !s.simple;
      this.setGeometryIdAt(s.id, s.simple ? s.far : s.near);
    }
  }

  override onBeforeRender(...args: Parameters<BatchedMesh["onBeforeRender"]>) {
    if (!this.casting) this.look(args[2]);
    super.onBeforeRender(...args);
  }

  /** Everything casts its shadow, in view or not, and always as its simple version. */
  override onBeforeShadow(...args: Parameters<BatchedMesh["onBeforeShadow"]>) {
    this.casting = true;
    for (const s of this.standing) {
      if (!s.simple) this.setGeometryIdAt(s.id, s.far);
      if (!s.visible) this.setVisibleAt(s.id, true);
    }
    super.onBeforeShadow(...args);
    for (const s of this.standing) {
      if (!s.simple) this.setGeometryIdAt(s.id, s.near);
      if (!s.visible) this.setVisibleAt(s.id, false);
    }
    this.casting = false;
  }
}
