/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { fileURLToPath } from 'node:url';

// O microfone só funciona em contexto seguro (HTTPS ou localhost).
// Para testar no celular pela rede Wi-Fi, rode: npm run dev:https
const useHttps = process.env.HTTPS === '1';

// Isolamento de origem: libera SharedArrayBuffer e, com isso, várias threads no
// onnxruntime (separação de voz). Em produção (GitHub Pages, que não permite
// configurar cabeçalhos) quem faz isso é o public/coi-serviceworker.js.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  // caminhos relativos: funciona em qualquer subpasta (ex.: GitHub Pages em /segunda-voz/)
  base: './',
  plugins: [react(), ...(useHttps ? [basicSsl()] : [])],
  resolve: {
    alias: {
      // build do onnxruntime-web (WebGPU + WASM) que carrega o runtime de public/ort/
      'ort-webgpu': fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs', import.meta.url)),
    },
  },
  worker: { format: 'es' },
  server: { headers: isolation },
  preview: { headers: isolation },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
