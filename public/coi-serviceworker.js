/*
 * Isolamento de origem via service worker (inspirado em coi-serviceworker, MIT).
 * O GitHub Pages não deixa definir os cabeçalhos COOP/COEP; este service worker
 * os acrescenta a cada resposta. Com crossOriginIsolated = true o navegador
 * libera SharedArrayBuffer, e o onnxruntime pode usar várias threads.
 */
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
    event.respondWith(
      fetch(req).then((res) => {
        if (res.status === 0) return res;
        const headers = new Headers(res.headers);
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Resource-Policy', 'same-origin');
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
      }),
    );
  });
} else {
  (() => {
    const KEY = 'coi-reloaded';
    if (window.crossOriginIsolated) {
      sessionStorage.removeItem(KEY);
      return;
    }
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
    if (sessionStorage.getItem(KEY)) return; // já tentou nesta aba: não entra em loop
    const reload = () => {
      sessionStorage.setItem(KEY, '1');
      window.location.reload();
    };
    navigator.serviceWorker.register(document.currentScript.src).then(
      () => {
        if (navigator.serviceWorker.controller) reload();
        else navigator.serviceWorker.addEventListener('controllerchange', reload);
      },
      (err) => console.warn('coi-serviceworker não registrado:', err),
    );
  })();
}
