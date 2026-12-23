// The craft stations' models, and the one mesh that draws every station and piece in the office (docs/CRAFTS.md):
// a BatchedMesh, so whatever stands where, it is one draw call with one material over one atlas, and one more for the
// shadows. A piece that grows a stage changes which part of the shared geometry it draws; nothing is built again.
import { BatchedMesh, BufferAttribute, BufferGeometry, Color, Frustum, Matrix4, Mesh, MeshStandardMaterial, ShaderChunk, Sphere, Vector3, Vector4, type BufferAttribute as Attribute, type Camera, type InterleavedBufferAttribute, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { LATHE, onFloor, type Model } from "../crafts.ts";
import type { Desk } from "../spatial.ts";

/** Further than this from the eye (m) a station is drawn by its simple version; nearer than NEAR again in full. */
const FAR = 11;
const NEAR = 10;

/** Where a model lies in the file's buffers: first vertex, vertices, first index, indices; then the same for its simple version. */
type Range = [number, number, number, number, number, number, number, number];

export interface Pack { geometry: BufferGeometry | null; models: Record<string, Range>; reach: number; uv: number; map: Texture; normalMap: Texture }

/** What makers hold in their hands: one geometry a tool and one material for everyone who holds one. */
export interface Tools { material: MeshStandardMaterial; geometry: Map<string, BufferGeometry> }
let tools: Tools | null = null;
export const loadTools = (): Promise<Tools | null> => (tools ? Promise.resolve(tools) : loadCrafts().then(() => tools));

let loading: Promise<Pack | null> | null = null;
/** Fetches the models once while the office is open; null when they did not arrive, and the plain shapes stay. */
export function loadCrafts(): Promise<Pack | null> {
  loading ??= import("three/addons/libs/meshopt_decoder.module.js").then(({ MeshoptDecoder }) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../models/crafts.glb", import.meta.url).href)).then((gltf) => {
    let found: Mesh | null = null;
    gltf.scene.traverse((o) => { if (o instanceof Mesh) found = o; });
    const mesh = found! as Mesh;
    const { models, reach, uv } = mesh.userData as { models: Record<string, Range>; reach: number; uv: number };
    const { map, normalMap } = mesh.material as MeshStandardMaterial;
    map!.anisotropy = 4;
    const pack: Pack = { geometry: mesh.geometry, models, reach, uv, map: map!, normalMap: normalMap! };
    tools = { material: craftMaterial(pack, false), geometry: new Map(Object.entries(models).filter(([name]) => name.startsWith("tool-")).map(([name, r]) => [name, part(pack, r.slice(0, 4))])) };
    return pack;
  }, (error: unknown) => {
    console.error("the craft models did not load", error);
    return null;
  });
  return loading;
}

/** The office has closed: whatever is still held of them goes, and the next one fetches them again (from the browser's cache). */
export function forgetCrafts() {
  loading = null;
  if (!tools) return;
  tools.material.map?.dispose();
  tools.material.normalMap?.dispose();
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

/**
 * A painting as far as it has come, from the finished picture in the atlas: 0 a primed canvas, 1 a charcoal drawing over
 * a thin wash, 2 its upper half laid in with broad dabs, 3 all of it, 4 smaller dabs, 5 finished but for the lower part, 6 done.
 * Each part has its turn a little earlier or later than its neighbour, so the work's edge is ragged like brushwork.
 */
const PAINTING = /* glsl */ `
  vec3 dabs( vec2 at, float across, float lod ) {
    vec2 cell = vec2( across, across * 1.25 );
    vec2 p = at * cell;
    p += 0.33 * vec2( sin( p.y * 2.1 + p.x * 0.7 ), sin( p.x * 1.7 + p.y * 0.9 ) );
    float row = floor( p.y );
    float shift = 0.5 * mod( row, 2.0 );
    vec2 q = ( vec2( floor( p.x + shift ) + 0.5 - shift, row + 0.5 ) ) / cell;
    float stroke = 0.94 + 0.1 * fract( sin( dot( floor( vec2( p.x + shift, row ) ), vec2( 12.99, 78.23 ) ) ) * 43758.5 );
    q = clamp( q, 0.02, 0.98 );
    return textureLod( map, vec2( ( floor( vMapUv.x * 4.0 ) + q.x ) * 0.25, q.y * 0.203125 ), lod ).rgb * stroke;
  }
  float tone( vec2 uv ) { return dot( sqrt( textureLod( map, uv, 1.6 ).rgb ), vec3( 0.3, 0.6, 0.1 ) ); }
  vec3 painting( vec2 uv, float stage, vec3 done, inout float bump ) {
    vec2 at = vec2( fract( uv.x * 4.0 ), uv.y / 0.203125 );
    vec3 primed = vec3( 0.93, 0.91, 0.85 );
    bump *= smoothstep( 2.5, 6.0, stage );
    if ( stage > 5.5 ) return done;
    if ( stage < 0.5 ) return primed;
    vec2 d = vec2( 1.0 / 420.0, 0.0 );
    float line = abs( tone( uv + d.xy ) - tone( uv - d.xy ) ) + abs( tone( uv + d.yx ) - tone( uv - d.yx ) );
    float grain = 0.6 + 0.4 * fract( sin( dot( floor( at * vec2( 260.0, 210.0 ) ), vec2( 12.99, 78.23 ) ) ) * 43758.5 );
    vec3 wash = mix( primed, vec3( 0.72, 0.50, 0.30 ), 0.22 + 0.08 * sin( at.x * 9.0 + 4.0 * sin( at.y * 7.0 ) ) );
    vec3 drawn = mix( wash, vec3( 0.09, 0.08, 0.08 ), smoothstep( 0.05, 0.16, line ) * grain * 0.85 );
    if ( stage < 1.5 ) return drawn;
    float turn = at.y + 0.07 * sin( at.x * 17.0 + 3.0 * sin( at.y * 23.0 ) ) + 0.04 * sin( at.x * 41.0 );
    if ( stage < 2.5 ) return turn < 0.52 ? dabs( at, 11.0, 3.0 ) : drawn;
    if ( stage < 3.5 ) return turn < 0.52 ? dabs( at, 19.0, 2.5 ) : dabs( at, 11.0, 3.0 );
    if ( stage < 4.5 ) return turn < 0.6 ? dabs( at, 44.0, 1.5 ) : dabs( at, 24.0, 2.0 );
    return turn < 0.62 ? done : dabs( at, 44.0, 1.5 );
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
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 stuff;\nvarying vec4 vStuff;\nvarying vec4 vPiece;\nvarying float vPainted;")
      .replace("#include <color_vertex>", /* glsl */ `
        vColor = color;
        vStuff = stuff;
        vPiece = ${batched ? "getBatchingColor( getIndirectIndex( gl_DrawID ) )" : "vec4( 1.0 )"};
        vPainted = 0.0;
        if ( stuff.r > 0.4 && stuff.r < 0.9 ) {
          // A canvas (0.75): which of the pictures side by side it shows, and how far it is painted.
          float shift = floor( vPiece.a / 16.0 ) * 0.25;
          vMapUv.x += shift;
          vNormalMapUv.x += shift;
          vPainted = 1.0 + mod( vPiece.a, 16.0 );
          vStuff.r = 0.0;
        } else if ( stuff.r > 0.9 && vPiece.a > 0.5 ) vStuff.g *= 0.36; // Oiled wood shines.`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vStuff;\nvarying vec4 vPiece;\nvarying float vPainted;")
      .replace("#include <map_pars_fragment>", `#include <map_pars_fragment>\n${PAINTING}`)
      .replace("#include <color_fragment>", /* glsl */ `
        float craftBump = vStuff.a;
        if ( vPainted > 0.5 ) diffuseColor.rgb = painting( vMapUv, vPainted - 1.0, diffuseColor.rgb, craftBump );
        float craftTone = dot( diffuseColor.rgb, vec3( 0.3, 0.6, 0.1 ) );
        diffuseColor.rgb *= vColor.rgb * vColor.rgb * mix( vec3( 1.0 ), vPiece.rgb, vStuff.r );`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp( vStuff.g + ( 0.45 - craftTone ) * 0.18 * vStuff.g, 0.06, 1.0 );")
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
