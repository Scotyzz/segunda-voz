/// <reference lib="webworker" />
import { analyze, renderHarmony, type Analysis } from '../dsp/harmonizer';
import { chroma } from '../dsp/chroma';
import type { WorkerRequest, WorkerResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

// Áudios analisados ficam guardados por slot, para não reenviar o áudio a cada geração.
const slots = new Map<string, { samples: Float32Array; sampleRate: number; analysis: Analysis }>();

const post = (msg: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'analyze') {
      const analysis = analyze(req.samples, req.sampleRate, (v) =>
        post({ id: req.id, type: 'progress', stage: 'Detectando notas (YIN)…', value: v }),
      );
      slots.set(req.slot, { samples: req.samples, sampleRate: req.sampleRate, analysis });
      post({ id: req.id, type: 'analyzed', analysis });
    } else if (req.type === 'harmonize') {
      const cur = slots.get(req.slot);
      if (!cur) throw new Error('Nenhuma gravação analisada.');
      const result = renderHarmony(cur.samples, cur.sampleRate, cur.analysis, req.key, req.harmony, (v) =>
        post({ id: req.id, type: 'progress', stage: 'Gerando a segunda voz (PSOLA)…', value: v }),
      );
      post({ id: req.id, type: 'harmonized', result }, [result.audio.buffer]);
    } else if (req.type === 'chroma') {
      const hist = chroma(req.samples, req.sampleRate, (v) =>
        post({ id: req.id, type: 'progress', stage: 'Analisando os acordes…', value: v }),
      );
      post({ id: req.id, type: 'chroma', hist });
    }
  } catch (err) {
    post({ id: req.id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
