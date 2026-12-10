import { midiToFreq, type Key } from './music';

export interface ExampleSong {
  voice: Float32Array;
  backing: [Float32Array, Float32Array];
  key: Key;
  title: string;
}

interface MelodyNote {
  midi: number;
  beats: number;
  /** termina com respiração (silêncio curto) */
  breath?: boolean;
}

const BPM = 96;
const MELODY: MelodyNote[] = [
  { midi: 60, beats: 1 }, { midi: 62, beats: 1 }, { midi: 64, beats: 1 }, { midi: 65, beats: 1 },
  { midi: 67, beats: 2, breath: true }, { midi: 67, beats: 1 }, { midi: 69, beats: 1 },
  { midi: 67, beats: 2, breath: true }, { midi: 65, beats: 1 }, { midi: 64, beats: 1 },
  { midi: 62, beats: 1 }, { midi: 64, beats: 1 }, { midi: 60, beats: 3, breath: true },
];
/** Acordes (classes de altura da tríade) a cada 2 tempos. */
const CHORDS: Array<{ root: number; tones: number[]; beats: number }> = [
  { root: 48, tones: [60, 64, 67], beats: 4 }, // Dó
  { root: 48, tones: [60, 64, 67], beats: 2 }, // Dó
  { root: 53, tones: [60, 65, 69], beats: 2 }, // Fá
  { root: 48, tones: [60, 64, 67], beats: 2 }, // Dó
  { root: 50, tones: [62, 65, 69], beats: 2 }, // Ré m
  { root: 43, tones: [59, 62, 67], beats: 2 }, // Sol
  { root: 48, tones: [60, 64, 67], beats: 4 }, // Dó
];

/** Envelope espectral de uma vogal "a" (formantes F1–F4). */
function vowelEnvelope(f: number): number {
  const formants = [
    [730, 90, 1],
    [1090, 110, 0.5],
    [2440, 170, 0.25],
    [3400, 250, 0.1],
  ];
  let a = 0.03;
  for (const [fc, bw, g] of formants) a += g / Math.sqrt(1 + Math.pow((f - fc) / (bw / 2), 2));
  return a;
}

/** Pseudoaleatório determinístico (para o exemplo soar igual sempre). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Gera uma melodia sintética com timbre de voz (síntese aditiva + formantes),
 * com ligaduras, vibrato e pequenas variações — bom para testar sem microfone.
 */
export function generateExample(sampleRate: number): ExampleSong {
  const beat = 60 / BPM;
  const lead = beat; // 1 tempo de introdução
  const totalBeats = MELODY.reduce((a, n) => a + n.beats, 0);
  const duration = lead + totalBeats * beat + 0.8;
  const len = Math.round(duration * sampleRate);
  const voice = new Float32Array(len);
  const rand = rng(7);

  // curvas de f0 e amplitude por amostra
  const f0 = new Float32Array(len);
  const amp = new Float32Array(len);
  let t0 = lead;
  let prevMidi = MELODY[0].midi;
  for (const note of MELODY) {
    const dur = note.beats * beat;
    const s = Math.round(t0 * sampleRate);
    const e = Math.min(len, Math.round((t0 + dur) * sampleRate));
    const detune = (rand() - 0.5) * 0.15; // afinação humana, ± 7 cents
    for (let i = s; i < e; i++) {
      const tn = (i - s) / sampleRate;
      const glide = Math.min(1, tn / 0.07);
      const base = prevMidi + (note.midi - prevMidi) * (glide * glide * (3 - 2 * glide));
      const vibDepth = 0.28 * Math.min(1, Math.max(0, (tn - 0.25) / 0.3));
      const vib = vibDepth * Math.sin(2 * Math.PI * 5.4 * tn);
      f0[i] = midiToFreq(base + detune + vib);
      let a = 1;
      a *= Math.min(1, tn / 0.04); // ataque
      if (note.breath) a *= Math.min(1, Math.max(0, (dur - 0.12 - tn) / 0.08));
      a *= 0.85 + 0.15 * Math.sin(Math.PI * Math.min(1, tn / dur)); // leve crescendo
      amp[i] = a;
    }
    prevMidi = note.midi;
    t0 += dur;
  }

  let phase = 0;
  const block = 64;
  let weights: number[] = [];
  for (let i = 0; i < len; i++) {
    if (amp[i] <= 0) {
      phase = 0;
      continue;
    }
    const f = f0[i];
    if (i % block === 0 || !weights.length) {
      const nh = Math.min(40, Math.floor(5000 / f));
      weights = [];
      for (let h = 1; h <= nh; h++) weights.push(vowelEnvelope(h * f) / h);
    }
    phase += (2 * Math.PI * f) / sampleRate;
    if (phase > 2 * Math.PI * 1000) phase -= 2 * Math.PI * 1000;
    let v = 0;
    for (let h = 0; h < weights.length; h++) v += weights[h] * Math.sin((h + 1) * phase);
    voice[i] = 0.25 * amp[i] * v + 0.002 * amp[i] * (rand() - 0.5);
  }

  // Playback: acordes dedilhados (um ataque por tempo) + baixo.
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  let tb = lead;
  for (const chord of CHORDS) {
    for (let b = 0; b < chord.beats; b++) {
      const start = Math.round((tb + b * beat) * sampleRate);
      const decayLen = Math.round(beat * sampleRate);
      const voices = [chord.root, ...chord.tones];
      voices.forEach((m, vi) => {
        const f = midiToFreq(m);
        const pan = vi === 0 ? 0.5 : 0.25 + 0.25 * vi * 0.5;
        const gain = vi === 0 ? 0.11 : 0.05;
        const delay = vi * Math.round(0.012 * sampleRate); // dedilhado
        for (let k = 0; k < decayLen; k++) {
          const i = start + delay + k;
          if (i >= len) break;
          const t = k / sampleRate;
          const env = Math.min(1, t / 0.005) * Math.exp(-t / 0.35);
          const w = 2 * Math.PI * f * t;
          const s = gain * env * (Math.sin(w) + 0.3 * Math.sin(2 * w) + 0.12 * Math.sin(3 * w));
          L[i] += s * (1 - pan);
          R[i] += s * pan;
        }
      });
    }
    tb += chord.beats * beat;
  }
  return { voice, backing: [L, R], key: { tonic: 0, mode: 'major' }, title: 'Exemplo sintético (Dó maior)' };
}
