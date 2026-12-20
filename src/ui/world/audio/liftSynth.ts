// The chairlift tune's voices, made from oscillators and noise, nothing sampled: kick, shaker,
// click, sleigh bells, a plucked bass, an electric-piano comp, a soft pad, a plucked lead and a
// bell. `makeBus` builds the little mixing desk (a compressor, a short reverb, and an echo on the
// lead) and `playNote` starts one note on it at a time on the context's clock. Works on a live
// AudioContext and on an OfflineAudioContext alike, which is how the tune is rendered to a file.

import { BEAT, Sequencer, type Note } from "./liftTune.ts";

export interface Bus {
  /** Every voice plays into this. */
  input: AudioNode;
  /** The lead voices play into this as well, to be echoed. */
  echo: AudioNode;
  /** Where the sound leaves, after the compressor. */
  out: AudioNode;
  noise: AudioBuffer;
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const FLOOR = 0.0001;

/** The mixing desk, ending in `destination` (or, left out, nowhere: the caller wires `out`). */
export function makeBus(ctx: BaseAudioContext, destination?: AudioNode): Bus {
  const rate = ctx.sampleRate;
  const input = ctx.createGain();
  // Headroom: the voices sum well below full scale, and the compressor catches what is left.
  const mix = ctx.createGain(); mix.gain.value = 0.5;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -16; compressor.knee.value = 12; compressor.ratio.value = 3.5; compressor.attack.value = 0.01; compressor.release.value = 0.2;
  // A short, soft room: decaying noise, made once.
  const length = Math.floor(rate * 1.5);
  const room = ctx.createBuffer(2, length, rate);
  let seed = 12345;
  for (let c = 0; c < 2; c++) {
    const data = room.getChannelData(c);
    for (let i = 0; i < length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; data[i] = ((seed / 4294967296) * 2 - 1) * (1 - i / length) ** 3; }
  }
  const reverb = ctx.createConvolver(); reverb.buffer = room;
  const wet = ctx.createGain(); wet.gain.value = 0.2;
  // A dotted-eighth echo that fades into the room.
  const echo = ctx.createGain(); echo.gain.value = 0.3;
  const delay = ctx.createDelay(1); delay.delayTime.value = BEAT * 0.75;
  const feedback = ctx.createGain(); feedback.gain.value = 0.35;
  const dull = ctx.createBiquadFilter(); dull.type = "lowpass"; dull.frequency.value = 2600;
  input.connect(mix); input.connect(wet); wet.connect(reverb); reverb.connect(mix);
  echo.connect(delay); delay.connect(dull); dull.connect(feedback); feedback.connect(delay); dull.connect(mix);
  mix.connect(compressor);
  if (destination) compressor.connect(destination);
  // One second of white noise for every hiss and click, made once.
  const noise = ctx.createBuffer(1, rate, rate);
  const hiss = noise.getChannelData(0);
  for (let i = 0; i < rate; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; hiss[i] = (seed / 4294967296) * 2 - 1; }
  return { input, echo, out: compressor, noise };
}

/** A gain that rises over `attack` to `peak` and dies away exponentially by `attack + decay`. */
function envelope(ctx: BaseAudioContext, to: AudioNode, when: number, peak: number, attack: number, decay: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(FLOOR, when);
  g.gain.linearRampToValueAtTime(Math.max(FLOOR, peak), when + attack);
  g.gain.exponentialRampToValueAtTime(FLOOR, when + attack + decay);
  g.connect(to);
  return g;
}

function osc(ctx: BaseAudioContext, type: OscillatorType, freq: number, to: AudioNode, when: number, end: number): OscillatorNode {
  const o = ctx.createOscillator();
  o.type = type; o.frequency.value = freq;
  o.connect(to);
  o.start(when); o.stop(end);
  return o;
}

function hissy(ctx: BaseAudioContext, bus: Bus, to: AudioNode, when: number, end: number, offset: number): void {
  const s = ctx.createBufferSource();
  s.buffer = bus.noise;
  s.connect(to);
  s.start(when, offset % 0.8); s.stop(end);
}

/** Start one note of the tune at `when` (seconds on the context's clock). */
export function playNote(ctx: BaseAudioContext, bus: Bus, note: Note, when: number): void {
  const { voice, midi, dur, vel } = note;
  const f = hz(midi);
  // Where in the noise a hiss starts: the same for the same note every time round.
  const where = (note.t * 7919) % 1;
  switch (voice) {
    case "kick": {
      const end = when + 0.4;
      const g = envelope(ctx, bus.input, when, 0.9 * vel, 0.002, 0.3);
      const o = osc(ctx, "sine", 130, g, when, end);
      o.frequency.setValueAtTime(130, when);
      o.frequency.exponentialRampToValueAtTime(48, when + 0.14);
      return;
    }
    case "shaker": {
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 6500;
      const g = envelope(ctx, bus.input, when, 0.16 * vel, 0.012, 0.07);
      hp.connect(g);
      hissy(ctx, bus, hp, when, when + 0.12, where);
      return;
    }
    case "click": {
      const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1900; bp.Q.value = 5;
      const g = envelope(ctx, bus.input, when, 0.22 * vel, 0.001, 0.05);
      bp.connect(g);
      hissy(ctx, bus, bp, when, when + 0.08, where);
      const tone = envelope(ctx, bus.input, when, 0.1 * vel, 0.001, 0.06);
      osc(ctx, "triangle", 1250, tone, when, when + 0.08);
      return;
    }
    case "jingle": {
      // Sleigh bells: a handful of high, unrelated partials, shaken.
      const g = envelope(ctx, bus.input, when, 0.028 * vel, 0.004, 0.32);
      for (const [i, p] of [5230, 6410, 7870, 9310].entries()) osc(ctx, "sine", p * (1 + 0.004 * i), g, when, when + 0.4);
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 7500;
      const n = envelope(ctx, bus.input, when, 0.05 * vel, 0.004, 0.18);
      hp.connect(n);
      hissy(ctx, bus, hp, when, when + 0.25, where);
      return;
    }
    case "bass": {
      const end = when + dur + 0.25;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 700;
      const g = envelope(ctx, lp, when, 0.5 * vel, 0.008, dur + 0.15);
      lp.connect(bus.input);
      osc(ctx, "triangle", f, g, when, end);
      osc(ctx, "sine", f / 2, g, when, end);
      return;
    }
    case "keys": {
      // An electric piano by frequency modulation: the modulator's push dies away faster than the note.
      const end = when + dur + 0.5, ring = Math.min(dur + 0.3, 1);
      const g = envelope(ctx, bus.input, when, 0.1 * vel, 0.004, ring);
      const carrier = osc(ctx, "sine", f, g, when, end);
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(f * 1.6, when);
      depth.gain.exponentialRampToValueAtTime(f * 0.1, when + 0.35);
      depth.connect(carrier.frequency);
      osc(ctx, "sine", f, depth, when, end);
      return;
    }
    case "pad": {
      const hold = dur, end = when + hold + 1.2;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1300;
      const g = ctx.createGain();
      g.gain.setValueAtTime(FLOOR, when);
      g.gain.linearRampToValueAtTime(0.028 * vel, when + 0.9);
      g.gain.setValueAtTime(0.028 * vel, when + hold - 0.2);
      g.gain.linearRampToValueAtTime(FLOOR, end - 0.05);
      lp.connect(g); g.connect(bus.input);
      for (const cents of [-7, 7]) { const o = osc(ctx, "triangle", f, lp, when, end); o.detune.value = cents; }
      return;
    }
    case "pluck": {
      const decay = Math.min(dur + 0.4, 1.3);
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 1.5;
      lp.frequency.setValueAtTime(4200, when);
      lp.frequency.exponentialRampToValueAtTime(1100, when + 0.4);
      const g = envelope(ctx, lp, when, 0.2 * vel, 0.004, decay);
      lp.connect(bus.input); lp.connect(bus.echo);
      osc(ctx, "triangle", f, g, when, when + decay + 0.1);
      osc(ctx, "sine", f * 2, g, when, when + decay + 0.1).detune.value = 3;
      return;
    }
    case "bell": {
      const g = envelope(ctx, bus.input, when, 0.07 * vel, 0.003, 1.6);
      g.connect(bus.echo);
      osc(ctx, "sine", f, g, when, when + 1.7);
      const upper = envelope(ctx, g, when, 0.35, 0.003, 0.7);
      osc(ctx, "sine", f * 2.76, upper, when, when + 0.8);
      const top = envelope(ctx, g, when, 0.12, 0.003, 0.3);
      osc(ctx, "sine", f * 5.4, top, when, when + 0.4);
      return;
    }
  }
}

/** The tune from its start, `seconds` of it, into an offline context: a recording to listen to. */
export async function renderTune(seconds: number, sampleRate = 44100): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  const bus = makeBus(ctx, ctx.destination);
  for (const note of new Sequencer().take(seconds)) playNote(ctx, bus, note, note.t);
  return ctx.startRendering();
}
