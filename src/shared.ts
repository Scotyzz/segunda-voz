import { AudioEngine } from './audio/engine';
import { DspClient } from './worker/client';
import type { SeparateProgress } from './worker/separatorClient';

/** Um único AudioContext e um único worker de DSP para o app inteiro. */
export const engine = new AudioEngine();
let dsp: DspClient | null = null;
export const getDsp = () => (dsp ??= new DspClient());

export const LATENCY_KEY = 'segunda-voz:latencyAdjust';

export const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const fmtEta = (s: number) => (s < 60 ? `${Math.max(5, Math.round(s / 5) * 5)} s` : `${Math.round(s / 60)} min`);

export function sepText(p: SeparateProgress): string {
  if (p.stage === 'download') return `Baixando o modelo de IA (só na 1ª vez)… ${Math.round(p.value * 100)}%`;
  if (p.stage === 'init') return 'Carregando o modelo de IA…';
  const eta = p.value > 0 && p.etaSec !== undefined ? ` · faltam ~${fmtEta(p.etaSec)}` : ' · calculando o tempo…';
  return `Separando a voz do cantor… ${Math.round(p.value * 100)}%${eta}${p.backend ? ` · ${p.backend}` : ''}`;
}

export function channelsOf(buf: AudioBuffer): Float32Array[] {
  return Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
}

export function readLatencyAdjust(): number {
  try {
    return Number(localStorage.getItem(LATENCY_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
}
