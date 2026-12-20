// The tunes' voices, made from oscillators and noise, nothing sampled. The chairlift's: kick, shaker,
// click, sleigh bells, a plucked bass, an electric-piano comp, a soft pad, a plucked lead and a
// bell. The beach's: a punchy kick, claps, hats, a fat filtered saw bass with a sub under it,
// off-beat chord stabs, a marimba and a steel drum (and the shaker and pad). `makeBus` builds the
// little mixing desk (a compressor, a short reverb, an echo on the lead timed to the tune's beat,
// and the "pump" that the punchy kick ducks) and `playNote` starts one note on it at a time on the
// context's clock. Works on a live AudioContext and on an OfflineAudioContext alike, which is how
// a tune is rendered to a file.

import { LIFT_TUNE } from "./liftTune.ts";
import { Sequencer, type Note, type Tune } from "./tune.ts";

export interface Bus {
  /** Every voice plays into this. */
  input: AudioNode;
  /** The lead voices play into this as well, to be echoed. */
  echo: AudioNode;
  /** Where the sound leaves, after the compressor. */
  out: AudioNode;
  /** Into `input` through a gain the punchy kick ducks: the bass, stabs and pad breathe with the beat. */
  pump: GainNode;
  noise: AudioBuffer;
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const FLOOR = 0.0001;

/** The mixing desk for a tune (the chairlift's unless another is given), ending in `destination` (or, left out, nowhere: the caller wires `out`). The tune's beat times the echo, and its `mix` sets the level. */
export function makeBus(ctx: BaseAudioContext, destination?: AudioNode, tune: Tune = LIFT_TUNE): Bus {
  const rate = ctx.sampleRate;
  const input = ctx.createGain();
  // Headroom: the voices sum well below full scale, and the compressor catches what is left.
  const mix = ctx.createGain(); mix.gain.value = tune.mix;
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
  const delay = ctx.createDelay(1); delay.delayTime.value = tune.beat * 0.75;
  const feedback = ctx.createGain(); feedback.gain.value = 0.35;
  const dull = ctx.createBiquadFilter(); dull.type = "lowpass"; dull.frequency.value = 2600;
  input.connect(mix); input.connect(wet); wet.connect(reverb); reverb.connect(mix);
  echo.connect(delay); delay.connect(dull); dull.connect(feedback); feedback.connect(delay); dull.connect(mix);
  mix.connect(compressor);
  const pump = ctx.createGain(); pump.connect(input);
  if (destination) compressor.connect(destination);
  // One second of white noise for every hiss and click, made once.
  const noise = ctx.createBuffer(1, rate, rate);
  const hiss = noise.getChannelData(0);
  for (let i = 0; i < rate; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; hiss[i] = (seed / 4294967296) * 2 - 1; }
  return { input, echo, out: compressor, pump, noise };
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
    case "punch": {
      // A deep, tight kick with a click on top, and the pump ducks under it and swells back.
      const g = envelope(ctx, bus.input, when, 1.05 * vel, 0.001, 0.34);
      const o = osc(ctx, "sine", 170, g, when, when + 0.4);
      o.frequency.setValueAtTime(170, when);
      o.frequency.exponentialRampToValueAtTime(52, when + 0.08);
      o.frequency.exponentialRampToValueAtTime(44, when + 0.3);
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 2500;
      const tick = envelope(ctx, bus.input, when, 0.18 * vel, 0.0005, 0.012);
      hp.connect(tick);
      hissy(ctx, bus, hp, when, when + 0.03, where);
      const pump = bus.pump.gain;
      pump.setValueAtTime(1, when);
      pump.linearRampToValueAtTime(0.35, when + 0.012);
      pump.linearRampToValueAtTime(1, when + 0.3);
      return;
    }
    case "clap": {
      // Three hands a hair apart, then the room.
      const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1400; bp.Q.value = 1.2;
      bp.connect(bus.input);
      const g = ctx.createGain(); g.connect(bp);
      g.gain.setValueAtTime(FLOOR, when);
      for (const lag of [0, 0.011, 0.022]) {
        g.gain.setValueAtTime(0.55 * vel, when + lag);
        g.gain.exponentialRampToValueAtTime(0.05 * vel, when + lag + 0.009);
      }
      g.gain.setValueAtTime(0.4 * vel, when + 0.031);
      g.gain.exponentialRampToValueAtTime(FLOOR, when + 0.031 + Math.min(0.2, dur));
      hissy(ctx, bus, g, when, when + 0.28, where);
      return;
    }
    case "hat": {
      // Short ticks, and the off-beat one left open.
      const open = dur > 0.12;
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = open ? 7000 : 9000;
      const g = envelope(ctx, bus.input, when, (open ? 0.12 : 0.1) * vel, 0.002, open ? 0.17 : 0.035);
      hp.connect(g);
      hissy(ctx, bus, hp, when, when + (open ? 0.22 : 0.06), where);
      return;
    }
    case "sub": {
      // Two detuned saws through a resonant low-pass that snaps shut, a sine an octave under: fat and up front. Held, then let go.
      const end = when + dur + 0.1;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 7;
      lp.frequency.setValueAtTime(2400 * (0.6 + 0.4 * vel), when);
      lp.frequency.exponentialRampToValueAtTime(380, when + 0.16);
      const g = ctx.createGain();
      g.gain.setValueAtTime(FLOOR, when);
      g.gain.linearRampToValueAtTime(0.26 * vel, when + 0.006);
      g.gain.setValueAtTime(0.22 * vel, when + Math.max(0.01, dur - 0.02));
      g.gain.exponentialRampToValueAtTime(FLOOR, end);
      lp.connect(g); g.connect(bus.pump);
      for (const cents of [-9, 9]) osc(ctx, "sawtooth", f, lp, when, end).detune.value = cents;
      const sub = ctx.createGain(); sub.gain.value = 2.2; sub.connect(g);
      osc(ctx, "sine", f / 2, sub, when, end);
      return;
    }
    case "stab": {
      // An off-beat chord hit, bright and gone, ducked by the kick.
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 2;
      lp.frequency.setValueAtTime(3200, when);
      lp.frequency.exponentialRampToValueAtTime(900, when + 0.15);
      const g = envelope(ctx, lp, when, 0.05 * vel, 0.003, Math.min(0.22, dur + 0.08));
      lp.connect(bus.pump);
      osc(ctx, "square", f, g, when, when + 0.3).detune.value = -6;
      osc(ctx, "sawtooth", f, g, when, when + 0.3).detune.value = 6;
      return;
    }
    case "marimba": {
      // A struck wooden bar: the tone, and its fourth partial gone almost at once.
      const g = envelope(ctx, bus.input, when, 0.13 * vel, 0.002, 0.38);
      osc(ctx, "sine", f, g, when, when + 0.45);
      const knock = envelope(ctx, bus.input, when, 0.05 * vel, 0.001, 0.05);
      osc(ctx, "sine", f * 3.93, knock, when, when + 0.08);
      return;
    }
    case "steel": {
      // A steel pan: a strong octave over the note, a twelfth, a little bend into pitch, and a ring.
      const decay = Math.min(dur + 0.5, 1.1);
      const g = envelope(ctx, bus.input, when, 0.17 * vel, 0.003, decay);
      g.connect(bus.echo);
      for (const [ratio, level, fall] of [[1, 1, 1], [2, 0.6, 0.6], [3.01, 0.22, 0.3], [4.2, 0.08, 0.12]] as const) {
        const p = envelope(ctx, g, when, level, 0.002, decay * fall);
        const o = osc(ctx, "sine", f * ratio, p, when, when + decay + 0.1);
        o.detune.setValueAtTime(-25, when);
        o.detune.exponentialRampToValueAtTime(-0.5, when + 0.05);
      }
      return;
    }
  }
}

/** A tune (the chairlift's unless another is given) from its start, `seconds` of it, into an offline context: a recording to listen to. */
export async function renderTune(seconds: number, sampleRate = 44100, tune: Tune = LIFT_TUNE): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  const bus = makeBus(ctx, ctx.destination, tune);
  for (const note of new Sequencer(tune.build(), tune.loop).take(seconds)) playNote(ctx, bus, note, note.t);
  return ctx.startRendering();
}
