import { describe, expect, it } from 'vitest';
import { FFT, MixedFFT } from '../src/dsp/fft';
import { StereoStft } from '../src/dsp/stft';
import { separate, INST_HQ_3 } from '../src/dsp/separate';
import { removeCenter, isMono } from '../src/dsp/karaoke';

function naiveDft(re: Float64Array, im: Float64Array) {
  const N = re.length;
  const or = new Float64Array(N);
  const oi = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    for (let n = 0; n < N; n++) {
      const a = (-2 * Math.PI * k * n) / N;
      or[k] += re[n] * Math.cos(a) - im[n] * Math.sin(a);
      oi[k] += re[n] * Math.sin(a) + im[n] * Math.cos(a);
    }
  }
  return [or, oi];
}

function noise(n: number, seed = 1) {
  let s = seed;
  return new Float32Array(n).map(() => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647 - 0.5;
  });
}

describe('FFT de raiz mista', () => {
  for (const N of [12, 48, 96, 64]) {
    it(`bate com a DFT direta (N=${N})`, () => {
      const re = Float64Array.from(noise(N, 3));
      const im = Float64Array.from(noise(N, 5));
      const [er, ei] = naiveDft(re, im);
      new MixedFFT(N).transform(re, im);
      for (let k = 0; k < N; k++) {
        expect(re[k]).toBeCloseTo(er[k], 8);
        expect(im[k]).toBeCloseTo(ei[k], 8);
      }
    });
  }

  it('inversa devolve o sinal (N=6144)', () => {
    const N = 6144;
    const x = Float64Array.from(noise(N));
    const re = x.slice();
    const im = new Float64Array(N);
    const f = new MixedFFT(N);
    f.transform(re, im);
    f.transform(re, im, true);
    for (let i = 0; i < N; i += 97) expect(re[i] / N).toBeCloseTo(x[i], 9);
  });

  it('rejeita tamanhos não suportados', () => {
    expect(() => new MixedFFT(100)).toThrow();
    expect(() => new FFT(6144)).toThrow();
  });
});

describe('STFT estéreo (formato MDX-Net)', () => {
  it('ida e volta reconstrói L e R separadamente', () => {
    const stft = new StereoStft(6144, 1024);
    const len = 1024 * 40;
    const L = noise(len, 7);
    const R = noise(len, 11);
    const dimF = 3073; // todas as faixas (n_fft/2 + 1)
    const T = stft.frames(len);
    const spec = stft.forward(L, R, 0, len, dimF);
    const [oL, oR] = stft.inverse(spec, dimF, T, len);
    let err = 0;
    for (let i = 0; i < len; i++) err = Math.max(err, Math.abs(oL[i] - L[i]), Math.abs(oR[i] - R[i]));
    expect(err).toBeLessThan(1e-4);
  });

  it('separa senoide em L e silêncio em R no canal certo', () => {
    const stft = new StereoStft(6144, 1024);
    const len = 1024 * 20;
    const L = new Float32Array(len).map((_, i) => Math.sin((2 * Math.PI * 1000 * i) / 44100));
    const R = new Float32Array(len);
    const dimF = 3072;
    const T = stft.frames(len);
    const spec = stft.forward(L, R, 0, len, dimF);
    const bin = Math.round((1000 * 6144) / 44100);
    const mag = (c: number) => Math.hypot(spec[(c * dimF + bin) * T + 10], spec[((c + 1) * dimF + bin) * T + 10]);
    expect(mag(0)).toBeGreaterThan(100);
    expect(mag(2)).toBeLessThan(1e-3);
  });
});

describe('Separação por trechos', () => {
  it('com um "modelo identidade" o resultado é o próprio áudio, sem estalos nas emendas', async () => {
    const n = 44100 * 14; // ~3 trechos
    const L = noise(n, 13).map((v) => v * 0.5);
    const R = noise(n, 17).map((v) => v * 0.5);
    let calls = 0;
    const cfg = { ...INST_HQ_3, compensate: 1 };
    const res = await separate(L, R, cfg, async (x) => {
      calls++;
      return x;
    });
    expect(calls).toBe(3);
    let err = 0;
    for (let i = 100; i < n - 100; i++) err = Math.max(err, Math.abs(res.instrumental[0][i] - L[i]), Math.abs(res.instrumental[1][i] - R[i]));
    // as faixas < 20 Hz e > 22 kHz são descartadas, então o erro não é zero, mas é pequeno
    expect(err).toBeLessThan(0.02);
    expect(res.vocals![0].length).toBe(n);
  });
});

describe('Remoção rápida (centro)', () => {
  it('cancela o que está no centro e mantém o que está nas laterais e os graves', () => {
    const sr = 44100;
    const n = sr;
    const voice = new Float32Array(n).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr));
    const guitar = new Float32Array(n).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 660 * i) / sr));
    const bass = new Float32Array(n).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 55 * i) / sr));
    // voz e baixo no centro; guitarra só na esquerda
    const L = voice.map((v, i) => v + guitar[i] + bass[i]);
    const R = voice.map((v, i) => v + bass[i]);
    const [oL, oR] = removeCenter(L, R, sr);
    const corr = (a: Float32Array, b: Float32Array) => {
      let s = 0;
      let e = 0;
      for (let i = 4000; i < n - 4000; i++) {
        s += a[i] * b[i];
        e += b[i] * b[i];
      }
      return s / e;
    };
    expect(Math.abs(corr(oL, voice))).toBeLessThan(0.05);
    expect(corr(oL, guitar)).toBeGreaterThan(0.4);
    expect(corr(oL, bass)).toBeGreaterThan(0.8);
    expect(corr(oR, bass)).toBeGreaterThan(0.8);
  });

  it('detecta arquivo mono', () => {
    const x = noise(1000);
    expect(isMono(x, x)).toBe(true);
    expect(isMono(x, noise(1000, 9))).toBe(false);
  });
});
