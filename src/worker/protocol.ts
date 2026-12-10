import type { Analysis, HarmonyRender } from '../dsp/harmonizer';
import type { HarmonyType, Key } from '../dsp/music';

/** O worker guarda análises em "slots" (ex.: 'main', 'lead' = cantor, 'take' = sua gravação). */
export type WorkerRequest =
  | { id: number; type: 'analyze'; samples: Float32Array; sampleRate: number; slot: string }
  | { id: number; type: 'harmonize'; key: Key; harmony: HarmonyType; slot: string }
  | { id: number; type: 'chroma'; samples: Float32Array; sampleRate: number };

export type WorkerResponse =
  | { id: number; type: 'progress'; stage: string; value: number }
  | { id: number; type: 'analyzed'; analysis: Analysis }
  | { id: number; type: 'harmonized'; result: HarmonyRender }
  | { id: number; type: 'chroma'; hist: number[] }
  | { id: number; type: 'error'; message: string };
