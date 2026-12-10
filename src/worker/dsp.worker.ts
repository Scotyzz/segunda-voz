/// <reference lib="webworker" />
import { analyze, renderHarmony, type Analysis } from '../dsp/harmonizer';
import type { WorkerRequest, WorkerResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

// O worker guarda a última gravação analisada, para não reenviar o áudio a cada geração.
let current: { samples: Float32Array; sampleRate: number; analysis: Analysis } | null = null;

const post = (msg: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'analyze') {
      const analysis = analyze(req.samples, req.sampleRate, (v) =>
        post({ id: req.id, type: 'progress', stage: 'Detectando notas (YIN)…', value: v }),
      );
      current = { samples: req.samples, sampleRate: req.sampleRate, analysis };
      post({ id: req.id, type: 'analyzed', analysis });
    } else if (req.type === 'harmonize') {
      if (!current) throw new Error('Nenhuma gravação analisada.');
      const result = renderHarmony(current.samples, current.sampleRate, current.analysis, req.key, req.harmony, (v) =>
        post({ id: req.id, type: 'progress', stage: 'Gerando a segunda voz (PSOLA)…', value: v }),
      );
      post({ id: req.id, type: 'harmonized', result }, [result.audio.buffer]);
    }
  } catch (err) {
    post({ id: req.id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
