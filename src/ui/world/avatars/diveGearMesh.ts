// The founder's dive gear, drawn on whichever animal is chosen (Bird.tsx for the eagle,
// avatars/Butterfly.tsx for the butterfly): the mask carried by the head bone, the tank and harness by
// the body bone, the live hose between them and the regulator's bubbles. The model
// (models/divegear.glb, scripts/blender/divegear.py) is fetched the first time the animal nears the
// beach sea's dive site or goes under, and shown once it has arrived (never an empty frame: until
// then nothing is drawn, as above the water). diveGear.ts holds the maths.
//
// Ref-driven: the drawer calls `update` once a frame after posing its bones, with the head's and the
// body's frames (bone · inverse bind: the model's rest coordinates to the world), so nothing lags the
// pose. Nothing is created per frame; the hose's vertices are rewritten in place while it shows.
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, DynamicDrawUsage, EquirectangularReflectionMapping, Group, IcosahedronGeometry,
  InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, SRGBColorSpace, ShaderMaterial, Vector3, type Material, type Object3D, type Texture,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { dive } from "../regions/beach/dive.ts";
import { WATER } from "../wilds/land.ts";
import {
  BUBBLES, EXHALE_S, GEAR_SIZE, HOSE_SEGMENTS, HOSE_SIDES, PER_BREATH, born as newBorn, bubbleAt, carry, exhaleProgress, exhaling, exhaustPush, fit, puffBubble, puffCount, hosePoint, wet, maskFit, rnd, stepWear, tankFit, wantGear, type P3,
} from "./diveGear.ts";
import { deep } from "../regions/deep/look/state.ts";
import { loadTorch, torchDrawing } from "./torchMesh.ts";

export type GearAnimal = "eagle" | "butterfly";

interface Piece { root: Object3D; pivot: Vector3 }
interface Model { pieces: Map<string, Object3D>; points: Map<string, Vector3>; radius: Map<string, number>; glass: Material[]; gear: Material[] }

const passThrough = () => {};
const ZERO = new Matrix4().makeScale(0, 0, 0);

/**
 * The water's light, for the metal and the glass to reflect: a bright window overhead fading through
 * the sea's blue-green to the dark below. The world has no environment map; without one the aluminium
 * and the chrome would read black. Built once, on the first dive, 64 × 32 px.
 */
let waterLight: Texture | null = null;
function waterEnvironment(): Texture | null {
  if (waterLight || typeof document === "undefined") return waterLight;
  const canvas = document.createElement("canvas");
  canvas.width = 64; canvas.height = 32;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const sky = g.createLinearGradient(0, 0, 0, 32);
  // Bright from the surface, grey-green sideways, dark below: tinted only a little, so the aluminium still reads as metal.
  sky.addColorStop(0, "#f4fbfb"); sky.addColorStop(0.18, "#c9e4e2"); sky.addColorStop(0.42, "#7c9c9a");
  sky.addColorStop(0.55, "#4e6a69"); sky.addColorStop(0.75, "#2a3c3c"); sky.addColorStop(1, "#121c1c");
  g.fillStyle = sky; g.fillRect(0, 0, 64, 32);
  const texture = new CanvasTexture(canvas);
  texture.mapping = EquirectangularReflectionMapping;
  texture.colorSpace = SRGBColorSpace;
  waterLight = texture;
  return texture;
}

let loading: Promise<Model | null> | null = null;
let loaded: Model | null = null;
/** Fetches the gear's model once (the first animal to near the sea asks); later calls share it. */
export function loadDiveGear(): Promise<Model | null> {
  loading ??= new GLTFLoader().loadAsync(new URL("../models/divegear.glb", import.meta.url).href).then((gltf) => {
    const pieces = new Map<string, Object3D>(), points = new Map<string, Vector3>(), radius = new Map<string, number>();
    const glass = new Set<Material>(), gear = new Set<Material>();
    const env = waterEnvironment();
    gltf.scene.updateMatrixWorld(true);
    for (const node of gltf.scene.children) {
      if (/_(mask|tank)$/.test(node.name)) pieces.set(node.name, node);
      else {
        points.set(node.name, node.getWorldPosition(new Vector3()));
        const r = (node.userData as { hose_radius?: number }).hose_radius;
        if (typeof r === "number") radius.set(node.name.replace(/_hose_0$/, ""), r);
      }
      node.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        o.raycast = passThrough;
        o.frustumCulled = false;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!(m instanceof MeshStandardMaterial)) continue;
          m.envMap = env;
          if (m.name === "divegear_glass") {
            // Tempered glass: clear, a faint green at its depth, the water's window in its reflection.
            m.transparent = true; m.opacity = 0.2; m.depthWrite = false; m.roughness = 0.04; m.metalness = 0;
            m.envMapIntensity = 1.6;
            glass.add(m);
          } else {
            m.envMapIntensity = 0.9;
            gear.add(m);
          }
        }
      });
    }
    loaded = { pieces, points, radius, glass: [...glass], gear: [...gear] };
    return loaded;
  }, (error: unknown) => {
    console.error("the dive gear model did not load", error);
    return null;
  });
  return loading;
}

const bubbleMaterial = () => new ShaderMaterial({
  // How much light there is for them to catch: all of it in the open, little in the dark.
  uniforms: { uLit: { value: 1 } },
  transparent: true, depthWrite: false, blending: AdditiveBlending,
  vertexShader: /* glsl */ `
    varying float vRim;
    void main() {
      vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vec3 n = normalize(mat3(modelMatrix * instanceMatrix) * position);
      vRim = 1.0 - abs(dot(n, normalize(cameraPosition - world.xyz)));
      gl_Position = projectionMatrix * viewMatrix * world;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uLit;
    varying float vRim;
    void main() {
      float a = 0.1 + pow(vRim, 2.5) * 0.9;
      gl_FragColor = vec4(vec3(0.86, 1.0, 1.0) * a * 0.75 * uLit, 1.0);
      #include <colorspace_fragment>
    }`,
});

export interface DiveGear {
  /** Everything drawn, in world coordinates: put it in the scene (a portal), not under the animal. */
  group: Group;
  /**
   * A frame: `head` and `body` are the bones' frames from the model's rest coordinates to the world
   * (bone matrixWorld · inverse bind), `under` Player's flag, `seconds` this frame's step.
   */
  update(head: Matrix4, body: Matrix4, under: boolean, seconds: number): void;
  /** How far the gear is on (0 to 1), for the jetpack and the checks. */
  readonly worn: number;
  dispose(): void;
}

/** The gear for one animal, built once per drawer; the model's geometry and materials are shared. */
export function diveGear(animal: GearAnimal): DiveGear {
  const group = new Group();
  group.name = `founder-dive-gear-${animal}`;
  let mask: Piece | null = null, tank: Piece | null = null;
  let warmed = false, worn = 0, clock = 0, next = 0, puffs = 0, slot = 0;
  const hosePoints = [new Vector3(), new Vector3(), new Vector3(), new Vector3()] as [Vector3, Vector3, Vector3, Vector3];
  const rest = { hose: [new Vector3(), new Vector3(), new Vector3(), new Vector3()], exhaust: [new Vector3(), new Vector3()] as [Vector3, Vector3], push: [new Vector3(), new Vector3()] as [Vector3, Vector3], radius: 0.005 };
  const m = new Matrix4(), m2 = new Matrix4(), at = new Vector3(), scale = new Vector3(), q = new Quaternion(), one = new Vector3(1, 1, 1);
  const mf = fit(), tf = fit();

  // The live hose: a tube of HOSE_SEGMENTS rings, its vertices rewritten while it shows.
  const rings = HOSE_SEGMENTS + 1, around = HOSE_SIDES + 1;
  const hoseGeometry = new BufferGeometry();
  const positions = new BufferAttribute(new Float32Array(rings * around * 3), 3).setUsage(DynamicDrawUsage);
  const normals = new BufferAttribute(new Float32Array(rings * around * 3), 3).setUsage(DynamicDrawUsage);
  hoseGeometry.setAttribute("position", positions);
  hoseGeometry.setAttribute("normal", normals);
  const index: number[] = [];
  for (let i = 0; i < HOSE_SEGMENTS; i++) for (let k = 0; k < HOSE_SIDES; k++) {
    const a = i * around + k, b = a + around;
    index.push(a, b, a + 1, a + 1, b, b + 1);
  }
  hoseGeometry.setIndex(index);
  const hoseMaterial = new MeshStandardMaterial({ color: "#0b0b0d", roughness: 0.55, metalness: 0 });
  const hose = new Mesh(hoseGeometry, hoseMaterial);
  hose.name = "founder-dive-hose";
  hose.frustumCulled = false;
  hose.raycast = passThrough;
  hose.visible = false;
  group.add(hose);
  const c = { x: 0, y: 0, z: 0 } as P3, n = { x: 0, y: 0, z: 0 } as P3;
  const tangent = new Vector3(), side = new Vector3(), upv = new Vector3(), prev = new Vector3(), point = new Vector3();

  // The bubbles: one instanced draw, each slot a bubble's origin, birth, size and seed.
  const bubbleGeometry = new IcosahedronGeometry(1, 1);
  const bubbles = new InstancedMesh(bubbleGeometry, bubbleMaterial(), BUBBLES);
  bubbles.name = "founder-dive-bubbles";
  bubbles.frustumCulled = false;
  bubbles.raycast = passThrough;
  bubbles.visible = false;
  for (let i = 0; i < BUBBLES; i++) bubbles.setMatrixAt(i, ZERO);
  group.add(bubbles);
  const birth = new Float32Array(BUBBLES).fill(-1e9), origin = new Float32Array(BUBBLES * 3), drift = new Float32Array(BUBBLES * 2), size = new Float32Array(BUBBLES), seed = new Float32Array(BUBBLES);
  const b = { x: 0, y: 0, z: 0, w: 0 }, nb = newBorn();

  // The torch on the mask's strap (torchMesh.ts), worn and taken off with the mask.
  const torch = torchDrawing(animal);
  group.add(torch.group);

  const attach = (model: Model) => {
    const take = (name: string): Piece | null => {
      const source = model.pieces.get(`${animal}_${name}`);
      if (!source) return null;
      const root = source.clone();
      root.matrixAutoUpdate = false;
      root.visible = false;
      group.add(root);
      return { root, pivot: model.points.get(`${animal}_${name}_pivot`)?.clone() ?? new Vector3() };
    };
    mask = take("mask");
    tank = take("tank");
    for (let i = 0; i < 4; i++) rest.hose[i]!.copy(model.points.get(`${animal}_hose_${i}`) ?? rest.hose[i]!);
    for (let i = 0; i < 2; i++) rest.exhaust[i]!.copy(model.points.get(`${animal}_exhaust_${i}`) ?? rest.exhaust[i]!);
    exhaustPush(rest.exhaust, model.points.get(`${animal}_mouthpiece_0`) ?? rest.exhaust[0]!, model.points.get(`${animal}_mouthpiece_1`) ?? rest.exhaust[1]!, rest.push);
    rest.radius = model.radius.get(animal) ?? rest.radius;
  };

  /** A piece's matrix: the bone's frame · moved (tx, ty, tz) · grown `s` about its pivot. */
  const place = (piece: Piece, bone: Matrix4, s: number, tx: number, ty: number, tz: number) => {
    m.makeTranslation(piece.pivot.x + tx, piece.pivot.y + ty, piece.pivot.z + tz);
    m.multiply(m2.makeScale(s, s, s)).multiply(m2.makeTranslation(-piece.pivot.x, -piece.pivot.y, -piece.pivot.z));
    piece.root.matrix.multiplyMatrices(bone, m);
    piece.root.matrixWorldNeedsUpdate = true;
  };

  const drawHose = (radius: number) => {
    const p = positions.array as Float32Array, nn = normals.array as Float32Array;
    prev.set(0, 1, 0);
    for (let i = 0; i < rings; i++) {
      const t = i / HOSE_SEGMENTS;
      hosePoint(hosePoints, t, c);
      hosePoint(hosePoints, Math.min(1, t + 0.01), n);
      tangent.set(n.x - c.x, n.y - c.y, n.z - c.z);
      if (i === HOSE_SEGMENTS) { hosePoint(hosePoints, t - 0.01, n); tangent.set(c.x - n.x, c.y - n.y, c.z - n.z); }
      tangent.normalize();
      // Parallel transport: the ring's "up" carried along from the last ring, so the tube never twists.
      upv.copy(prev).addScaledVector(tangent, -prev.dot(tangent));
      if (upv.lengthSq() < 1e-8) upv.set(1, 0, 0).addScaledVector(tangent, -tangent.x);
      upv.normalize();
      prev.copy(upv);
      side.crossVectors(tangent, upv);
      for (let k = 0; k < around; k++) {
        const a = (k / HOSE_SIDES) * Math.PI * 2, cos = Math.cos(a), sin = Math.sin(a);
        const o = (i * around + k) * 3;
        const nx = upv.x * cos + side.x * sin, ny = upv.y * cos + side.y * sin, nz = upv.z * cos + side.z * sin;
        nn[o] = nx; nn[o + 1] = ny; nn[o + 2] = nz;
        p[o] = c.x + nx * radius; p[o + 1] = c.y + ny * radius; p[o + 2] = c.z + nz * radius;
      }
    }
    positions.needsUpdate = true;
    normals.needsUpdate = true;
  };

  return {
    group,
    get worn() { return worn; },
    update(head, body, under, seconds) {
      const dt = Math.max(0, Math.min(0.25, seconds));
      clock += dt;
      if (!loaded) {
        // Fetch ahead of the dive: nearing the beach sea's dive site, or already under.
        if (!loading && wantGear(under, dive.site, body.elements[12]!, body.elements[14]!)) { void loadDiveGear(); void loadTorch(waterEnvironment()); }
        return;
      }
      if (!mask && !tank) attach(loaded);
      if (!warmed) {
        // Its first frame after arriving: drawn once at no size, so its shaders are ready before a dive.
        warmed = true;
        for (const piece of [mask, tank]) if (piece) { piece.root.matrix.copy(ZERO); piece.root.matrixWorldNeedsUpdate = true; piece.root.visible = true; }
        return;
      }
      worn = stepWear(worn, wet(under, WATER, head.elements[13]!), dt);
      group.userData.worn = worn;
      maskFit(worn, mf);
      tankFit(worn, tf);
      if (mask) { mask.root.visible = mf.shown; if (mf.shown) place(mask, head, mf.scale, 0, 0, -mf.travel * GEAR_SIZE[animal]); }
      if (tank) { tank.root.visible = tf.shown; if (tf.shown) place(tank, body, tf.scale, 0, tf.travel * GEAR_SIZE[animal], 0); }
      torch.update(mask && mf.shown ? mask.root.matrix : null, worn > 0.6, dt);
      hose.visible = mf.shown && tf.shown;
      if (hose.visible && mask && tank) {
        // The hose's ends move with their pieces as they grow and travel; its width with the animal and the ease.
        for (let i = 0; i < 4; i++) hosePoints[i]!.copy(rest.hose[i]!).applyMatrix4(i < 2 ? mask.root.matrix : tank.root.matrix);
        scale.setFromMatrixScale(head);
        drawHose(rest.radius * scale.x * Math.min(mf.scale, tf.scale));
      }
      // Bubbles: while worn under the water, each breath out sends a burst from the exhaust tee's two ports at the mouthpiece
      // (the mask's frame this frame, at the mouth). They are born there in the world and left behind as the animal swims on.
      const water = WATER;
      if (mask && under && worn > 0.6 && exhaling(clock)) {
        if (clock >= next) {
          puffs++;
          next = clock + (EXHALE_S / PER_BREATH) * (0.5 + rnd(puffs + 5));
          scale.setFromMatrixScale(head);
          const progress = exhaleProgress(clock), s = Math.max(0.5, scale.x);
          for (let k = 0; k < 2; k++) {
            carry(mask.root.matrix.elements, rest.exhaust[k]!, point);
            at.copy(rest.push[k]!).transformDirection(mask.root.matrix);
            const pushX = at.x, pushZ = at.z;
            // Each puff: a lead bubble (now and then a big one) and up to two small ones after it, all off this port.
            for (let j = 0, count = puffCount(puffs, k); j < count; j++) {
              puffBubble(puffs, k, j, progress, nb);
              const i = slot = (slot + 1) % BUBBLES;
              birth[i] = clock;
              origin[i * 3] = point.x + nb.dx * s; origin[i * 3 + 1] = point.y + nb.dy * s; origin[i * 3 + 2] = point.z + nb.dz * s;
              size[i] = nb.size * s;
              seed[i] = nb.seed;
              const v = nb.speed * s;
              drift[i * 2] = pushX * v; drift[i * 2 + 1] = pushZ * v;
            }
          }
        }
      } else next = 0;
      let any = false;
      for (let i = 0; i < BUBBLES; i++) {
        bubbleAt(origin[i * 3]!, origin[i * 3 + 1]!, origin[i * 3 + 2]!, size[i]!, seed[i]!, clock - birth[i]!, water, b, drift[i * 2]!, drift[i * 2 + 1]!);
        if (b.w <= 0.0005) { bubbles.setMatrixAt(i, ZERO); continue; }
        any = true;
        bubbles.setMatrixAt(i, m.compose(at.set(b.x, b.y, b.z), q, one.setScalar(b.w)));
      }
      bubbles.visible = any;
      (bubbles.material as ShaderMaterial).uniforms.uLit!.value = 1 - deep.inside * deep.darkness * (0.92 - 0.35 * deep.torch.power);
      if (any) bubbles.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      torch.dispose();
      hoseGeometry.dispose(); hoseMaterial.dispose();
      bubbleGeometry.dispose(); (bubbles.material as Material).dispose(); bubbles.dispose();
    },
  };
}
