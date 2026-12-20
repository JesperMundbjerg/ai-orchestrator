// A test-only page (test/lift-music.viewer.mjs drives it): renders the chairlift tune offline with
// the very synth the office uses, and hands back 16-bit stereo WAV bytes and the levels measured.
import { renderTune } from "../src/ui/world/audio/liftSynth.ts";

function wav(buffer: AudioBuffer): Uint8Array {
  const channels = buffer.numberOfChannels, frames = buffer.length, bytes = new Uint8Array(44 + frames * channels * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + frames * channels * 2, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, frames * channels * 2, true);
  const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  for (let i = 0, at = 44; i < frames; i++) for (let c = 0; c < channels; c++, at += 2) view.setInt16(at, Math.round(Math.max(-1, Math.min(1, data[c]![i]!)) * 32767), true);
  return bytes;
}

(window as unknown as { __render: unknown }).__render = async (seconds: number) => {
  const buffer = await renderTune(seconds);
  const left = buffer.getChannelData(0);
  let peak = 0, sum = 0;
  for (const x of left) { peak = Math.max(peak, Math.abs(x)); sum += x * x; }
  // Loudness per second, to see that it never drops out or jumps.
  const per: number[] = [];
  for (let s = 0; s < seconds; s++) { let e = 0; for (let i = s * buffer.sampleRate; i < (s + 1) * buffer.sampleRate && i < left.length; i++) e += left[i]! * left[i]!; per.push(Math.sqrt(e / buffer.sampleRate)); }
  const bytes = wav(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(binary), peak, rms: Math.sqrt(sum / left.length), perSecond: per, seconds, sampleRate: buffer.sampleRate };
};
(window as unknown as { __ready: boolean }).__ready = true;
