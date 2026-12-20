import { lazy, Suspense, useEffect, useRef, useSyncExternalStore, type LazyExoticComponent } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Euler, Quaternion, Vector3, type Fog, type Group, type InstancedMesh, type Mesh, type Object3D, type PerspectiveCamera } from "three";
import { away, CHUNK, chunkAt, walkingHeight } from "./wilds/land.ts";
import { lift, seatPose, skiPose, skisHere, type Riding, type Skiing } from "./regions/mountain/liftRide.ts";
import { WORLD } from "./regions/index.ts";
import { diveFloor } from "./regions/beach/dive.ts";
import { benchOf, benchSit } from "./regions/beach/benchSit.ts";
import { WALL_H, type Vec2 } from "./spatial.ts";
import type { Rect } from "./building.ts";
import { usePace } from "./Pace.tsx";
import { Bird } from "./Bird.tsx";
import { advanceFlap, FLIGHT_HEIGHT, flightMotion, flightPose, glideWeight } from "./flight.ts";
import { OWL_SCALE, owlPose, poseOwl, seatedAt, settle, SIT_HEIGHT, standingAt } from "./owlPose.ts";
import { BOOST_OFF, boostFovKick, boostLevel, boostSpeed, boostStep, boostTop } from "./jetpack.ts";
import { Jetpack } from "./jetpackMesh.tsx";
import { travel } from "./areas.ts";
import { along, bank, easeRates, flyInput, lowestPitch, rates, readKeys, rise, tilt } from "./flyControls.ts";
import { avatarById, avatarChoice, avatarFraming, avatarMotion, type AvatarId } from "./avatars/registry.ts";
import type { Butterfly } from "./avatars/Butterfly.tsx";

/** The animals other than the eagle, each drawn by its own module (and model), fetched only once chosen. */
const DRAWERS: Partial<Record<AvatarId, LazyExoticComponent<typeof Butterfly>>> = {
  butterfly: lazy(() => import("./avatars/Butterfly.tsx").then((m) => ({ default: m.Butterfly }))),
};

const EYE = FLIGHT_HEIGHT + 0.55;
const WALK = 4.2;
const RUN = 9;
const FOV = 62;
const FOV_MIN = 18;
const FOV_MAX = 80;
/** Looking down on the whole building from above, at full lift. */
const OVERVIEW_PITCH = -1.35;
const LEVEL_PITCH = -0.12;
/** Getting on a chair or the skis from up to this far away, the owl glides there (eased); further, it is put there. */
const GLIDE_FAR = 12;
/** On the chair the view starts this far down, over the seat's back onto the owl sitting in it. */
const RIDE_PITCH = -0.4;
/** Over the ride's last metres the view eases back up to level, to see the top station (and the skis waiting there) on arrival. */
const ARRIVING = 14;
/** On skis, the view looks this far down the slope at first; the first seconds it turns to face down the run. */
const SKI_PITCH = -0.32;
const TURN_IN = 2.5;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** The lowest the eagle may be here: the seabed's margin in the beach sea while its reef is mounted (regions/beach/dive.ts), else the surface or the ground. */
const floorAt = (x: number, z: number, bounds: Rect) => diveFloor(x, z, bounds) ?? walkingHeight(x, z, bounds);
/** The view's yaw (0 looks to -z) facing a heading in the lift's convention (atan2(dx, dz)). */
const facing = (heading: number) => Math.atan2(Math.sin(heading), -Math.cos(heading));
/** How far above the snow the camera would be (less 0.6 m) standing back from the owl along a view pitched so. */
function headroom(camera: PerspectiveCamera, pitch: number, yaw: number, framing: { distance: number; drop: number }, x: number, y: number, z: number, offset: Vector3, bounds: Rect): number {
  camera.rotation.set(pitch, -yaw, 0, "YXZ");
  offset.set(0, -framing.drop, -framing.distance).applyQuaternion(camera.quaternion);
  return y - offset.y - (walkingHeight(x - offset.x, z - offset.z, bounds) + 0.6);
}

/** A jump to a far place: the view fades to the sky over this long, moves, and fades back in once the land there is drawn. */
const COVER_MS = 220;
/** However long the land takes, the view comes back after this. */
const WAIT_MAX_MS = 8000;
/** Arriving outdoors, the chunks within this Chebyshev radius of the view (all 81 resident ones) are drawn first. */
const READY_RADIUS = 4;
/** The wilds' terrain group (Wilds.tsx), found by name: the office chunk does not import the lazily loaded wilds. */
const LAND = "Wilds — bounded landscape";
/** What each region needs drawn first (Region.scene.ready), such as the mountain's far massif: found by name, and a mesh with its geometry. */
const READY = WORLD.regions.flatMap((r) => r.scene?.ready ?? []);
const drawn = (o: Object3D | undefined) => !!o && (!(o as Mesh).isMesh || (o as Mesh).geometry.getAttribute("position") !== undefined);
/** Whether the view at (x, z) has its land drawn: always indoors; outdoors, the terrain round it and what each region needs drawn first. */
function landReady(scene: Object3D, x: number, z: number, bounds: Rect): boolean {
  if (away(bounds, x, z) <= 4) return true;
  const land = scene.getObjectByName(LAND);
  if (!land || !READY.every((name) => drawn(scene.getObjectByName(name)))) return false;
  const [cx, cz] = chunkAt(x, z);
  let near = 0;
  for (const m of land.children) {
    if (!m.visible || !(m as Mesh).isMesh || (m as InstancedMesh).isInstancedMesh) continue;
    if (Math.max(Math.abs(Math.round(m.position.x / CHUNK) - cx), Math.abs(Math.round(m.position.z / CHUNK) - cz)) <= READY_RADIUS) near++;
  }
  return near >= (READY_RADIUS * 2 + 1) ** 2;
}

export interface FlyTarget {
  pos: Vec2;
  yaw: number;
  /** How far up towards the overview, 0 (eye height, the default) to 1. */
  lift?: number;
  /** How far down to look on arrival; by default, what the lift gives. */
  pitch?: number;
  /** A place in the Areas menu: far away, the eagle jumps there behind a fade instead of flying. */
  jumpIfFar?: boolean;
  /** Changes on every request, so asking twice for the same place still flies. */
  seq: number;
  /** Once there, it sits on this (a beach bench clicked: regions/beach/benchSit.ts). */
  sit?: Riding;
}

/** How far down you look at a lift: level on the floor, steeply down from the top. */
const pitchAt = (lift: number) => LEVEL_PITCH + lift * (OVERVIEW_PITCH - LEVEL_PITCH);

/**
 * You are the bird, just ahead of the viewpoint, flown by keys alone (flyControls.ts): up and down
 * arrows fly forward and back the way it points, W/S tilt its nose, A/D or left/right turn it (on skis
 * they steer instead), Q/E sidestep,
 * Shift flies faster, and holding B straps on a jetpack and boosts, indoors (slower, and only out through the front door) or out. Dragging still looks around, and scrolling (or pinching, or + and -) zooms.
 * The bird follows the camera, including overview lifts and panel jumps; no separate walker.
 * Zooming out past the widest view lifts you
 * up and tilts the view down, for an overview of the building; zooming in
 * brings you back down first. The pointer stays free, so a click still reaches the person
 * under it.
 */
export function Player({ bounds, outline, door, start, fly, onCover }: { bounds: Rect; outline: Rect; door: { x: number; width: number }; start: FlyTarget; fly: FlyTarget | null; onCover?: (covered: boolean) => void }) {
  const { camera, gl, invalidate, scene } = useThree();
  const pace = usePace();
  // You moved the view: draw it now, and smoothly while it moves.
  const stir = useRef(() => {});
  stir.current = () => {
    const outside = away(bounds, view.current.x, view.current.z) > 4;
    pace?.outside(outside);
    if (outside) pace?.walkedOutside(performance.now());
    else pace?.moved(performance.now());
    invalidate();
  };
  // High enough that the whole floor fits below you.
  const top = Math.max(18, (bounds.maxX - bounds.minX) * 0.72);
  const lifted = start.lift ?? 0;
  const view = useRef({ yaw: start.yaw, pitch: pitchAt(lifted), x: start.pos[0], z: start.pos[1], fov: FOV, lift: lifted, eye: EYE + lifted * (top - EYE) });
  const keys = useRef(new Set<string>());
  const bird = useRef<Group>(null);
  // The founder's animal (avatars/registry.ts): switched in place from the Avatar menu, its framing
  // read each frame; `motion` is how it moves, for an animal that poses itself (the eagle reads `pose`).
  const choice = useSyncExternalStore(avatarChoice.subscribe, avatarChoice.get);
  const avatar = useRef(avatarById(choice));
  avatar.current = avatarById(choice);
  const framed = useRef({ distance: 0, drop: 0, scale: 0 });
  const frame = (fov: number) => avatarFraming(avatar.current, fov, framed.current);
  const motion = useRef(avatarMotion());
  const beats = useRef({ phase: 0, motion: 0, time: 0, still: 0, glide: 0 });
  const flown = useRef(flightPose(0, 0, 0));
  const pose = useRef(owlPose());
  // Sitting and skiing: their eased pose weights, the ride or descent the owl is on (a new one starts
  // a glide onto it from where the owl was), what is left of that glide, the owl's turn while on it
  // (kept as it eases back to flight), and the skis' lean and slope for the stance.
  // Going straight from one to the other (the lift line onto a chair, the chair off onto the skis at
  // the top), the turn it had eases into the new one (`from`, `spin`). `worn`: how far the skis are
  // on its feet, eased (seated with them on, they hang from its feet).
  const held = useRef({ sit: 0, ski: 0, worn: 0, on: null as Riding | Skiing | null, glide: new Vector3(), fresh: false, turn: new Quaternion(), from: new Quaternion(), spin: 0, euler: new Euler(), place: { x: 0, y: 0, z: 0 }, lie: { roll: 0, pitch: 0, bank: 0, push: 0, dig: 0, stride: 0, still: 0, worn: 0, skid: 0 } });
  /** The jetpack boost, 0 (away) to 1 (full), anywhere the owl flies. */
  const boost = useRef(0);
  // Under the beach sea the dive tank has its back (avatars/diveGear.ts): no jetpack there.
  const packLevel = useRef({ get current() { return motion.current.under ? 0 : boost.current; } }).current;
  const stepped = useRef({ x: 0, z: 0 });
  // Keyboard flight: the keys read this frame, the eased turn and tilt, the way the keys move it, its height, and the roll for its bank.
  // `under`: dived below the surface of the beach sea (regions/beach/dive.ts), until it comes up again.
  const keyed = useRef({ input: flyInput(), rate: rates(), dir: { x: 0, y: 0, z: 0 }, height: { alt: 0, grounded: true }, sinking: 0, roll: new Quaternion(), nose: new Vector3(0, 0, 1), under: false });
  const flight = useRef<{ from: { x: number; z: number; yaw: number; lift: number }; to: FlyTarget; t: number } | null>(null);
  // A jump to a far place: covering until `since` + COVER_MS, then there and waiting for the land.
  const jump = useRef<{ to: FlyTarget; since: number; landed: boolean } | null>(null);
  const cover = useRef(onCover);
  cover.current = onCover;
  // Riding the chairlift: the ride last seen (to face uphill once on boarding), and scratch for the seat and the camera.
  const rode = useRef<Riding | null>(null);
  const seat = useRef({ pose: seatPose(), offset: new Vector3() });
  // Skiing down: the descent last seen, when it began, the run's heading last frame (the view turns
  // with it), and how far the view is tilted down to keep the camera out of the snow.
  const skied = useRef({ on: null as Skiing | null, since: 0, heading: 0, dip: 0, pose: skiPose() });
  useEffect(() => () => { lift.riding = null; lift.skiing = null; }, []);
  // Switching animals on a beach seat stands it up, so the seat takes back its sunglasses (its own
  // frames finish their fall onto the seat): only the eagle wears them, and a butterfly drawn
  // instead would leave them in the air where the eagle's head was. Chairs and skis carry on.
  const chosen = useRef(choice);
  useEffect(() => {
    if (chosen.current === choice) return;
    chosen.current = choice;
    if (benchOf(lift.riding)) lift.riding = null;
  }, [choice]);

  useEffect(() => {
    const el = gl.domElement;
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY };
    };
    const move = (e: PointerEvent) => {
      if (!drag || !(e.buttons & 1)) return;
      const v = view.current;
      // The view follows the pointer, as in a first-person game: drag right to turn right, drag
      // up to look up. Zoomed in, the same drag turns less, so what is under the pointer keeps up.
      const gain = v.fov / FOV;
      v.yaw += (e.clientX - drag.x) * 0.004 * gain;
      v.pitch = Math.max(-1.5, Math.min(1.0, v.pitch - (e.clientY - drag.y) * 0.003 * gain));
      drag = { x: e.clientX, y: e.clientY };
      flight.current = null;
      stir.current();
    };
    const up = () => void (drag = null);
    const zoom = (factor: number) => {
      const v = view.current;
      stir.current();
      const lifting = factor > 1 ? v.fov >= FOV_MAX - 0.01 : v.lift > 0;
      if (!lifting) {
        v.fov = Math.max(FOV_MIN, Math.min(FOV_MAX, v.fov * factor));
        return;
      }
      const lift = Math.max(0, Math.min(1, v.lift + Math.log(factor) * 2.2));
      // Tilt down as you rise, in step with it, so what you looked at stays in view.
      v.pitch += (lift - v.lift) * (OVERVIEW_PITCH - LEVEL_PITCH);
      v.pitch = Math.max(-1.5, Math.min(1.0, v.pitch));
      v.lift = lift;
    };
    // A trackpad pinch arrives as a wheel event with ctrlKey and small deltas.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoom(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
    const keydown = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey) return;
      keys.current.add(e.code);
      stir.current();
      if (e.code === "Equal" || e.code === "NumpadAdd") zoom(1 / 1.2);
      if (e.code === "Minus" || e.code === "NumpadSubtract") zoom(1.2);
      if (e.code.startsWith("Arrow")) e.preventDefault();
    };
    const keyup = (e: KeyboardEvent) => keys.current.delete(e.code);
    const blur = () => keys.current.clear();
    el.addEventListener("pointerdown", down);
    el.addEventListener("wheel", wheel, { passive: false });
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("keydown", keydown);
    addEventListener("keyup", keyup);
    addEventListener("blur", blur);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("wheel", wheel);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("keydown", keydown);
      removeEventListener("keyup", keyup);
      removeEventListener("blur", blur);
    };
  }, [gl]);

  // Reproducible screenshot poses, opt-in only; the long-walk benchmark uses real keys.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("wildsMeasure")) return;
    const pose = (event: Event) => {
      const p = (event as CustomEvent<{ x: number; z: number; yaw: number; pitch?: number; lift?: number; under?: number }>).detail;
      const v = view.current;
      v.x = p.x; v.z = p.z; v.yaw = p.yaw; v.pitch = p.pitch ?? LEVEL_PITCH; v.lift = p.lift ?? 0; v.fov = FOV;
      flight.current = null; keyed.current.height.grounded = true; keyed.current.under = false;
      // `under`: the eye's height under the beach sea over the reef's dive site, held there as after a
      // dive (the seabed's margin still its floor). Elsewhere the next frame brings it back up.
      if (p.under !== undefined) {
        keyed.current.height.alt = p.under; keyed.current.height.grounded = false; keyed.current.under = true; v.lift = 0; v.eye = p.under;
      }
      stir.current();
    };
    addEventListener("wilds-measure-pose", pose);
    return () => removeEventListener("wilds-measure-pose", pose);
  }, []);

  const go = (to: FlyTarget) => {
    const v = view.current;
    if (to.jumpIfFar && travel([v.x, v.z], to.pos) === "jump") {
      flight.current = null;
      jump.current = { to, since: performance.now(), landed: false };
      cover.current?.(true);
    } else {
      // Any other jump to a place, such as a lead coming over, cuts a jump short: it flies from here.
      if (jump.current) { jump.current = null; cover.current?.(false); }
      flight.current = { from: { x: v.x, z: v.z, yaw: v.yaw, lift: v.lift }, to, t: 0 };
    }
    stir.current();
  };
  useEffect(() => { if (fly) go(fly); }, [fly?.seq]);
  useEffect(() => () => { if (jump.current) cover.current?.(false); }, []);

  useFrame((_, dt) => {
    // A beach bench clicked: there it goes, by the Areas' rule, to sit on it.
    const call = benchSit.call;
    if (call) { benchSit.call = null; go({ pos: call.pos, yaw: call.yaw, pitch: call.pitch, jumpIfFar: true, seq: -1, sit: call.ride }); }
    const v = view.current;
    const k = keys.current;
    const beforeX = v.x, beforeZ = v.z;
    const step = Math.min(dt, 0.1);
    const ctl = keyed.current, input = readKeys(k, ctl.input);
    const forward = input.ahead, strafe = input.side, climb = input.climb;
    const boosting = input.boost;
    boost.current = boostLevel(boost.current, boosting, step);
    const thrust = boost.current > BOOST_OFF;
    // On skis A and D (or left and right) steer them, as the eagle faces; everywhere else they turn it.
    const steer = lift.skiing && !lift.riding ? input.turn : 0, turn = steer ? 0 : input.turn, sideways = strafe;
    input.turn = turn;
    if (forward || sideways || turn || climb || boosting) flight.current = null;
    // A jump: once the view is covered, it is there, off the lift or its skis, facing the place's way
    // at the usual zoom; it is shown again once the land there is drawn.
    const j = jump.current;
    let landed = false;
    if (j && !j.landed && performance.now() - j.since >= COVER_MS) {
      j.landed = landed = true; j.since = performance.now();
      v.x = j.to.pos[0]; v.z = j.to.pos[1]; v.yaw = j.to.yaw; v.lift = j.to.lift ?? 0;
      v.pitch = j.to.pitch ?? pitchAt(v.lift); v.fov = FOV;
      lift.riding = j.to.sit ?? null; lift.skiing = null;
    } else if (j?.landed && (landReady(scene, v.x, v.z, bounds) || performance.now() - j.since > WAIT_MAX_MS)) {
      jump.current = null;
      cover.current?.(false);
    }
    // Any other movement control, or a jump to a place, gets the owl off the lift or its skis, right where it is.
    const shift = k.has("ShiftLeft") || k.has("ShiftRight");
    if ((lift.riding || lift.skiing) && (forward || sideways || turn || climb || shift || k.has("KeyB") || flight.current)) { lift.riding = null; lift.skiing = null; }
    const riding = lift.riding;
    const skiing = riding ? null : lift.skiing;
    const ski = skied.current;
    if (skiing !== ski.on) {
      ski.on = skiing;
      if (skiing) {
        // Skis on: look a little down the slope; the view turns to face down the run below.
        const now = performance.now() / 1000;
        ski.since = now; ski.heading = skiing.pose(now, ski.pose).heading; ski.dip = 0;
        v.pitch = SKI_PITCH; v.lift = 0;
      }
    }
    if (riding !== rode.current) {
      rode.current = riding;
      if (riding) {
        // Just got on: face up the line, looking down a little onto the owl in its seat.
        const p = riding.seat(performance.now() / 1000, seat.current.pose);
        v.yaw = Math.atan2(Math.sin(p.yaw), -Math.cos(p.yaw)) + (benchOf(riding)?.view ?? 0);
        v.pitch = benchOf(riding)?.pitch ?? RIDE_PITCH; v.lift = 0;
      }
    }
    const hold = held.current;
    hold.sit = settle(hold.sit, riding !== null, step);
    hold.ski = settle(hold.ski, skiing !== null, step);
    const wearing = skiing !== null || riding?.skis === true;
    hold.worn = settle(hold.worn, wearing, step);
    hold.lie.worn = hold.worn;
    const on = riding ?? skiing;
    if (on !== hold.on) {
      if (hold.on && on) { hold.from.copy(hold.turn); hold.spin = 1; }
      hold.on = on; hold.fresh = on !== null;
    }
    hold.spin *= Math.exp(-6 * step);
    // What is left of the glide onto the chair or the skis.
    hold.glide.multiplyScalar(Math.exp(-6 * step));
    // Puts the owl at its place on the chair or the skis (plus what is left of the glide there), and
    // the camera standing back from it along the view.
    const glideOn = () => {
      const at = hold.place;
      if (hold.fresh) {
        hold.fresh = false;
        const was = bird.current?.position;
        hold.glide.set(was ? was.x - at.x : 0, was ? was.y - at.y : 0, was ? was.z - at.z : 0);
        // Skis put on anywhere: it glides down onto them from further, landing on the snow below.
        if (hold.glide.length() > ((riding ? undefined : skiing?.glide) ?? GLIDE_FAR)) hold.glide.set(0, 0, 0);
      }
      at.x += hold.glide.x; at.y += hold.glide.y; at.z += hold.glide.z;
      return at;
    };
    // A/D turn and W/S tilt the eagle, easing in and out; the view turns and tilts with it. Flying
    // by keys, its nose flares up near the ground, so the eagle (drawn ahead) never dips into it.
    easeRates(ctl.rate, input, step);
    v.yaw += ctl.rate.yaw * step;
    const f = flight.current;
    if (!f && !riding && !skiing) {
      const framing = frame((camera as PerspectiveCamera).fov), reach = framing.distance * Math.cos(v.pitch);
      const below = Math.max(floorAt(v.x, v.z, bounds), floorAt(v.x + Math.sin(v.yaw) * reach, v.z - Math.cos(v.yaw) * reach, bounds));
      v.pitch = tilt(v.pitch, ctl.rate.pitch, step, lowestPitch(v.eye - below, framing, ctl.sinking), Boolean(forward || strafe || thrust));
    }
    let dy = 0;

    if (f) {
      f.t = Math.min(1, f.t + step / 1.1);
      const e = f.t * f.t * (3 - 2 * f.t);
      v.x = f.from.x + (f.to.pos[0] - f.from.x) * e;
      v.z = f.from.z + (f.to.pos[1] - f.from.z) * e;
      let dyaw = f.to.yaw - f.from.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      v.yaw = f.from.yaw + dyaw * e;
      const raise = f.to.lift ?? 0;
      v.lift = f.from.lift + (raise - f.from.lift) * e;
      v.pitch += ((f.to.pitch ?? pitchAt(raise)) - v.pitch) * Math.min(1, step * 4);
      if (f.t >= 1) { flight.current = null; if (f.to.sit) lift.riding = f.to.sit; }
    } else if (riding || skiing) {
      // Placed after the camera's turn below, so the owl stays on its seat or skis whichever way you look.
    } else if (forward || strafe || thrust) {
      // Without direction keys the jetpack alone pushes forward, spooling up from a hover.
      const steered = forward || strafe;
      const ahead = steered ? forward : 1;
      const base = !steered ? 0 : k.has("ShiftLeft") || k.has("ShiftRight") ? RUN : WALK;
      // Indoors the boost tops out lower, rising smoothly to the full boost past the front wall.
      const speed = (thrust ? boostSpeed(base, boost.current, boostTop(away(outline, v.x, v.z))) : base) * step;
      // Along the nose, climbing or diving as it points above or below the level view (the overview's tilt is level).
      const d = along(v.yaw, v.pitch - pitchAt(v.lift), ahead, strafe, ctl.dir);
      const x = v.x + d.x * speed, z = v.z + d.z * speed;
      dy = d.y * speed;
      if (thrust && v.eye < WALL_H) {
        // Below the wall tops a boost takes the owl (drawn ahead of the view) in or out of the
        // building only through the front door; the view follows it.
        const ahead = frame((camera as PerspectiveCamera).fov).distance * Math.cos(v.pitch);
        const ox = Math.sin(v.yaw) * ahead, oz = -Math.cos(v.yaw) * ahead;
        const to = boostStep(v.x + ox, v.z + oz, x + ox, z + oz, outline, door, stepped.current);
        v.x = to.x - ox; v.z = to.z - oz;
      } else {
        v.x = x; v.z = z;
      }
    }
    // No office-sized clamp: beyond the front door the same controls follow the land.
    // Lakes are traversable at water level; only the beach sea (its reef mounted) lets the eagle dive:
    // nosing down there, or already under, its floor is the seabed's margin (regions/beach/dive.ts).
    const h = ctl.height, was = h.alt;
    const surface = walkingHeight(v.x, v.z, bounds), seabed = f || landed ? null : diveFloor(v.x, v.z, bounds);
    const diving = seabed !== null && (dy < 0 || ctl.under);
    let ground = diving ? seabed : surface;
    // Boosting, also read the ground ahead, so the owl climbs before a slope rather than into it.
    if (thrust) { const ax = v.x + Math.sin(v.yaw) * 8 * boost.current, az = v.z - Math.cos(v.yaw) * 8 * boost.current; ground = Math.max(ground, diving ? floorAt(ax, az, bounds) : walkingHeight(ax, az, bounds)); }
    // On the ground the eagle follows it; in the air it holds its height (flyControls.rise). Its own
    // climb or dive moves the view at once; only the ground and the overview lift are eased.
    if (f || riding || skiing || landed) h.grounded = true;
    // Resting on the surface and nosing down into the beach sea, it leaves the surface and holds its depth.
    else if (diving && dy < 0 && h.alt > ground + EYE) h.grounded = false;
    rise(h, dy, ground + EYE, ground);
    ctl.under = diving && h.alt < surface + EYE - 0.001;
    const flew = h.grounded ? 0 : h.alt - was;
    ctl.sinking = step > 0 ? -flew / step : 0;
    const eye = h.alt + v.lift * (top - EYE);
    v.eye = landed ? eye : v.eye + flew + (eye - v.eye - flew) * Math.min(1, step * 8);
    // Never trail far below: at boost speed a steep climb outruns the easing and would sink the view
    // into the hillside. Walking and Shift lag this far only on the steepest rock, if at all.
    v.eye = Math.max(v.eye, eye - 1);
    const fog = scene.fog as Fog | null;
    if (fog) {
      const reach = Math.max(...[bounds.minX, bounds.maxX].flatMap((x) => [bounds.minZ, bounds.maxZ].map((z) => Math.hypot(x, z)))) + 2;
      const blend = Math.min(1, away(bounds, v.x, v.z) / 20);
      fog.near = (reach + 10) * (1 - blend) + 48 * blend;
      fog.far = (reach * 2 + 60) * (1 - blend) + 112 * blend;
    }
    camera.position.set(v.x, v.eye, v.z);
    camera.rotation.set(v.pitch, -v.yaw, 0, "YXZ");
    const lens = camera as PerspectiveCamera;
    if (riding) {
      // The owl (drawn just ahead of the camera) sits on the seat, and the camera stands back from
      // it along the view, never inside the snow. At the top station that seat is the unload point.
      // It sits facing the way the chair goes, its knees just past the seat's front edge and in from
      // the chair's outer side, its round body resting on the seat.
      const p = riding.seat(performance.now() / 1000, seat.current.pose);
      if (p.left < ARRIVING) {
        v.pitch += (LEVEL_PITCH - v.pitch) * Math.min(1, step * 1.5);
        camera.rotation.set(v.pitch, -v.yaw, 0, "YXZ");
      }
      const framing = frame(lens.fov);
      const o = seat.current.offset.set(0, -framing.drop, -framing.distance).applyQuaternion(camera.quaternion);
      seatedAt(p, hold.place);
      const at = glideOn();
      // Gliding on, its round underside passes over the snow, never through it.
      at.y = Math.max(at.y, walkingHeight(at.x, at.z, bounds) + SIT_HEIGHT * OWL_SCALE);
      hold.turn.setFromEuler(hold.euler.set(0, p.yaw + Math.PI, 0, "YXZ"));
      if (hold.spin > 0.002) hold.turn.slerp(hold.from, hold.spin);
      v.x = at.x - o.x; v.z = at.z - o.z;
      v.eye = Math.max(at.y - o.y, walkingHeight(v.x, v.z, bounds) + 0.6);
      camera.position.set(v.x, v.eye, v.z);
      // At the top: off it steps, or with the skis on, it glides off onto them and steers on.
      if (p.done) { lift.riding = null; lift.skiing = riding.skiOff?.(performance.now() / 1000) ?? null; }
    } else if (skiing) {
      // On skis, A or D held steers the descent on to now. The view turns with the skis' smoothed
      // heading (so a drag's offset stays, and a carve doesn't whip it) and, while the owl clicks in,
      // turns to face down the run. The owl stands on its skis on the snow and the camera stands back
      // from it along the view; where that would be in the snow (looking back up, or on the steepest
      // pitches), the view tilts down round the owl instead of lifting it off its skis.
      const now = performance.now() / 1000, p = skiing.pose(now, ski.pose, steer);
      v.yaw -= wrap(p.heading - ski.heading);
      ski.heading = p.heading;
      if (now - ski.since < TURN_IN) v.yaw += wrap(facing(p.heading) - v.yaw) * Math.min(1, step * 3);
      // The owl stands on its skis facing along them and leaning into the turn with them, its middle
      // SKI_STANCE above their soles; owlPose bends its legs into the bindings on the snow.
      const framing = frame(lens.fov), o = seat.current.offset;
      hold.turn.setFromEuler(hold.euler.set(0, p.yaw + Math.PI, -p.roll, "YXZ"));
      if (hold.spin > 0.002) hold.turn.slerp(hold.from, hold.spin);
      hold.lie.roll = p.roll; hold.lie.pitch = p.pitch; hold.lie.bank = p.bank;
      hold.lie.push = p.push; hold.lie.dig = p.dig ?? 0; hold.lie.stride = p.stride; hold.lie.still = p.still; hold.lie.skid = p.skid;
      standingAt(p, hold.place);
      const ux = hold.place.x - p.x, uy = hold.place.y - p.y, uz = hold.place.z - p.z;
      const at = glideOn();
      // Gliding on, its soles pass over the snow, never through it uphill.
      at.y = Math.max(at.y, walkingHeight(at.x - ux, at.z - uz, bounds) + uy);
      let need = 0;
      const most = Math.max(0, v.pitch + 1.45);
      if (headroom(lens, v.pitch, v.yaw, framing, at.x, at.y, at.z, o, bounds) < 0) {
        if (headroom(lens, v.pitch - most, v.yaw, framing, at.x, at.y, at.z, o, bounds) < 0) need = most;
        else {
          let lo = 0, hi = most;
          for (let i = 0; i < 10; i++) { const mid = (lo + hi) / 2; if (headroom(lens, v.pitch - mid, v.yaw, framing, at.x, at.y, at.z, o, bounds) < 0) lo = mid; else hi = mid; }
          need = hi;
        }
      }
      // Tilt down at once, back up gently.
      ski.dip = need > ski.dip ? need : ski.dip + (need - ski.dip) * Math.min(1, step * 2);
      headroom(lens, v.pitch - ski.dip, v.yaw, framing, at.x, at.y, at.z, o, bounds);
      v.x = at.x - o.x; v.z = at.z - o.z;
      v.eye = Math.max(at.y - o.y, walkingHeight(v.x, v.z, bounds) + 0.6);
      camera.position.set(v.x, v.eye, v.z);
      // Where the skis are this frame: the snow under their soles (above it while the owl glides on).
      const w = lift.worn;
      w.x = at.x - ux; w.y = v.eye + o.y - uy; w.z = at.z - uz;
      w.yaw = p.yaw; w.pitch = p.pitch; w.roll = p.roll; w.bank = p.bank; w.rise = p.rise; w.heading = p.heading; w.done = p.done; w.push = p.push; w.dig = p.dig; w.stride = p.stride; w.still = p.still;
      w.scale = 1;
      // At the bottom the skis come off; in the lift line, its chair has it: up it goes, skis on.
      if (p.done) { lift.skiing = null; lift.riding = skiing.boarded?.() ?? null; }
    }
    // A slight widening while boosting, for speed; it eases with the boost itself.
    const fov = v.fov + boostFovKick(boost.current);
    const settling = Math.abs(v.eye - eye) > 0.01 || Math.abs(lens.fov - fov) > 0.01;
    const outside = away(bounds, v.x, v.z) > 4;
    pace?.outside(outside);
    const easing = (hold.sit > 0.002 && hold.sit < 0.998) || (hold.ski > 0.002 && hold.ski < 0.998);
    // Sitting on a bench is still once settled: the bench asks for its own frames while the eagle moves there.
    const active = Boolean(forward || strafe || turn || climb || ctl.rate.yaw || ctl.rate.pitch || f || jump.current || settling || thrust || (riding && !benchOf(riding)) || skiing || easing);
    if (active) {
      if (outside) pace?.walkedOutside(performance.now());
      else pace?.moved(performance.now());
    }
    if (Math.abs(lens.fov - fov) > 0.01) {
      lens.fov += (fov - lens.fov) * Math.min(1, step * 12);
      lens.updateProjectionMatrix();
    }

    const b = beats.current;
    b.motion = flightMotion(b.motion, Math.hypot(v.x - beforeX, v.z - beforeZ, flew) > 0.0001, step);
    b.phase = advanceFlap(b.phase, step, b.motion, k.has("ShiftLeft") || k.has("ShiftRight"));
    b.time += step;
    // Still, it settles into a calm glide on spread wings (flight.glideWeight), within the motion linger.
    b.still = active ? 0 : b.still + step;
    b.glide = glideWeight(b.glide, b.still, step);
    flightPose(b.time, b.phase, b.motion, flown.current, b.glide);
    poseOwl(pose.current, flown.current, hold.sit, hold.ski, hold.lie, b.time, wearing);
    benchOf(riding)?.perch(pose.current, hold.sit, performance.now() / 1000);
    const m = motion.current;
    m.seconds = b.time; m.step = step; m.moving = b.motion; m.still = b.glide; m.grounded = h.grounded; m.fast = shift;
    m.bank = bank(ctl.rate.yaw); m.sit = hold.sit; m.ski = hold.ski; m.worn = hold.worn;
    if (riding) m.rail = benchOf(riding) ? 0 : 1;
    m.skiRoll = hold.lie.roll; m.push = hold.lie.push; m.stride = hold.lie.stride; m.standStill = hold.lie.still; m.skid = hold.lie.skid; m.under = ctl.under;
    if (bird.current) {
      const framing = frame(lens.fov), attached = Math.max(hold.sit, hold.ski);
      // Camera-local placement is deliberate: even at full overview or a desk jump the
      // founder is here, not a second character left on the floor. Never bob the camera.
      bird.current.position.set(0, -framing.drop, -framing.distance).applyQuaternion(camera.quaternion).add(camera.position);
      // On a chair or skis it turns to face the way it goes, upright, and keeps its size whatever the
      // zoom (so zooming in looks closer); it eases back to following the view as it gets off.
      // Flying, it rolls into a turn, its inside wing down (a roll about the view's axis).
      bird.current.quaternion.copy(camera.quaternion).multiply(ctl.roll.setFromAxisAngle(ctl.nose, -bank(ctl.rate.yaw))).slerp(hold.turn, attached);
      bird.current.scale.setScalar(framing.scale + (OWL_SCALE - framing.scale) * attached);
      // Where the eagle is, for "Put on skis" (the ski area works out where they would go on).
      skisHere.eagle.x = bird.current.position.x; skisHere.eagle.z = bird.current.position.z; skisHere.eagle.yaw = facing(v.yaw); // facing() is its own inverse: view yaw to heading.
    }
    // No ask for frames here: once still, the glide reads well at the office's 5 fps still rate.
    // Only actual outdoor travel above requests 60 Hz; hidden tabs still draw no frames.
  }, -1);

  const Drawer = DRAWERS[avatar.current.id], pack = avatar.current.jetpack;
  const eagle = <Bird pose={pose} motion={motion} bounds={bounds} />;
  // Switching animals keeps this group (where it is, its turn and size); until a new animal's model
  // has arrived, the eagle stays.
  return <group ref={bird} name="founder-bird">
    {Drawer ? <Suspense fallback={eagle}><Drawer pose={pose} motion={motion} bounds={bounds} /></Suspense> : eagle}
    <group position={pack.at as [number, number, number]} scale={pack.scale}><Jetpack pose={pose} level={packLevel} clock={beats} /></group>
  </group>;
}
