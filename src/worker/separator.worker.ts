/// <reference lib="webworker" />
import * as ort from 'ort-webgpu';
import { separate, INST_HQ_3 } from '../dsp/separate';

declare const self: DedicatedWorkerGlobalScope;

export const MODEL_FILE = 'UVR-MDX-NET-Inst_HQ_3.onnx';
const CACHE = 'segunda-voz-modelos-v1';

export type SeparatorRequest = { type: 'separate'; L: Float32Array; R: Float32Array; assetBase: string };
export type SeparatorResponse =
  | { type: 'progress'; stage: 'download' | 'init' | 'separate'; value: number; etaSec?: number; backend?: string }
  | {
      type: 'done';
      instrumental: [Float32Array, Float32Array];
      vocals: [Float32Array, Float32Array];
      backend: string;
      seconds: number;
    }
  | { type: 'error'; message: string };

const post = (msg: SeparatorResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

/** Baixa o modelo (com progresso) e guarda no Cache Storage para as próximas vezes. */
async function loadModel(url: string): Promise<Uint8Array> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch {
    cache = null; // Cache Storage indisponível (ex.: navegação privada)
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Não consegui baixar o modelo (HTTP ${res.status}).`);
  const total = Number(res.headers.get('Content-Length')) || 66_759_214;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    post({ type: 'progress', stage: 'download', value: Math.min(1, got / total) });
  }
  const bytes = new Uint8Array(got);
  let off = 0;
  for (const p of parts) {
    bytes.set(p, off);
    off += p.length;
  }
  try {
    await cache?.put(url, new Response(bytes.slice()));
  } catch {
    /* sem espaço: tudo bem, baixa de novo na próxima vez */
  }
  return bytes;
}

async function createSession(model: Uint8Array, backend: 'webgpu' | 'wasm') {
  return ort.InferenceSession.create(model, { executionProviders: [backend], graphOptimizationLevel: 'all' });
}

self.onmessage = async (ev: MessageEvent<SeparatorRequest>) => {
  const req = ev.data;
  if (req.type !== 'separate') return;
  try {
    ort.env.wasm.wasmPaths = new URL('ort/', req.assetBase).href;
    const threads = self.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)) : 1;
    ort.env.wasm.numThreads = threads;

    const model = await loadModel(new URL(`models/${MODEL_FILE}`, req.assetBase).href);
    post({ type: 'progress', stage: 'init', value: 0 });

    let backend: 'webgpu' | 'wasm' = 'wasm';
    let session: ort.InferenceSession | null = null;
    if ('gpu' in navigator) {
      try {
        session = await createSession(model, 'webgpu');
        backend = 'webgpu';
      } catch (e) {
        console.warn('WebGPU indisponível, usando WASM:', e);
      }
    }
    if (!session) session = await createSession(model, 'wasm');
    const label = () => (backend === 'webgpu' ? 'GPU (WebGPU)' : `CPU (${threads} thread${threads > 1 ? 's' : ''})`);

    const { dimF, dimT } = INST_HQ_3;
    const run = async (x: Float32Array): Promise<Float32Array> => {
      const input = new ort.Tensor('float32', x, [1, 4, dimF, dimT]);
      try {
        const out = await session!.run({ [session!.inputNames[0]]: input });
        return (await out[session!.outputNames[0]].getData()) as Float32Array;
      } catch (e) {
        if (backend !== 'webgpu') throw e;
        // falha no meio do caminho com WebGPU: refaz o trecho na CPU
        console.warn('Erro no WebGPU, mudando para WASM:', e);
        backend = 'wasm';
        session = await createSession(model, 'wasm');
        return run(x);
      }
    };

    const t0 = performance.now();
    const result = await separate(req.L, req.R, INST_HQ_3, run, (fraction) => {
      const elapsed = (performance.now() - t0) / 1000;
      post({ type: 'progress', stage: 'separate', value: fraction, etaSec: (elapsed / fraction) * (1 - fraction), backend: label() });
    });
    const inst = result.instrumental;
    const voc = result.vocals!;
    const seconds = (performance.now() - t0) / 1000;
    post({ type: 'done', instrumental: inst, vocals: voc, backend: label(), seconds }, [
      inst[0].buffer,
      inst[1].buffer,
      voc[0].buffer,
      voc[1].buffer,
    ]);
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
