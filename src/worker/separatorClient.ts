import type { SeparatorRequest, SeparatorResponse } from './separator.worker';

export interface SeparateProgress {
  stage: 'download' | 'init' | 'separate';
  value: number;
  etaSec?: number;
  backend?: string;
}

export interface SeparationOutput {
  instrumental: [Float32Array, Float32Array];
  vocals: [Float32Array, Float32Array];
  backend: string;
  seconds: number;
}

export interface SeparateHandle {
  promise: Promise<SeparationOutput>;
  cancel(): void;
}

/** Roda a separação num worker próprio; cancelar = encerrar o worker. */
export function separateVocals(L: Float32Array, R: Float32Array, onProgress: (p: SeparateProgress) => void): SeparateHandle {
  const worker = new Worker(new URL('./separator.worker.ts', import.meta.url), { type: 'module' });
  let rejectFn: (e: Error) => void = () => {};
  const promise = new Promise<SeparationOutput>((resolve, reject) => {
    rejectFn = reject;
    worker.onmessage = (ev: MessageEvent<SeparatorResponse>) => {
      const m = ev.data;
      if (m.type === 'progress') onProgress(m);
      else if (m.type === 'done') {
        worker.terminate();
        resolve(m);
      } else {
        worker.terminate();
        reject(new Error(m.message));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'Erro no worker de separação'));
    };
    const req: SeparatorRequest = { type: 'separate', L, R, assetBase: new URL('./', document.baseURI).href };
    worker.postMessage(req, [L.buffer, R.buffer]);
  });
  return {
    promise,
    cancel: () => {
      worker.terminate();
      rejectFn(new Error('cancelado'));
    },
  };
}
