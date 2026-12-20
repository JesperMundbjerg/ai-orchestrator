// Sitting on the beach-volley benches (bench.ts has the rules): a pair of sunglasses lying on each
// of the four benches (one merged mesh, about 600 triangles a pair; only a pair that moves has its
// vertices written again, while it moves, so the beach's full instance budget is left alone), a click on a
// bench (a ray tested against each bench's box: nothing drawn for it) that sends the eagle there to
// sit (benchSit.ts, read by Player), and each bench's ride: a seat that stays put, on which the eagle
// picks up the glasses in its beak, puts them on and watches the rally, its head following its
// court's ball. Standing up (any movement control, as off the chairlift), the glasses slip off its
// face and lie on the bench again. Mounted under the beach's crew group (world coordinates) by
// Draw.tsx; it asks for frames only while the eagle sits here or the glasses fall back.
import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, Matrix3, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Raycaster, Vector2, Vector3, type Object3D } from "three";
import { hazed } from "../../wilds/haze.ts";
import { usePace } from "../../Pace.tsx";
import { OWL_SCALE, seatedAt, type OwlPose } from "../../owlPose.ts";
import { lift, seatPose, type SeatPose } from "../mountain/liftRide.ts";
import { COURTS } from "./region.ts";
import { approach, BENCHES, benchHit, benchSeat, DROP, GLASSES_X, GLASSES_Y, GLASSES_Z, glassesAt, lookTo, perchAt, SEAT_Y, toWorld, VIEW_PITCH, VIEW_TURN } from "./bench.ts";
import { benchOf, benchSit, type BenchRide } from "./benchSit.ts";
import { BRIDGE, GRIP, HELD, lying, sunglassesGeometry } from "./sunglasses.ts";

const BALL = "Beach rally — ball";
/** What may stand between the view and a bench: the beach's solids (Draw.tsx), and the wilds' land with its trees and rocks (wilds/Wilds.tsx; Player finds it by the same name). */
const SOLIDS = "Beach volley — solids", LAND = "Wilds — bounded landscape";
const NONE = new Quaternion();
const ease = (v: number) => { const t = v <= 0 ? 0 : v >= 1 ? 1 : v; return t * t * (3 - 2 * t); };

interface Seat {
  ride: BenchRide;
  pose: SeatPose;
  /** The eagle's middle seated here (world). */
  middle: { x: number; y: number; z: number };
  /** The glasses lying here: their matrix, and it taken apart. */
  lies: Matrix4;
  lp: Vector3;
  lq: Quaternion;
  ls: Vector3;
  /** When it sat (seconds, performance.now() / 1000), or NaN; its court's ball, found on sitting, and the head's eased turn to it. */
  since: number;
  ball: Object3D | null;
  watch: number;
  last: number;
}

export function Benches() {
  const { gl, camera, invalidate, scene } = useThree();
  const pace = usePace();
  const built = useMemo(() => {
    // One pair, and the four as one geometry: pair i is vertices [i·n, (i + 1)·n), placed by `put`.
    const pair = sunglassesGeometry(), base = pair.getAttribute("position") as BufferAttribute, normals = pair.getAttribute("normal") as BufferAttribute;
    const n = base.count, count = BENCHES.length;
    const geometry = new BufferGeometry();
    const positions = new BufferAttribute(new Float32Array(n * 3 * count), 3), turned = new BufferAttribute(new Float32Array(n * 3 * count), 3);
    const colors = new Float32Array(n * 3 * count);
    for (let i = 0; i < count; i++) colors.set(pair.getAttribute("color").array as Float32Array, i * n * 3);
    geometry.setAttribute("position", positions); geometry.setAttribute("normal", turned); geometry.setAttribute("color", new BufferAttribute(colors, 3));
    const material = hazed(new MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.35 }), "near");
    const mesh = new Mesh(geometry, material);
    mesh.name = "Beach volley — sunglasses";
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    const placed = Array.from({ length: count }, () => new Matrix4()), normal = new Matrix3(), v = new Vector3();
    /** Writes pair i's vertices placed by m (world). */
    const put = (i: number, m: Matrix4) => {
      placed[i]!.copy(m);
      normal.getNormalMatrix(m);
      for (let k = 0; k < n; k++) {
        v.fromBufferAttribute(base, k).applyMatrix4(m); positions.setXYZ(i * n + k, v.x, v.y, v.z);
        v.fromBufferAttribute(normals, k).applyMatrix3(normal).normalize(); turned.setXYZ(i * n + k, v.x, v.y, v.z);
      }
      positions.needsUpdate = true; turned.needsUpdate = true;
    };
    const s = { at: { x: 0, z: 0 }, look: { look: 0, nod: 0, roll: 0, lean: 0, watching: 0, control: 0 }, g: { held: 0, on: 0 }, ball: new Vector3(), m: new Matrix4(), p: new Vector3(), q: new Quaternion(), sc: new Vector3(), wp: new Vector3(), wq: new Quaternion(), ws: new Vector3() };
    // The glasses as they last were while carried, for falling back to the bench from there.
    const fall = { seat: -1, at: 0, p: new Vector3(), q: new Quaternion(), s: new Vector3(1, 1, 1), carried: false };
    let on = -1;
    const seats: Seat[] = BENCHES.map((b, i) => {
      const pose = benchSeat(b, seatPose());
      const middle = seatedAt(pose, { x: 0, y: 0, z: 0 });
      const spot = toWorld(b, GLASSES_X, GLASSES_Z, { x: 0, z: 0 });
      const lies = lying(new Matrix4(), spot.x, b.y + GLASSES_Y, spot.z, b.yaw, OWL_SCALE);
      const lp = new Vector3(), lq = new Quaternion(), ls = new Vector3();
      lies.decompose(lp, lq, ls);
      put(i, lies);
      const seat: Seat = {
        pose, middle, lies, lp, lq, ls, since: NaN, ball: null, watch: 0, last: 0,
        ride: {
          view: VIEW_TURN, pitch: VIEW_PITCH,
          seat: (_seconds, out) => Object.assign(out, pose),
          perch: (out: OwlPose, sit: number, seconds: number) => perch(i, out, sit, seconds),
        },
      };
      return seat;
    });

    /** Its court's ball: the rally's ball whose court is nearest this bench's. */
    const findBall = (court: number) => {
      let best: Object3D | null = null, near = Infinity;
      mesh.parent?.traverse((o) => {
        if (o.name !== BALL || !o.parent) return;
        const d = Math.hypot(o.parent.position.x - COURTS[court]!.x, o.parent.position.z - COURTS[court]!.z);
        if (d < near) { near = d; best = o; }
      });
      return best;
    };

    /** The bench's moment on top of the seated pose; the first call starts it (the eagle has just landed). */
    function perch(i: number, out: OwlPose, sit: number, seconds: number) {
      const seat = seats[i]!, b = BENCHES[i]!;
      if (on !== i) {
        on = i; seat.since = seconds; seat.ball = findBall(b.court); seat.last = seconds;
        seat.watch = 0;
        benchSit.head = head;
        if (fall.seat === i) fall.seat = -1;
      }
      const dt = Math.max(0, Math.min(0.1, seconds - seat.last));
      seat.last = seconds;
      let watch = NaN;
      if (seat.ball?.parent?.visible) {
        seat.ball.getWorldPosition(s.ball);
        seat.watch += (lookTo(b.yaw, seat.middle.x, seat.middle.z, s.ball.x, s.ball.z) - seat.watch) * (1 - Math.exp(-7 * dt));
        watch = seat.watch;
      }
      const l = perchAt(seconds - seat.since, watch, s.look);
      out.look = out.look * (1 - l.control) + l.look * sit * l.control;
      out.nod += l.nod * sit; out.roll += l.roll * sit; out.lean += l.lean * sit;
    }

    /** Each frame, from Bird, the eagle's head frame: the glasses carried by it. */
    function head(h: Matrix4) {
      if (on < 0) return;
      const seat = seats[on]!, g = glassesAt(performance.now() / 1000 - seat.since, s.g);
      if (g.held <= 0) return;
      // In the beak, turned, sliding onto its eyes; then in the world, from where they lay.
      s.p.set(GRIP[0] + (BRIDGE[0] - GRIP[0]) * g.on, GRIP[1] + (BRIDGE[1] - GRIP[1]) * g.on, GRIP[2] + (BRIDGE[2] - GRIP[2]) * g.on);
      s.q.copy(HELD).slerp(NONE, g.on);
      s.m.compose(s.p, s.q, s.sc.set(1, 1, 1)).premultiply(h).decompose(s.wp, s.wq, s.ws);
      s.wp.lerpVectors(seat.lp, s.wp, g.held); s.wq.slerpQuaternions(seat.lq, s.wq, g.held); s.ws.lerpVectors(seat.ls, s.ws, g.held);
      put(on, s.m.compose(s.wp, s.wq, s.ws));
      fall.p.copy(s.wp); fall.q.copy(s.wq); fall.s.copy(s.ws); fall.carried = true;
    }

    /** Stood up from seat `i`: the glasses fall back from where they were. */
    function stand(now: number) {
      const i = on;
      on = -1;
      benchSit.head = null;
      if (fall.carried) { fall.seat = i; fall.at = now; fall.carried = false; }
      else put(i, seats[i]!.lies);
    }
    /** Falling back: off its face and onto the bench, over DROP. */
    function falling(now: number) {
      const seat = seats[fall.seat]!, k = ease((now - fall.at) / DROP);
      s.wp.lerpVectors(fall.p, seat.lp, k); s.wq.slerpQuaternions(fall.q, seat.lq, k); s.ws.lerpVectors(fall.s, seat.ls, k);
      put(fall.seat, s.m.compose(s.wp, s.wq, s.ws));
      if (k >= 1) fall.seat = -1;
    }
    const shown = () => { for (let o: Object3D | null = mesh; o; o = o.parent) if (!o.visible) return false; return true; };
    const state = () => ({ seated: on, since: on < 0 ? null : seats[on]!.since, falling: fall.seat, glasses: placed.map((m) => { const p = new Vector3().setFromMatrixPosition(m); return [p.x, p.y, p.z]; }) });
    pair.dispose();
    return { mesh, geometry, material, seats, stand, falling, fall, shown, state, current: () => on };
  }, []);

  useEffect(() => {
    const { mesh, seats, shown } = built;
    // A click (not a drag) on a bench sends the eagle there to sit.
    const el = gl.domElement, raycaster = new Raycaster(), ndc = new Vector2();
    let pressed: { x: number; y: number } | null = null;
    const press = (e: PointerEvent) => void (pressed = e.button === 0 ? { x: e.clientX, y: e.clientY } : null);
    const release = (e: PointerEvent) => {
      const from = pressed;
      pressed = null;
      if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 6 || lift.skiing || !shown()) return;
      const rect = el.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const { origin: o, direction: d } = raycaster.ray, hit = benchHit(o.x, o.y, o.z, d.x, d.y, d.z);
      if (hit.bench < 0) return;
      // Only a bench in sight: nothing drawn of the beach (a stand, a palm; the bench itself lies
      // inside its box) or of the land (the ground, its trees and rocks) in front of its box.
      raycaster.far = hit.distance;
      const blockers = [mesh.parent?.parent?.getObjectByName(SOLIDS), scene.getObjectByName(LAND)].filter((x): x is Object3D => !!x);
      const seen = (x: Object3D | null) => { for (; x; x = x.parent) if (!x.visible) return false; return true; };
      const blocked = raycaster.intersectObjects(blockers, true).some((h) => seen(h.object));
      raycaster.far = Infinity;
      if (blocked) return;
      const seat = seats[hit.bench]!;
      if (lift.riding === seat.ride) return;
      benchSit.call = { ...approach(BENCHES[hit.bench]!, seat.middle), ride: seat.ride };
      invalidate();
    };
    el.addEventListener("pointerdown", press);
    el.addEventListener("pointerup", release);
    if (new URLSearchParams(location.search).has("wildsMeasure")) {
      // For the headless check: where on the screen each bench's seat is, and what the bench is doing.
      (window as unknown as { __bench: unknown }).__bench = {
        screen: (i: number) => {
          const b = BENCHES[i]!, v = new Vector3(b.x, b.y + SEAT_Y + 0.1, b.z).project(camera), rect = el.getBoundingClientRect();
          return Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && v.z < 1 ? { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height } : null;
        },
        state: built.state,
        riding: () => benchOf(lift.riding) !== null,
      };
    }
    return () => {
      el.removeEventListener("pointerdown", press);
      el.removeEventListener("pointerup", release);
      if (benchOf(lift.riding) && seats.some((s) => s.ride === lift.riding)) lift.riding = null;
      benchSit.head = null;
      benchSit.call = null;
      delete (window as unknown as { __bench?: unknown }).__bench;
      mesh.geometry.dispose();
      built.material.dispose();
      mesh.dispose();
    };
  }, [built, gl, camera, invalidate, scene]);

  useFrame(() => {
    const { seats, fall } = built, now = performance.now() / 1000, on = built.current();
    if (on >= 0 && lift.riding !== seats[on]!.ride) built.stand(now);
    if (fall.seat >= 0) built.falling(now);
    // The eagle sways and watches on the bench, and the glasses move: frames, at the usual pace.
    if ((built.current() >= 0 || fall.seat >= 0) && built.shown()) pace?.moved(now * 1000);
  });

  return <primitive object={built.mesh} />;
}
