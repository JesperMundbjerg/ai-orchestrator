// Everybody in the office, agents, regulars and helpers, in one crowd (docs/PEOPLE.md): one draw call, and one for their
// shadows. Whoever draws somebody (Avatar.tsx, Regulars.tsx, Helpers.tsx) keeps the joints its poses turn, and
// each frame hands them over here; the body is worked out from them (rig.ts) only while it is in view.
import { DoubleSide, Matrix4, Object3D, type MeshStandardMaterial, Vector3, type PerspectiveCamera, type Scene, type WebGLRenderer } from "three";
import type { Look } from "../look.ts";
import { Crowd } from "./crowd.ts";
import { newPose } from "./figure.ts";
import { PeopleStore } from "./model.ts";
import { colleague } from "./office.ts";
import { rigPose, type Bearing, type RigJoints } from "./rig.ts";

const STORE = new PeopleStore(new URL("../models/people-office.glb", import.meta.url).href);
/** How far off somebody speaking is listened to, in metres, and how far to the side a head turns for it. */
const EARSHOT = 2.6, ASIDE = 1.1;
/** A blink, in seconds, and how far back in the head the lids wait (metres). */
const BLINK = 0.16, LIDS = -0.014;

/** Somebody in the office: made by `Staff.join`, handed to `Staff.pose` each frame. */
export interface Member {
  look: Look;
  seed: number;
  /** Their number in the crowd, once it is there. */
  at: number | null;
  /** Where they stand, and how long until they have said what they are saying. */
  pos: Vector3;
  speaking: boolean;
  /** What is in their hands: eased, so the arms do not jump when they are freed. */
  loose: number;
  aside: number;
  bearing: Bearing;
}

/** Clothes are seen from the inside too: up a sitter's skirt or trouser leg, down a collar, between a shoe and a hem. */
export const lined = (m: MeshStandardMaterial): MeshStandardMaterial => { m.side = DoubleSide; return m; };

const seedOf = (id: string) => { let h = 7; for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0; return h; };

export class Staff {
  private crowd: Crowd | null = null;
  private readonly members = new Set<Member>();
  private frame = -1;
  private readonly pose = newPose();
  private readonly m = new Matrix4();
  private readonly to = new Vector3();

  /** Loads the people and puts them in `scene`; the returned function takes them out again. */
  open(gl: WebGLRenderer, scene: Object3D, camera: PerspectiveCamera, ready: () => void): () => void {
    let gone = false;
    void STORE.use(gl).then(async (model) => {
      if (gone) return;
      const crowd = new Crowd(model, [], "Office people", lined, 5).castShadows();
      for (const m of this.members) m.at = crowd.join(colleague(m.look, m.seed));
      this.crowd = crowd;
      scene.add(crowd.mesh);
      await crowd.warm(gl, camera, scene as Scene);
      if (!gone) ready();
    }, (error: unknown) => console.error("the office's people did not load", error));
    return () => {
      gone = true;
      this.crowd?.mesh.removeFromParent();
      this.crowd?.dispose();
      this.crowd = null;
      for (const m of this.members) m.at = null;
      STORE.release();
    };
  }

  join(id: string, look: Look): Member {
    const m: Member = { look, seed: seedOf(id), at: null, pos: new Vector3(), speaking: false, loose: 1, aside: 0, bearing: { stance: "stand", ground: 0, seat: 0, loose: 1, bar: false, planted: true, aside: 0 } };
    this.members.add(m);
    if (this.crowd) m.at = this.crowd.join(colleague(look, m.seed));
    return m;
  }

  leave(m: Member): void {
    this.members.delete(m);
    if (m.at !== null) this.crowd?.leave(m.at);
    m.at = null;
  }

  /**
   * One frame of somebody: `body` is the group their joints hang in (its scale is their height), already where it is to
   * be, `t` a clock of seconds, `dt` since their last frame.
   */
  show(m: Member, body: Object3D, joints: RigJoints, t: number, dt: number, camera: PerspectiveCamera, gl: WebGLRenderer): void {
    const crowd = this.crowd;
    if (!crowd || m.at === null) return;
    const now = gl.info.render.frame;
    if (now !== this.frame) { this.frame = now; crowd.from(camera, gl); }
    body.updateWorldMatrix(true, false);
    const b = m.bearing, tall = body.matrixWorld.getMaxScaleOnAxis();
    m.pos.setFromMatrixPosition(body.matrixWorld);
    const middle = this.to.set(0, 0.95, 0).applyMatrix4(body.matrixWorld);
    if (!crowd.look(m.at, middle.x, middle.y, middle.z, 1.25 * tall, 1.5)) return;
    const near = Math.min(1, dt * 6);
    m.loose += (b.loose - m.loose) * near;
    m.aside += (this.toSpeaker(m, body, joints) - m.aside) * Math.min(1, dt * 4);
    const figure = crowd.figure(m.at), goal = b.loose;
    b.loose = m.loose; b.aside = m.aside;
    rigPose(joints, b, m.look.build, figure, this.pose);
    b.loose = goal;
    if (b.stance !== "lie" && b.stance !== "hang" && !b.bar) {
      // Breath, and the weight shifting a little from side to side.
      this.pose.bend += Math.sin(t * 1.6) * 0.010;
      if (b.stance === "stand") this.pose.side += Math.sin(t * 0.43 + m.seed) * 0.022 * m.loose;
    }
    figure.solve(this.pose);
    // A blink every few seconds, each at their own times; now and then two.
    const round = (t + (m.seed % 97) * 0.13) % (3.1 + (m.seed % 7) * 0.45), closed = round < BLINK || (m.seed % 3 === 0 && round > 0.3 && round < 0.3 + BLINK);
    figure.turn.gear_L.copy(figure.turn.head);
    figure.at.gear_L.copy(figure.rest.gear_L).sub(figure.rest.head).add(this.to.set(0, 0, closed ? 0 : LIDS)).applyQuaternion(figure.turn.head).add(figure.at.head);
    crowd.write(m.at, this.m.copy(body.matrixWorld));
  }

  /** How far to turn the head to whoever is speaking close by; 0 for who is busy, walking or speaking themselves. */
  private toSpeaker(m: Member, body: Object3D, joints: RigJoints): number {
    if (m.speaking || m.bearing.stance === "lie" || m.bearing.stance === "hang" || m.bearing.loose < 1 && m.bearing.bar || (joints.upper?.rotation.x ?? 0) > 0.5) return 0;
    let best = EARSHOT, out = 0;
    for (const o of this.members) {
      if (!o.speaking || o === m) continue;
      const d = Math.hypot(o.pos.x - m.pos.x, o.pos.z - m.pos.z);
      if (d >= best || d < 0.2) continue;
      const e = body.matrixWorld.elements, dx = o.pos.x - m.pos.x, dz = o.pos.z - m.pos.z;
      const way = Math.atan2(dx * e[0]! + dz * e[2]!, dx * e[8]! + dz * e[10]!);
      best = d;
      out = Math.abs(way) > 2.2 ? 0 : Math.max(-ASIDE, Math.min(ASIDE, way));
    }
    return out;
  }
}
/** The one office on the screen's. */
export const STAFF = new Staff();
