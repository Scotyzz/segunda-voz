export function sine(freq: number, sampleRate: number, seconds: number, amp = 0.5): Float32Array {
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

/** Sinal harmônico (tipo voz) com envelope espectral decrescente. */
export function harmonic(freq: number, sampleRate: number, seconds: number, nh = 12): Float32Array {
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let h = 1; h <= nh; h++) {
    const a = 0.3 / h;
    for (let i = 0; i < n; i++) out[i] += a * Math.sin((2 * Math.PI * freq * h * i) / sampleRate + h);
  }
  return out;
}

export const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
