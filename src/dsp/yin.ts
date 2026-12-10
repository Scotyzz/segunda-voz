import { FFT } from './fft';

export interface YinOptions {
  sampleRate: number;
  /** Tamanho do frame de análise (potência de 2). Padrão 2048. */
  frameSize?: number;
  /** Menor frequência procurada (Hz). Padrão 60 Hz. */
  minFreq?: number;
  /** Maior frequência procurada (Hz). Padrão 1100 Hz. */
  maxFreq?: number;
  /** Limiar absoluto do YIN sobre a diferença normalizada. Padrão 0.15. */
  threshold?: number;
}

export interface YinEstimate {
  /** Frequência estimada (Hz). Sempre preenchida; use `voiced` para saber se é confiável. */
  freq: number;
  /** Valor da diferença normalizada (d') no período escolhido: 0 = periódico perfeito. */
  aperiodicity: number;
  /** true quando um mínimo abaixo do limiar foi encontrado. */
  voiced: boolean;
}

/**
 * Detector de pitch YIN (de Cheveigné & Kawahara, 2002).
 *
 * A função diferença d(τ) = Σ (x_j − x_{j+τ})² é obtida a partir de energias
 * acumuladas e de uma correlação cruzada calculada por FFT. As duas entradas reais
 * (janela de integração e frame inteiro) são empacotadas numa única FFT complexa,
 * então cada frame custa 2 FFTs de tamanho `frameSize`.
 */
export class Yin {
  readonly sampleRate: number;
  readonly frameSize: number;
  readonly tauMin: number;
  readonly tauMax: number;
  readonly threshold: number;
  private readonly W: number;
  private readonly fft: FFT;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly pr: Float64Array;
  private readonly pi: Float64Array;
  private readonly prefix: Float64Array;
  private readonly d: Float64Array;

  constructor(opts: YinOptions) {
    this.sampleRate = opts.sampleRate;
    this.frameSize = opts.frameSize ?? 2048;
    this.threshold = opts.threshold ?? 0.15;
    const minFreq = opts.minFreq ?? 60;
    const maxFreq = opts.maxFreq ?? 1100;
    this.W = this.frameSize / 2;
    this.tauMin = Math.max(2, Math.floor(this.sampleRate / maxFreq));
    this.tauMax = Math.min(this.W - 2, Math.ceil(this.sampleRate / minFreq));
    this.fft = new FFT(this.frameSize);
    this.re = new Float64Array(this.frameSize);
    this.im = new Float64Array(this.frameSize);
    this.pr = new Float64Array(this.frameSize);
    this.pi = new Float64Array(this.frameSize);
    this.prefix = new Float64Array(this.frameSize + 1);
    this.d = new Float64Array(this.tauMax + 2);
  }

  /**
   * Analisa `frameSize` amostras de `x` a partir de `offset`.
   * Amostras fora do vetor são tratadas como zero.
   */
  detect(x: ArrayLike<number>, offset = 0): YinEstimate {
    const N = this.frameSize;
    const W = this.W;
    const { re, im, pr, pi, prefix, d } = this;

    // Empacota a = x[0..W) (parte real) e x[0..N) (parte imaginária).
    prefix[0] = 0;
    for (let j = 0; j < N; j++) {
      const idx = offset + j;
      const v = idx >= 0 && idx < x.length ? x[idx] : 0;
      re[j] = j < W ? v : 0;
      im[j] = v;
      prefix[j + 1] = prefix[j] + v * v;
    }
    this.fft.transform(re, im);

    // Separa os espectros A e X e forma P = conj(A)·X  (correlação cruzada).
    for (let k = 0; k < N; k++) {
      const nk = (N - k) & (N - 1);
      const ar = 0.5 * (re[k] + re[nk]);
      const ai = 0.5 * (im[k] - im[nk]);
      const xr = 0.5 * (im[k] + im[nk]);
      const xi = -0.5 * (re[k] - re[nk]);
      pr[k] = ar * xr + ai * xi;
      pi[k] = ar * xi - ai * xr;
    }
    this.fft.transform(pr, pi, true);

    // Função diferença e diferença normalizada cumulativa (CMND), in-place em d.
    const ea = prefix[W];
    const tauMax = this.tauMax;
    d[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      const ex = prefix[tau + W] - prefix[tau];
      const c = pr[tau] / N;
      let diff = ea + ex - 2 * c;
      if (diff < 0) diff = 0;
      running += diff;
      d[tau] = running > 0 ? (diff * tau) / running : 1;
    }

    // Limiar absoluto: primeiro τ abaixo do limiar, descendo até o mínimo local.
    let tau = -1;
    for (let t = this.tauMin; t <= tauMax; t++) {
      if (d[t] < this.threshold) {
        while (t + 1 <= tauMax && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    let voiced = true;
    if (tau < 0) {
      voiced = false;
      let best = Infinity;
      for (let t = this.tauMin; t <= tauMax; t++) {
        if (d[t] < best) {
          best = d[t];
          tau = t;
        }
      }
    }

    // Interpolação parabólica para precisão sub-amostra.
    let refined = tau;
    if (tau > 1 && tau < tauMax + 1) {
      const a = d[tau - 1];
      const b = d[tau];
      const c = d[tau + 1];
      const denom = a - 2 * b + c;
      if (denom > 1e-12) {
        const delta = (0.5 * (a - c)) / denom;
        if (Math.abs(delta) < 1) refined = tau + delta;
      }
    }

    return {
      freq: this.sampleRate / refined,
      aperiodicity: d[tau],
      voiced,
    };
  }
}
