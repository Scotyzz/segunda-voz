export interface MixTrack {
  /** Canais (1 = mono, centralizado; 2 = estéreo). */
  channels: Float32Array[];
  gain: number;
  /** Atraso em amostras (pode ser negativo para adiantar). */
  offset?: number;
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);

/** Soma as faixas num buffer estéreo. */
export function mixTracks(tracks: MixTrack[]): [Float32Array, Float32Array] {
  // o comprimento considera todas as faixas, mesmo as com volume 0 (senão o
  // arquivo sairia vazio em vez de silencioso)
  let length = 0;
  for (const t of tracks) {
    if (!t.channels.length) continue;
    length = Math.max(length, t.channels[0].length + (t.offset ?? 0));
  }
  const L = new Float32Array(Math.max(0, length));
  const R = new Float32Array(Math.max(0, length));
  for (const t of tracks) {
    if (t.gain <= 0 || !t.channels.length) continue;
    const off = t.offset ?? 0;
    const left = t.channels[0];
    const right = t.channels[1] ?? t.channels[0];
    for (let i = 0; i < left.length; i++) {
      const d = i + off;
      if (d < 0 || d >= length) continue;
      L[d] += left[i] * t.gain;
      R[d] += right[i] * t.gain;
    }
  }
  return [L, R];
}

export function rms(channels: Float32Array[]): number {
  let e = 0;
  let n = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) e += ch[i] * ch[i];
    n += ch.length;
  }
  return n ? Math.sqrt(e / n) : 0;
}

export function peak(channels: Float32Array[]): number {
  let p = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) p = Math.max(p, Math.abs(ch[i]));
  return p;
}

/** RMS só dos trechos com sinal (ignora silêncio), para normalizar voz com pausas. */
export function activeRms(ch: Float32Array, sampleRate: number): number {
  const win = Math.max(1, Math.round(sampleRate * 0.05));
  const blocks: number[] = [];
  for (let s = 0; s < ch.length; s += win) {
    let e = 0;
    const end = Math.min(ch.length, s + win);
    for (let i = s; i < end; i++) e += ch[i] * ch[i];
    blocks.push(e / (end - s));
  }
  const max = Math.max(0, ...blocks);
  const active = blocks.filter((b) => b > max * 1e-3);
  if (!active.length) return 0;
  return Math.sqrt(active.reduce((a, b) => a + b, 0) / active.length);
}

/**
 * Limitador com lookahead (sem distorção por clipping): calcula o ganho necessário
 * por amostra, aplica um mínimo deslizante (±L) e uma média móvel (±L). Como toda
 * janela da média contém a amostra original, o ganho final nunca deixa o pico
 * passar do teto, e as variações de ganho ficam suaves (~10 ms).
 */
export function limit(channels: Float32Array[], sampleRate: number, ceiling = dbToGain(-1)): void {
  const n = channels[0]?.length ?? 0;
  if (!n) return;
  const req = new Float32Array(n);
  let needs = false;
  for (let i = 0; i < n; i++) {
    let a = 0;
    for (const ch of channels) a = Math.max(a, Math.abs(ch[i]));
    req[i] = a > ceiling ? ceiling / a : 1;
    if (a > ceiling) needs = true;
  }
  if (!needs) return;
  const L = Math.max(1, Math.round(sampleRate * 0.005));

  // mínimo deslizante em janela [i−L, i+L] (deque monotônica)
  const mins = new Float32Array(n);
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + L);
    while (next <= hi) {
      while (tail > head && req[dq[tail - 1]] >= req[next]) tail--;
      dq[tail++] = next++;
    }
    while (dq[head] < i - L) head++;
    mins[i] = req[dq[head]];
  }
  // média móvel em [i−L, i+L]
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + mins[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - L);
    const b = Math.min(n, i + L + 1);
    const g = (prefix[b] - prefix[a]) / (b - a);
    for (const ch of channels) ch[i] *= g;
  }
  // segurança final contra erros de arredondamento
  for (const ch of channels) for (let i = 0; i < n; i++) ch[i] = Math.max(-ceiling, Math.min(ceiling, ch[i]));
}

/**
 * Normaliza a loudness (RMS dos trechos ativos para `targetDb`) e aplica o
 * limitador com teto de −1 dBFS, evitando clipping.
 */
export function normalize(channels: Float32Array[], sampleRate: number, targetDb = -16): void {
  const r = Math.max(...channels.map((c) => activeRms(c, sampleRate)));
  if (r <= 0) return;
  const g = Math.min(dbToGain(30), dbToGain(targetDb) / r);
  for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= g;
  limit(channels, sampleRate);
}
