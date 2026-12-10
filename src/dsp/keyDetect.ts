import type { Key, Mode } from './music';

/** Perfis de Krumhansl-Kessler (1982) para tonalidades maiores e menores. */
export const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
export const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export interface WeightedNote {
  midi: number;
  /** Peso da nota (normalmente a duração em segundos). */
  weight: number;
}

export interface KeyCandidate {
  key: Key;
  /** Correlação de Pearson entre histograma e perfil (−1 a 1). */
  score: number;
}

export interface KeyDetection {
  key: Key;
  score: number;
  /** Diferença de correlação para o segundo colocado (0 = empate). */
  margin: number;
  ranking: KeyCandidate[];
}

/** Histograma de classes de altura (12 posições) ponderado pela duração. */
export function pitchClassHistogram(notes: WeightedNote[]): number[] {
  const h = new Array<number>(12).fill(0);
  for (const n of notes) h[(((Math.round(n.midi) % 12) + 12) % 12)] += n.weight;
  return h;
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const den = Math.sqrt(da * db);
  return den > 0 ? num / den : 0;
}

/**
 * Algoritmo de Krumhansl-Schmuckler: correlaciona o histograma com os 24 perfis
 * (12 tônicas × maior/menor) e escolhe o de maior correlação.
 */
export function detectKeyFromHistogram(hist: number[]): KeyDetection {
  const ranking: KeyCandidate[] = [];
  for (const mode of ['major', 'minor'] as Mode[]) {
    const profile = mode === 'major' ? KK_MAJOR : KK_MINOR;
    for (let tonic = 0; tonic < 12; tonic++) {
      // perfil girado para que o índice `tonic` seja a tônica
      const rotated = hist.map((_, pc) => profile[(pc - tonic + 12) % 12]);
      ranking.push({ key: { tonic, mode }, score: pearson(hist, rotated) });
    }
  }
  ranking.sort((a, b) => b.score - a.score);
  return {
    key: ranking[0].key,
    score: ranking[0].score,
    margin: ranking[0].score - ranking[1].score,
    ranking,
  };
}

export function detectKey(notes: WeightedNote[]): KeyDetection {
  return detectKeyFromHistogram(pitchClassHistogram(notes));
}
