import type { PitchTrack } from './pitchTrack';
import { midiToFreq } from './music';

/**
 * Máscara por frame (0..1) com as frases ligadas, com rampas suaves nas bordas.
 */
export function phraseMask(length: number, ranges: Array<[number, number]>, hopSec: number, padSec = 0.06, rampSec = 0.04): Float32Array {
  const mask = new Float32Array(length);
  const pad = Math.round(padSec / hopSec);
  const ramp = Math.max(1, Math.round(rampSec / hopSec));
  for (const [s, e] of ranges) {
    const a = Math.max(0, s - pad);
    const b = Math.min(length, e + pad);
    for (let f = a; f < b; f++) {
      const edge = Math.min(f - a + 1, b - f) / ramp;
      mask[f] = Math.max(mask[f], Math.min(1, edge));
    }
  }
  return mask;
}

/** Aplica uma máscara por frame a um áudio (interpolando por amostra). */
export function applyMask(audio: Float32Array, mask: Float32Array, hop: number): Float32Array {
  const out = new Float32Array(audio.length);
  for (let i = 0; i < audio.length; i++) {
    const pos = i / hop;
    const f = Math.floor(pos);
    const a = mask[Math.min(mask.length - 1, f)] ?? 0;
    const b = mask[Math.min(mask.length - 1, f + 1)] ?? 0;
    out[i] = audio[i] * (a + (pos - f) * (b - a));
  }
  return out;
}

/**
 * Guia "tom puro": um timbre suave (tipo flauta/órgão) que segue exatamente a
 * curva da segunda voz — a melodia do cantor deslocada nota a nota —, só nas
 * frases ligadas.
 */
export function toneGuide(track: PitchTrack, shift: Float32Array, mask: Float32Array, sampleRate: number, length: number): Float32Array {
  const out = new Float32Array(length);
  const hop = track.hop * (sampleRate / track.sampleRate);
  let phase = 0;
  let amp = 0;
  const smooth = 1 - Math.exp(-1 / (0.015 * sampleRate)); // ataque/soltura de ~15 ms
  for (let i = 0; i < length; i++) {
    const f = Math.min(track.length - 1, Math.round(i / hop));
    const m = track.midi[f];
    const on = track.voiced[f] && !Number.isNaN(m) && !Number.isNaN(shift[f]) ? mask[f] : 0;
    amp += (on - amp) * smooth;
    if (amp < 1e-4 && !on) continue;
    const freq = midiToFreq((Number.isNaN(m) ? 60 : m) + (Number.isNaN(shift[f]) ? 0 : shift[f]));
    phase += (2 * Math.PI * freq) / sampleRate;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    out[i] = 0.22 * amp * (Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.12 * Math.sin(3 * phase) + 0.05 * Math.sin(4 * phase));
  }
  return out;
}
