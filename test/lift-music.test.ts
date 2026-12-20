import assert from "node:assert/strict";
import { test } from "node:test";
import { BARS, BEAT, BPM, LOOP, Sequencer, buildTune, type Note, type Voice } from "../src/ui/world/audio/liftTune.ts";
import { FADE_IN, FADE_OUT, Fade } from "../src/ui/world/audio/liftFade.ts";
import { DEFAULTS, KEY, createSettings, gainFor, readSettings } from "../src/ui/world/audio/liftSettings.ts";
import { LiftMusic } from "../src/ui/world/audio/liftMusic.ts";
import type { TuneId } from "../src/ui/world/audio/tune.ts";

const G_MAJOR = new Set([0, 2, 4, 5, 7, 9, 11].map((n) => (n + 7) % 12));
const key = (n: Note) => `${n.t.toFixed(6)}|${n.voice}|${n.midi}|${n.dur.toFixed(4)}|${n.vel.toFixed(3)}`;

test("the tune is the same every time it is built, and long enough not to grate", () => {
  const first = buildTune(), second = buildTune();
  assert.deepEqual(first.map(key), second.map(key));
  assert.ok(LOOP >= 75 && LOOP <= 100, `a loop of ${LOOP.toFixed(1)} s`);
  assert.equal(LOOP, BARS * 4 * (60 / BPM));
  assert.ok(first.every((n, i) => i === 0 || first[i - 1]!.t <= n.t), "in time order");
  assert.ok(first.every((n) => n.t >= 0 && n.t < LOOP), "every note starts inside the loop");
  assert.ok(first.every((n) => n.vel > 0 && n.vel <= 1 && n.dur > 0));
});

test("the tune changes over its loop: its layers come in, and no two sections are the same", () => {
  const tune = buildTune(), bar = 4 * BEAT;
  const section = (s: number) => tune.filter((n) => n.t >= s * 8 * bar - 0.05 && n.t < (s + 1) * 8 * bar - 0.05);
  const voices = (s: number) => new Set(section(s).map((n) => n.voice));
  const first = voices(0), last = voices(3);
  assert.ok(!first.has("bell") && !first.has("pad") && !first.has("jingle"), "it opens sparse");
  assert.ok(last.has("bell") && last.has("pad") && last.has("jingle"), "it ends full");
  const signature = (s: number) => section(s).map((n) => `${n.voice}${n.midi}`).join(",");
  assert.equal(new Set([0, 1, 2, 3].map(signature)).size, 4);
  // The ear needs the tune and the rhythm both: a melody, a bass line, and a beat in every section.
  for (let s = 0; s < 4; s++) for (const v of ["bass", "kick", "shaker", "keys"] as Voice[]) assert.ok(voices(s).has(v), `section ${s} has ${v}`);
});

test("the notes are in G major, so it stays cheerful", () => {
  for (const n of buildTune()) if (n.voice === "pluck" || n.voice === "bell" || n.voice === "keys" || n.voice === "pad") {
    // The only note outside the key is the D chord's C, a plain seventh; pitch classes are still those of G major.
    assert.ok(G_MAJOR.has(n.midi % 12), `${n.voice} ${n.midi} is in G major`);
  }
});

test("the sequencer gives out the same notes however the time is cut up, and loops", () => {
  const whole = new Sequencer().take(LOOP * 2.5);
  const cut = new Sequencer();
  const pieces: Note[] = [];
  for (let until = 0.07; until < LOOP * 2.5 + 1; until += 0.37) pieces.push(...cut.take(Math.min(until, LOOP * 2.5)));
  pieces.push(...cut.take(LOOP * 2.5));
  assert.deepEqual(pieces.map(key), whole.map(key));
  const one = buildTune();
  assert.equal(whole.length, one.length * 2 + whole.filter((n) => n.t >= LOOP * 2).length);
  const secondPass = whole.filter((n) => n.t >= LOOP && n.t < LOOP * 2);
  assert.deepEqual(secondPass.map((n) => key({ ...n, t: n.t - LOOP })), one.map(key), "the second time round is the first, exactly");
  // Nothing is handed out twice, and it never goes back.
  assert.deepEqual(new Sequencer().take(0), []);
  const again = new Sequencer();
  const a = again.take(10), b = again.take(10);
  assert.ok(a.length > 0 && b.length === 0);
});

test("fade: in over 1.5 s, out over 2 s, and a change of mind carries on from the level it is at", () => {
  const f = new Fade();
  assert.equal(f.level(0), 0);
  f.to(1, 10);
  assert.ok(Math.abs(f.level(10 + FADE_IN / 2) - 0.5) < 1e-9);
  assert.equal(f.level(10 + FADE_IN), 1);
  assert.equal(f.level(100), 1, "it stays up");
  f.to(0, 20);
  assert.ok(Math.abs(f.level(20 + FADE_OUT / 2) - 0.5) < 1e-9);
  assert.equal(f.level(20 + FADE_OUT), 0);
  assert.ok(!f.silent(20 + FADE_OUT - 0.1) && f.silent(20 + FADE_OUT));
  // Boarding again half way out: it turns round from 0.5, not from 0 or from 1.
  f.to(1, 30); f.to(0, 30 + FADE_IN); // up and out again at once
  f.to(0, 30 + FADE_IN + 1); // the same goal changes nothing
  assert.ok(Math.abs(f.level(30 + FADE_IN + 1) - 0.5) < 1e-9);
  f.to(1, 30 + FADE_IN + 1);
  assert.ok(Math.abs(f.level(30 + FADE_IN + 1) - 0.5) < 1e-9, "no jump at the turn");
  assert.ok(Math.abs(f.remaining(30 + FADE_IN + 1) - FADE_IN / 2) < 1e-9);
  // Never outside 0..1 and always one way at a time.
  let last = f.level(40);
  for (let t = 40; t < 44; t += 0.05) { const l = f.level(t); assert.ok(l >= last - 1e-12 && l <= 1); last = l; }
});

const memory = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

test("settings: on at a modest volume by default, remembered through storage, safe when storage is not", () => {
  assert.deepEqual(readSettings(null), DEFAULTS);
  assert.equal(DEFAULTS.muted, false);
  assert.ok(DEFAULTS.volume > 0 && DEFAULTS.volume <= 0.65, "modest");
  const storage = memory();
  const a = createSettings(storage);
  assert.deepEqual(a.get(), DEFAULTS);
  let heard = 0;
  a.subscribe(() => heard++);
  a.set({ muted: true });
  a.set({ muted: true });
  assert.equal(heard, 1, "watchers hear only of a change");
  a.set({ volume: 0.8 });
  const b = createSettings(storage);
  assert.deepEqual(b.get(), { muted: true, volume: 0.8 }, "a new page finds what the last left");
  assert.equal(gainFor(b.get()), 0, "muted is silent");
  b.set({ muted: false });
  assert.ok(gainFor(b.get()) > 0 && gainFor(b.get()) <= 1);
  assert.ok(gainFor({ muted: false, volume: 0.3 }) < gainFor({ muted: false, volume: 0.6 }));
  b.set({ volume: 7 });
  assert.equal(b.get().volume, 1, "clamped");
  storage.m.set(KEY, "{not json");
  assert.deepEqual(readSettings(storage), DEFAULTS);
  storage.m.set(KEY, JSON.stringify({ muted: "yes", volume: "loud" }));
  assert.deepEqual(readSettings(storage), DEFAULTS);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  const c = createSettings(broken);
  c.set({ muted: true });
  assert.equal(c.get().muted, true, "it still works for this visit");
});

/** A stand-in AudioContext: every node is an inert ghost, and what the music does to the context is counted. */
function fakeContext() {
  const ghost = (): any => new Proxy(function () {}, { get: (_t, k) => (k === "value" ? 0 : k === "then" ? undefined : ghost()), set: () => true, apply: () => ghost() });
  const calls = { created: 0, oscillators: 0, resumed: 0, suspended: 0, closed: 0, gains: [] as number[] };
  const ctx: any = new Proxy({
    state: "suspended", currentTime: 0, sampleRate: 8000, destination: ghost(),
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
    createOscillator: () => (calls.oscillators++, ghost()),
    createGain: () => { const g: any = ghost(); return g; },
    resume() { calls.resumed++; ctx.state = "running"; return Promise.resolve(); },
    suspend() { calls.suspended++; ctx.state = "suspended"; return Promise.resolve(); },
    close() { calls.closed++; ctx.state = "closed"; return Promise.resolve(); },
  }, { get: (t: any, k) => (k in t ? t[k] : ghost()), set: (t: any, k, v) => ((t[k] = v), true) });
  return { ctx, calls };
}

async function ride() {
  const state = { riding: false, tune: "lift" as TuneId, active: true, seconds: 0, made: null as ReturnType<typeof fakeContext> | null, blocked: false };
  const settings = createSettings(memory());
  const music = new LiftMusic(() => (state.riding ? state.tune : null), settings, {
    seconds: () => state.seconds, activated: () => state.active,
    make: () => { state.made = fakeContext(); state.made.calls.created++; if (state.blocked) state.made.ctx.resume = () => (state.made!.calls.resumed++, Promise.reject(new Error("blocked"))); return state.made.ctx; },
  });
  /** Time moves on by `seconds`, looking every 0.1 s as the timer does. */
  const pass = async (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 10); i++) {
      state.seconds += 0.1;
      if (state.made) state.made.ctx.currentTime += state.made.ctx.state === "running" ? 0.1 : 0;
      music.look();
      await Promise.resolve();
    }
  };
  return { state, settings, music, pass };
}

test("nothing is made, played or scheduled until a ride begins", async () => {
  const { state, pass } = await ride();
  await pass(5);
  assert.equal(state.made, null, "no AudioContext at all before a ride");
});

test("a ride plays, getting off fades out and suspends, the next ride resumes", async () => {
  const { state, music, pass } = await ride();
  state.riding = true;
  await pass(0.5);
  const c = state.made!;
  assert.equal(c.calls.created, 1);
  assert.equal(c.ctx.state, "running");
  assert.ok(c.calls.oscillators > 0, "the tune is scheduled");
  await pass(2);
  assert.equal(music.probe().level, 1, "faded all the way in");
  state.riding = false;
  await pass(1);
  const mid = music.probe().level;
  assert.ok(mid > 0.3 && mid < 0.7, `half way out after 1 s (${mid})`);
  assert.equal(c.ctx.state, "running", "still sounding while it fades");
  await pass(1.3);
  assert.equal(c.ctx.state, "suspended", "suspended once silent");
  assert.equal(c.calls.suspended, 1);
  const before = c.calls.oscillators;
  await pass(5);
  assert.equal(c.calls.oscillators, before, "nothing scheduled while it is suspended");
  assert.equal(c.calls.suspended, 1);
  state.riding = true;
  await pass(1);
  assert.equal(state.made, c, "the same context is woken, not a new one");
  assert.equal(c.ctx.state, "running");
  assert.ok(c.calls.oscillators > before);
  assert.ok(music.probe().level > 0 && music.probe().level < 1, "fading back in");
  music.stop();
  assert.equal(c.calls.closed, 1);
});

test("the tune goes on from where it left off, not from the top", async () => {
  const { state, pass } = await ride();
  state.riding = true;
  await pass(3);
  const played = state.made!.calls.oscillators;
  state.riding = false;
  await pass(5);
  state.riding = true;
  await pass(3);
  assert.ok(state.made!.calls.oscillators > played);
});

test("muted: no AudioContext is made, and muting on the ride fades out and suspends", async () => {
  const { state, settings, pass } = await ride();
  settings.set({ muted: true });
  state.riding = true;
  await pass(3);
  assert.equal(state.made, null, "muted before the ride, never made");
  settings.set({ muted: false });
  await pass(1);
  assert.equal(state.made!.ctx.state, "running");
  settings.set({ muted: true });
  await pass(2.5);
  assert.equal(state.made!.ctx.state, "suspended", "silent, so suspended, though still riding");
});

test("audio the browser blocks is no error: nothing is made without a click, and a refused resume is tried again", async () => {
  const { state, pass } = await ride();
  state.active = false;
  state.riding = true;
  await pass(2);
  assert.equal(state.made, null, "not made before the page has had a click");
  state.active = true;
  state.blocked = true;
  await pass(1);
  assert.equal(state.made!.calls.created, 1);
  const tries = state.made!.calls.resumed;
  assert.ok(tries > 1, `resume asked again (${tries})`);
  assert.equal(state.made!.calls.oscillators, 0, "and nothing scheduled while it is blocked");
});

test("a beach seat plays the beach tune, the chairlift its own, and going from one to the other crossfades", async () => {
  const { state, music, pass } = await ride();
  state.tune = "beach";
  state.riding = true;
  await pass(2);
  assert.equal(music.probe().tune, "beach");
  assert.equal(music.probe().levels.beach, 1, "the beach tune is up");
  assert.equal(music.probe().levels.lift, undefined, "the lift's tune is not even made");
  // Straight from a seat to a chair: one fades out while the other comes in, no gap and no jump.
  state.tune = "lift";
  await pass(1);
  const mid = music.probe().levels;
  assert.ok(mid.beach! > 0.3 && mid.beach! < 0.7, `the beach tune half way out (${mid.beach})`);
  assert.ok(mid.lift! > 0.5 && mid.lift! < 0.8, `the lift's tune two thirds in (${mid.lift})`);
  assert.equal(state.made!.calls.created, 1, "one context for both");
  await pass(1.5);
  assert.equal(music.probe().levels.beach, 0);
  assert.equal(music.probe().levels.lift, 1);
  // Getting off fades whichever is playing, and then the context sleeps.
  state.riding = false;
  await pass(2.5);
  assert.equal(state.made!.ctx.state, "suspended");
  const asleep = state.made!.calls.oscillators;
  await pass(3);
  assert.equal(state.made!.calls.oscillators, asleep, "nothing scheduled while suspended");
  // Back on a bench: the beach tune again, on the same context.
  state.tune = "beach";
  state.riding = true;
  await pass(1);
  assert.equal(state.made!.ctx.state, "running");
  assert.equal(music.probe().tune, "beach");
  assert.ok(music.probe().levels.beach! > 0 && state.made!.calls.oscillators > asleep);
  assert.equal(state.made!.calls.created, 1);
});
