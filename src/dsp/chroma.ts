import { FFT } from './fft';

/**
 * Cromagrama médio (energia por classe de altura, Dó = 0) de um áudio mono.
 * Usado para estimar o tom pelos acordes do instrumental, que costuma ser mais
 * confiável do que olhar só a melodia.
 */
export function chroma(samples: Float32Array, sampleRate: number, onProgress?: (f: number) => void): number[] {
  const N = 8192;
  const hop = 4096;
  const fft = new FFT(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const kMin = Math.ceil((60 * N) / sampleRate);
  const kMax = Math.min(N / 2 - 1, Math.floor((2100 * N) / sampleRate));
  const pcOfBin = new Int8Array(kMax + 1);
  for (let k = kMin; k <= kMax; k++) {
    const midi = 69 + 12 * Math.log2((k * sampleRate) / N / 440);
    pcOfBin[k] = ((Math.round(midi) % 12) + 12) % 12;
  }
  const frames = Math.max(1, Math.floor((samples.length - N) / hop) + 1);
  // músicas longas: no máximo ~1500 frames (o tom não muda a cada 0,1 s)
  const stride = Math.max(1, Math.ceil(frames / 1500));
  const out = new Array<number>(12).fill(0);
  for (let f = 0; f < frames; f += stride) {
    const off = f * hop;
    for (let i = 0; i < N; i++) {
      const v = off + i < samples.length ? samples[off + i] : 0;
      re[i] = v * win[i];
      im[i] = 0;
    }
    fft.transform(re, im);
    const frame = new Array<number>(12).fill(0);
    let total = 0;
    for (let k = kMin; k <= kMax; k++) {
      const mag = Math.hypot(re[k], im[k]);
      frame[pcOfBin[k]] += mag;
      total += mag;
    }
    if (total > 1e-9) for (let p = 0; p < 12; p++) out[p] += frame[p] / total;
    if (onProgress && f % (stride * 50) === 0) onProgress(f / frames);
  }
  const sum = out.reduce((a, b) => a + b, 0);
  return sum > 0 ? out.map((v) => v / sum) : out;
}

/** Soma histogramas normalizados com pesos (ex.: 60% acordes + 40% melodia). */
export function combineHistograms(parts: Array<{ hist: number[]; weight: number }>): number[] {
  const out = new Array<number>(12).fill(0);
  for (const { hist, weight } of parts) {
    const s = hist.reduce((a, b) => a + b, 0);
    if (s <= 0) continue;
    for (let i = 0; i < 12; i++) out[i] += (weight * hist[i]) / s;
  }
  return out;
}
