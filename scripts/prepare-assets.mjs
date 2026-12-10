// Prepara os arquivos estáticos da separação de voz em public/:
//  - public/ort/: runtime WASM/WebGPU do onnxruntime-web (copiado de node_modules)
//  - public/models/: modelo UVR-MDX-NET-Inst_HQ_3 (baixado só com --model)
import { copyFileSync, existsSync, mkdirSync, statSync, createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ortDist = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const ortOut = join(root, 'public', 'ort');
mkdirSync(ortOut, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
  copyFileSync(join(ortDist, f), join(ortOut, f));
}
console.log('onnxruntime-web copiado para public/ort/');

export const MODEL_FILE = 'UVR-MDX-NET-Inst_HQ_3.onnx';
const MODEL_URL = `https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/${MODEL_FILE}`;
const modelPath = join(root, 'public', 'models', MODEL_FILE);
if (process.argv.includes('--model')) {
  if (existsSync(modelPath) && statSync(modelPath).size > 1e7) {
    console.log('modelo já existe em public/models/');
  } else {
    mkdirSync(dirname(modelPath), { recursive: true });
    console.log(`baixando ${MODEL_URL} …`);
    const res = await fetch(MODEL_URL);
    if (!res.ok || !res.body) throw new Error(`download falhou: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(modelPath));
    console.log(`modelo salvo (${(statSync(modelPath).size / 1e6).toFixed(1)} MB)`);
  }
}
