import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { BufferGeometry, Group, type Camera, InstancedBufferAttribute, InstancedMesh, Mesh, MeshStandardMaterial, Object3D, type PerspectiveCamera, PlaneGeometry, Vector3 } from "three";
import type { Rect } from "../building.ts";
import { MAX_ANIMALS, fade, lodOf, populate, stepAnimals, type Animal, type Species } from "./animals.ts";
import { CHUNK, MAX_CHUNKS, Stream, WATER, away, ground, type Chunk, type Kind } from "./land.ts";
import { animalMaterial, creature, scenery } from "./shapes.tsx";
import { gaitPose } from "./gait.ts";
import { Herd, OnDemand, loadHerd, warm } from "./herd.ts";
import { Aviary } from "./avianWilds.ts";
import { hazed } from "./haze.ts";
import { chunkIndex, showSurface, terrainMaterial } from "./terrain.ts";
import { Forest } from "../flora/forest.ts";
import { loadFlora } from "../flora/model.ts";
import { viewOf } from "../flora/stand.ts";
import { WORLD } from "../regions/index.ts";
import { DRAWINGS } from "../regions/draw.ts";
import { cost } from "../regions/cost.ts";
import { eye as deepEye } from "../regions/deep/route.ts";
import { deep } from "../regions/deep/look/state.ts";

const KINDS: Kind[] = ["pine", "oak", "rock", "grass", "shore"];
const SPECIES: Species[] = ["deer", "rabbit", "duck", "bird"];
interface Drawing {
  root: Group;
  stream: Stream;
  slots: Map<string, Mesh>;
  free: Mesh[];
  /** The low-poly trees, rocks and grass, standing in until the forest is there; none after. */
  plants: Map<string, InstancedMesh>;
  /** Everything that grows and lies outside (models/flora.glb), once loaded. */
  forest: Forest | null;
  life: Map<Species, InstancedMesh>;
  water: InstancedMesh;
  dirty: boolean;
  animals: Animal[];
  animalX: number;
  animalZ: number;
  animalElapsed: number;
  lastView: number[];
  pump: () => void;
  /** The red deer (models/deer.glb), here while they may be seen (wantModels); until loaded, the low-poly deer stand in. */
  deer: OnDemand<Herd>;
  /** The rabbits (models/rabbit.glb, furred), likewise, with the low-poly rabbit standing in. */
  rabbit: OnDemand<Herd>;
  /** The mallards and the woodland birds (avianWilds.ts), likewise. */
  aviary: Aviary;
  birdElapsed: number;
}
/** Deer nearer than this draw the near model; further, the far one (held across lodOf's band). */
export const HERD_NEAR = 22;
/** Rabbits nearer than this draw the near model with its fur shells, the nearest RABBITS_NEAR_MOST of them. */
export const RABBIT_NEAR = 20, RABBITS_NEAR_MOST = 4;

/** Indoors, an animal this far round from where the view looks (cosine, on the ground) may be about to be seen: well past any screen's edge, so that by the time the view has turned to it (the flight to the front door takes 1.1 s) its model is in. */
const ABOUT_TO_SEE = Math.cos((120 * Math.PI) / 180);
const facing = new Vector3();
/**
 * Asks for the animals' models when they are about to be seen, never at the office's opening: outside,
 * the deer, the rabbits and the small birds, which live everywhere, and the ducks once one is among the animals
 * (some 30 m off, a few pixels, while its stand-in draws);
 * indoors, only a kind that has one out there the way the view looks (through a window or the door).
 */
function wantModels(d: Drawing, camera: Camera, office: Rect, now: number): void {
  const { x, z } = camera.position;
  const want = (kind: Animal["kind"]) => {
    if (kind === "deer" || kind === "rabbit") d[kind].want(now);
    else if (kind === "duck" || kind === "bird") d.aviary.want(kind, now);
  };
  if (away(office, x, z) > 0) {
    want("deer"); want("rabbit"); want("bird");
    if (d.animals.some((a) => a.kind === "duck")) want("duck");
  } else {
    camera.getWorldDirection(facing).setY(0).normalize();
    for (const a of d.animals) if ((a.x - x) * facing.x + (a.z - z) * facing.z > ABOUT_TO_SEE * Math.hypot(a.x - x, a.z - z)) want(a.kind);
  }
  d.deer.rest(now); d.rabbit.rest(now); d.aviary.rest(now);
}

/** Fixed GPU pools; one worker request in flight; all terrain slots reused, never accumulated. */
export function Wilds({ office }: { office: Rect }) {
  const { scene, camera, gl } = useThree();
  const drawing = useRef<Drawing | null>(null);
  const matrix = useRef(new Object3D());
  const frameStart = useRef(0);
  const work = useRef({ rebuildMs: 0, installMs: 0, swaps: 0 });
  const size = JSON.stringify(office);
  useEffect(() => {
    const root = new Group();
    root.name = "Wilds — bounded landscape";
    scene.add(root);
    const geometries: BufferGeometry[] = [];
    // The stand-in plants: the mountain's haze on high ground, and handed over to the far massif past 124 m.
    const material = hazed(new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 }), "near");
    const land = terrainMaterial("near"), index = chunkIndex();
    const waterMaterial = new MeshStandardMaterial({ color: "#659da7", roughness: 1 });
    const free: Mesh[] = [];
    for (let i = 0; i < MAX_CHUNKS; i++) {
      const g = new BufferGeometry();
      const mesh = new Mesh(g, land);
      mesh.visible = false;
      root.add(mesh); free.push(mesh); geometries.push(g);
    }
    const plants = new Map<string, InstancedMesh>();
    for (const lod of [0, 1] as const) for (const kind of KINDS) {
      if (lod === 1 && (kind === "grass" || kind === "shore")) continue;
      const g = scenery(kind, lod);
      // Only nine near / sixteen mid chunks. A generous fixed capacity per batch.
      const mesh = new InstancedMesh(g, material, (lod === 0 ? 9 : 16) * 80);
      mesh.count = 0; mesh.frustumCulled = false;
      plants.set(`${lod}:${kind}`, mesh); root.add(mesh); geometries.push(g);
    }
    const life = new Map<Species, InstancedMesh>();
    const lifeMaterial = animalMaterial();
    for (const kind of SPECIES) {
      const g = creature(kind);
      g.setAttribute('instanceGait', new InstancedBufferAttribute(new Float32Array(MAX_ANIMALS * 2), 2));
      const mesh = new InstancedMesh(g, lifeMaterial, MAX_ANIMALS);
      mesh.count = 0; mesh.frustumCulled = false;
      life.set(kind, mesh); root.add(mesh); geometries.push(g);
    }
    const waterGeometry = new PlaneGeometry(CHUNK, CHUNK).rotateX(-Math.PI / 2);
    const water = new InstancedMesh(waterGeometry, waterMaterial, MAX_CHUNKS);
    water.count = 0; water.frustumCulled = false;
    root.add(water); geometries.push(waterGeometry);
    const stream = new Stream();
    // A model just in is drawn at once, also while the view is still.
    const redraw = () => { d.lastView = []; };
    const d: Drawing = {
      root, stream, slots: new Map(), free, plants, forest: null, life, water, dirty: true, animals: [], animalX: Infinity, animalZ: Infinity, animalElapsed: 0, lastView: [], pump: () => {},
      deer: new OnDemand("the deer model", async () => warm(new Herd(await loadHerd("deer", new URL("../models/deer.glb", import.meta.url).href), MAX_ANIMALS, root), gl, camera, scene), redraw),
      rabbit: new OnDemand("the rabbit model", async () => warm(new Herd(await loadHerd("rabbit", new URL("../models/rabbit.glb", import.meta.url).href), [RABBITS_NEAR_MOST, MAX_ANIMALS], root), gl, camera, scene), redraw),
      aviary: new Aviary(root, office, () => stream.chunks.values(), (flock) => warm(flock, gl, camera, scene), redraw), birdElapsed: 0,
    };
    drawing.current = d;
    const restored = () => { d.deer.reload(); d.rabbit.reload(); d.aviary.reload(); };
    gl.domElement.addEventListener("webglcontextrestored", restored);
    let stopped = false, busy = false;
    // The flora loads beside the land, readied before it is shown; then the stand-ins and their buffers go.
    loadFlora(gl).then((model) => stopped || !model ? null : new Forest(model, root, (x, z) => ground(x, z, office)).warm(gl, camera, scene)).then((forest) => {
      if (!forest || stopped) { forest?.dispose(); return; }
      d.forest = forest;
      for (const mesh of plants.values()) { root.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
      plants.clear();
      d.dirty = true;
    }, (error: unknown) => console.error("the flora model did not load; the low-poly plants stay", error));
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    d.pump = () => {
      if (busy || stopped || document.visibilityState !== "visible") return;
      const next = stream.next();
      if (!next) return;
      busy = true;
      worker.postMessage({ x: next.x, z: next.z, office });
    };
    worker.onmessage = ({ data }: MessageEvent<Chunk>) => {
      busy = false;
      if (stopped) return;
      // A teleport may have invalidated this request. Do not install or cache stale results.
      const installStart = performance.now();
      if (stream.accept(data)) {
        const mesh = d.free.pop()!;
        showSurface(mesh.geometry, data, index);
        mesh.position.set(data.x * CHUNK, 0, data.z * CHUNK);
        mesh.visible = true;
        d.slots.set(data.key, mesh);
        d.dirty = true;
      }
      work.current.installMs += performance.now() - installStart;
      // A worker message is itself a task-sized slice. No render-rate promotion during loading.
      d.pump();
    };
    worker.onerror = (e) => { console.error("Wilds generation worker failed", e.message); busy = true; };
    return () => {
      stopped = true; worker.terminate(); drawing.current = null;
      gl.domElement.removeEventListener("webglcontextrestored", restored);
      d.deer.dispose(); d.rabbit.dispose(); d.aviary.dispose(); d.forest?.dispose();
      scene.remove(root);
      for (const mesh of [...plants.values(), ...life.values(), water]) mesh.dispose();
      geometries.forEach((g) => g.dispose()); material.dispose(); land.dispose(); waterMaterial.dispose(); lifeMaterial.dispose();
    };
  }, [scene, size, gl, camera]);

  useFrame((_, dt) => {
    frameStart.current = performance.now();
    if (document.visibilityState !== "visible") return;
    const d = drawing.current;
    if (!d) return;
    const { x, z } = camera.position;
    if (d.stream.move(x, z)) {
      work.current.swaps++;
      for (const [key, mesh] of d.slots) if (!d.stream.chunks.has(key)) {
        mesh.visible = false; d.free.push(mesh); d.slots.delete(key);
      }
      d.dirty = true;
    }
    d.pump();
    const o = matrix.current;
    if (d.dirty) {
      const rebuildStart = performance.now();
      for (const mesh of d.plants.values()) mesh.count = 0;
      d.water.count = 0;
      for (const w of d.stream.desired) {
        const chunk = d.stream.chunks.get(w.key);
        if (!chunk) continue;
        if (chunk.wet) {
          o.position.set((w.x + 0.5) * CHUNK, WATER, (w.z + 0.5) * CHUNK); o.rotation.set(0, 0, 0); o.scale.setScalar(1); o.updateMatrix();
          d.water.setMatrixAt(d.water.count++, o.matrix);
        }
        if (d.forest || w.lod === 2) continue;
        for (const p of chunk.places) {
          const mesh = d.plants.get(`${w.lod}:${p.kind}`);
          if (!mesh) continue;
          o.position.set(p.x, p.y, p.z); o.rotation.set(0, p.yaw, 0); o.scale.setScalar(p.size); o.updateMatrix();
          mesh.setMatrixAt(mesh.count++, o.matrix);
        }
      }
      d.forest?.plant([...d.stream.chunks.values()].flatMap((c) => c.places));
      for (const mesh of [...d.plants.values(), d.water]) mesh.instanceMatrix.needsUpdate = true;
      d.dirty = false;
      work.current.rebuildMs = performance.now() - rebuildStart;
    }
    // Deep in a cave none of it is drawn (regions/draw.ts); the land above keeps streaming, for where the swimmer comes up.
    if (deepEye.buried) return;
    d.forest?.look(x, camera.position.y, z, viewOf(camera as PerspectiveCamera));
    if (Math.hypot(x - d.animalX, z - d.animalZ) > 3) {
      d.animals = populate(d.animals, x, z, office); d.animalX = x; d.animalZ = z;
    }
    wantModels(d, camera, office, performance.now());
    const herd = d.deer.value, rabbits = d.rabbit.value;
    const view = [x, camera.position.y, z, camera.rotation.x, camera.rotation.y];
    // Any change of view is moving: a chair creeping through a station, or a slow glide on a fast
    // display, moves less than a millimetre a frame, and stepping the animals at the still rate then
    // jerked them five times a second while the founder rode past.
    const moving = view.some((v, i) => Math.abs(v - (d.lastView[i] ?? Infinity)) > 1e-6);
    d.lastView = view;
    d.animalElapsed += dt;
    // The birds keep the animals' rates, except that while any is in the air they step every frame
    // (a 5 fps wingbeat strobes); writing their few instances is all it costs.
    d.birdElapsed += dt;
    if (moving || d.birdElapsed >= 0.2 || d.aviary.busy()) {
      d.aviary.sync(d.animals);
      const eye = { x, y: camera.position.y, z };
      d.aviary.step(eye, d.birdElapsed);
      d.aviary.draw(eye);
      d.birdElapsed = 0;
    }
    // Office avatars may keep the canvas at 20fps: outside animals still update at only 5fps
    // when the founder's view is still. Trees and water never animate at either rate.
    if (!moving && d.animalElapsed < 0.2) return;
    stepAnimals(d.animals, x, z, d.animalElapsed, office);
    // Past the population's edge an animal dissolves out before it is dropped; a newcomer dissolves in.
    d.animals = fade(d.animals, x, z, d.animalElapsed);
    d.animalElapsed = 0;
    for (const mesh of d.life.values()) mesh.count = 0;
    herd?.begin(); rabbits?.begin();
    // The animals come nearest first (populate sorts them), so the nearest rabbits get the fur.
    let furred = 0;
    for (const a of d.animals) {
      if (herd && a.kind === "deer") {
        const lod = a.lod = lodOf(a.lod, Math.hypot(a.x - x, a.z - z), HERD_NEAR);
        herd.add(lod, a.x, a.y, a.z, a.yaw, a.pitch ?? 0, a.scale ?? 1, a.clip ?? "stand", a.t ?? 0, a.from ?? "stand", a.fromT ?? 0, a.fade ?? 0, !!a.male, a.show ?? 1);
        continue;
      }
      if (rabbits && a.kind === "rabbit") {
        const lod = furred < RABBITS_NEAR_MOST && Math.hypot(a.x - x, a.z - z) < RABBIT_NEAR ? 0 : 1;
        if (lod === 0) furred++;
        rabbits.add(lod, a.x, a.y, a.z, a.yaw, a.pitch ?? 0, a.scale ?? 1, a.clip ?? "graze", a.t ?? 0, a.from ?? "graze", a.fromT ?? 0, a.fade ?? 0, false, a.show ?? 1);
        continue;
      }
      if (a.kind === "moose") continue; // the mountain's own (regions/mountain/moose.ts); never in this list
      if (d.aviary.ready(a.kind)) continue; // a group of mallards or a flock of small birds (avianWilds.ts)
      const mesh = d.life.get(a.kind)!;
      const pose = gaitPose(a.kind, a.gait ?? 0, a.speed ?? 0);
      (mesh.geometry.getAttribute('instanceGait') as InstancedBufferAttribute).setXY(mesh.count, pose.phase, pose.strength);
      o.position.set(a.x, a.y + pose.hop, a.z); o.rotation.set(0, a.yaw, a.roll ?? 0); o.scale.setScalar(1); o.updateMatrix();
      mesh.setMatrixAt(mesh.count++, o.matrix);
    }
    herd?.end(); rabbits?.end();
    for (const mesh of d.life.values()) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.geometry.getAttribute('instanceGait').needsUpdate = true;
    }
  }, -0.5);

  // Opt-in instrumentation, read-only but for the birds' test-only threat. Fixed-size sample ring, no performance history leak.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("wildsMeasure")) return;
    const intervals: number[] = [], costs: number[] = [];
    const samples: object[] = [];
    let seq = 0;
    let last = performance.now();
    // The GPU's own time for a frame (`gpu`, ms), by its timer where the browser has one: one frame measured at a time.
    const g = gl.getContext() as WebGL2RenderingContext, timer = g.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null, gpu: number[] = [];
    let query: WebGLQuery | null = null, ended = false;
    const before = scene.onBeforeRender;
    scene.onBeforeRender = function (...args) { if (timer && !query) { query = g.createQuery(); ended = false; g.beginQuery(timer.TIME_ELAPSED_EXT, query!); } before.apply(this, args); };
    const off = addAfterEffect(() => {
      if (timer && query) {
        if (!ended) { g.endQuery(timer.TIME_ELAPSED_EXT); ended = true; }
        else if (g.getQueryParameter(query, g.QUERY_RESULT_AVAILABLE)) {
          if (!g.getParameter(timer.GPU_DISJOINT_EXT)) { gpu.push(g.getQueryParameter(query, g.QUERY_RESULT) / 1e6); if (gpu.length > 120) gpu.shift(); }
          g.deleteQuery(query); query = null;
        }
      }
      const now = performance.now();
      intervals.push(now - last); costs.push(now - frameStart.current);
      samples.push({ seq: ++seq, time: now, interval: now - last, cpu: now - frameStart.current, z: camera.position.z, calls: gl.info.render.calls, triangles: gl.info.render.triangles, geometries: gl.info.memory.geometries, ...work.current });
      if (samples.length > 240) samples.shift();
      work.current.rebuildMs = 0; work.current.installMs = 0; work.current.swaps = 0;
      last = now;
      if (intervals.length > 240) { intervals.shift(); costs.shift(); }
    });
    const api = { read: () => ({ officeVisible: scene.getObjectByName('Office — visibility gate')?.visible, samples: [...samples], position: camera.position.toArray(), calls: gl.info.render.calls, triangles: gl.info.render.triangles, geometries: gl.info.memory.geometries, textures: gl.info.memory.textures, chunks: drawing.current?.stream.chunks.size ?? 0, terrainSlots: drawing.current ? drawing.current.slots.size + drawing.current.free.length : 0, instanceBatches: drawing.current ? drawing.current.plants.size + (drawing.current.forest?.batches ?? 0) + drawing.current.life.size + 1 + (drawing.current.deer.value?.meshes.length ?? 0) + (drawing.current.rabbit.value?.meshes.length ?? 0) + (drawing.current.aviary.meshes()) : 0, herd: !!drawing.current?.deer.value, rabbits: !!drawing.current?.rabbit.value, ducks: !!drawing.current?.aviary.duckFlock, woodbirds: !!drawing.current?.aviary.woodFlock, birds: drawing.current ? { ducks: [...drawing.current.aviary.ducks.entries()].flatMap(([group, g]) => g.map((b) => ({ group, x: b.x, y: b.y, z: b.z, state: b.state, clip: b.clip, female: b.female }))), woodbirds: [...drawing.current.aviary.flocks.entries()].flatMap(([group, f]) => f.birds.map((b) => ({ group, x: b.x, y: b.y, z: b.z, state: b.state, clip: b.clip, species: f.species, female: b.female }))) } : null, pending: drawing.current?.stream.desired.filter((w) => !drawing.current?.stream.chunks.has(w.key)).length ?? 0, animals: drawing.current?.animals.map((a) => ({ ...a })) ?? [], intervals: [...intervals], costs: [...costs] }) };
    // Each region's declared budget beside what its drawing costs at most (regions/cost.ts), and its own hooks.
    Object.assign(api, { regions: () => WORLD.regions.map((r) => { const root = r.scene && scene.getObjectByName(r.scene.root); return { id: r.id, budget: { ...r.budget }, scene: r.scene?.root ?? null, found: !!root, cost: root ? cost(root) : null }; }) });
    for (const d of DRAWINGS) if (d.measure) Object.assign(api, d.measure());
    // The birds' threat for close-ups ("calm": nothing alarms them) or a staged flush (a point); null gives back the eye.
    Object.assign(api, { birdsThreat: (t: { x: number; y: number; z: number } | "calm" | null) => { if (drawing.current) drawing.current.aviary.threat = t; } });
    // Under water (regions/deep): where the founder's animal is and points, the way to each world, and whether the land is left out.
    Object.assign(api, { swim: () => {
      const bird = scene.getObjectByName("founder-bird"), nose = new Vector3(0, 0, -1).applyQuaternion(bird?.quaternion ?? camera.quaternion);
      return { at: bird?.position.toArray() ?? null, nose: nose.toArray(), eye: camera.position.toArray(), in: deepEye.at.in, space: deepEye.at.space, torch: deep.torch.power, darkness: deep.darkness, buried: deepEye.buried, drawn: [...(scene.userData.drawn as string[] | undefined ?? [])], walls: scene.children.filter((o) => o.name.startsWith("Deep —")).map((o) => { let walls = 0; o.traverse((c) => { walls += Number("isMesh" in c); }); return { name: o.name, visible: o.visible, walls }; }) };
    } });
    Object.assign(api, { gpu: (fresh = false) => { const all = [...gpu]; if (fresh) gpu.length = 0; return timer ? all : null; } });
    // What the view costs the GPU flat out, ms: frames drawn back to back, then one pixel read so that all of them are done. The timer above runs at the office's own pace, where the GPU slows its clock, and reads too high.
    Object.assign(api, { flatOut: (n = 40) => {
      const pixel = new Uint8Array(4), run = (m: number) => { const t = performance.now(); for (let i = 0; i < m; i++) gl.render(scene, camera); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, pixel); return (performance.now() - t) / m; };
      run(10);
      return { ms: [run(n), run(n), run(n)].sort((a, b) => a - b)[1]!, pixels: [g.drawingBufferWidth, g.drawingBufferHeight], calls: gl.info.render.calls, triangles: gl.info.render.triangles };
    } });
    Object.assign(window, { __wilds: api });
    return () => { off(); scene.onBeforeRender = before; Reflect.deleteProperty(window, "__wilds"); };
  }, [camera, gl, scene]);
  // Each region draws and animates itself (regions/draw.ts).
  return <>{DRAWINGS.map(({ id, Draw }) => <Draw key={id} office={office} />)}</>;
}
