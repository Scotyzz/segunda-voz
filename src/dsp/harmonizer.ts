import { computePitchTrack, type PitchTrack, type ProgressFn } from './pitchTrack';
import { segmentNotes, type Note } from './segment';
import { detectKey, type KeyDetection } from './keyDetect';
import { harmonyShift, midiToFreq, type HarmonyType, type Key } from './music';
import { psola } from './psola';

export interface Analysis {
  track: PitchTrack;
  notes: Note[];
  tuningOffset: number;
  keyGuess: KeyDetection | null;
}

/** Detecção de pitch + segmentação em notas + estimativa de tom. */
export function analyze(samples: Float32Array, sampleRate: number, onProgress?: ProgressFn): Analysis {
  const track = computePitchTrack(samples, sampleRate, {}, onProgress);
  const { notes, tuningOffset } = segmentNotes(track);
  const hopSec = track.hop / sampleRate;
  const keyGuess = notes.length
    ? detectKey(notes.map((n) => ({ midi: n.midi, weight: (n.end - n.start) * hopSec })))
    : null;
  return { track, notes, tuningOffset, keyGuess };
}

/** Notas da segunda voz (mesmos tempos, alturas deslocadas diatonicamente). */
export function harmonyNotes(notes: Note[], key: Key, type: HarmonyType): Note[] {
  return notes.map((n) => {
    const shift = harmonyShift(n.midi, key, type);
    return { ...n, midi: n.midi + shift, sungMidi: n.sungMidi + shift };
  });
}

/**
 * Curva de deslocamento (semitons) por frame. Cada nota recebe o seu deslocamento
 * inteiro; fora das notas o valor vizinho é mantido; as trocas viram rampas de
 * `crossfadeSec` (média móvel), para transições suaves entre notas.
 */
export function buildShiftCurve(
  track: PitchTrack,
  notes: Note[],
  key: Key,
  type: HarmonyType,
  crossfadeSec = 0.03,
): Float32Array {
  const n = track.length;
  const raw = new Float32Array(n).fill(NaN);
  for (const note of notes) {
    const s = harmonyShift(note.midi, key, type);
    for (let f = note.start; f < note.end; f++) raw[f] = s;
  }
  // preenche lacunas: para frente, depois para trás
  let last = NaN;
  for (let f = 0; f < n; f++) {
    if (Number.isNaN(raw[f])) raw[f] = last;
    else last = raw[f];
  }
  last = NaN;
  for (let f = n - 1; f >= 0; f--) {
    if (Number.isNaN(raw[f])) raw[f] = last;
    else last = raw[f];
  }
  for (let f = 0; f < n; f++) if (Number.isNaN(raw[f])) raw[f] = 0;

  const width = Math.max(1, Math.round(crossfadeSec / (track.hop / track.sampleRate)));
  const halfW = width / 2;
  const out = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    let cnt = 0;
    for (let j = Math.ceil(f - halfW); j <= Math.floor(f + halfW); j++) {
      sum += raw[Math.min(n - 1, Math.max(0, j))];
      cnt++;
    }
    out[f] = sum / cnt;
  }
  return out;
}

export interface HarmonyRender {
  audio: Float32Array;
  /** Deslocamento (semitons) por frame efetivamente aplicado. */
  shift: Float32Array;
  notes: Note[];
}

/**
 * Gera a segunda voz: aplica, frame a frame, a razão 2^(semitons/12) sobre o
 * próprio áudio gravado (TD-PSOLA). Como a razão é aplicada à altura real cantada
 * — e não a uma altura "corrigida" — o vibrato, as ligaduras e a afinação natural
 * da pessoa são preservados (sem efeito autotune).
 */
export function renderHarmony(
  samples: Float32Array,
  sampleRate: number,
  analysis: Analysis,
  key: Key,
  type: HarmonyType,
  onProgress?: ProgressFn,
): HarmonyRender {
  const { track, notes } = analysis;
  const shift = buildShiftCurve(track, notes, key, type);
  const periods = new Float32Array(track.length);
  const ratios = new Float32Array(track.length);
  for (let f = 0; f < track.length; f++) {
    const m = track.midi[f];
    periods[f] = track.voiced[f] && !Number.isNaN(m) ? sampleRate / midiToFreq(m) : 0;
    ratios[f] = Math.pow(2, shift[f] / 12);
  }
  const audio = psola({ samples, sampleRate, periods, ratios, hop: track.hop, onProgress });
  return { audio, shift, notes: harmonyNotes(notes, key, type) };
}
