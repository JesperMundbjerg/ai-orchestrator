// The beach's players and sunbathers as the world's people (people/, docs/PEOPLE.md): what each wears, and their bodies
// posed from the athletes' own skeleton (athlete.ts), which rally.ts and athleteSun.ts move as they always did. The
// body's limbs are that skeleton's to within a centimetre, so hands meet the ball and feet the sand.
import { Matrix4, Quaternion, Vector3 } from "three";
import { clamp, v } from "../../people/maths.ts";
import type { Bone, Figure, Side } from "../../people/figure.ts";
import { cut, type Person } from "../../people/crowd.ts";
import { BODY, BONE, type Look } from "./athlete.ts";
import { STYLE, SUN_BONE, type SunLook } from "./athleteSun.ts";
import type { AthleteLook } from "./rally.ts";

/** At rest the body's arms hang this far out from its sides. */
const ARM = (40 * Math.PI) / 180;
const OUT = { L: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -ARM), R: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), ARM) };
/** A raised arm lifts its shoulder by as much as this (metres). */
const SHRUG = 0.05;
const M = new Matrix4(), Q = new Quaternion();

/** Turns `f` as the athlete's skeleton (BONES matrices in `m` from `at`, for an athlete of `scale`) stands, in athlete metres. */
export function follow(f: Figure, m: ArrayLike<number>, at: number, scale: number, curl = 0.18): void {
  const turnOf = (b: number, out: Quaternion) => {
    const o = at + b * 16, k = 1 / scale;
    return out.setFromRotationMatrix(M.set(m[o]! * k, m[o + 4]! * k, m[o + 8]! * k, 0, m[o + 1]! * k, m[o + 5]! * k, m[o + 9]! * k, 0, m[o + 2]! * k, m[o + 6]! * k, m[o + 10]! * k, 0, 0, 0, 0, 1));
  };
  const { rest, turn } = f, hip = rest.pelvis.y - rest.thigh_L.y - 0.04;
  turnOf(BONE.pelvis, turn.pelvis);
  // The hips where the athlete's are; a little higher, by as much as this body's legs are longer.
  f.at.pelvis.set(m[at + 12]! / scale, m[at + 13]! / scale + rest.thigh_L.y - (BODY.hip - 0.04), m[at + 14]! / scale).add(v(0, hip, 0).applyQuaternion(turn.pelvis));
  turnOf(BONE.chest, turn.chest);
  turn.spine.copy(turn.pelvis).slerp(turn.chest, 0.45);
  turnOf(BONE.head, turn.head);
  turn.neck.copy(turn.chest).slerp(turn.head, 0.5);
  f.carry("spine", "pelvis"); f.carry("chest", "spine"); f.carry("neck", "chest"); f.carry("head", "neck");
  for (const n of ["L", "R"] as const) {
    const [upper, fore, hand, thigh, shin, foot] = n === "L" ? [BONE.lUpper, BONE.lFore, BONE.lHand, BONE.lThigh, BONE.lShin, BONE.lFoot] : [BONE.rUpper, BONE.rFore, BONE.rHand, BONE.rThigh, BONE.rShin, BONE.rFoot];
    turnOf(upper, turn[`upper_${n}`]);
    const up = v(0, 1, 0).applyQuaternion(turn.chest), raised = 0.5 - 0.5 * up.dot(v(0, 1, 0).applyQuaternion(turn[`upper_${n}`]));
    turn[`upper_${n}`].multiply(OUT[n]);
    f.carry(`upper_${n}`, "chest").addScaledVector(up, SHRUG * clamp((raised - 0.35) / 0.6) ** 1.5);
    turnOf(fore, turn[`fore_${n}`]).multiply(OUT[n]);
    f.carry(`fore_${n}`, `upper_${n}`);
    turnOf(hand, turn[`hand_${n}`]).multiply(OUT[n]);
    f.carry(`hand_${n}`, `fore_${n}`);
    fingers(f, n, curl);
    turnOf(thigh, turn[`thigh_${n}`]); f.carry(`thigh_${n}`, "pelvis");
    turnOf(shin, turn[`shin_${n}`]); f.carry(`shin_${n}`, `thigh_${n}`);
    turnOf(foot, turn[`foot_${n}`]); f.carry(`foot_${n}`, `shin_${n}`);
  }
  turnOf(BONE.ponytail, turn.pony);
  if (turn.pony.lengthSq() < 0.5 || !m[at + BONE.ponytail * 16 + 5]) turn.pony.copy(turn.head);
  f.carry("pony", "head");
  turn.hat.copy(turn.head);
  f.carry("hat", "head");
}

/** Fingers closing towards the palm: 0 open, 1 a fist. */
function fingers(f: Figure, n: Side, curl: number): void {
  const close = v(0, 0, n === "L" ? -1 : 1);
  f.carry(`fingers_${n}`, `hand_${n}`);
  f.turn[`fingers_${n}`].copy(f.turn[`hand_${n}`]).multiply(Q.setFromAxisAngle(close, 1.2 * curl));
  f.carry(`tips_${n}`, `fingers_${n}`);
  f.turn[`tips_${n}`].copy(f.turn[`fingers_${n}`]).multiply(Q.setFromAxisAngle(close, 1.4 * curl));
  f.carry(`thumb_${n}`, `hand_${n}`);
  f.turn[`thumb_${n}`].copy(f.turn[`hand_${n}`]).multiply(Q.setFromAxisAngle(close, 0.2 * curl));
}

/** A sunbather's things after `follow`: the book and its page between the hands, and a hat over the face. */
export function things(f: Figure, m: ArrayLike<number>, at: number, look: SunLook): void {
  const place = (b: number, bone: Bone) => {
    const o = at + b * 16, k = 1 / look.scale;
    f.at[bone].set(m[o + 12]! * k, m[o + 13]! * k, m[o + 14]! * k);
    f.turn[bone].setFromRotationMatrix(M.set(m[o]! * k, m[o + 4]! * k, m[o + 8]! * k, 0, m[o + 1]! * k, m[o + 5]! * k, m[o + 9]! * k, 0, m[o + 2]! * k, m[o + 6]! * k, m[o + 10]! * k, 0, 0, 0, 0, 1));
  };
  if (look.book) { place(SUN_BONE.book, "gear_L"); place(SUN_BONE.page, "gear_R"); }
  if (look.sunHat === 2) {
    f.at.hat.add(v(0, 0.085, -0.045).applyQuaternion(f.turn.head));
    f.turn.hat.multiply(Q.setFromAxisAngle(v(1, 0, 0), 1.45));
  }
}

const IRISES = ["#5b4632", "#3f5d6e", "#4f6a4a", "#3a2a1e", "#6b7f8c"];
const iris = (skin: string, i: number) => (parseInt(skin.slice(1, 3), 16) < 0xc0 ? "#3a2a1e" : IRISES[i % IRISES.length]!);
const woman = (look: Look) => look.hair === 1;

/** Player `i` of a match: who they are and what they wear, from the looks the rally gave them. */
export function player(look: AthleteLook, i: number): Person {
  const w = woman(look), who = w ? "w" : "m", hat = look.hat === 1 ? ":cap" : "";
  const head = [`head_${who}`, `eyes_${who}`, ...cut(w ? "tied" : i % 3 === 1 ? "curly" : "short", hat)];
  if (w) head.push("pony"); else if (i % 4 === 2) head.push("beard");
  if (look.hat) head.push(`${look.hat === 1 ? "cap" : "visor"}_${who}`);
  if (look.glasses) head.push(`glasses_${who}`);
  return {
    who, wears: [[`body_${who}:play`, `hand_${who}`, ...(w ? ["croptop", "tights", `number_w${look.number}`] : ["singlet", "shorts", `number_m${look.number}`])], head],
    colours: { skin: look.skin, hair: look.hairColor, main: look.kit, accent: look.trim, lower: w ? look.kit : look.trim, hat: look.kit, trim: "#1b1d22", iris: iris(look.skin, i) },
  };
}

/** Sunbather `i`. */
export function sunbather(look: SunLook, i: number): Person {
  const w = look.top, who = w ? "w" : "m";
  const head = [`head_${who}`, `eyes_${who}`, ...cut(w ? "tied" : i % 2 ? "curly" : "short")];
  if (w) head.push("pony"); else if (i % 3 === 0) head.push("beard");
  if (look.glasses) head.push(`glasses_${who}`);
  return {
    who,
    wears: [[`body_${who}:swim`, `hand_${who}`, ...(w ? ["bra", "briefs"] : ["shorts"])], head, ...(look.sunHat ? [["strawhat"]] : []), ...(look.book ? [["book", "page"]] : [])],
    colours: { skin: look.skin, hair: look.hairColor, main: look.suit, accent: look.cover, lower: look.suit, trim: "#1b1d22", iris: iris(look.skin, i) },
  };
}
/** Whether a sunbather of this style lies face down. */
export const onFront = (look: SunLook) => look.style === STYLE.propped || look.style === STYLE.front;
