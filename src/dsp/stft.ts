import { MixedFFT } from './fft';

/**
 * STFT/ISTFT estéreo compatível com torch.stft/torch.istft (center=True,
 * padding por reflexão, janela de Hann periódica, sem normalização), no
 * formato que os modelos MDX-Net esperam: tensor [4, dimF, frames] com
 * canais (L real, L imag, R real, R imag).
 *
 * Os dois canais reais são processados juntos numa única FFT complexa.
 */
export class StereoStft {
  readonly nFft: number;
  readonly hop: number;
  readonly window: Float64Array;
  private readonly fft: MixedFFT;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(nFft: number, hop: number) {
    this.nFft = nFft;
    this.hop = hop;
    this.fft = new MixedFFT(nFft);
    this.window = new Float64Array(nFft);
    for (let i = 0; i < nFft; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nFft);
    this.re = new Float64Array(nFft);
    this.im = new Float64Array(nFft);
  }

  frames(length: number): number {
    return 1 + Math.floor(length / this.hop);
  }

  /** Espectrograma de L/R[offset, offset+length) com as primeiras `dimF` faixas. */
  forward(L: Float32Array, R: Float32Array, offset: number, length: number, dimF: number): Float32Array {
    const N = this.nFft;
    const T = this.frames(length);
    const pad = N / 2;
    const out = new Float32Array(4 * dimF * T);
    const { re, im, window } = this;
    const sample = (x: Float32Array, j: number) => {
      // reflexão nas bordas do trecho (como torch.stft), zero fora do sinal
      if (j < 0) j = -j;
      else if (j >= length) j = 2 * (length - 1) - j;
      const idx = offset + j;
      return idx >= 0 && idx < x.length ? x[idx] : 0;
    };
    for (let t = 0; t < T; t++) {
      const start = t * this.hop - pad;
      for (let n = 0; n < N; n++) {
        re[n] = window[n] * sample(L, start + n);
        im[n] = window[n] * sample(R, start + n);
      }
      this.fft.transform(re, im);
      for (let k = 0; k < dimF; k++) {
        const nk = k === 0 ? 0 : N - k;
        const lr = 0.5 * (re[k] + re[nk]);
        const li = 0.5 * (im[k] - im[nk]);
        const rr = 0.5 * (im[k] + im[nk]);
        const ri = -0.5 * (re[k] - re[nk]);
        out[(0 * dimF + k) * T + t] = lr;
        out[(1 * dimF + k) * T + t] = li;
        out[(2 * dimF + k) * T + t] = rr;
        out[(3 * dimF + k) * T + t] = ri;
      }
    }
    return out;
  }

  /** Inverso de `forward`: devolve `length` amostras de L e R (faixas ≥ dimF = 0). */
  inverse(spec: Float32Array, dimF: number, T: number, length: number): [Float32Array, Float32Array] {
    const N = this.nFft;
    const pad = N / 2;
    const total = length + 2 * pad;
    const accL = new Float64Array(total);
    const accR = new Float64Array(total);
    const wsum = new Float64Array(total);
    const { re, im, window } = this;
    const maxK = Math.min(dimF, N / 2 + 1);
    for (let t = 0; t < T; t++) {
      re.fill(0);
      im.fill(0);
      for (let k = 0; k < maxK; k++) {
        const lr = spec[(0 * dimF + k) * T + t];
        const edge = k === 0 || k === N / 2; // DC e Nyquist são reais
        const li = edge ? 0 : spec[(1 * dimF + k) * T + t];
        const rr = spec[(2 * dimF + k) * T + t];
        const ri = edge ? 0 : spec[(3 * dimF + k) * T + t];
        // Z = XL + i·XR  (e o conjugado espelhado para k > 0)
        re[k] = lr - ri;
        im[k] = li + rr;
        if (!edge) {
          re[N - k] = lr + ri;
          im[N - k] = -li + rr;
        }
      }
      this.fft.transform(re, im, true);
      const start = t * this.hop;
      for (let n = 0; n < N; n++) {
        const idx = start + n;
        if (idx >= total) break;
        const w = window[n];
        accL[idx] += (w * re[n]) / N;
        accR[idx] += (w * im[n]) / N;
        wsum[idx] += w * w;
      }
    }
    const outL = new Float32Array(length);
    const outR = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const w = wsum[i + pad];
      if (w > 1e-8) {
        outL[i] = accL[i + pad] / w;
        outR[i] = accR[i + pad] / w;
      }
    }
    return [outL, outR];
  }
}
