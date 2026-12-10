import type { ProgressFn } from './pitchTrack';

export interface PsolaParams {
  samples: Float32Array;
  sampleRate: number;
  /** Período fundamental de análise (em amostras) por frame; 0 ou NaN = sem voz. */
  periods: Float32Array;
  /** Razão de mudança de tom por frame (2^(semitons/12)). */
  ratios: Float32Array;
  /** Espaçamento dos frames (amostras). O frame f corresponde à amostra f·hop. */
  hop: number;
  /** Casa o envelope de volume do resultado com o original (padrão true). */
  matchEnvelope?: boolean;
  /**
   * Atraso (em amostras, por frame) da saída em relação ao original; pode ser
   * negativo. Muda o "tempo" da voz sem mudar a altura (o PSOLA escolhe os grãos
   * no instante t − atraso).
   */
  delays?: Float32Array;
  /**
   * Fator de formantes: 1 = preserva; 1,03 = formantes 3% mais agudos (outro
   * "trato vocal"). Implementado comprimindo/esticando cada grão.
   */
  formant?: number;
  onProgress?: ProgressFn;
}

/** Valor por amostra interpolado linearmente a partir de uma curva por frame. */
function sampleCurve(curve: Float32Array, hop: number, t: number): number {
  const pos = t / hop;
  const i = Math.floor(pos);
  if (i <= 0) return curve[0];
  if (i >= curve.length - 1) return curve[curve.length - 1];
  const a = curve[i];
  const b = curve[i + 1];
  if (!(a > 0)) return b;
  if (!(b > 0)) return a;
  return a + (pos - i) * (b - a);
}

/** Interpolação linear simples (aceita valores negativos). */
function sampleLinear(curve: Float32Array, hop: number, t: number): number {
  const pos = t / hop;
  const i = Math.floor(pos);
  if (i <= 0) return curve[0];
  if (i >= curve.length - 1) return curve[curve.length - 1];
  return curve[i] + (pos - i) * (curve[i + 1] - curve[i]);
}

/**
 * Marcas de pitch (epochs): uma por período nos trechos com voz.
 * A primeira marca é o pico do primeiro período; as seguintes são procuradas perto
 * de "marca anterior + período", escolhendo a posição cujo ciclo mais se parece
 * (correlação) com o ciclo anterior. Isso mantém as marcas sincronizadas com a
 * forma de onda, o que evita aspereza no resultado.
 */
export function findPitchMarks(
  x: Float32Array,
  voicedMask: Uint8Array,
  periodAt: (t: number) => number,
): Int32Array {
  const marks: number[] = [];
  const L = x.length;
  let i = 0;
  while (i < L) {
    if (!voicedMask[i]) {
      i++;
      continue;
    }
    let e = i;
    while (e < L && voicedMask[e]) e++;
    const s = i;
    i = e;

    // polaridade dominante do trecho (picos positivos ou negativos)
    let maxPos = 0;
    let maxNeg = 0;
    for (let j = s; j < e; j++) {
      if (x[j] > maxPos) maxPos = x[j];
      if (-x[j] > maxNeg) maxNeg = -x[j];
    }
    const pol = maxPos >= maxNeg ? 1 : -1;

    const P0 = Math.round(periodAt(s));
    let m = s;
    let best = -Infinity;
    for (let j = s; j < Math.min(e, s + P0); j++) {
      if (pol * x[j] > best) {
        best = pol * x[j];
        m = j;
      }
    }
    marks.push(m);

    for (;;) {
      const P = periodAt(m);
      const expected = Math.round(m + P);
      if (expected >= e) break;
      const radius = Math.max(1, Math.round(P * 0.12));
      const half = Math.max(2, Math.round(P / 2));
      let bestPos = expected;
      let bestScore = -Infinity;
      for (let c = expected - radius; c <= expected + radius; c++) {
        if (c <= m || c >= e) continue;
        // correlação entre o ciclo ao redor de m e o candidato (passo 2 para ser rápido)
        let corr = 0;
        for (let k = -half; k < half; k += 2) {
          const a = m + k;
          const b = c + k;
          if (a < 0 || b >= L) continue;
          corr += x[a] * x[b];
        }
        // leve preferência pela posição esperada
        const dist = Math.abs(c - expected) / radius;
        const score = corr * (1 - 0.15 * dist * dist);
        if (score > bestScore) {
          bestScore = score;
          bestPos = c;
        }
      }
      m = bestPos;
      marks.push(m);
    }
  }
  return Int32Array.from(marks);
}

/**
 * TD-PSOLA (Time-Domain Pitch-Synchronous Overlap-Add) com razão variável no tempo.
 *
 * Cada grão é um trecho de ~2 períodos do original centrado numa marca de pitch,
 * janelado por Hann (assimétrica, para reconstrução perfeita na razão 1). Os grãos
 * são recolocados com espaçamento período/razão: a frequência fundamental muda,
 * mas o conteúdo de cada grão (a resposta do trato vocal, isto é, os formantes)
 * é preservado — por isso a voz não fica com efeito "esquilo".
 *
 * Trechos sem voz (consoantes, respiração) são copiados com overlap-add de
 * grãos fixos, sem mudança de tom. A duração não muda.
 */
export function psola(params: PsolaParams): Float32Array {
  const { samples: x, periods, ratios, hop, onProgress } = params;
  const L = x.length;
  const out = new Float32Array(L);
  const wsum = new Float32Array(L);

  const voicedMask = new Uint8Array(L);
  for (let t = 0; t < L; t++) {
    const f = Math.min(periods.length - 1, Math.round(t / hop));
    voicedMask[t] = periods[f] > 0 ? 1 : 0;
  }
  const periodAt = (t: number) => {
    const p = sampleCurve(periods, hop, t);
    return p > 0 ? p : 1;
  };
  const marks = findPitchMarks(x, voicedMask, periodAt);
  onProgress?.(0.2);

  const gamma = params.formant ?? 1;
  const addGrain = (src: number, dst: number, left: number, right: number) => {
    for (let n = -left; n < right; n++) {
      const d = dst + n;
      if (d < 0 || d >= L) continue;
      let v: number;
      if (gamma === 1) {
        const si = src + n;
        if (si < 0 || si >= L) continue;
        v = x[si];
      } else {
        // grão reamostrado: desloca o envelope espectral (formantes) por gamma
        const pos = src + n * gamma;
        const i0 = Math.floor(pos);
        if (i0 < 0 || i0 + 1 >= L) continue;
        v = x[i0] + (pos - i0) * (x[i0 + 1] - x[i0]);
      }
      const w = n < 0 ? 0.5 - 0.5 * Math.cos((Math.PI * (n + left)) / left) : 0.5 + 0.5 * Math.cos((Math.PI * n) / right);
      out[d] += w * v;
      wsum[d] += w;
    }
  };

  const delays = params.delays;
  const delayAt = (t: number) => (delays ? sampleLinear(delays, hop, t) : 0);
  const unvoicedHop = Math.max(32, Math.round(params.sampleRate * 0.004));
  let t = 0; // instante de saída (síntese)
  let k = 0; // índice da marca mais próxima do instante de análise
  let wasVoiced = false;
  let lastReport = 0;
  while (t < L) {
    const d = delayAt(t);
    let ta = t - d; // instante correspondente no original
    const tai = Math.round(ta);
    if (tai >= L) break;
    if (tai < 0) {
      t += unvoicedHop; // antes do início do original: silêncio
      wasVoiced = false;
      continue;
    }
    let usedVoiced = false;
    if (voicedMask[tai] && marks.length) {
      while (k + 1 < marks.length && Math.abs(marks[k + 1] - ta) <= Math.abs(marks[k] - ta)) k++;
      if (!wasVoiced) {
        // ao entrar num trecho com voz, alinha com a primeira marca dele
        let j = k;
        while (j < marks.length && marks[j] < tai) j++;
        if (j < marks.length && voicedMask[marks[j]] && marks[j] - tai < 2 * periodAt(tai)) {
          k = j;
          t += marks[j] - ta;
          ta = marks[j];
        }
      }
      const mk = marks[k];
      const P = periodAt(mk);
      if (Math.abs(mk - ta) < 2 * P + 2) {
        const sameRegion = (a: number, b: number) => Math.abs(a - b) < 1.6 * P;
        const left = Math.max(1, k > 0 && sameRegion(marks[k - 1], mk) ? mk - marks[k - 1] : Math.round(P));
        const right = Math.max(1, k + 1 < marks.length && sameRegion(marks[k + 1], mk) ? marks[k + 1] - mk : Math.round(P));
        addGrain(mk, Math.round(t), left, right);
        const ratio = Math.max(0.25, Math.min(4, sampleCurve(ratios, hop, ta)));
        t += right / ratio;
        usedVoiced = true;
      }
    }
    if (!usedVoiced) {
      addGrain(tai, Math.round(t), unvoicedHop, unvoicedHop);
      t = Math.round(t) + unvoicedHop;
    }
    wasVoiced = usedVoiced;
    if (t - lastReport > L / 50) {
      lastReport = t;
      onProgress?.(0.2 + 0.6 * (t / L));
    }
  }

  // Normaliza onde os grãos se sobrepõem demais (subida de tom).
  for (let i = 0; i < L; i++) if (wsum[i] > 1) out[i] /= wsum[i];
  onProgress?.(0.85);

  if (params.matchEnvelope !== false) {
    // a referência de volume também precisa estar atrasada
    let ref = x;
    if (delays) {
      ref = new Float32Array(L);
      for (let i = 0; i < L; i++) {
        const j = Math.round(i - delayAt(i));
        if (j >= 0 && j < L) ref[i] = x[j];
      }
    }
    matchEnvelope(ref, out, params.sampleRate);
  }
  onProgress?.(1);
  return out;
}

/**
 * Aplica ao sinal processado o mesmo envelope de volume (RMS, janelas de 20 ms)
 * do original, preservando a dinâmica e compensando perdas de energia do PSOLA.
 */
export function matchEnvelope(ref: Float32Array, y: Float32Array, sampleRate: number): void {
  const L = y.length;
  const hop = Math.max(16, Math.round(sampleRate * 0.005));
  const half = hop * 2;
  const n = Math.ceil(L / hop) + 1;
  const gains = new Float32Array(n);
  let refMax = 0;
  const refRms = new Float32Array(n);
  const yRms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const c = f * hop;
    let er = 0;
    let ey = 0;
    let cnt = 0;
    for (let i = Math.max(0, c - half); i < Math.min(L, c + half); i++) {
      er += ref[i] * ref[i];
      ey += y[i] * y[i];
      cnt++;
    }
    refRms[f] = cnt ? Math.sqrt(er / cnt) : 0;
    yRms[f] = cnt ? Math.sqrt(ey / cnt) : 0;
    refMax = Math.max(refMax, refRms[f]);
  }
  const floor = refMax * 1e-3 + 1e-9;
  for (let f = 0; f < n; f++) {
    gains[f] = yRms[f] > floor && refRms[f] > floor ? Math.max(0.25, Math.min(4, refRms[f] / yRms[f])) : 1;
  }
  // suaviza o ganho (média móvel de 3 frames)
  const sm = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, f - 1); j <= Math.min(n - 1, f + 1); j++) {
      s += gains[j];
      c++;
    }
    sm[f] = s / c;
  }
  for (let i = 0; i < L; i++) {
    const pos = i / hop;
    const f = Math.floor(pos);
    const g = f + 1 < n ? sm[f] + (pos - f) * (sm[f + 1] - sm[f]) : sm[n - 1];
    y[i] *= g;
  }
}
