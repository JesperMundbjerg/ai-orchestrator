// The dive torch (models/torch.glb, scripts/blender/torch.py), drawn with the dive gear it is clamped
// to (diveGearMesh.ts): on the mask's strap, so it follows the head. Each frame it works out how dark
// it is there, whether it burns (torch.ts), and writes where its light starts and points into `deep`,
// which the underwater look reads.
import { AdditiveBlending, Group, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, ShaderMaterial, Vector3, type Object3D, type Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { darknessOf, daylightAt } from "../regions/deep/look/daylight.ts";
import { deep } from "../regions/deep/look/state.ts";
import { WATER } from "../wilds/land.ts";
import type { GearAnimal } from "./diveGearMesh.ts";
import { glowOf, stepTorch, torch as newTorch } from "./torch.ts";

/** The window's own brightness at full power. */
const WINDOW = 9;
const passThrough = () => {};

interface Model { pieces: Map<string, Object3D>; points: Map<string, Vector3>; light: MeshStandardMaterial | null }
let loading: Promise<Model | null> | null = null, loaded: Model | null = null;
/** Fetches the torch once, with the rest of the gear. */
export function loadTorch(env: Texture | null): Promise<Model | null> {
  loading ??= new GLTFLoader().loadAsync(new URL("../models/torch.glb", import.meta.url).href).then((gltf) => {
    const pieces = new Map<string, Object3D>(), points = new Map<string, Vector3>();
    let light: MeshStandardMaterial | null = null;
    gltf.scene.updateMatrixWorld(true);
    for (const node of gltf.scene.children) {
      if (node.name.endsWith("_torch")) pieces.set(node.name, node);
      else points.set(node.name, node.getWorldPosition(new Vector3()));
      node.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        o.raycast = passThrough;
        o.frustumCulled = false;
        if (!(o.material instanceof MeshStandardMaterial)) return;
        o.material.envMap = env;
        if (o.material.name === "torch_light") { light = o.material; light.emissiveIntensity = 0; } else o.material.envMapIntensity = 0.9;
      });
    }
    return loaded = { pieces, points, light };
  }, (error: unknown) => {
    console.error("the dive torch did not load", error);
    return null;
  });
  return loading;
}

export interface TorchDrawing {
  /** In world coordinates, beside the gear. */
  group: Group;
  /** A frame: the mask's matrix this frame (or null while there is none), whether it is fully on, and the step. */
  update(mask: Matrix4 | null, worn: boolean, seconds: number): void;
  dispose(): void;
}

export function torchDrawing(animal: GearAnimal): TorchDrawing {
  const group = new Group();
  group.name = `founder-dive-torch-${animal}`;
  let root: Object3D | null = null, windows: MeshStandardMaterial[] = [];
  const lens = new Vector3(), aim = new Vector3(), at = new Vector3(), to = new Vector3();
  const state = newTorch(deep.torch.presses);

  // The glare: a soft star over the window, only as the torch turns towards the eye.
  const plane = new PlaneGeometry(2, 2);
  const glareMaterial = new ShaderMaterial({
    uniforms: { uAt: { value: at }, uTo: { value: to }, uPower: { value: 0 }, uSize: { value: 0.1 } },
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform vec3 uAt; uniform vec3 uTo; uniform float uSize;
      varying vec2 vAt; varying float vFace;
      void main() {
        vec3 eye = normalize(cameraPosition - uAt);
        vFace = smoothstep(0.1, 1.0, dot(eye, uTo));
        vAt = position.xy;
        vec4 p = viewMatrix * vec4(uAt + eye * 0.03, 1.0);
        p.xy += position.xy * uSize * (0.5 + 2.2 * vFace * vFace);
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uPower;
      varying vec2 vAt; varying float vFace;
      void main() {
        float r = length(vAt); if (r > 1.0) discard;
        float a = exp(-r * r * 26.0) * 2.2 + exp(-r * 5.0) * 0.5 * (1.0 - r);
        gl_FragColor = vec4(vec3(1.0, 0.88, 0.7) * a * uPower * vFace, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const glare = new Mesh(plane, glareMaterial);
  glare.name = "founder-dive-torch-glare";
  glare.frustumCulled = false;
  glare.raycast = passThrough;
  glare.visible = false;
  glare.renderOrder = 70;
  group.add(glare);

  return {
    group,
    update(mask, worn, seconds) {
      if (loaded && !root) {
        const source = loaded.pieces.get(`${animal}_torch`);
        if (source) {
          root = source.clone();
          root.matrixAutoUpdate = false;
          root.visible = false;
          // A window of its own: how brightly it glows is this torch's.
          root.traverse((o) => { if (o instanceof Mesh && o.material === loaded!.light) windows.push(o.material = loaded!.light!.clone()); });
          group.add(root);
          lens.copy(loaded.points.get(`${animal}_torch_lens`) ?? lens);
          aim.copy(loaded.points.get(`${animal}_torch_aim`) ?? aim).sub(lens).normalize();
        }
      }
      if (root) {
        root.visible = mask !== null;
        if (mask) { root.matrix.copy(mask); root.matrixWorldNeedsUpdate = true; }
      }
      if (mask) {
        at.copy(lens).applyMatrix4(mask);
        to.copy(aim).transformDirection(mask);
      }
      const darkness = mask ? darknessOf(daylightAt(at.x, at.y, at.z, WATER)) : 0;
      stepTorch(state, darkness, deep.torch.presses, worn && root !== null, seconds);
      const power = glowOf(state.power);
      deep.darkness = state.dark;
      const t = deep.torch;
      t.power = power;
      t.at.x = at.x; t.at.y = at.y; t.at.z = at.z; t.to.x = to.x; t.to.y = to.y; t.to.z = to.z;
      for (const w of windows) w.emissiveIntensity = power * WINDOW;
      glare.visible = power > 0.002 && mask !== null;
      glareMaterial.uniforms.uPower!.value = power;
      if (mask) glareMaterial.uniforms.uSize!.value = 0.11 * mask.getMaxScaleOnAxis() * (animal === "butterfly" ? 0.5 : 1);
    },
    dispose() {
      plane.dispose(); glareMaterial.dispose();
      for (const w of windows) w.dispose();
      windows = [];
      deep.torch.power = 0;
    },
  };
}
