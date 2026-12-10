import type { Analysis, HarmonyRender } from '../dsp/harmonizer';
import type { HarmonyType, Key } from '../dsp/music';
import type { WorkerRequest, WorkerResponse } from './protocol';

export type Progress = (stage: string, value: number) => void;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Pending = { resolve: (v: WorkerResponse) => void; reject: (e: Error) => void; onProgress?: Progress };

/** Cliente com Promises para o worker de DSP. */
export class DspClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor() {
    this.worker = new Worker(new URL('./dsp.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const p = this.pending.get(msg.id);
      if (!p) return;
      if (msg.type === 'progress') {
        p.onProgress?.(msg.stage, msg.value);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.type === 'error') p.reject(new Error(msg.message));
      else p.resolve(msg);
    };
    this.worker.onerror = (ev) => {
      for (const p of this.pending.values()) p.reject(new Error(ev.message || 'Erro no worker'));
      this.pending.clear();
    };
  }

  private call(req: DistributiveOmit<WorkerRequest, 'id'>, onProgress?: Progress, transfer: Transferable[] = []) {
    const id = this.nextId++;
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ ...req, id }, transfer);
    });
  }

  /** Analisa uma cópia do áudio (o original continua disponível na thread principal). */
  async analyze(samples: Float32Array, sampleRate: number, onProgress?: Progress, slot = 'main'): Promise<Analysis> {
    const copy = samples.slice();
    const res = await this.call({ type: 'analyze', samples: copy, sampleRate, slot }, onProgress, [copy.buffer]);
    if (res.type !== 'analyzed') throw new Error('Resposta inesperada do worker');
    return res.analysis;
  }

  async harmonize(key: Key, harmony: HarmonyType, onProgress?: Progress, slot = 'main'): Promise<HarmonyRender> {
    const res = await this.call({ type: 'harmonize', key, harmony, slot }, onProgress);
    if (res.type !== 'harmonized') throw new Error('Resposta inesperada do worker');
    return res.result;
  }

  /** Cromagrama médio (12 classes de altura) de um áudio mono. */
  async chroma(samples: Float32Array, sampleRate: number, onProgress?: Progress): Promise<number[]> {
    const copy = samples.slice();
    const res = await this.call({ type: 'chroma', samples: copy, sampleRate }, onProgress, [copy.buffer]);
    if (res.type !== 'chroma') throw new Error('Resposta inesperada do worker');
    return res.hist;
  }
}
