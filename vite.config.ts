/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

// O microfone só funciona em contexto seguro (HTTPS ou localhost).
// Para testar no celular pela rede Wi-Fi, rode: npm run dev:https
const useHttps = process.env.HTTPS === '1';

export default defineConfig({
  // caminhos relativos: funciona em qualquer subpasta (ex.: GitHub Pages em /segunda-voz/)
  base: './',
  plugins: [react(), ...(useHttps ? [basicSsl()] : [])],
  worker: { format: 'es' },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
