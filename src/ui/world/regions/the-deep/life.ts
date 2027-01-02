// What lives in the deep, drawn: the anglerfish and its lure, viperfish, the lanternfish shoal, crabs,
// tube worms, the squid in its crag and the whale on its round. Where they go is beasts.ts.
import { DynamicDrawUsage, Euler, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, Quaternion, Sphere, Vector3, type BufferGeometry, type Material } from "three";
import { glows, type Glow } from "../deep/look/glow.ts";
import { Angler, chance, crabWalk, Shoal, whaleAt, type Free, type V3 } from "./beasts.ts";
import type { Model } from "./model.ts";
import { at, bedAt, CRABS, SQUID, WORMS } from "./plan.ts";
import { lure, skin } from "./stuff.ts";
import { inMetres, stand } from "./wreck.ts";

const LANTERNS = 110, PER_PLACE = 3;
/** Crabs, a hand wide, and the squid, folded into its crag, are drawn only from this near, metres. */
const CRABS_SEEN = 30, SQUID_SEEN = 42;
/** A fish's stroke: a wave running to the tail. `k` waves a metre, `rate` a second, `amp` metres at the tail. */
const swim = (k: number, rate: string, amp: number) => `transformed.z += sin(uDeepTime * ${rate} + transformed.x * ${k.toFixed(2)}) * ${amp.toFixed(3)} * _stuff.x;`;

export interface Life { group: Group; step(t: number, seconds: number, eye: Vector3): void; dispose(): void }

export function life(model: Model, free: Free): Life {
  const group = new Group(), materials: Material[] = [], geometries: BufferGeometry[] = [], instanced: InstancedMesh[] = [], mine: Glow[] = [];
  const geometry = (name: string) => { const g = inMetres(model, name); geometries.push(g); return g; };
  const skinned = (key: string, move: string, more: Parameters<typeof skin>[2] = {}) => { const m = skin(key, move, more); materials.push(m); return m; };
  const many = (name: string, n: number, m: Material) => {
    const o = new InstancedMesh(geometry(name), m, n);
    o.name = name; o.raycast = () => {}; o.frustumCulled = false;
    o.instanceMatrix.setUsage(DynamicDrawUsage);
    instanced.push(o); group.add(o);
    return o;
  };
  const one = (name: string, m: Material) => { const o = new Mesh(geometry(name), m); o.name = name; o.raycast = () => {}; group.add(o); return o; };
  const M = new Matrix4(), q = new Quaternion(), p = new Vector3(), s = new Vector3(), e = new Euler(0, 0, 0, "YZX");

  const fish = one("angler", skinned("angler", `${swim(1.6, "uBeat.x", 0.34)} transformed.z += sin(uDeepTime * 0.9) * 0.03 * smoothstep(0.5, 1.4, transformed.x);`, { through: 0.15, head: "uniform vec2 uBeat;\n" }));
  const beat = { value: [2, 1] as [number, number] };
  // Its stroke's own clock, so that a change of pace never jumps.
  { const m = fish.material as Material, own = m.onBeforeCompile; m.onBeforeCompile = (shader, gl) => { own.call(m, shader, gl); shader.uniforms.uBeat = beat; shader.vertexShader = shader.vertexShader.replace("uDeepTime * uBeat.x", "uBeat.x").replace("0.340 * _stuff.x", "0.340 * uBeat.y * _stuff.x"); }; }
  const angler = new Angler(), glow = glows.add({ at: { x: 0, y: 0, z: 0 }, color: [0.5, 0.95, 0.72], reach: 10 });
  mine.push(glow);
  let clock = 0;

  const vipers = [0, 1, 2].map(() => one("viper", skinned("viper", swim(5, "4.6", 0.07), { through: 0.2 })));
  const shoal = new Shoal(LANTERNS), lanterns = many("lantern", LANTERNS, skinned("lantern", "transformed.z += sin(uDeepTime * 13.0 + float(gl_InstanceID) * 1.7 + transformed.x * 50.0) * 0.008 * _stuff.x;"));
  const whale = one("whale", skinned("whale", "transformed.y += sin(uDeepTime * 0.75 + transformed.x * 0.28) * 0.95 * _stuff.x; transformed.y += sin(uDeepTime * 0.4) * 0.12 * max(0.0, abs(transformed.z) - 1.5);"));
  const squid = one("squid", skinned("squid", "float out0 = _stuff.x * _stuff.x; transformed += vec3(0.35 * sin(uDeepTime * 0.31 + transformed.z * 1.1), 0.3 * sin(uDeepTime * 0.43 + transformed.x * 0.7 + transformed.z), 0.5 * sin(uDeepTime * 0.27 + transformed.x * 0.45)) * out0;"));
  const den = stand(new Group(), SQUID);
  den.add(squid); group.add(den);

  // One mesh for each end of the trench, drawn when in view.
  const waving = skinned("worms", "transformed += vec3(sin(uDeepTime * 0.8 + float(gl_InstanceID) * 2.1 + transformed.z * 2.0), 0.0, cos(uDeepTime * 0.67 + transformed.x * 2.0)) * 0.13 * _stuff.x;");
  for (const clumps of [WORMS.filter((w) => w[0] < 0), WORMS.filter((w) => w[0] >= 0)]) {
    const worms = many("worms", clumps.length, waving);
    clumps.forEach(([u, v, size], i) => { const o = at(u, v, bedAt(u, v, -3)); worms.setMatrixAt(i, M.compose(p.set(o.x, o.y, o.z), q.setFromEuler(e.set(0, i * 1.9, 0)), s.setScalar(size))); });
    worms.computeBoundingSphere(); worms.frustumCulled = true;
  }

  // Each crab has five steps of ground under its walk, measured once.
  const count = CRABS.length * PER_PLACE, go = new InstancedBufferAttribute(new Float32Array(count), 1).setUsage(DynamicDrawUsage);
  const crabs = many("crab", count, skinned("crab", "float lift0 = max(0.0, sin(uDeepTime * 13.0 + _stuff.x * 6.283)); transformed.y += lift0 * 0.05 * _stuff.y * aGo; transformed.z += cos(uDeepTime * 13.0 + _stuff.x * 6.283) * 0.035 * _stuff.y * aGo;", { head: "attribute float aGo;\n" }));
  crabs.geometry.setAttribute("aGo", go);
  const inView = new Sphere();
  lanterns.boundingSphere = inView; lanterns.frustumCulled = true;
  const paths = Array.from({ length: count }, (_, i) => {
    const [u, v, round] = CRABS[Math.floor(i / PER_PLACE)]!, a = chance(i, 31) * 6.283, r = round * (0.5 + 0.5 * chance(i, 32)), way = chance(i, 33) * 6.283, long = 0.8 + chance(i, 34);
    return [0, 1, 2, 3, 4].map((k): V3 => { const x = u + Math.cos(a) * r + Math.cos(way) * long * (k / 4), z = v + Math.sin(a) * r + Math.sin(way) * long * (k / 4), o = at(x, z, bedAt(x, z, v > -6 && Math.abs(v) < 8 ? -3 : 3)); return [o.x, o.y + 0.02, o.z]; });
  });

  const put = (o: Mesh, x: number, y: number, z: number, yaw: number, pitch: number, roll: number, size = 1) => { o.position.set(x, y, z); o.quaternion.setFromEuler(e.set(roll, -yaw, pitch)); o.scale.setScalar(size); };
  return {
    group,
    step(t, seconds, eye) {
      const dt = Math.min(0.1, seconds), to: V3 = [eye.x, eye.y, eye.z];
      angler.step(t, dt, to, free);
      clock += dt * (1.6 + 5.5 * angler.stroke);
      beat.value = [clock, 0.35 + 0.65 * angler.stroke];
      put(fish, ...angler.p, angler.yaw, angler.pitch, 0);
      fish.updateMatrixWorld();
      p.set(1.4, 0.78, 0).applyMatrix4(fish.matrixWorld);
      // It pulses, slowly, as if it breathed.
      const burn = angler.lure * (0.78 + 0.22 * Math.sin(t * 1.3) + 0.06 * Math.sin(t * 7.1));
      lure.value = burn; glow.at.x = p.x; glow.at.y = p.y; glow.at.z = p.z;
      glow.color = [0.5 * burn, 0.95 * burn, 0.72 * burn];

      vipers.forEach((o, i) => {
        const a = t * (0.05 + 0.012 * i) + i * 2.4, r = 1 + 0.25 * Math.sin(t * 0.07 + i), u = [-8, 12, 2][i]! + Math.cos(a) * 9 * r, v = [-15, -12, -4][i]! + Math.sin(a) * 6 * r, h = [6, 4, 1.5][i]! + 1.5 * Math.sin(a * 1.7);
        const o0 = at(u, v, h), o1 = at([-8, 12, 2][i]! + Math.cos(a + 0.03) * 9 * r, [-15, -12, -4][i]! + Math.sin(a + 0.03) * 6 * r, [6, 4, 1.5][i]! + 1.5 * Math.sin((a + 0.03) * 1.7));
        put(o, o0.x, o0.y, o0.z, Math.atan2(o1.z - o0.z, o1.x - o0.x), Math.atan2(o1.y - o0.y, Math.hypot(o1.x - o0.x, o1.z - o0.z)), 0, 1.15);
      });
      const w = whaleAt(t);
      put(whale, ...w.p, w.yaw, w.pitch, w.roll);

      squid.visible = den.position.distanceTo(eye) < SQUID_SEEN;

      shoal.step(t, dt, to);
      const [mx, my, mz] = shoal.at;
      inView.center.set(mx!, my!, mz!); inView.radius = 0;
      for (let i = 0; i < LANTERNS; i++) inView.radius = Math.max(inView.radius, inView.center.distanceTo(p.fromArray(shoal.at, i * 3)) + 0.5);
      for (let i = 0; i < LANTERNS; i++) {
        const o = i * 3, x = shoal.way[o]!, y = shoal.way[o + 1]!, z = shoal.way[o + 2]!;
        lanterns.setMatrixAt(i, M.compose(p.set(shoal.at[o]!, shoal.at[o + 1]!, shoal.at[o + 2]!), q.setFromEuler(e.set(0, -Math.atan2(z, x), Math.atan2(y, Math.hypot(x, z) + 0.2) * 0.7)), s.setScalar(1.5 + chance(i, 12))));
      }
      lanterns.instanceMatrix.needsUpdate = true;
      let out = 0;
      paths.forEach((way, i) => {
        if (p.set(...way[2]!).distanceTo(eye) > CRABS_SEEN) return;
        const { along, going } = crabWalk(i, t), f = along * 4, k = Math.min(3, Math.floor(f)), a = way[k]!, b = way[k + 1]!, g = f - k;
        // Sideways, as crabs go.
        crabs.setMatrixAt(out, M.compose(p.set(a[0] + (b[0] - a[0]) * g, a[1] + (b[1] - a[1]) * g, a[2] + (b[2] - a[2]) * g), q.setFromEuler(e.set(0, -Math.atan2(way[4]![2] - way[0]![2], way[4]![0] - way[0]![0]) + Math.PI / 2, 0)), s.setScalar(0.9 + 0.7 * chance(i, 35))));
        go.setX(out++, Math.abs(going));
      });
      crabs.count = out;
      crabs.instanceMatrix.needsUpdate = true; go.needsUpdate = true;
    },
    dispose() {
      for (const g of mine) glows.remove(g);
      for (const o of instanced) o.dispose();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
