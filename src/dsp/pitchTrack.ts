import { Yin } from './yin';
import { freqToMidi } from './music';

export interface PitchTrackOptions {
  frameSize?: number;
  hop?: number;
  minFreq?: number;
  maxFreq?: number;
  threshold?: number;
  /** Acima deste valor de d' o frame é considerado sem voz. */
  maxAperiodicity?: number;
  /** Frames com RMS abaixo de (RMS máximo − silenceDb) são silêncio. */
  silenceDb?: number;
}

export interface PitchTrack {
  sampleRate: number;
  hop: number;
  frameSize: number;
  /** Número de frames; o frame f é centrado na amostra f·hop. */
  length: number;
  /** f0 bruto do YIN (Hz). */
  rawFreq: Float32Array;
  aperiodicity: Float32Array;
  rms: Float32Array;
  /** 1 = frame com voz após a pós-filtragem. */
  voiced: Uint8Array;
  /** Pitch suavizado em MIDI fracionário (NaN onde não há voz). Mantém vibrato e expressão. */
  midi: Float32Array;
}

export type ProgressFn = (fraction: number) => void;

/** Executa o YIN frame a frame (frames centrados em f·hop, com zero-padding nas bordas). */
export function computePitchTrack(
  samples: Float32Array,
  sampleRate: number,
  opts: PitchTrackOptions = {},
  onProgress?: ProgressFn,
): PitchTrack {
  const frameSize = opts.frameSize ?? 2048;
  const hop = opts.hop ?? 256;
  const yin = new Yin({
    sampleRate,
    frameSize,
    minFreq: opts.minFreq ?? 65,
    maxFreq: opts.maxFreq ?? 1100,
    threshold: opts.threshold ?? 0.15,
  });
  const length = Math.max(1, Math.ceil(samples.length / hop));
  const rawFreq = new Float32Array(length);
  const aperiodicity = new Float32Array(length);
  const rms = new Float32Array(length);
  const yinVoiced = new Uint8Array(length);
  const half = frameSize / 2;
  // RMS medido numa janela menor (~hop·4) centrada, para reagir rápido a ataques.
  const rmsHalf = Math.min(half, hop * 2);

  for (let f = 0; f < length; f++) {
    const center = f * hop;
    let e = 0;
    let n = 0;
    for (let i = Math.max(0, center - rmsHalf); i < Math.min(samples.length, center + rmsHalf); i++) {
      e += samples[i] * samples[i];
      n++;
    }
    rms[f] = n ? Math.sqrt(e / n) : 0;
    const est = yin.detect(samples, center - half);
    rawFreq[f] = est.freq;
    aperiodicity[f] = est.aperiodicity;
    yinVoiced[f] = est.voiced ? 1 : 0;
    if (onProgress && (f & 127) === 0) onProgress(f / length);
  }
  onProgress?.(1);

  const voiced = new Uint8Array(length);
  let maxRms = 0;
  for (let f = 0; f < length; f++) maxRms = Math.max(maxRms, rms[f]);
  const rmsGate = Math.max(1e-4, maxRms * Math.pow(10, -(opts.silenceDb ?? 35) / 20));
  const maxAp = opts.maxAperiodicity ?? 0.3;
  for (let f = 0; f < length; f++) {
    voiced[f] = yinVoiced[f] && aperiodicity[f] < maxAp && rms[f] > rmsGate ? 1 : 0;
  }

  const midi = smoothPitch(rawFreq, voiced, hop / sampleRate);
  return { sampleRate, hop, frameSize, length, rawFreq, aperiodicity, rms, voiced, midi };
}

function median(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

/** Lista de trechos contínuos [início, fim) onde mask = 1. */
export function runs(mask: Uint8Array): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i <= mask.length; i++) {
    const on = i < mask.length && mask[i] === 1;
    if (on && start < 0) start = i;
    else if (!on && start >= 0) {
      out.push([start, i]);
      start = -1;
    }
  }
  return out;
}

/**
 * Pós-processamento da curva de pitch (altera `voiced` in-place):
 * 1. corrige saltos de oitava comparando com uma mediana longa (~130 ms);
 * 2. mediana curta (5 frames ≈ 27 ms) para remover erros isolados sem apagar o vibrato;
 * 3. remove ilhas de voz curtas (< 40 ms) e preenche buracos curtos (< 30 ms).
 */
export function smoothPitch(rawFreq: Float32Array, voiced: Uint8Array, hopSec: number): Float32Array {
  const n = rawFreq.length;
  const m = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) if (voiced[i]) m[i] = freqToMidi(rawFreq[i]);

  const longHalf = Math.max(2, Math.round(0.065 / hopSec));
  for (const [s, e] of runs(voiced)) {
    // 1. correção de oitava
    const corrected = new Float32Array(e - s);
    for (let i = s; i < e; i++) {
      const win: number[] = [];
      for (let j = Math.max(s, i - longHalf); j < Math.min(e, i + longHalf + 1); j++) win.push(m[j]);
      const ref = median(win);
      let v = m[i];
      const diff = v - ref;
      if (Math.abs(diff - 12) < 1.5) v -= 12;
      else if (Math.abs(diff + 12) < 1.5) v += 12;
      else if (Math.abs(diff - 19) < 1.5) v -= 19; // erro de 3º harmônico
      corrected[i - s] = v;
    }
    // 2. mediana curta
    for (let i = s; i < e; i++) {
      const win: number[] = [];
      for (let j = Math.max(s, i - 2); j < Math.min(e, i + 3); j++) win.push(corrected[j - s]);
      m[i] = median(win);
    }
  }

  // 3a. remove ilhas curtas
  const minIsland = Math.max(1, Math.round(0.04 / hopSec));
  for (const [s, e] of runs(voiced)) {
    if (e - s < minIsland) for (let i = s; i < e; i++) {
      voiced[i] = 0;
      m[i] = NaN;
    }
  }
  // 3b. preenche buracos curtos entre trechos de altura parecida
  const maxGap = Math.max(1, Math.round(0.03 / hopSec));
  const r = runs(voiced);
  for (let k = 0; k + 1 < r.length; k++) {
    const a = r[k][1] - 1;
    const b = r[k + 1][0];
    if (b - a - 1 <= maxGap && Math.abs(m[a] - m[b]) < 1.5) {
      for (let i = a + 1; i < b; i++) {
        const t = (i - a) / (b - a);
        m[i] = m[a] + t * (m[b] - m[a]);
        voiced[i] = 1;
      }
    }
  }
  return m;
}
