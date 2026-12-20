// Sitting by the beach-volley courts (bench.ts has the rules): a pair of sunglasses waiting on each
// seat, the four benches' and the stands' (one merged mesh, within PAIR_TRIANGLES a pair; only a pair
// that moves has its vertices written again, while it moves, so the beach's instance budget is left
// alone), a click on a seat (a ray tested against each seat's box: nothing drawn for it) that sends
// the eagle there to sit (benchSit.ts, read by Player), and each seat's ride: a seat that stays put,
// on which the eagle's left wing reaches for the glasses, takes them by the hinge with its tip,
// brings them up and settles them on its face, then folds; it watches the rally, its head following
// its court's ball. Standing up (any movement control, as off the chairlift), the wing takes them off
// and flicks them back onto the seat. The wing is the eagle's own: Bird moves it each frame where
// `benchSit.reach` says, and the glasses follow its hand, then its head, in the eagle's final pose
// (`benchSit.head`). Mounted under the beach's crew group (world coordinates) by Draw.tsx; it asks
// for frames only while the eagle sits here or the glasses fall back.
import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, Matrix3, Matrix4, Mesh, Quaternion, Raycaster, Vector2, Vector3, type Object3D } from "three";
import { usePace } from "../../Pace.tsx";
import { HAND_TIP } from "../../eagleRig.ts";
import { OWL_SCALE, seatedAt, type OwlPose } from "../../owlPose.ts";
import { lift, seatPose, type SeatPose } from "../mountain/liftRide.ts";
import { COURTS } from "./region.ts";
import { approach, benchHit, benchSeat, DROP, droppingAt, GLASSES_Z, glassesAt, lookTo, perchAt, RELEASE, SEATS, toWorld, VIEW_PITCH, VIEW_TURN, wingTarget } from "./bench.ts";
import { benchOf, benchSit, WING, type BenchRide } from "./benchSit.ts";
import { BRIDGE, HINGE, lying, sunglassesGeometry } from "./sunglasses.ts";
import { sunglassesMaterial } from "./sunglassesLook.ts";

const BALL = "Beach rally — ball";
/** What may stand between the view and a seat: the beach's solids (Draw.tsx), and the wilds' land with its trees and rocks (wilds/Wilds.tsx; Player finds it by the same name). */
const SOLIDS = "Beach volley — solids", LAND = "Wilds — bounded landscape";
/** In the model's frame, the wing's tip (eagleRig HAND_TIP, the reaching side's), and where it brings the glasses' hinge before sliding them on (out to its side and in front of its face) and pulls it to taking them off. */
const TIP = new Vector3(HAND_TIP[0] * WING, HAND_TIP[1], HAND_TIP[2]);
const HINGE_AT = new Vector3(...HINGE), FRONT = new Vector3(HINGE[0] - 0.04, HINGE[1] + 0.015, HINGE[2] - 0.11), PULLED = new Vector3(HINGE[0] - 0.09, HINGE[1] + 0.01, HINGE[2] - 0.06);
/** The hinge from the bridge (the geometry's origin). */
const HINGE_LOCAL = new Vector3(HINGE[0] - BRIDGE[0], HINGE[1] - BRIDGE[1], HINGE[2] - BRIDGE[2]);
/** Thrown back onto the seat, the glasses arc this high (metres). */
const TOSS = 0.12;
/** The wing flicks them back only while the head is this near the seat (metres): flying off, it lets them go. */
const FLICK_NEAR = 1.4;
const ease = (v: number) => { const t = v <= 0 ? 0 : v >= 1 ? 1 : v; return t * t * (3 - 2 * t); };

interface Seat {
  ride: BenchRide;
  pose: SeatPose;
  /** The eagle's middle seated here (world). */
  middle: { x: number; y: number; z: number };
  /** The glasses lying here: their matrix, it taken apart, and their hinge (world). */
  lies: Matrix4;
  lp: Vector3;
  lq: Quaternion;
  ls: Vector3;
  hinge: Vector3;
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
    // One pair, and every seat's as one geometry: pair i is vertices [i·n, (i + 1)·n), placed by `put`.
    const pair = sunglassesGeometry(), base = pair.getAttribute("position") as BufferAttribute, normals = pair.getAttribute("normal") as BufferAttribute;
    const n = base.count, count = SEATS.length;
    const geometry = new BufferGeometry();
    const positions = new BufferAttribute(new Float32Array(n * 3 * count), 3), turned = new BufferAttribute(new Float32Array(n * 3 * count), 3);
    const colors = new Float32Array(n * 3 * count), lens = new Float32Array(n * count);
    for (let i = 0; i < count; i++) { colors.set(pair.getAttribute("color").array as Float32Array, i * n * 3); lens.set(pair.getAttribute("lens").array as Float32Array, i * n); }
    geometry.setAttribute("position", positions); geometry.setAttribute("normal", turned); geometry.setAttribute("color", new BufferAttribute(colors, 3)); geometry.setAttribute("lens", new BufferAttribute(lens, 1));
    // A gold frame and blue-violet mirror lenses, reflecting their own beach sky (sunglassesLook.ts).
    const material = sunglassesMaterial();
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
    const s = {
      look: { look: 0, nod: 0, roll: 0, lean: 0, watching: 0, control: 0 }, g: { reach: 0, held: 0, lift: 0, on: 0 }, d: { reach: 0, pull: 0, fly: 0 },
      ball: new Vector3(), m: new Matrix4(), worn: new Matrix4(), hp: new Vector3(), hq: new Quaternion(), hs: new Vector3(),
      grip: new Vector3(), cp: new Vector3(), cq: new Quaternion(), cs: new Vector3(), wp: new Vector3(), wq: new Quaternion(), ws: new Vector3(),
      face: new Vector3(), front: new Vector3(), pulled: new Vector3(), off: new Vector3(),
    };
    // The glasses as they were let go of on standing up, for flying back to the seat from there.
    const fall = { seat: -1, at: 0, p: new Vector3(), q: new Quaternion(), s: new Vector3(1, 1, 1) };
    let on = -1;
    const seats: Seat[] = SEATS.map((b, i) => {
      const pose = benchSeat(b, seatPose());
      const middle = seatedAt(pose, { x: 0, y: 0, z: 0 });
      // Lying facing away from the court, so the hinge nearer the eagle is the one its left wing takes.
      const spot = toWorld(b, b.glassesX, GLASSES_Z, { x: 0, z: 0 });
      const lies = lying(new Matrix4(), spot.x, b.y + b.glassesY, spot.z, b.yaw + Math.PI, OWL_SCALE);
      const lp = new Vector3(), lq = new Quaternion(), ls = new Vector3();
      lies.decompose(lp, lq, ls);
      put(i, lies);
      const seat: Seat = {
        pose, middle, lies, lp, lq, ls, hinge: HINGE_LOCAL.clone().applyMatrix4(lies), since: NaN, ball: null, watch: 0, last: 0,
        ride: {
          view: VIEW_TURN, pitch: VIEW_PITCH,
          seat: (_seconds, out) => Object.assign(out, pose),
          perch: (out: OwlPose, sit: number, seconds: number) => perch(i, out, sit, seconds),
        },
      };
      return seat;
    });

    /** Its court's ball: the rally's ball whose court is nearest this seat's. */
    const findBall = (court: number) => {
      let best: Object3D | null = null, near = Infinity;
      mesh.parent?.traverse((o) => {
        if (o.name !== BALL || !o.parent) return;
        const d = Math.hypot(o.parent.position.x - COURTS[court]!.x, o.parent.position.z - COURTS[court]!.z);
        if (d < near) { near = d; best = o; }
      });
      return best;
    };

    /** The seat's moment on top of the seated pose; the first call starts it (the eagle has just landed). */
    function perch(i: number, out: OwlPose, sit: number, seconds: number) {
      const seat = seats[i]!, b = SEATS[i]!;
      if (on !== i) {
        if (on >= 0) stand(seconds);
        on = i; seat.since = seconds; seat.ball = findBall(b.court); seat.last = seconds;
        seat.watch = 0;
        benchSit.reach = reach; benchSit.head = head;
        if (fall.seat === i) { put(i, seat.lies); fall.seat = -1; }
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

    /** Stood up (the ride is no longer this seat's): the wing takes the glasses off if they were taken. */
    const sync = (now: number) => { if (on >= 0 && lift.riding !== seats[on]!.ride) stand(now); };

    /** Each frame, from Bird, with the head's frame: where the wing's tip goes, and how far it reaches. */
    function reach(h: Matrix4, target: Vector3): number {
      const now = performance.now() / 1000;
      sync(now);
      if (on >= 0) {
        const seat = seats[on]!, g = glassesAt(now - seat.since, s.g);
        if (g.reach <= 0) return 0;
        wingTarget(g, seat.hinge, s.front.copy(FRONT).applyMatrix4(h), s.face.copy(HINGE_AT).applyMatrix4(h), target);
        return g.reach;
      }
      if (fall.seat < 0) return 0;
      // Standing up: from its face, pulled off to its side, then a flick towards the seat as it lets go.
      const seat = seats[fall.seat]!, d = droppingAt(now - fall.at, s.d);
      s.face.copy(HINGE_AT).applyMatrix4(h); s.pulled.copy(PULLED).applyMatrix4(h);
      target.lerpVectors(s.face, s.pulled, d.pull).lerp(seat.hinge, 0.5 * d.fly);
      const near = 1 - ease((s.face.distanceTo(seat.hinge) - FLICK_NEAR) / 0.4);
      return d.reach * near;
    }

    /** The glasses held at the wing's tip by their hinge, turned to `q`, at scale `sc`: their place into s.cp. */
    const atTip = (hand: Matrix4, q: Quaternion, sc: Vector3) => {
      s.grip.copy(TIP).applyMatrix4(hand);
      s.off.copy(HINGE_LOCAL).multiply(sc).applyQuaternion(q);
      return s.cp.copy(s.grip).sub(s.off);
    };

    /** Each frame, from Bird, the head's and the wing's hand's frames in the eagle's final pose: the glasses carried by them. */
    function head(h: Matrix4, hand: Matrix4) {
      const now = performance.now() / 1000;
      sync(now);
      s.worn.copy(h).multiply(s.m.makeTranslation(BRIDGE[0], BRIDGE[1], BRIDGE[2])).decompose(s.hp, s.hq, s.hs);
      if (on >= 0) {
        const seat = seats[on]!, g = glassesAt(now - seat.since, s.g);
        if (g.held <= 0) return;
        // At the wing's tip, turning from how they lay to face forward as it brings them up; taken
        // from the seat as the tip closes on them; slid from the tip onto its face.
        s.cq.slerpQuaternions(seat.lq, s.hq, g.lift); s.cs.lerpVectors(seat.ls, s.hs, g.lift);
        atTip(hand, s.cq, s.cs);
        s.wp.lerpVectors(seat.lp, s.cp, g.held); s.wq.slerpQuaternions(seat.lq, s.cq, g.held); s.ws.lerpVectors(seat.ls, s.cs, g.held);
        s.wp.lerp(s.hp, g.on); s.wq.slerp(s.hq, g.on); s.ws.lerp(s.hs, g.on);
        put(on, s.m.compose(s.wp, s.wq, s.ws));
        fall.p.copy(s.wp); fall.q.copy(s.wq); fall.s.copy(s.ws);
        return;
      }
      if (fall.seat < 0) return;
      const d = droppingAt(now - fall.at, s.d);
      if (now - fall.at >= RELEASE) return;
      // Pulled off by the wing's tip, still facing forward.
      atTip(hand, s.hq, s.hs);
      s.wp.lerpVectors(s.hp, s.cp, d.pull);
      put(fall.seat, s.m.compose(s.wp, s.hq, s.hs));
      fall.p.copy(s.wp); fall.q.copy(s.hq); fall.s.copy(s.hs);
    }

    /** Stood up from the seat it was on: the glasses come off with the wing if it had them, else stay. */
    function stand(now: number) {
      const i = on, g = glassesAt(now - seats[i]!.since, s.g);
      on = -1;
      if (g.held > 0) {
        // A pair still on its way back elsewhere is put down at once.
        if (fall.seat >= 0 && fall.seat !== i) put(fall.seat, seats[fall.seat]!.lies);
        fall.seat = i; fall.at = now;
      }
      else { put(i, seats[i]!.lies); if (fall.seat < 0) benchSit.reach = benchSit.head = null; }
    }
    /** Let go of: off the wing's tip and onto the seat, an arc over DROP − RELEASE. */
    function falling(now: number) {
      const t = now - fall.at;
      if (t < RELEASE) return;
      const seat = seats[fall.seat]!, k = droppingAt(t, s.d).fly;
      s.wp.lerpVectors(fall.p, seat.lp, k); s.wp.y += TOSS * Math.sin(Math.PI * k);
      s.wq.slerpQuaternions(fall.q, seat.lq, k); s.ws.lerpVectors(fall.s, seat.ls, k);
      put(fall.seat, s.m.compose(s.wp, s.wq, s.ws));
      if (t >= DROP) { put(fall.seat, seat.lies); fall.seat = -1; if (on < 0) benchSit.reach = benchSit.head = null; }
    }
    const shown = () => { for (let o: Object3D | null = mesh; o; o = o.parent) if (!o.visible) return false; return true; };
    const state = () => ({ seated: on, since: on < 0 ? null : seats[on]!.since, falling: fall.seat, glasses: placed.map((m) => { const p = new Vector3().setFromMatrixPosition(m); return [p.x, p.y, p.z]; }) });
    pair.dispose();
    return { mesh, geometry, material, seats, sync, falling, fall, shown, state, current: () => on };
  }, []);

  useEffect(() => {
    const { mesh, seats, shown } = built;
    // A click (not a drag) on a seat sends the eagle there to sit.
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
      // Only a seat in sight: nothing drawn of the beach (a stand, a palm; the seat itself lies
      // inside its box) or of the land (the ground, its trees and rocks) in front of its box.
      raycaster.far = hit.distance;
      const blockers = [mesh.parent?.parent?.getObjectByName(SOLIDS), scene.getObjectByName(LAND)].filter((x): x is Object3D => !!x);
      const seen = (x: Object3D | null) => { for (; x; x = x.parent) if (!x.visible) return false; return true; };
      const blocked = raycaster.intersectObjects(blockers, true).some((h) => seen(h.object));
      raycaster.far = Infinity;
      if (blocked) return;
      const seat = seats[hit.bench]!;
      if (lift.riding === seat.ride) return;
      benchSit.call = { ...approach(SEATS[hit.bench]!, seat.middle), ride: seat.ride };
      invalidate();
    };
    el.addEventListener("pointerdown", press);
    el.addEventListener("pointerup", release);
    if (new URLSearchParams(location.search).has("wildsMeasure")) {
      // For the headless check: where on the screen each seat is, and what the seats are doing.
      (window as unknown as { __bench: unknown }).__bench = {
        count: SEATS.length,
        kind: (i: number) => SEATS[i]!.kind,
        screen: (i: number) => {
          const b = SEATS[i]!, v = new Vector3(b.x, b.y + b.top + 0.1, b.z).project(camera), rect = el.getBoundingClientRect();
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
      benchSit.reach = null;
      benchSit.head = null;
      benchSit.call = null;
      delete (window as unknown as { __bench?: unknown }).__bench;
      mesh.geometry.dispose();
      built.material.envMap?.dispose();
      built.material.dispose();
      mesh.dispose();
    };
  }, [built, gl, camera, invalidate, scene]);

  useFrame(() => {
    const { fall } = built, now = performance.now() / 1000;
    built.sync(now);
    if (fall.seat >= 0) built.falling(now);
    // The eagle sways and watches on the seat, its wing moves, the glasses move: frames, at the usual pace.
    if ((built.current() >= 0 || fall.seat >= 0) && built.shown()) pace?.moved(now * 1000);
  });

  return <primitive object={built.mesh} />;
}
