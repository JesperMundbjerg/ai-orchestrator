// Draws the party (party.ts): the model's jetty and what stands on it, everything of it that moves on
// bones of its own (boat, rods, net, floats, hooks, fish), the people, the lines, reeds, rings,
// drops and soft shadows. Everything is made once and only written to each frame. World coordinates
// are relative to the region's middle on the water (CENTRE), where the root stands.
import { Bone, BufferAttribute, BufferGeometry, CircleGeometry, DoubleSide, DynamicDrawUsage, Group, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Skeleton, SkinnedMesh, Vector2, Vector3, type Camera, type PerspectiveCamera, type Scene as World, type WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Rect } from "../../building.ts";
import { hazed } from "../../wilds/haze.ts";
import { ground, hash } from "../../wilds/land.ts";
import { v } from "../../people/maths.ts";
import type { PeopleModel } from "../../people/model.ts";
import { Bodies, rests } from "./Bodies.ts";
import { DROPS, Party, RINGS } from "./party.ts";
import { PEOPLE } from "./people.ts";
import { BOAT, CENTRE, DECK, fishing, JETTY, offJetty, WADER, WATER } from "./region.ts";
import { FISH_JOINTS, JOINTS } from "./tackle.ts";

export const REEDS = 80;

/** Points of one line: along the rod, out to the float, down to the hook; then the boat's anchor rope. */
const ROD_PTS = 9, AIR_PTS = 22, DOWN_PTS = 4, LINE = ROD_PTS + AIR_PTS + DOWN_PTS, ROPE = 10, BLANK = JOINTS + 2;
/** After the lines and the rope, each rod's own blank once more, never thinner than a pixel and a half: from afar it is what shows. */
const RODS_AT = LINE * 3 + ROPE, POINTS = RODS_AT + BLANK * 3;
/** Whether point `i` is the last of its line, rope or rod. */
const endOf = (i: number) => (i < LINE * 3 ? (i + 1) % LINE === 0 : i < RODS_AT ? i === RODS_AT - 1 : (i - RODS_AT + 1) % BLANK === 0);
const ORIGIN = new Vector3(CENTRE.x, WATER, CENTRE.z);

export class Scene {
  readonly root = new Group();
  readonly party: Party;
  /** 0 not there, 1 wholly there: it dissolves in, so it never pops up. */
  readonly shown = { value: 0 };
  private readonly time = { value: 0 }; private readonly view = { value: new Vector2(1, 1) };
  /** From the root's frame to the boat's: no ring is drawn inside the hull. */
  private readonly hull = { value: new Matrix4() };
  private readonly bodies: Bodies; private readonly bones = new Map<string, Matrix4>(); private readonly skeleton: Skeleton;
  private readonly line: BufferGeometry; private readonly points = new Float32Array(POINTS * 6); private readonly nexts = new Float32Array(POINTS * 6);
  private readonly rings: InstancedMesh; private readonly ringAge: InstancedBufferAttribute; private readonly drops: InstancedMesh; private readonly shadows: InstancedMesh;
  private readonly middles = PEOPLE.map(() => new Vector3());
  private readonly off: (() => void)[] = [];
  private readonly toRoot = new Matrix4().makeTranslation(-ORIGIN.x, -ORIGIN.y, -ORIGIN.z);

  constructor(model: Model, people: PeopleModel, office: Rect, seed: number) {
    const { root } = this, own = <T extends { dispose(): void }>(x: T) => { this.off.push(() => x.dispose()); return x; };
    root.name = fishing.scene!.root; root.position.copy(ORIGIN); root.visible = false;
    this.party = new Party(rests(people.rest), ground(WADER.x, WADER.z, office), seed);

    const things = own(this.dissolve(hazed(netted(model.material), "any")));
    // The file says it is see-through (the net's holes): here they are cut out, and everything hides what is behind it.
    for (const t of [model.material.map, model.material.normalMap, model.material.roughnessMap, model.material.metalnessMap]) if (t) own(t);
    things.alphaTest = 0.5; things.transparent = false; things.depthWrite = true;
    const still = new Mesh(own(model.still), things);
    still.name = "Fishing spot — jetty"; still.position.set(JETTY.x - ORIGIN.x, 0, JETTY.z - ORIGIN.z); still.rotation.y = JETTY.yaw;
    // The movers' bones are bare places: written straight, relative to where each stood in the model.
    const bones = model.names.map(() => { const b = new Bone(); b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false; return b; });
    this.skeleton = own(new Skeleton(bones, bones.map(() => new Matrix4())));
    model.names.forEach((n, i) => this.bones.set(n, bones[i]!.matrixWorld));
    const movers = new SkinnedMesh(own(model.movers), things);
    movers.name = "Fishing spot — boat, rods and fish"; movers.frustumCulled = false; movers.bindMode = "detached"; movers.bind(this.skeleton, new Matrix4());
    const a = this.party.anglers;
    this.bodies = own(new Bodies(people, { jetty: a.jetty.figure, wader: a.wader.figure, rower: a.rower.figure }, (m) => this.dissolve(m)));

    const reeds = own(this.reeds(own(model.reeds), things, office));

    // Lines: ribbons a little over a pixel wide, whatever the distance.
    this.line = own(new BufferGeometry());
    for (const [name, data] of [["position", this.points], ["aNext", this.nexts]] as const) this.line.setAttribute(name, new BufferAttribute(data, 3).setUsage(DynamicDrawUsage));
    const side = new Float32Array(POINTS * 2), width = new Float32Array(POINTS * 2), index: number[] = [], colors = new Float32Array(POINTS * 6);
    for (let i = 0; i < POINTS; i++) {
      const rod = i >= RODS_AT, rope = !rod && i >= LINE * 3;
      side[i * 2] = -1; side[i * 2 + 1] = 1; width.fill(rope ? 0.009 : rod ? 0.0015 : 0, i * 2, i * 2 + 2);
      for (let k = 0; k < 2; k++) colors.set(rope ? [0.42, 0.34, 0.2] : rod ? [0.035, 0.04, 0.03] : [0.80, 0.87, 0.90], (i * 2 + k) * 3);
      if (!endOf(i)) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    }
    this.line.setAttribute("aSide", new BufferAttribute(side, 1)); this.line.setAttribute("aWide", new BufferAttribute(width, 1)); this.line.setAttribute("color", new BufferAttribute(colors, 3));
    this.line.setIndex(index);
    const lines = new Mesh(this.line, own(this.dissolve(hazed(this.lineMaterial(), "any"))));
    lines.name = "Fishing spot — lines"; lines.frustumCulled = false; lines.renderOrder = 3;

    this.ringAge = new InstancedBufferAttribute(new Float32Array(RINGS * 2), 2).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    const ringShape = own(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2)); ringShape.setAttribute("aRing", this.ringAge);
    this.rings = own(new InstancedMesh(ringShape, own(this.dissolve(hazed(ringMaterial(this.hull), "any"))), RINGS));
    this.rings.name = "Fishing spot — rings"; this.rings.frustumCulled = false; this.rings.renderOrder = 2;
    this.drops = own(new InstancedMesh(own(new IcosahedronGeometry(1, 0)), own(this.dissolve(hazed(new MeshStandardMaterial({ color: "#eef7f8", roughness: 0.15, transparent: true, opacity: 0.8 }), "any"))), DROPS));
    this.drops.name = "Fishing spot — drops"; this.drops.frustumCulled = false; this.drops.renderOrder = 2;
    this.shadows = own(new InstancedMesh(own(new CircleGeometry(1, 20).rotateX(-Math.PI / 2)), own(this.dissolve(hazed(shadowMaterial(), "any"))), 4));
    this.shadows.name = "Fishing spot — shadows"; this.shadows.frustumCulled = false; this.shadows.renderOrder = 1;

    root.add(still, movers, this.bodies.people.mesh, this.bodies.wet.mesh, reeds, lines, this.rings, this.drops, this.shadows);
    this.write();
  }

  private dissolve<T extends MeshStandardMaterial | MeshBasicMaterial>(m: T): T {
    const before = m.onBeforeCompile.bind(m), key = m.customProgramCacheKey.bind(m);
    m.onBeforeCompile = (shader, gl) => {
      before(shader, gl);
      shader.uniforms.uShown = this.shown;
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uShown;")
        .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif (uShown < 1.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= uShown) discard;");
    };
    m.customProgramCacheKey = () => `${key()}|fishing-shown`;
    return m;
  }

  private lineMaterial() {
    const m = new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uView = this.view;
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 aNext;\nattribute float aSide;\nattribute float aWide;\nuniform vec2 uView;\nvarying float vThin;")
        .replace("#include <project_vertex>", `#include <project_vertex>
{
  vec4 next = projectionMatrix * modelViewMatrix * vec4(aNext, 1.0);
  vec2 along = (next.xy / max(next.w, 0.01) - gl_Position.xy / max(gl_Position.w, 0.01)) * uView;
  vec2 across = length(along) > 1e-4 ? normalize(vec2(-along.y, along.x)) : vec2(1.0, 0.0);
  // A thread is half a millimetre: under a pixel wide it is drawn a pixel wide and that much clearer,
  // so it thins out with distance and is gone well before the far shore. Rods and the rope keep their place.
  float pixels = projectionMatrix[1][1] * uView.y * 0.5 / max(gl_Position.w, 0.01), dpr = max(1.0, uView.y / 1000.0);
  bool thread = aWide == 0.0;
  float half_ = thread ? max(0.5 * dpr, 0.0004 * pixels) : max(0.85 * dpr, aWide * pixels);
  vThin = thread ? 0.50 * clamp(7.0 / gl_Position.w, 0.0, 1.0) * (1.0 - smoothstep(25.0, 48.0, gl_Position.w)) : 0.95;
  gl_Position.xy += across * aSide * half_ * 2.0 / uView * gl_Position.w;
}`);
    };
    const vertex = m.onBeforeCompile.bind(m);
    m.onBeforeCompile = (shader, gl) => { vertex(shader, gl); shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vThin;").replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.a = vThin;"); };
    m.customProgramCacheKey = () => "fishing-line";
    return m;
  }

  /** Reeds along the bank and out of the way of the jetty, the people and their lines, swaying a little. */
  private reeds(shape: BufferGeometry, base: MeshStandardMaterial, office: Rect): InstancedMesh {
    const m = base.clone(); m.onBeforeCompile = base.onBeforeCompile; this.off.push(() => m.dispose());
    const before = m.onBeforeCompile.bind(m);
    m.onBeforeCompile = (shader, gl) => {
      shader.uniforms.uTime = this.time;
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTime;").replace("#include <beginnormal_vertex>", "vec3 objectNormal = normalize(mix(normal, vec3(0.0, 1.0, 0.0), 0.75));").replace("#include <begin_vertex>", `#include <begin_vertex>
{
  float h = position.y * position.y * 0.035, at = instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.5;
  transformed.x += h * (sin(uTime * 1.3 + at) + 0.4 * sin(uTime * 3.1 + at * 3.0 + position.x * 9.0));
  transformed.z += h * 0.6 * sin(uTime * 1.1 + at + 1.0);
}`);
      before(shader, gl);
    };
    m.customProgramCacheKey = () => "fishing-reeds";
    const mesh = new InstancedMesh(shape, m, REEDS), o = new Matrix4();
    mesh.name = "Fishing spot — reeds";
    let n = 0;
    for (let i = 0; i < 9000 && n < REEDS; i++) {
      const b = fishing.bounds, x = b.minX + hash(i, 7, 901) * (b.maxX - b.minX), z = b.minZ + hash(i, 7, 902) * (b.maxZ - b.minZ), y = ground(x, z, office), deep = WATER - y;
      if (deep < -0.06 || deep > 0.5 || hash(Math.round(x / 2.6), Math.round(z / 2.6), 903) < 0.45) continue;
      const wx = x - WADER.x, wz = z - WADER.z, ahead = wx * Math.sin(WADER.yaw) + wz * Math.cos(WADER.yaw), aside = Math.abs(wx * Math.cos(WADER.yaw) - wz * Math.sin(WADER.yaw));
      // Clear of the planks, of the wader and of what is before them.
      if (offJetty(x, z) < 1.25 || Math.hypot(wx, wz) < 1.5 || (ahead > -0.5 && aside < 1.6 + ahead * 0.4)) continue;
      const s = 0.75 + 0.5 * hash(i, 7, 904);
      o.makeRotationY(hash(i, 7, 905) * 6.283).scale(v(s, s * (0.9 + deep * 0.4), s)).setPosition(x - ORIGIN.x, y - ORIGIN.y - 0.05, z - ORIGIN.z);
      mesh.setMatrixAt(n++, o);
    }
    mesh.count = n; mesh.computeBoundingSphere();
    return mesh;
  }

  /** On by `dt` seconds (0: only drawn as it is). */
  step(dt: number, visitor: Vector3 | null, camera: PerspectiveCamera, gl: WebGLRenderer) {
    // Legs under the water show through it only from above.
    this.bodies.wet.mesh.visible = camera.position.y > WATER + 0.05;
    this.time.value += dt; this.view.value.set(gl.domElement.width, gl.domElement.height);
    this.shown.value = Math.min(1, this.shown.value + dt * 1.4);
    if (dt > 0) this.party.step(dt, visitor);
    PEOPLE.forEach((w, i) => { const q = this.party.anglers[w]; this.middles[i]!.copy(q.pose.hips).applyMatrix4(q.frame).sub(ORIGIN); });
    this.bodies.look(camera, gl, this.middles);
    this.write();
  }

  private bone(name: string): Matrix4 { return this.bones.get(name)!; }
  /** Everything as the party has it now, into the buffers. */
  write() {
    const { party, toRoot } = this;
    this.hull.value.copy(this.bone("boat").multiplyMatrices(toRoot, party.boat)).invert();
    party.list.forEach((a, i) => {
      const w = a.spec.who;
      F.multiplyMatrices(toRoot, a.frame);
      this.bodies.write(PEOPLE.indexOf(w), F);
      for (let k = 0; k < JOINTS; k++) { const m = this.bone(`rod_${w}_${k}`); a.rod.matrix(k, m).premultiply(F); }
      a.rod.crankMatrix(this.bone(`crank_${w}`)).premultiply(F);
      upright(this.bone(`float_${w}`), a.float, a.floatUp);
      // The hook is gone into the fish's mouth while there is one.
      const way = v().copy(a.float).sub(a.end); if (way.lengthSq() < 1e-6) way.set(0, 1, 0);
      upright(this.bone(`hook_${w}`), a.end, way, a.fish.shown > 0 ? 0 : 1);
      if (w === "wader") {
        const u = v().copy(a.net.up), f = v().copy(a.net.face), x = v().crossVectors(u, f);
        this.bone("net").makeBasis(x, u, f).setPosition(a.net.at).premultiply(F);
      }
      this.string(a, i, F);
    });
    // The fish: one of each kind is enough, as one person lands a fish at a time.
    for (const kind of ["trout", "perch"] as const) {
      const a = party.list.find((q) => q.kind === kind && q.fish.shown > 0);
      if (a) a.fish.matrices(FISH, 0); else for (const m of FISH) m.makeScale(0, 0, 0);
      FISH.forEach((m, k) => { this.bone(`${kind}_${k}`).copy(m); if (a) this.bone(`${kind}_${k}`).premultiply(toRoot); });
    }
    this.skeleton.update();
    // The anchor rope, from the bow down to the bed.
    const bow = v(0, 0.52, 1.93).applyMatrix4(party.boat).sub(ORIGIN), down = v(Math.sin(BOAT.yaw) * 3.4, -2.6, Math.cos(BOAT.yaw) * 3.4).add(bow).setY(-2.6);
    for (let k = 0; k < ROPE; k++) { const f = k / (ROPE - 1); this.point(LINE * 3 + k, v().copy(bow).lerp(down, f).setY(bow.y + (down.y - bow.y) * (1 - (1 - f) ** 1.6))); }
    this.nextPoints();
    party.rings.forEach((r, i) => {
      const life = 1.4 + r.size * 1.1, f = r.age / life, on = f >= 0 && f < 1;
      F.makeScale(on ? r.size * (0.25 + 1.5 * f) : 0, 1, on ? r.size * (0.25 + 1.5 * f) : 0).setPosition(r.x - ORIGIN.x, 0.014, r.z - ORIGIN.z);
      this.rings.setMatrixAt(i, F); this.ringAge.setXY(i, Math.max(0, Math.min(1, f)), Math.min(1, 0.35 + r.size * 0.5) * r.soft);
    });
    this.rings.instanceMatrix.needsUpdate = this.ringAge.needsUpdate = true;
    party.drops.forEach((d, i) => { const s = d.age < 2 ? d.size : 0; F.makeScale(s, s * (1 + Math.min(1.5, Math.abs(d.vel.y) * 0.3)), s).setPosition(d.at.x - ORIGIN.x, d.at.y - ORIGIN.y, d.at.z - ORIGIN.z); this.drops.setMatrixAt(i, F); });
    this.drops.instanceMatrix.needsUpdate = true;
    // Shadows on the deck and in the boat.
    const j = party.anglers.jetty, r = party.anglers.rower;
    const put = (i: number, frame: Matrix4, x: number, y: number, z: number, sx: number, sz: number) => this.shadows.setMatrixAt(i, F.multiplyMatrices(toRoot, frame).multiply(M.makeScale(sx, 1, sz).setPosition(x, y, z)));
    put(0, j.frame, j.pose.hips.x, DECK + 0.008, j.pose.hips.z + 0.1, 0.42, 0.46);
    put(1, j.frame, 0.53, DECK + 0.007, 8.72, 0.30, 0.30); put(2, j.frame, -0.56, DECK + 0.007, 8.12, 0.32, 0.28);
    put(3, r.frame, r.pose.hips.x, 0.046, r.pose.hips.z + 0.35, 0.34, 0.5);
    this.shadows.instanceMatrix.needsUpdate = true;
  }

  private point(i: number, p: Vector3) { p.toArray(this.points, i * 6); p.toArray(this.points, i * 6 + 3); }
  private nextPoints() {
    // Each point's neighbour for the ribbon's direction; the last of a line looks past itself.
    const { points: p, nexts: n } = this;
    for (let i = 0; i < POINTS; i++) {
      const last = endOf(i);
      for (let k = 0; k < 6; k++) { const a = p[i * 6 + k]!; n[i * 6 + k] = last ? 2 * a - p[(i - 1) * 6 + k]! : p[(i + 1) * 6 + k]!; }
    }
    this.line.getAttribute("position").needsUpdate = this.line.getAttribute("aNext").needsUpdate = true;
  }
  private string(a: Party["list"][number], i: number, frame: Matrix4) {
    const at = i * LINE, p = v();
    // From the reel up through the guides to the tip.
    a.rod.guide(0, p); const reel = v(0, 0.33, -0.075).applyQuaternion(a.rod.base).add(a.rod.butt);
    this.point(at, reel.applyMatrix4(frame));
    for (let k = 1; k < ROD_PTS; k++) this.point(at + k, a.rod.guide(0.06 + 0.94 * (k - 1) / (ROD_PTS - 2), v()).applyMatrix4(frame));
    const rod = RODS_AT + i * BLANK;
    this.point(rod, a.rod.on(0.50, v()).applyMatrix4(frame));
    for (let k = 1; k < JOINTS; k++) this.point(rod + k, v().copy(a.rod.at[k]!).applyMatrix4(frame));
    this.point(rod + JOINTS, v().copy(a.rod.tip).lerp(a.rod.at[JOINTS - 1]!, 0.4).applyMatrix4(frame)); this.point(rod + JOINTS + 1, v().copy(a.rod.tip).applyMatrix4(frame));
    const tip = v().copy(a.tip).sub(ORIGIN), float = v().copy(a.float).sub(ORIGIN), end = v().copy(a.end).sub(ORIGIN);
    for (let k = 0; k < AIR_PTS; k++) {
      const f = (k + 0.2) / (AIR_PTS - 0.8), q = v().copy(tip).lerp(float, f).addScaledVector(a.belly, 4 * f * (1 - f));
      // A slack line lies on the water, it does not cut through it.
      if (a.phase !== "strike" && a.phase !== "fight" && q.y < 0.006 && f < 0.99) q.y = 0.006;
      this.point(at + ROD_PTS + k, q);
    }
    for (let k = 0; k < DOWN_PTS; k++) this.point(at + ROD_PTS + AIR_PTS + k, v().copy(float).lerp(end, (k + 1) / DOWN_PTS));
  }

  /** Readies it beside the page: textures up one by one and let go, shaders compiled, before it is shown. */
  async warm(gl: WebGLRenderer, camera: Camera, scene: World): Promise<void> {
    const m = (this.root.children[0] as Mesh).material as MeshStandardMaterial;
    for (const t of new Set([m.map, m.normalMap, m.roughnessMap, m.metalnessMap])) if (t) {
      gl.initTexture(t);
      if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
      await new Promise((r) => setTimeout(r, 20));
    }
    await gl.compileAsync(this.root, camera, scene);
  }
  dispose() { this.root.removeFromParent(); for (const f of this.off) f(); }
}
const F = new Matrix4(), M = new Matrix4(), FISH = FISH_JOINTS.map(() => new Matrix4());

/** A small thing standing at `p` with its +Y along `up` (relative to the root). */
function upright(out: Matrix4, p: Vector3, up: Vector3, s = 1) {
  const y = v().copy(up).normalize(), x = Math.abs(y.x) < 0.9 ? v(1, 0, 0) : v(0, 0, 1);
  x.addScaledVector(y, -x.dot(y)).normalize();
  out.makeBasis(x, y, v().crossVectors(x, y)).scale(v(s, s, s)).setPosition(p.x - ORIGIN.x, p.y - ORIGIN.y, p.z - ORIGIN.z);
}
/** The net's mesh goes as its threads get thinner than a pixel, instead of breaking up into dots: from afar its hoop is what shows. */
function netted(m: MeshStandardMaterial): MeshStandardMaterial {
  const before = m.onBeforeCompile.bind(m);
  m.onBeforeCompile = (shader, gl) => {
    before(shader, gl);
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
{
  vec2 texels = vMapUv * vec2(textureSize(map, 0));
  // Only the net has holes, so only there is the picture see-through from far off.
  if (textureLod(map, vMapUv, 6.0).a < 0.9) diffuseColor.a -= smoothstep(5.0, 8.0, max(length(dFdx(texels)), length(dFdy(texels))));
}`);
  };
  m.customProgramCacheKey = () => "fishing-things";
  return m;
}
function ringMaterial(hull: { value: Matrix4 }) {
  const m = new MeshBasicMaterial({ color: "#eef8f8", transparent: true, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uHull = hull;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aRing;\nuniform mat4 uHull;\nvarying vec2 vRing;\nvarying vec2 vAt;\nvarying vec2 vHull;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvRing = aRing; vAt = position.xz; vHull = (uHull * instanceMatrix * vec4(position, 1.0)).xz;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vRing;\nvarying vec2 vAt;\nvarying vec2 vHull;").replace("#include <color_fragment>", `#include <color_fragment>
{
  float fore = max(0.0, vHull.y / 1.9);
  if (vHull.y > -1.87 && fore < 1.0 && abs(vHull.x) < 0.60 * (1.0 - fore * fore)) discard;
  // Two or three ripples, bright on one side and dark on the other, fading as they widen.
  float r = length(vAt), w = sin(r * 17.0 - 2.0), in_ = smoothstep(0.10, 0.5, r) * (1.0 - smoothstep(0.6, 1.0, r)) * (1.0 - smoothstep(0.15, 0.5, fwidth(r) * 2.7));
  diffuseColor.rgb = mix(vec3(0.16, 0.30, 0.34), diffuseColor.rgb, smoothstep(-0.15, 0.25, w));
  diffuseColor.a = in_ * w * w * (1.0 - vRing.x) * (1.0 - vRing.x) * vRing.y * 0.85;
}`);
  };
  m.customProgramCacheKey = () => "fishing-rings";
  return m;
}
function shadowMaterial() {
  const m = new MeshBasicMaterial({ color: "#1a1510", transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vAt;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvAt = position.xz;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vAt;").replace("#include <color_fragment>", "#include <color_fragment>\n{ float a = max(0.0, 1.0 - length(vAt)); diffuseColor.a = 0.42 * a * a * (3.0 - 2.0 * a); }");
  };
  m.customProgramCacheKey = () => "fishing-shadows";
  return m;
}

export interface Model { material: MeshStandardMaterial; still: BufferGeometry; movers: BufferGeometry; reeds: BufferGeometry; names: string[] }
/** Loads the model; rejects if it lacks what is drawn here. */
export async function loadModel(): Promise<Model> {
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(new URL("../../models/fishing.glb", import.meta.url).href);
  const mesh = (name: string) => { const m = gltf.scene.getObjectByName(name); if (!(m instanceof Mesh)) throw new Error(`The fishing model lacks ${name}`); return m; };
  const movers = mesh("movers") as SkinnedMesh;
  return { material: mesh("still").material as MeshStandardMaterial, still: mesh("still").geometry, movers: movers.geometry, reeds: mesh("reeds").geometry, names: movers.skeleton.bones.map((b) => b.name) };
}
