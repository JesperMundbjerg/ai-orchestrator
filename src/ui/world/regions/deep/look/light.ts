// The light under water, in GLSL: how much of the day, the glows and the torch reach a point, and what
// the water between it and the eye adds and takes. Shared by every patched material (material.ts), the
// specks and the shafts. The beam and the glows' halos are worked out along each pixel's own line of
// sight, up to what it hits, so they stop at the rock and need nothing drawn for them.
import { CAUSTIC_GLSL } from "../../beach/UnderwaterShaders.ts";
import { CARRY, DEPTH_FADE, OPENINGS } from "./daylight.ts";
import { GLOWS } from "./glow.ts";

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/** Steps along a line of sight through the torch's beam. */
export const BEAM_STEPS = 6;

export const DEEP_UNIFORMS_GLSL = /* glsl */ `
uniform float uDeepTime;
uniform float uDeepInside;
uniform float uDeepWater;
uniform highp sampler3D uDeepNoise;
uniform vec4 uOpenAt[${OPENINGS}];
uniform vec4 uOpenDir[${OPENINGS}];
uniform int uOpenCount;
uniform vec4 uGlowAt[${GLOWS}];
uniform vec3 uGlowColor[${GLOWS}];
uniform int uGlowCount;
uniform vec4 uTorchAt;
uniform vec3 uTorchTo;
uniform vec3 uWaterLit;
uniform vec3 uWaterDark;
uniform vec3 uWaterTakes;
uniform float uMilky;
`;

/** Needs DEEP_UNIFORMS_GLSL before it. daylight.ts \`lobe\` is its twin. */
export const DEEP_LIGHT_GLSL = /* glsl */ `
float deepLobe(vec3 p, vec4 at, vec4 dir) {
  vec3 v = (p - at.xyz) / at.w;
  float a = dot(v, dir.xyz), d2 = dot(v, v), q2 = max(0.0, d2 - a * a), in0 = max(a, 0.0);
  float wide = 1.0 + 0.75 * in0, s = q2 / (wide * wide);
  float inner = exp(-in0 / ${f(CARRY)}) / (1.0 + s * s * 0.6);
  float outer = 1.0 - smoothstep(6.0, 10.0, sqrt(d2));
  float beside = dir.w < 1.0 ? 0.0 : 1.3 * smoothstep(1.1, 1.5, sqrt(q2));
  return mix(inner, outer, 1.0 - smoothstep(-0.45, 0.25, a - beside)) * dir.w;
}
// Daylight at p, 0 to 1, before its depth.
float deepDay(vec3 p) {
  if (uOpenCount < 0) return 1.0;
  float day = 0.0;
  for (int i = 0; i < uOpenCount; i++) day += deepLobe(p, uOpenAt[i], uOpenDir[i]);
  return min(day, 1.0);
}
// The same, and where it comes from (not unit: shorter where it comes from all round).
float deepDayFrom(vec3 p, out vec3 from) {
  from = vec3(0.0, 1.0, 0.0);
  if (uOpenCount < 0) return 1.0;
  float day = 0.0; from = vec3(0.0);
  for (int i = 0; i < uOpenCount; i++) {
    float l = deepLobe(p, uOpenAt[i], uOpenDir[i]);
    vec3 v = uOpenAt[i].xyz - uOpenDir[i].xyz * uOpenAt[i].w * 0.5 - p;
    from += l * (normalize(v) * smoothstep(0.0, 1.0, dot(-v, -v) / (uOpenAt[i].w * uOpenAt[i].w)) + vec3(0.0, 0.45, 0.0));
    day += l;
  }
  from /= max(day, 1e-4);
  return min(day, 1.0);
}
vec3 deepFade(float y) { return exp(-max(0.0, uDeepWater - y) * vec3(${DEPTH_FADE.map(f).join(", ")})); }

// The torch's cone by the cosine off its axis: a hot middle, a round spot with an edge, a faint spill round it.
float torchCone(float c) {
  float o = 1.0 - c;
  return 0.6 * exp(-o * 95.0) + 0.62 * (1.0 - smoothstep(0.021, 0.036, o)) + 0.085 * (1.0 - smoothstep(0.03, 0.22, o)) + 0.03 * (1.0 - smoothstep(0.1, 0.7, o));
}
// As the water shows it: the hot middle, and a little of the rest; nothing outside BEAM_EDGE.
const float BEAM_EDGE = 0.9;
float torchBeam(float c) {
  float o = 1.0 - c;
  return max(0.0, 0.45 * exp(-o * 120.0) + 0.16 * (1.0 - smoothstep(0.018, 0.045, o)) + 0.04 * exp(-o * 22.0) - 0.0045);
}
// The stretch of a line (from v off the torch, along ray, up to dist) inside the beam's cone, if any.
bool beamStretch(vec3 v, vec3 ray, float dist, out float t0, out float t1) {
  float rd = dot(ray, uTorchTo), vd = dot(v, uTorchTo), k = BEAM_EDGE * BEAM_EDGE;
  float a = rd * rd - k, b = rd * vd - k * dot(ray, v), c = vd * vd - k * dot(v, v), disc = b * b - a * c;
  t0 = 0.0; t1 = min(dist, 45.0);
  if (a < 0.0) {
    if (disc <= 0.0) return false;
    float s = sqrt(disc), r0 = (b + s) / -a, r1 = (b - s) / -a;
    t0 = max(t0, min(r0, r1)); t1 = min(t1, max(r0, r1));
    return t1 > t0 && vd + rd * 0.5 * (t0 + t1) > 0.0;
  }
  // Nearly along it: inside from where the line enters the cone to its end, or the other way round.
  float s = sqrt(max(disc, 0.0)), turn = disc > 0.0 ? (rd > 0.0 ? (-b + s) / a : (-b - s) / a) : -vd / rd;
  if (rd > 0.0) t0 = max(t0, turn); else t1 = min(t1, turn);
  return t1 > t0;
}
const vec3 TORCH = vec3(1.0, 0.83, 0.62);
// Its light at p, and the way to it.
vec3 torchAt(vec3 p, out vec3 to) {
  vec3 v = p - uTorchAt.xyz; float d = length(v); v /= max(d, 1e-3); to = -v;
  return TORCH * uTorchAt.w * torchCone(dot(v, uTorchTo)) * 72.0 * (d * d + 0.6) / (d * d + 9.0) / (1.0 + 0.0028 * d * d) * exp(-uWaterTakes * vec3(0.25, 0.45, 0.6) * d);
}
// The glows' light at p on a face n, wrapped softly round it.
vec3 glowAt(vec3 p, vec3 n) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < uGlowCount; i++) {
    vec3 v = uGlowAt[i].xyz - p; float d2 = dot(v, v), r = uGlowAt[i].w;
    float fall = max(0.0, 1.0 - d2 / (r * r)); if (fall <= 0.0) continue;
    sum += uGlowColor[i] * fall * fall * (0.35 + 0.65 * max(0.0, dot(n, v) / sqrt(d2 + 0.01))) * 3.4 / (0.5 + d2 * 0.24);
  }
  return sum;
}

// What the water adds between the eye and dist along ray: the day's haze, the glows' halos, the beam.
// Writes \`deepWay\`: the line's length as the water takes from it (a lake's clear water counts for less).
float deepWay = 0.0;
// How little of the caustics shows here, 0 to 1 (rock.ts: sand, which has none on the lake's bed either).
float deepCalm = 0.0;
vec3 deepHaze(vec3 eye, vec3 ray, float dist) {
  vec3 sum = vec3(0.0), kept = vec3(1.0);
  // The day, in three lengths that grow with distance, each lit by the daylight at its middle.
  float t0 = 0.0, reach = min(dist, 70.0); deepWay = 0.0;
  for (int i = 1; i <= 3; i++) {
    float u = float(i) * 0.3334, t1 = reach * u * u;
    vec3 p = eye + ray * mix(t0, t1, 0.55);
    // Out in a lake the water is clear and greener: what lies by a mouth looks like the bed round it.
    float day = deepDay(p), lake = smoothstep(0.72, 1.0, day);
    deepWay += ((i == 3 ? dist : t1) - t0) * mix(1.0, 0.4, lake);
    vec3 next = exp(-uWaterTakes * 1.25 * deepWay), lit = uWaterLit * mix(vec3(1.0), vec3(1.6, 0.6, 0.5), lake);
    sum += (uWaterDark + lit * deepFade(p.y) * pow(day, 0.7) * 1.1) * (kept - next);
    kept = next; t0 = t1;
  }
  // Each glow's halo: what a small light shows of the water along this line, exactly.
  for (int i = 0; i < uGlowCount; i++) {
    vec3 v = uGlowAt[i].xyz - eye; float b = dot(v, ray), h2 = dot(v, v) - b * b + 0.12, r = uGlowAt[i].w;
    if (h2 > r * r) continue;
    float h = sqrt(h2), edge = 1.0 - h2 / (r * r);
    sum += uGlowColor[i] * edge * edge * (atan((dist - b) / h) + atan(b / h)) / h * exp(-uWaterTakes * clamp(b, 0.0, dist)) * 0.04 * uMilky;
  }
  // The beam: only the stretch of this line inside the cone, in steps spread evenly as the torch sees them, so they crowd where it is bright.
  float t0b, t1b;
  if (uTorchAt.w > 0.001 && beamStretch(eye - uTorchAt.xyz, ray, dist, t0b, t1b)) {
    vec3 v = uTorchAt.xyz - eye; float b = dot(v, ray), h = sqrt(max(dot(v, v) - b * b, 0.0004));
    float a0 = atan((t0b - b) / h), a1 = atan((t1b - b) / h);
    vec3 beam = vec3(0.0);
    for (int i = 0; i < ${BEAM_STEPS}; i++) {
      float t = b + h * tan(mix(a0, a1, (float(i) + 0.5) / ${f(BEAM_STEPS)}));
      vec3 p = eye + ray * t, q = p - uTorchAt.xyz; float d = length(q);
      float silt = 0.45 + 1.1 * textureLod(uDeepNoise, p * 0.11 + vec3(0.0, uDeepTime * 0.004, uDeepTime * 0.006), 1.0).w;
      beam += torchBeam(dot(q / max(d, 1e-3), uTorchTo)) * (0.7 + silt) * d * d / (d * d + 9.0) * exp(-uWaterTakes * (d + t));
    }
    // Seen along it, a beam shows brighter than from the side.
    float along = dot(ray, uTorchTo);
    sum += TORCH * uTorchAt.w * beam * (a1 - a0) / h / ${f(BEAM_STEPS)} * (2.4 + 0.3 * along * along) * uMilky;
  }
  return sum;
}
${CAUSTIC_GLSL}
`;
