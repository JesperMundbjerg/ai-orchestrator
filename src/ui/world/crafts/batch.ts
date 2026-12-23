// The craft stations' models, and the one mesh that draws every station and piece in the office (docs/CRAFTS.md):
// a BatchedMesh, so whatever stands where, it is one draw call with one material over one atlas, and one more for the
// shadows. A piece that grows a stage changes which part of the shared geometry it draws; nothing is built again.
import { BatchedMesh, BufferAttribute, BufferGeometry, Color, Matrix4, Mesh, MeshStandardMaterial, ShaderChunk, Vector4, type BufferAttribute as Attribute, type InterleavedBufferAttribute, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { onFloor, type Model } from "../crafts.ts";
import type { Desk } from "../spatial.ts";

/** Further than this from the eye (m) a station is drawn by its simple version; nearer than NEAR again in full. */
const FAR = 11;
const NEAR = 10;

/** Where a model lies in the file's buffers: first vertex, vertices, first index, indices; then the same for its simple version. */
type Range = [number, number, number, number, number, number, number, number];

interface Pack { geometry: BufferGeometry; models: Record<string, Range>; reach: number; map: Texture; normalMap: Texture }

let loading: Promise<Pack | null> | null = null;
/** Fetches the models once; null when they did not arrive, and the plain shapes stay. */
export function loadCrafts(): Promise<Pack | null> {
  loading ??= new GLTFLoader().loadAsync(new URL("../models/crafts.glb", import.meta.url).href).then((gltf) => {
    let found: Mesh | null = null;
    gltf.scene.traverse((o) => { if (o instanceof Mesh) found = o; });
    const mesh = found! as Mesh;
    const { models, reach } = mesh.userData as { models: Record<string, Range>; reach: number };
    const { map, normalMap } = mesh.material as MeshStandardMaterial;
    map!.anisotropy = 4;
    return { geometry: mesh.geometry, models, reach, map: map!, normalMap: normalMap! };
  }, (error: unknown) => {
    console.error("the craft models did not load", error);
    return null;
  });
  return loading;
}

/** One model's part of the file as a geometry of its own, for BatchedMesh to copy in; positions back in metres. */
function part(pack: Pack, [firstVertex, vertices, firstIndex, indices]: number[]): BufferGeometry {
  const out = new BufferGeometry();
  const copy = (name: string, from: Attribute | InterleavedBufferAttribute, array: Float32Array | Int8Array | Uint8Array | Uint16Array, size: number, scale: number, normalized: boolean) => {
    const read = Math.min(from.itemSize, size);
    for (let i = 0; i < vertices!; i++) for (let c = 0; c < read; c++) array[i * size + c] = from.getComponent(firstVertex! + i, c) * scale;
    out.setAttribute(name, new BufferAttribute(array, size, normalized));
  };
  const a = pack.geometry.attributes;
  const n = vertices!;
  copy("position", a.position!, new Float32Array(n * 3), 3, pack.reach, false);
  copy("normal", a.normal!, new Int8Array(n * 4), 4, 127, true);
  copy("uv", a.uv!, new Uint16Array(n * 2), 2, 65535, true);
  copy("color", a.color!, new Uint8Array(n * 4), 4, 255, true);
  copy("stuff", a._stuff!, new Uint8Array(n * 4), 4, 255, true);
  const index = pack.geometry.index!.array.subarray(firstIndex!, firstIndex! + indices!);
  out.setIndex(new BufferAttribute(Uint16Array.from(index, (i) => i - firstVertex!), 1));
  return out;
}

/**
 * The crafts' one material. Each vertex carries its tint (stored as its square root) and how open it is to the light,
 * and its stuff: how far the instance's colour tints it, roughness, metalness and how deep the normal map reads. The world
 * has no environment map, so what shines (glaze, wet clay, steel) reflects a room worked out here: a bright ceiling and windows
 * over a warm floor.
 */
function craftMaterial(pack: Pack): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ map: pack.map, normalMap: pack.normalMap, vertexColors: true });
  material.name = "crafts";
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 stuff;\nvarying vec4 vStuff;\nvarying vec4 vPiece;")
      .replace("#include <color_vertex>", "vColor = color;\nvStuff = stuff;\nvPiece = getBatchingColor( getIndirectIndex( gl_DrawID ) );");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vStuff;\nvarying vec4 vPiece;")
      .replace("#include <color_fragment>", /* glsl */ `
        float craftTone = dot( diffuseColor.rgb, vec3( 0.3, 0.6, 0.1 ) );
        diffuseColor.rgb *= vColor.rgb * vColor.rgb * mix( vec3( 1.0 ), vPiece.rgb, vStuff.r );`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp( vStuff.g + ( 0.45 - craftTone ) * 0.18 * vStuff.g, 0.06, 1.0 );")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vStuff.b;")
      .replace("#include <normal_fragment_maps>", ShaderChunk.normal_fragment_maps.replace("mapN.xy *= normalScale;", "mapN.xy *= normalScale * vStuff.a;"))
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
export interface Standing { id: number; near: number; far: number; x: number; z: number; simple: boolean; model: Model; desk: Desk }

const matrix = new Matrix4();
const color = new Color();
const tint = new Vector4();

export class CraftBatch extends BatchedMesh {
  readonly models: Record<string, Range>;
  readonly standing: Standing[] = [];
  private readonly ids = new Map<string, [near: number, far: number]>();

  constructor(pack: Pack) {
    const ranges = Object.values(pack.models);
    const sum = (a: number, b: number) => ranges.reduce((n, r) => n + r[a]! + r[b]!, 0);
    super(64, sum(1, 5), sum(3, 7), craftMaterial(pack));
    this.name = "crafts";
    this.models = pack.models;
    this.castShadow = this.receiveShadow = true;
    // Opaque and few: sorting them would cost more than it saves.
    this.sortObjects = false;
    // They stand all over the office: each is tested against the view on its own, so the whole is not.
    this.frustumCulled = false;
    this.raycast = () => {};
    for (const [name, r] of Object.entries(pack.models)) this.ids.set(name, [this.addGeometry(part(pack, r.slice(0, 4))), this.addGeometry(part(pack, r.slice(4)))]);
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
    const s: Standing = { id: this.addInstance(near), near, far, x: desk.pos[0], z: desk.pos[1], simple: false, model, desk };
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
    this.setColorAt(s.id, tint.set(color.r, color.g, color.b, 1));
  }

  /** Turned `angle` round its station's middle, as the wheel turns. */
  turn(s: Standing, angle: number) {
    const { desk } = s;
    const [x, z] = onFloor(desk, [0, 0]);
    const yaw = desk.facing + angle, c = Math.cos(yaw), n = Math.sin(yaw), k = desk.scale;
    this.setMatrixAt(s.id, matrix.set(c * k, 0, n * k, x, 0, 1, 0, 0, -n * k, 0, c * k, z, 0, 0, 0, 1));
  }

  /** Which stations are far enough from the eye to be drawn simply. */
  detail(x: number, y: number, z: number) {
    for (const s of this.standing) {
      const d = Math.hypot(s.x - x, y - 1, s.z - z);
      if (s.simple ? d >= NEAR : d <= FAR) continue;
      s.simple = !s.simple;
      this.setGeometryIdAt(s.id, s.simple ? s.far : s.near);
    }
  }

  /** The shadows are always cast by the simple versions. */
  override onBeforeShadow(...args: Parameters<BatchedMesh["onBeforeShadow"]>) {
    for (const s of this.standing) if (!s.simple) this.setGeometryIdAt(s.id, s.far);
    super.onBeforeShadow(...args);
    for (const s of this.standing) if (!s.simple) this.setGeometryIdAt(s.id, s.near);
  }
}
