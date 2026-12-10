/**
 * FFT complexa radix-2 iterativa, in-place, com tabelas pré-calculadas.
 * Usada pelo YIN para calcular a autocorrelação em O(N log N).
 */
export class FFT {
  readonly size: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`Tamanho da FFT deve ser potência de 2 (recebido ${size})`);
    }
    this.size = size;
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size);
    }
  }

  /** Transformada direta (inverse=false) ou inversa sem normalização (inverse=true). */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size;
    const rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? -1 : 1;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step];
          const wi = sign * this.sin[k * step];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }
}

/**
 * FFT para tamanhos 2^k ou 3·2^k (ex.: 6144, usado pelo modelo de separação).
 * Para 3·2^k faz um estágio de decimação no tempo de raiz 3 sobre três FFTs
 * radix-2 de tamanho N/3.
 */
export class MixedFFT {
  readonly size: number;
  private readonly sub: FFT | null;
  private readonly radix2: FFT | null;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly parts: Array<{ re: Float64Array; im: Float64Array }>;

  constructor(size: number) {
    this.size = size;
    const isPow2 = (n: number) => n >= 2 && (n & (n - 1)) === 0;
    if (isPow2(size)) {
      this.radix2 = new FFT(size);
      this.sub = null;
    } else if (size % 3 === 0 && isPow2(size / 3)) {
      this.radix2 = null;
      this.sub = new FFT(size / 3);
    } else {
      throw new Error(`Tamanho de FFT não suportado: ${size} (use 2^k ou 3·2^k)`);
    }
    this.cos = new Float64Array(size);
    this.sin = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size);
    }
    const m = this.sub ? size / 3 : 0;
    this.parts = [0, 1, 2].map(() => ({ re: new Float64Array(m), im: new Float64Array(m) }));
  }

  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    if (this.radix2) {
      this.radix2.transform(re, im, inverse);
      return;
    }
    const N = this.size;
    const M = N / 3;
    const p = this.parts;
    for (let r = 0; r < 3; r++) {
      for (let m = 0; m < M; m++) {
        p[r].re[m] = re[3 * m + r];
        p[r].im[m] = im[3 * m + r];
      }
      this.sub!.transform(p[r].re, p[r].im, inverse);
    }
    const sign = inverse ? -1 : 1;
    for (let k = 0; k < N; k++) {
      const km = k % M;
      let sr = p[0].re[km];
      let si = p[0].im[km];
      for (let r = 1; r < 3; r++) {
        const idx = (r * k) % N;
        const wr = this.cos[idx];
        const wi = sign * this.sin[idx];
        const ar = p[r].re[km];
        const ai = p[r].im[km];
        sr += ar * wr - ai * wi;
        si += ar * wi + ai * wr;
      }
      re[k] = sr;
      im[k] = si;
    }
  }
}
