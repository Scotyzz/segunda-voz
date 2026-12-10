import { StereoStft } from './stft';

/** Parâmetros de um modelo MDX-Net (UVR). */
export interface MdxConfig {
  nFft: number;
  hop: number;
  dimF: number;
  dimT: number;
  /** Ganho de compensação recomendado pelo UVR para o modelo. */
  compensate: number;
  /** O modelo devolve o instrumental (true) ou a voz (false, então instrumental = mix − voz). */
  outputsInstrumental: boolean;
}

/** UVR-MDX-NET-Inst_HQ_3: saída = instrumental. */
export const INST_HQ_3: MdxConfig = {
  nFft: 6144,
  hop: 1024,
  dimF: 3072,
  dimT: 256,
  compensate: 1.022,
  outputsInstrumental: true,
};

export const MDX_SAMPLE_RATE = 44100;

/** Recebe o tensor [1, 4, dimF, dimT] e devolve o espectrograma do alvo, no mesmo formato. */
export type ModelRunner = (input: Float32Array) => Promise<Float32Array>;

export interface SeparationResult {
  instrumental: [Float32Array, Float32Array];
  /** Ausente quando `wantVocals` é false e o modelo devolve o instrumental (poupa memória). */
  vocals?: [Float32Array, Float32Array];
}

export interface SeparateOptions {
  /** Calcula também a faixa de voz (padrão true). */
  wantVocals?: boolean;
}

/**
 * Separa voz e instrumental de um áudio estéreo a 44,1 kHz.
 *
 * O sinal é cortado em trechos de hop·(dimT−1) amostras (~5,9 s). Cada trecho
 * vira espectrograma, passa pelo modelo e volta ao tempo; das bordas de cada
 * trecho se descartam n_fft/2 amostras e os trechos vizinhos se sobrepõem um
 * pouco, com crossfade, para não haver estalos nas emendas.
 */
export async function separate(
  L: Float32Array,
  R: Float32Array,
  cfg: MdxConfig,
  runModel: ModelRunner,
  onProgress?: (fraction: number) => void,
  opts: SeparateOptions = {},
): Promise<SeparationResult> {
  const n = L.length;
  const stft = new StereoStft(cfg.nFft, cfg.hop);
  const chunk = cfg.hop * (cfg.dimT - 1);
  const trim = cfg.nFft / 2;
  const gen = chunk - 2 * trim; // amostras úteis por trecho
  const overlap = Math.min(Math.floor(gen / 4), Math.round(0.25 * MDX_SAMPLE_RATE));
  const step = gen - overlap;
  const count = Math.max(1, Math.ceil(Math.max(0, n - overlap) / step));

  const accL = new Float32Array(n);
  const accR = new Float32Array(n);
  const wsum = new Float32Array(n);
  for (let c = 0; c < count; c++) {
    const pos = c * step; // primeira amostra útil (no sinal original)
    const spec = stft.forward(L, R, pos - trim, chunk, cfg.dimF);
    // zera as 3 faixas mais graves (abaixo de ~20 Hz), como no UVR
    const T = cfg.dimT;
    for (let ch = 0; ch < 4; ch++) for (let k = 0; k < 3; k++) spec.fill(0, (ch * cfg.dimF + k) * T, (ch * cfg.dimF + k + 1) * T);
    const out = await runModel(spec);
    const [oL, oR] = stft.inverse(out, cfg.dimF, T, chunk);
    for (let j = 0; j < gen; j++) {
      const i = pos + j;
      if (i >= n) break;
      let w = 1;
      if (c > 0 && j < overlap) w = (j + 0.5) / overlap;
      if (c < count - 1 && j >= gen - overlap) w = Math.min(w, (gen - j - 0.5) / overlap);
      accL[i] += w * oL[trim + j] * cfg.compensate;
      accR[i] += w * oR[trim + j] * cfg.compensate;
      wsum[i] += w;
    }
    onProgress?.((c + 1) / count);
  }

  const target: [Float32Array, Float32Array] = [accL, accR];
  for (let i = 0; i < n; i++) {
    if (wsum[i] > 0) {
      accL[i] /= wsum[i];
      accR[i] /= wsum[i];
    }
  }
  if (cfg.outputsInstrumental && opts.wantVocals === false) return { instrumental: target };
  const rest: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    rest[0][i] = L[i] - accL[i];
    rest[1][i] = R[i] - accR[i];
  }
  return cfg.outputsInstrumental ? { instrumental: target, vocals: rest } : { instrumental: rest, vocals: target };
}
