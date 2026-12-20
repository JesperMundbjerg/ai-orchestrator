import assert from "node:assert/strict";
import { test } from "node:test";
import { BEACH_BARS, BEACH_BEAT, BEACH_BPM, BEACH_LOOP, BEACH_TUNE, BeachSequencer, buildBeachTune } from "../src/ui/world/audio/beachTune.ts";
import { LIFT_TUNE } from "../src/ui/world/audio/liftTune.ts";
import { TUNES, tuneFor } from "../src/ui/world/audio/tunes.ts";
import type { Note, Voice } from "../src/ui/world/audio/tune.ts";
import type { Riding } from "../src/ui/world/regions/mountain/liftRide.ts";
import type { BenchRide } from "../src/ui/world/regions/beach/benchSit.ts";

const key = (n: Note) => `${n.t.toFixed(6)}|${n.voice}|${n.midi}|${n.dur.toFixed(4)}|${n.vel.toFixed(3)}`;
const C_MAJOR = new Set([0, 2, 4, 5, 7, 9, 11]);
const bar = 4 * BEACH_BEAT;
const section = (tune: Note[], s: number) => tune.filter((n) => n.t >= s * 8 * bar - 0.05 && n.t < (s + 1) * 8 * bar - 0.05);

test("the beach tune is the same every time, faster than the lift's, and loops whole bars", () => {
  const first = buildBeachTune(), second = buildBeachTune();
  assert.deepEqual(first.map(key), second.map(key));
  assert.ok(BEACH_BPM >= 115 && BEACH_BPM <= 124, `${BEACH_BPM} bpm`);
  assert.ok(BEACH_BPM > LIFT_TUNE.bpm + 15, "more tempo than the chairlift");
  assert.equal(BEACH_LOOP, BEACH_BARS * 4 * (60 / BEACH_BPM));
  assert.equal(BEACH_BARS % 8, 0);
  assert.ok(BEACH_LOOP >= 55 && BEACH_LOOP <= 90, `a loop of ${BEACH_LOOP.toFixed(1)} s`);
  assert.ok(first.every((n, i) => i === 0 || first[i - 1]!.t <= n.t), "in time order");
  assert.ok(first.every((n) => n.t >= 0 && n.t < BEACH_LOOP), "every note starts inside the loop");
  assert.ok(first.every((n) => n.vel > 0 && n.vel <= 1 && n.dur > 0));
  assert.equal(BEACH_TUNE.loop, BEACH_LOOP);
  assert.equal(BEACH_TUNE.beat, BEACH_BEAT);
});

test("it drives: a kick on every beat once it drops, a fat bass line under every bar, claps and shakers", () => {
  const tune = buildBeachTune();
  const bars = BEACH_BARS;
  for (let b = 0; b < bars; b++) {
    const inBar = tune.filter((n) => n.t >= b * bar - 0.02 && n.t < (b + 1) * bar - 0.02);
    const count = (v: Voice) => inBar.filter((n) => n.voice === v).length;
    assert.ok(count("sub") >= 2, `bar ${b} has a bass line`);
    assert.ok(count("punch") >= 2, `bar ${b} has a kick`);
    assert.ok(count("shaker") >= 16, `bar ${b} has sixteenth shakers`);
  }
  // In the drops (sections 1 and 3) the kick is four on the floor and the bass syncopated and busy.
  for (const s of [1, 3]) {
    const notes = section(tune, s);
    assert.equal(notes.filter((n) => n.voice === "punch").length, 8 * 4);
    assert.ok(notes.filter((n) => n.voice === "sub").length >= 8 * 6, "a busy bass in the drop");
    assert.ok(notes.some((n) => n.voice === "clap") && notes.some((n) => n.voice === "stab") && notes.some((n) => n.voice === "steel"));
  }
  // The bass is low and up front: a bass register, and as hard as anything in the tune.
  const bass = tune.filter((n) => n.voice === "sub");
  assert.ok(bass.every((n) => n.midi >= 36 && n.midi <= 60), "bass register");
  assert.ok(Math.max(...bass.map((n) => n.vel)) >= 0.95);
});

test("it is its own: beach voices, not the chairlift's, in C major, and its sections differ", () => {
  const tune = buildBeachTune();
  const voices = new Set(tune.map((n) => n.voice));
  for (const v of ["punch", "clap", "hat", "sub", "stab", "marimba", "steel", "shaker"] as Voice[]) assert.ok(voices.has(v), `has ${v}`);
  for (const v of ["jingle", "keys", "bell", "kick", "click"] as Voice[]) assert.ok(!voices.has(v), `no ${v} from the lift`);
  for (const n of tune) if (n.midi > 0) assert.ok(C_MAJOR.has(n.midi % 12), `${n.voice} ${n.midi} in C major`);
  const signature = (s: number) => section(tune, s).map((n) => `${n.voice}${n.midi}`).join(",");
  assert.equal(new Set([0, 1, 2, 3].map(signature)).size, 4);
  // And it is not the lift's tune at a different speed.
  const lift = LIFT_TUNE.build();
  assert.notDeepEqual(tune.filter((n) => n.midi > 0).slice(0, 32).map((n) => n.midi), lift.filter((n) => n.midi > 0).slice(0, 32).map((n) => n.midi));
});

test("the beach sequencer loops exactly, however the time is cut", () => {
  const whole = new BeachSequencer().take(BEACH_LOOP * 2.5);
  const cut = new BeachSequencer();
  const pieces: Note[] = [];
  for (let until = 0.05; until < BEACH_LOOP * 2.5; until += 0.41) pieces.push(...cut.take(until));
  pieces.push(...cut.take(BEACH_LOOP * 2.5));
  assert.deepEqual(pieces.map(key), whole.map(key));
  const one = buildBeachTune();
  const second = whole.filter((n) => n.t >= BEACH_LOOP && n.t < BEACH_LOOP * 2);
  assert.deepEqual(second.map((n) => key({ ...n, t: n.t - BEACH_LOOP })), one.map(key));
});

test("the ride picks the tune: a bench or the stand at the beach plays the beach's, the chairlift its own, no ride none", () => {
  const chair = { pose: () => ({}) } as unknown as Riding;
  const bench = { pose: () => ({}), view: 0, pitch: 0, perch: () => {} } as unknown as BenchRide;
  assert.equal(tuneFor(null), null);
  assert.equal(tuneFor(chair), "lift");
  assert.equal(tuneFor(bench), "beach");
  assert.equal(TUNES[tuneFor(bench)!], TUNES.beach);
  assert.equal(TUNES.lift, LIFT_TUNE);
  assert.equal(TUNES.beach, BEACH_TUNE);
});
