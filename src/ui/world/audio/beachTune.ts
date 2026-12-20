// The beach's tune, written as data: a deterministic 32-bar loop (about 65 s) of an original sunny
// tropical-house groove at 118 bpm, for watching the volleyball from a bench or the stand. Pure, like
// liftTune.ts: `buildBeachTune` returns every note of one loop in time order, the same every time.
// What makes it the beach's and not the mountain's: a four-on-the-floor punchy kick that ducks the
// rest (the "pump"), a fat filtered saw bass with a sub under it, syncopated and up front, claps,
// an off-beat open hat and sixteenth shakers, off-beat chord stabs, marimba arpeggios and a steel
// drum hook. The chords are a plain vi-IV-I-V turn in C (Am F C G) and the hook is made up for this;
// nothing is copied.

import { Sequencer, seeded, type Note, type Tune, type Voice } from "./tune.ts";

export const BEACH_BPM = 118;
export const BEACH_BEAT = 60 / BEACH_BPM;
export const BEACH_BARS = 32;
/** The loop's length in seconds. */
export const BEACH_LOOP = BEACH_BARS * 4 * BEACH_BEAT;
/** The off-beat sixteenths are pushed this far (in beats) later: a light island lilt. */
export const BEACH_SWING = 0.03;

/** Each chord: its bass note (A2 to G2, the sub an octave under it) and the triad the stabs, pad and marimba use. */
const CHORDS = {
  Am: { bass: 45, triad: [57, 60, 64] },
  F: { bass: 41, triad: [57, 60, 65] },
  C: { bass: 48, triad: [55, 60, 64] },
  G: { bass: 43, triad: [55, 59, 62] },
  Em: { bass: 40, triad: [55, 59, 64] },
} as const;
type Chord = keyof typeof CHORDS;

const VERSE: readonly Chord[] = ["Am", "F", "C", "G", "Am", "F", "C", "G"];
const BREAK: readonly Chord[] = ["F", "G", "Em", "Am", "F", "G", "Am", "G"];

/** A melody note: beat in the bar, MIDI pitch, beats long. */
type Tone = readonly [number, number, number];
const HOOK: readonly (readonly Tone[])[] = [
  [[0, 76, 0.5], [0.5, 76, 0.25], [0.75, 79, 0.5], [1.5, 81, 0.5], [2, 79, 0.5], [2.5, 76, 0.5], [3, 74, 0.5], [3.5, 72, 0.5]],
  [[0, 69, 1], [1.5, 72, 0.5], [2, 74, 0.5], [2.5, 72, 0.5], [3, 77, 1]],
  [[0, 79, 0.5], [0.5, 76, 0.25], [0.75, 79, 0.75], [1.5, 84, 0.5], [2, 83, 0.5], [2.5, 79, 0.5], [3, 76, 1]],
  [[0, 74, 0.75], [0.75, 76, 0.25], [1, 79, 0.5], [1.5, 74, 0.5], [2, 71, 1], [3.5, 74, 0.5]],
  [[0, 76, 0.5], [0.5, 76, 0.25], [0.75, 79, 0.5], [1.5, 81, 0.5], [2, 84, 0.5], [2.5, 81, 0.5], [3, 79, 0.5], [3.5, 76, 0.5]],
  [[0, 77, 0.75], [0.75, 76, 0.25], [1, 74, 0.5], [1.5, 72, 0.5], [2, 69, 1], [3, 72, 0.5], [3.5, 74, 0.5]],
  [[0, 76, 1], [1, 79, 0.5], [1.5, 76, 0.5], [2, 72, 0.5], [2.5, 74, 0.5], [3, 76, 0.5], [3.5, 79, 0.5]],
  [[0, 74, 1.5], [1.5, 71, 0.5], [2, 74, 0.5], [2.5, 79, 0.5], [3, 83, 1]],
];
const CALL: readonly (readonly Tone[])[] = [
  [[0, 81, 1.5], [1.5, 79, 0.5], [2, 77, 1], [3, 76, 1]],
  [[0, 74, 1.5], [1.5, 76, 0.5], [2, 79, 2]],
  [[0, 79, 1], [1, 76, 0.5], [1.5, 79, 0.5], [2, 83, 1.5], [3.5, 81, 0.5]],
  [[0, 81, 2], [2, 76, 1], [3, 72, 1]],
  [[0, 72, 0.5], [0.5, 77, 0.5], [1, 81, 1], [2, 84, 1], [3, 81, 1]],
  [[0, 83, 1.5], [1.5, 79, 0.5], [2, 74, 2]],
  [[0, 76, 1], [1, 81, 1], [2, 84, 1.5], [3.5, 83, 0.5]],
  [[0, 79, 0.5], [0.5, 83, 0.5], [1, 86, 1], [2, 83, 0.5], [2.5, 79, 0.5], [3, 74, 1]],
];

/** The bass line in a bar: beat, semitones above the chord's bass, beats long, how hard. Syncopated, with octave jumps. */
const GROOVE: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 0.5, 1], [0.75, 0, 0.25, 0.7], [1.5, 12, 0.5, 0.85], [2, 0, 0.5, 0.9], [2.75, 0, 0.25, 0.65], [3, 7, 0.5, 0.8], [3.5, 12, 0.25, 0.75],
];
/** The plainer line of the opening and the first half of the break: long notes on one and three. */
const ROOT: readonly (readonly [number, number, number, number])[] = [[0, 0, 1.5, 0.95], [2, 0, 1.5, 0.85]];
/** The marimba's arpeggio: sixteenth step, which triad note (3 = the root an octave up), how hard. */
const ARP: readonly (readonly [number, number, number])[] = [[0, 0, 0.8], [2, 1, 0.55], [3, 2, 0.6], [6, 3, 0.7], [8, 2, 0.55], [10, 1, 0.6], [11, 2, 0.5], [14, 3, 0.65]];

type Layer = Voice | "groove" | "root" | "half" | "roll";
/** Which layers play in each 8-bar section: a warm-up, the drop, a lighter break that builds, and everything. */
const SECTIONS: readonly { chords: readonly Chord[]; tune: readonly (readonly Tone[])[]; layers: readonly Layer[] }[] = [
  { chords: VERSE, tune: HOOK, layers: ["punch", "hat", "shaker", "sub", "root", "marimba", "pad"] },
  { chords: VERSE, tune: HOOK, layers: ["punch", "clap", "hat", "shaker", "sub", "groove", "stab", "steel"] },
  { chords: BREAK, tune: CALL, layers: ["punch", "half", "clap", "shaker", "sub", "root", "marimba", "pad", "steel", "roll"] },
  { chords: VERSE, tune: HOOK, layers: ["punch", "clap", "hat", "shaker", "sub", "groove", "stab", "marimba", "pad", "steel"] },
];

/** Every note of the beach loop, in time order. The same call always makes the same notes. */
export function buildBeachTune(): Note[] {
  const chance = seeded(20260707);
  const out: Note[] = [];
  /** A beat position in the bar to seconds in the loop, the off-beat sixteenths lilted and a few ms of human drift. */
  const at = (bar: number, beat: number, drift = 0.004) => {
    const lilted = Math.round(beat * 4) % 2 === 1 ? beat + BEACH_SWING : beat;
    return (bar * 4 + lilted) * BEACH_BEAT + (chance() - 0.5) * 2 * drift;
  };
  const add = (bar: number, beat: number, voice: Voice, midi: number, dur: number, vel: number, drift?: number) =>
    out.push({ t: Math.max(0, at(bar, beat, drift)), voice, midi, dur: dur * BEACH_BEAT, vel: Math.min(1, vel) });

  SECTIONS.forEach((section, s) => {
    const has = (layer: Layer) => section.layers.includes(layer);
    section.chords.forEach((name, b) => {
      const bar = s * 8 + b, chord = CHORDS[name], early = b < 4;
      // The kick, on every beat (only one and three in the break's first half); the drop's first beat hits hardest.
      if (has("punch")) for (let q = 0; q < 4; q++) if (!(has("half") && early && q % 2 === 1)) add(bar, q, "punch", 0, 0.5, q === 0 ? 1 : 0.85, 0.001);
      if (has("clap") && !(has("half") && early)) { add(bar, 1, "clap", 0, 0.3, 0.8, 0.003); add(bar, 3, "clap", 0, 0.3, 0.85, 0.003); }
      // The break builds back up: claps on every eighth of its last bar, rising.
      if (has("roll") && b === 7) for (let e = 0; e < 8; e++) add(bar, e / 2, "clap", 0, 0.2, 0.35 + e * 0.07, 0.002);
      if (has("hat")) for (let q = 0; q < 4; q++) { add(bar, q + 0.5, "hat", 0, 0.4, 0.6, 0.003); add(bar, q + 0.25, "hat", 0, 0.1, 0.25 + chance() * 0.1, 0.003); }
      if (has("shaker")) for (let x = 0; x < 16; x++) add(bar, x / 4, "shaker", 0, 0.15, x % 4 === 2 ? 0.75 : x % 2 ? 0.45 + chance() * 0.15 : 0.3, 0.003);
      if (has("sub")) {
        const line = has("groove") || (has("root") && has("half") && !early) ? GROOVE : ROOT;
        for (const [beat, up, dur, vel] of line) add(bar, beat, "sub", chord.bass + up, dur, vel, 0.002);
      }
      if (has("stab")) for (let q = 0; q < 4; q++) for (const midi of chord.triad) add(bar, q + 0.5, "stab", midi + 12, 0.25, q % 2 ? 0.7 : 0.6, 0.003);
      if (has("pad")) for (const midi of chord.triad) add(bar, 0, "pad", midi, 4, 0.4, 0);
      if (has("marimba")) for (const [step, which, vel] of ARP) add(bar, step / 4, "marimba", which === 3 ? chord.triad[0] + 24 : chord.triad[which]! + 12, 0.5, vel, 0.004);
      if (has("steel")) section.tune[b]!.forEach(([beat, midi, dur], n) => add(bar, beat, "steel", midi, dur, 0.75 + (n % 2) * 0.12, 0.004));
    });
  });
  return out.sort((x, y) => x.t - y.t);
}

/** The beach tune's sequencer: its notes unless others are given, wrapping at its loop. */
export class BeachSequencer extends Sequencer {
  constructor(notes: readonly Note[] = buildBeachTune()) {
    super(notes, BEACH_LOOP);
  }
}

export const BEACH_TUNE: Tune = { id: "beach", bpm: BEACH_BPM, beat: BEACH_BEAT, loop: BEACH_LOOP, mix: 0.22, build: buildBeachTune };
