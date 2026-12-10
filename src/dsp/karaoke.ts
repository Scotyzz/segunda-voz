/**
 * Remoção de voz "rápida" (sem IA): a voz principal costuma estar no centro da
 * mixagem, então L−R a cancela. Como baixo e bumbo também ficam no centro, os
 * graves (< cutoff Hz) do canal central são devolvidos. Não funciona com
 * arquivos mono, e o resultado depende muito da mixagem.
 */
export function removeCenter(
  L: Float32Array,
  R: Float32Array,
  sampleRate: number,
  cutoff = 160,
): [Float32Array, Float32Array] {
  const n = L.length;
  const mid = new Float32Array(n);
  for (let i = 0; i < n; i++) mid[i] = 0.5 * (L[i] + R[i]);
  const low = lowpassZeroPhase(mid, sampleRate, cutoff);
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const side = 0.5 * (L[i] - R[i]);
    outL[i] = side + low[i];
    outR[i] = -side + low[i];
  }
  return [outL, outR];
}

/** true quando os dois canais são praticamente iguais (arquivo mono). */
export function isMono(L: Float32Array, R: Float32Array): boolean {
  let diff = 0;
  let sum = 0;
  for (let i = 0; i < L.length; i += 7) {
    diff += (L[i] - R[i]) ** 2;
    sum += L[i] ** 2 + R[i] ** 2;
  }
  return sum === 0 || diff / sum < 1e-4;
}

/** Passa-baixas Butterworth de 2ª ordem aplicado ida e volta (fase zero). */
function lowpassZeroPhase(x: Float32Array, sampleRate: number, cutoff: number): Float32Array {
  const w0 = (2 * Math.PI * cutoff) / sampleRate;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0;
  const b1 = (1 - cos) / a0;
  const b2 = b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const run = (input: Float32Array, reverse: boolean) => {
    const out = new Float32Array(input.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let k = 0; k < input.length; k++) {
      const i = reverse ? input.length - 1 - k : k;
      const v = input[i];
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y;
      out[i] = y;
    }
    return out;
  };
  return run(run(x, false), true);
}
