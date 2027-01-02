// Dev-only page for test/people.viewer.mjs: the world's people in one light, posed as the beach and the mountain pose
// them, so they can be looked at close and side by side. `window.__shot(name)` draws a named view.
import { AmbientLight, Color, DirectionalLight, Fog, Frustum, HemisphereLight, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Quaternion, Scene, Vector3, WebGLRenderer, PCFSoftShadowMap } from "three";
import { Crowd, SIZES, type Person } from "../src/ui/world/people/crowd.ts";
import { PeopleStore } from "../src/ui/world/people/model.ts";
import { newPose } from "../src/ui/world/people/figure.ts";
import { BONES, P, POSE_LEN, poseBones } from "../src/ui/world/regions/beach/athlete.ts";
import { follow, player, sunbather, things } from "../src/ui/world/regions/beach/athletePeople.ts";
import { SUN_LOOKS, sunPose } from "../src/ui/world/regions/beach/athleteSun.ts";
import { makeRally, newFrame, rallyAt } from "../src/ui/world/regions/beach/rally.ts";
import { colleague } from "../src/ui/world/people/office.ts";
import { lookFor } from "../src/ui/world/look.ts";
import { carving, sitting, standing, poles, type Manner } from "../src/ui/world/regions/mountain/skiPose.ts";
import { skier } from "../src/ui/world/regions/mountain/skiPeople.ts";
import { chair } from "../src/ui/world/regions/mountain/skiShapes.ts";

const q = new URLSearchParams(location.search), W = Number(q.get("w") ?? 1600), H = Number(q.get("h") ?? 1000);
const gl = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
gl.setSize(W, H); gl.setPixelRatio(1);
gl.shadowMap.enabled = true; gl.shadowMap.type = PCFSoftShadowMap;
document.body.append(gl.domElement);
const scene = new Scene();
scene.background = new Color("#bcd6ea");
scene.fog = new Fog("#bcd6ea", 60, 112);
scene.add(new HemisphereLight("#dcecff", "#b9a98c", 1.25), new AmbientLight("#ffffff", 0.35));
const sun = new DirectionalLight("#fff1d8", 2.6);
sun.position.set(5, 9, 7);
scene.add(sun);
const floor = new Mesh(new PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: "#e9e4da", roughness: 1 }));
scene.add(floor);
const store = new PeopleStore("people.glb");
/** Eight agents, chosen to show each kind of clothes, hair and thing on the head. */
const AGENTS: [id: string, name: string][] = (q.get("agents") ?? "").split(",").filter(Boolean).map((s) => s.split(":") as [string, string]);

const M = new Matrix4(), pose = newPose();
const EASY: Manner = { low: 0.4, wide: 0.5, phase: 1.2, scale: 1 };

async function main() {
  const model = await store.use(gl);
  const athlete = new Float32Array(BONES * 16), script = makeRally(7), frame = newFrame();
  const stand = new Float64Array(POSE_LEN);
  const set = (o: Partial<Record<keyof typeof P, number>>) => { stand.fill(0); for (const k in o) stand[P[k as keyof typeof P]] = o[k as keyof typeof P]!; };
  const list: Person[] = [
    player({ ...script.looks[0]!, hair: 0, hat: 0, glasses: false, skin: "#d9a07a", hairColor: "#3b2516" }, 0),
    player({ ...script.looks[2]!, hair: 1, hat: 0, glasses: false, skin: "#e6b590", hairColor: "#8a5a2c" }, 1),
    skier(0), skier(1), skier(2), skier(3),
    player({ ...script.looks[0]!, hair: 0, hat: 1, glasses: true, skin: "#8a5433", hairColor: "#1d1512" }, 1),
    player({ ...script.looks[2]!, hair: 1, hat: 2, glasses: true, skin: "#f1c9a5", hairColor: "#d9b46a" }, 3),
    ...SUN_LOOKS.slice(0, 6).map(sunbather),
  ];
  const crowd = new Crowd(model, list, "people");
  scene.add(crowd.mesh);
  const put = (i: number, x: number, y: number, z: number, yaw: number, scale = 1) => { crowd.show(i, true); crowd.write(i, M.compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw), new Vector3(scale, scale, scale))); };
  const asAthlete = (i: number, o: Parameters<typeof set>[0], x: number, z: number, yaw: number, scale = 1) => {
    set(o);
    poseBones(stand, 0, 0, 0, 0, { ...script.looks[0]!, scale: 1 }, athlete, 0);
    follow(crowd.figure(i), athlete, 0, 1);
    put(i, x, 0, z, yaw, scale);
  };
  const READY = { PITCH: 0.1, BEND: 0.22, L_FLEX: 0.45, R_FLEX: 0.4, L_ABD: 0.18, R_ABD: 0.18, L_ELBOW: 0.7, R_ELBOW: 0.75, L_HIP: 0.35, R_HIP: 0.35, L_KNEE: 0.55, R_KNEE: 0.55, L_HIP_ABD: 0.12, R_HIP_ABD: 0.12 };
  const ski = (i: number, how: "carve" | "stand" | "sit", x: number, y: number, z: number, yaw: number, edge = 0.4) => {
    if (how === "carve") carving(pose, EASY, edge, 0.3 * Math.sign(edge), 0, 0.8); else if (how === "stand") standing(pose, EASY, 2, 0); else sitting(pose, EASY, 2, 1);
    const f = crowd.figure(i);
    f.solve(pose); poles(f);
    const lean = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), how === "carve" ? -edge : 0));
    crowd.show(i, true);
    crowd.write(i, M.compose(new Vector3(x, y, z), lean, new Vector3(1, 1, 1)));
  };
  const flat = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8 });
  const seats = [new Mesh(chair(), flat), new Mesh(chair(), flat)];
  for (const o of seats) { scene.add(o); o.visible = false; }
  const at = (o: Mesh, x: number, y: number, z: number, yaw: number) => { o.visible = true; o.position.set(x, y, z); o.rotation.y = yaw; };

  const office = await new PeopleStore("people-office.glb").use(gl).catch(() => null), looks = AGENTS.map(([id, name]) => lookFor(id, name));
  const staff = office && new Crowd(office, looks.map((l, i) => colleague(l, i * 7 + 1)), "office");
  if (staff) scene.add(staff.mesh);
  const row = (z: number, yaw = 0) => looks.forEach((l, i) => {
    const x = (i - 3.5) * 0.92, turn = yaw + (i % 2 ? 0.25 : -0.25);
    const f = staff!.figure(i), w = l.who === "w" ? 0.9 : 1;
    pose.hips.set(0.01, 0.999, -0.01); pose.yaw = pose.twist = 0; pose.tilt = 0.02; pose.bend = 0.04; pose.side = 0; pose.look.set(0.3, 1.6, 6);
    for (const n of ["L", "R"] as const) { const k = n === "L" ? 1 : -1; pose.feet[n].at.set(k * 0.11, 0.089, n === "L" ? 0.03 : -0.02); pose.feet[n].yaw = k * 0.14; pose.feet[n].pitch = 0; pose.hands[n].at.set(k * 0.27 * w, 0.865, 0.05); pose.hands[n].axis.set(0, 0.1, 1); pose.hands[n].curl = 0.3; }
    f.solve(pose);
    // The lids, out of sight behind the eyes.
    f.turn.gear_L.copy(f.turn.head); f.at.gear_L.copy(f.rest.head).negate().add(new Vector3(0, 0, name === "blink" ? 0 : -0.014)).applyQuaternion(f.turn.head).add(f.at.head);
    staff!.show(i, true); staff!.write(i, M.compose(new Vector3(x, 0, z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), turn), new Vector3(l.height, l.height, l.height)));
  });
  let name = "";

  const camera = new PerspectiveCamera(40, W / H, 0.05, 200), frustum = new Frustum();
  const view = (from: [number, number, number], to: [number, number, number], fov = 40) => { camera.fov = fov; camera.position.set(...from); camera.lookAt(...to); camera.updateProjectionMatrix(); camera.updateMatrixWorld(); };
  const swap = (metres: number) => view([0, 1.45, (metres * H) / (2 * Math.tan(Math.PI / 9))], [0, 0.95, 0], 40);
  const views: Record<string, () => void> = {
    staff: () => { row(0); view([0, 1.35, 6.3], [0, 0.98, 0], 40); },
    staffback: () => { row(0, Math.PI); view([0, 1.35, 6.3], [0, 0.98, 0], 40); },
    staffleft: () => { row(0); view([-1.9, 1.6, 2.3], [-1.9, 1.45, 0], 46); },
    staffright: () => { row(0); view([1.9, 1.6, 2.3], [1.9, 1.45, 0], 46); },
    staffnape: () => { row(0, Math.PI); view([-1.9, 2.0, 2.3], [-1.9, 1.45, 0], 46); },
    blink: () => { row(0); view([-1.9, 1.75, 1.3], [-1.9, 1.68, 0], 40); },
    staffhips: () => { row(0); view([1.0, 1.0, 1.9], [1.0, 0.85, 0], 46); },
    lineup: () => {
      asAthlete(0, READY, -2.05, 0, 0.3); asAthlete(1, READY, -1.0, 0, 0.1, 0.95);
      ski(2, "carve", 0.35, 0, 0, -0.45, 0.32); ski(3, "stand", 1.5, 0, 0, -0.25);
      at(seats[0]!, 3.0, 3.35, 0, -0.5); ski(4, "sit", 3.0 - 0.42 * Math.cos(0.5), 0.6, -0.42 * Math.sin(0.5), -0.5); ski(5, "sit", 3.0 + 0.42 * Math.cos(0.5), 0.6, 0.42 * Math.sin(0.5), -0.5);
      view([0, 1.45, 7.2], [0, 0.95, 0], 36);
    },
    faces: () => { asAthlete(0, {}, -0.55, 0, 0.25); asAthlete(1, {}, -0.1, 0, 0.1, 0.96); asAthlete(6, {}, 0.38, 0, -0.1); asAthlete(7, {}, 0.85, 0, -0.35, 0.96); view([0.15, 1.72, 2.1], [0.15, 1.62, 0], 34); },
    face: () => { asAthlete(0, {}, -0.17, 0, 0.35); asAthlete(1, {}, 0.18, 0, -0.3, 0.98); view([0, 1.70, 1.05], [0, 1.69, 0], 34); },
    bodies: () => { asAthlete(0, READY, -1.5, 0, 0.5); asAthlete(1, READY, -0.5, 0, -0.5, 0.95); asAthlete(6, { L_FLEX: 2.9, R_FLEX: 2.9, L_ELBOW: 0.3, R_ELBOW: 0.3, AIR: 0.3, L_KNEE: 0.5, R_KNEE: 0.7, BEND: -0.2 }, 0.6, 0, 0.3); asAthlete(7, { PITCH: 0.35, BEND: 0.3, L_FLEX: 1.0, R_FLEX: 1.0, L_HIP: 1.35, R_HIP: 1.25, L_KNEE: 1.5, R_KNEE: 1.5, L_HIP_ABD: 0.2, R_HIP_ABD: 0.2, L_TWIST: -0.3, R_TWIST: -0.3 }, 1.7, 0, -0.5, 0.95); view([0, 1.3, 5.2], [0.1, 1.05, 0], 36); },
    back: () => { asAthlete(0, READY, -1.2, 0, 2.7); asAthlete(1, READY, -0.3, 0, 3.4, 0.95); ski(2, "carve", 0.7, 0, 0, 2.6, -0.3); ski(3, "stand", 1.7, 0, 0, 3.5); view([0, 1.4, 5.0], [0.1, 0.95, 0], 36); },
    skiers: () => { ski(2, "carve", -1.6, 0, 0, -0.9, 0.55); ski(3, "carve", 0, 0, 0, 0.5, -0.5); ski(4, "stand", 1.4, 0, 0, -0.3); view([0, 1.3, 4.9], [0, 0.85, 0], 38); },
    rider: () => { at(seats[0]!, 0, 2.75 + 0.6, 0, -0.6); ski(4, "sit", -0.42 * Math.cos(0.6), 0.6, -0.42 * Math.sin(0.6), -0.6); ski(5, "sit", 0.42 * Math.cos(0.6), 0.6, 0.42 * Math.sin(0.6), -0.6); view([0, 1.2, 3.9], [0, 0.85, 0], 36); },
    // As far off as crowd.ts changes to the middle and the smallest size (SIZES), for comparing both at that distance.
    swap1: () => { views.lineup!(); swap(SIZES[0]); },
    swap2: () => { views.lineup!(); swap(SIZES[1]); },
    sun: () => {
      SUN_LOOKS.slice(0, 6).forEach((look, k) => { sunPose(look, 3, 0, 0, 0, 0, athlete, 0); const f = crowd.figure(8 + k); follow(f, athlete, 0, look.scale); things(f, athlete, 0, look); crowd.show(8 + k, true); crowd.write(8 + k, M.makeScale(look.scale, look.scale, look.scale).setPosition(k * 1.05 - 2.6, 0, 0)); });
      view([1.2, 2.6, -3.2], [0, 0.4, 0], 46);
    },
    play: () => { rallyAt(script, Number(q.get("t") ?? 5), frame); void frame; view([6, 2.4, 6], [0, 1, 0]); },
  };
  (window as unknown as { __shot: (n: string, size?: number) => number }).__shot = (shot, size) => {
    name = shot;
    looks.forEach((_, i) => staff?.show(i, false));
    for (const o of seats) o.visible = false;
    list.forEach((_, i) => crowd.show(i, false));
    views[name]!();
    frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (size !== undefined) { crowd.sized(size); staff?.sized(size); }
    gl.render(scene, camera); gl.render(scene, camera);
    return gl.info.render.triangles;
  };
  document.title = "ready";
}
void main().catch((e) => { console.error(e); document.title = `failed ${e}`; });
