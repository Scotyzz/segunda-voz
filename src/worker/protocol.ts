import type { Analysis, HarmonyRender } from '../dsp/harmonizer';
import type { HarmonyType, Key } from '../dsp/music';

export type WorkerRequest =
  | { id: number; type: 'analyze'; samples: Float32Array; sampleRate: number }
  | { id: number; type: 'harmonize'; key: Key; harmony: HarmonyType };

export type WorkerResponse =
  | { id: number; type: 'progress'; stage: string; value: number }
  | { id: number; type: 'analyzed'; analysis: Analysis }
  | { id: number; type: 'harmonized'; result: HarmonyRender }
  | { id: number; type: 'error'; message: string };
