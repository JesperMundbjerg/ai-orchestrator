// The chairlift tune, written as data: a deterministic 32-bar loop (about 80 s) of an original
// cheerful, relaxed lounge groove in G major at 96 bpm with a light swing. Pure: no Web Audio, no
// clock. `buildTune` returns every note of one loop in time order; `Sequencer` hands them out a
// window at a time and wraps round at the loop's end, the same notes again, so a scheduler can
// look ahead a little at a time (liftSynth.ts), and the same notes can be rendered offline.
// Nothing here is copied: the chords are a plain I-vi-IV-V turn and the hook is made up for this.

export type Voice = "kick" | "shaker" | "click" | "jingle" | "bass" | "keys" | "pad" | "pluck" | "bell";

/** One note: when (seconds from the loop's start), what plays it, its MIDI pitch (0 for the drums), how long, and how hard (0 to 1). */
export interface Note {
  t: number;
  voice: Voice;
  midi: number;
  dur: number;
  vel: number;
}

export const BPM = 96;
export const BEAT = 60 / BPM;
export const BARS = 32;
/** The loop's length in seconds. */
export const LOOP = BARS * 4 * BEAT;
/** The off-beat eighths are pushed this far (in beats) later: a relaxed, rolling swing. */
export const SWING = 0.1;

/** Each chord: its bass note and the voicing the keys and pad play. */
const CHORDS = {
  G: { bass: 43, voicing: [59, 62, 67, 71] },
  Em7: { bass: 40, voicing: [59, 62, 64, 67] },
  Cmaj7: { bass: 48, voicing: [59, 64, 67, 71] },
  D7: { bass: 50, voicing: [60, 62, 66, 69] },
  Bm7: { bass: 47, voicing: [57, 62, 66, 69] },
  Am7: { bass: 45, voicing: [55, 60, 64, 67] },
} as const;
type Chord = keyof typeof CHORDS;

/** A bar: the chord on its first two beats and on its last two (the same chord, mostly). */
type Bar = readonly [Chord, Chord];
const A: readonly Bar[] = [["G", "G"], ["Em7", "Em7"], ["Cmaj7", "Cmaj7"], ["D7", "D7"], ["G", "G"], ["Bm7", "Bm7"], ["Cmaj7", "Cmaj7"], ["Am7", "D7"]];
const B: readonly Bar[] = [["Cmaj7", "Cmaj7"], ["D7", "D7"], ["Bm7", "Bm7"], ["Em7", "Em7"], ["Cmaj7", "Cmaj7"], ["Am7", "Am7"], ["D7", "D7"], ["D7", "D7"]];

/** A melody note: beat in the bar, MIDI pitch, beats long. */
type Tone = readonly [number, number, number];
const HOOK: readonly (readonly Tone[])[] = [
  [[0, 74, 1.5], [1.5, 71, 0.5], [2, 74, 1], [3, 79, 1]],
  [[0, 76, 1.5], [1.5, 74, 0.5], [2, 71, 2]],
  [[0, 72, 1], [1, 76, 1], [2, 79, 1.5], [3.5, 76, 0.5]],
  [[0, 74, 2], [2, 78, 1], [3, 81, 1]],
  [[0, 79, 1.5], [1.5, 78, 0.5], [2, 74, 1], [3, 71, 1]],
  [[0, 71, 1], [1, 74, 0.5], [1.5, 78, 0.5], [2, 76, 1.5], [3.5, 74, 0.5]],
  [[0, 72, 1.5], [1.5, 71, 0.5], [2, 67, 2]],
  [[0, 69, 1], [1, 72, 1], [2, 74, 1]],
];
const BRIDGE: readonly (readonly Tone[])[] = [
  [[0, 79, 1], [1.5, 76, 0.5], [2, 79, 1], [3.5, 81, 0.5]],
  [[0, 81, 1.5], [1.5, 78, 0.5], [2, 81, 2]],
  [[0, 83, 1], [1, 81, 0.5], [1.5, 78, 0.5], [2, 74, 2]],
  [[0, 76, 1.5], [1.5, 79, 0.5], [2, 83, 1], [3, 81, 1]],
  [[0, 79, 1], [1, 76, 1], [2, 72, 1], [3, 76, 1]],
  [[0, 72, 1.5], [1.5, 76, 0.5], [2, 79, 1], [3, 76, 1]],
  [[0, 78, 1], [1, 81, 1], [2, 86, 2]],
  [[0, 84, 1], [1, 81, 1], [2, 78, 1], [3, 74, 1]],
];

/** Which layers play in each 8-bar section: a small arc, so the loop breathes. */
const SECTIONS = [
  { bars: A, tune: HOOK, layers: ["kick", "shaker", "bass", "keys", "pluck"] },
  { bars: A, tune: HOOK, layers: ["kick", "shaker", "click", "jingle", "bass", "keys", "pluck", "bell"] },
  { bars: B, tune: BRIDGE, layers: ["kick", "shaker", "click", "bass", "keys", "pad", "bell"] },
  { bars: A, tune: HOOK, layers: ["kick", "shaker", "click", "jingle", "bass", "keys", "pad", "pluck", "bell"] },
] as const;

/** A small seeded generator: the loop's few chance details (a soft ghost note, a nudge in time) are the same every time. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every note of the loop, in time order. The same call always makes the same notes. */
export function buildTune(): Note[] {
  const chance = seeded(20261220);
  const out: Note[] = [];
  /** A beat position in the bar to seconds in the loop, with the off-beats swung and a few ms of human drift. */
  const at = (bar: number, beat: number, drift = 0.006) => {
    const swung = beat % 1 === 0.5 ? beat + SWING : beat;
    return (bar * 4 + swung) * BEAT + (chance() - 0.5) * 2 * drift;
  };
  const add = (bar: number, beat: number, voice: Voice, midi: number, dur: number, vel: number, drift?: number) =>
    out.push({ t: Math.max(0, at(bar, beat, drift)), voice, midi, dur: dur * BEAT, vel });

  SECTIONS.forEach((section, s) => {
    const has = (voice: Voice) => (section.layers as readonly string[]).includes(voice);
    section.bars.forEach(([first, second], b) => {
      const bar = s * 8 + b;
      const one = CHORDS[first], two = CHORDS[second], last = b === 7;
      const next = CHORDS[(section.bars[(b + 1) % 8] ?? section.bars[0]!)[0]];
      if (has("kick")) { add(bar, 0, "kick", 0, 0.4, 0.8, 0.002); add(bar, 2, "kick", 0, 0.4, 0.6, 0.002); if (b % 2 === 1) add(bar, 3.5, "kick", 0, 0.3, 0.4); }
      if (has("click")) { add(bar, 1, "click", 0, 0.1, 0.5, 0.003); add(bar, 3, "click", 0, 0.1, 0.55, 0.003); }
      if (has("shaker")) for (let e = 0; e < 8; e++) add(bar, e / 2, "shaker", 0, 0.2, e % 2 ? 0.5 + chance() * 0.15 : 0.28 + chance() * 0.1, 0.004);
      if (has("jingle")) for (let q = 0; q < 4; q++) add(bar, q, "jingle", 0, 0.5, q % 2 ? 0.45 : 0.3, 0.004);
      if (has("bass")) {
        add(bar, 0, "bass", one.bass, 1.2, 0.85, 0.004);
        add(bar, 1.5, "bass", one.bass + 12, 0.4, 0.5, 0.004);
        add(bar, 2, "bass", two.bass, 1, 0.8, 0.004);
        add(bar, 3.5, "bass", last ? next.bass + 7 : two.bass + 7, 0.4, 0.55, 0.004);
      }
      if (has("keys")) {
        for (const [beat, dur, vel] of [[0, 1, 0.5], [1.5, 0.5, 0.55], [3, 0.5, 0.45]] as const) {
          const chord = beat < 2 ? one : two;
          for (const [i, midi] of chord.voicing.entries()) add(bar, beat, "keys", midi, dur, vel * (0.8 + 0.07 * i), 0.008);
        }
      }
      if (has("pad")) for (const midi of one.voicing) add(bar, 0, "pad", midi, 4, 0.35, 0);
      section.tune[b]!.forEach(([beat, midi, dur], n) => {
        if (has("pluck")) add(bar, beat, "pluck", midi, Math.min(dur, 1.5), 0.7 + (n % 2) * 0.1, 0.006);
        // The bell answers an octave up, on the off-beat gaps: the second time round, and in the bridge it carries the tune.
        if (has("bell") && (section.tune === BRIDGE || (b % 2 === 1 && n === 0))) add(bar, section.tune === BRIDGE ? beat : beat + 1.5, "bell", section.tune === BRIDGE ? midi : midi + 12, 1, 0.5, 0.006);
      });
    });
  });
  return out.sort((x, y) => x.t - y.t);
}

/** Hands the loop's notes out a window of time at a time, wrapping at its end. Deterministic: how the windows are cut changes nothing. */
export class Sequencer {
  private readonly notes: readonly Note[];
  /** The loop (0 first) and note within it that are next. */
  private loop = 0;
  private next = 0;

  constructor(notes: readonly Note[] = buildTune()) {
    this.notes = notes;
  }

  /** Where the next note starts, in seconds from the tune's first beat, counting every pass of the loop. */
  get cursor(): number {
    return this.loop * LOOP + this.notes[this.next]!.t;
  }

  /** The notes that start before `until` (seconds from the tune's first beat, counting passes), not yet handed out; each carries its own start time on that long clock. */
  take(until: number): Note[] {
    const out: Note[] = [];
    for (;;) {
      const note = this.notes[this.next]!;
      const t = this.loop * LOOP + note.t;
      if (t >= until) return out;
      out.push({ ...note, t });
      if (++this.next === this.notes.length) { this.next = 0; this.loop++; }
    }
  }
}
