import type { Note } from './segment';

export interface Phrase {
  /** Índices [início, fim) no vetor de notas. */
  first: number;
  last: number;
  /** Frames de início/fim (do PitchTrack). */
  start: number;
  end: number;
  /** 0..1: quanto a frase "pede" uma segunda voz. */
  score: number;
  suggested: boolean;
  /** Motivos legíveis da sugestão. */
  reasons: string[];
  /** Quantas outras frases são parecidas com esta (refrão costuma se repetir). */
  repeats: number;
}

export interface PhraseOptions {
  /** Silêncio (s) que separa uma frase da outra. */
  gapSec?: number;
  /** Frases mais longas que isso são quebradas no maior respiro interno. */
  maxPhraseSec?: number;
}

/** Distância de edição normalizada entre duas sequências de notas (0 = iguais). */
function editDistance(a: number[], b: number[]): number {
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n] / Math.max(m, n);
}

/**
 * Divide as notas da voz principal em frases (separadas por respiração) e
 * pontua cada uma: notas longas e sustentadas e frases que se repetem (refrão)
 * são onde uma segunda voz costuma "encaixar legal". Passagens rápidas e
 * frases curtas ficam melhores só com a voz principal.
 */
export function findPhrases(notes: Note[], hopSec: number, opts: PhraseOptions = {}): Phrase[] {
  const gapFrames = Math.round((opts.gapSec ?? 0.35) / hopSec);
  const groups: Array<[number, number]> = [];
  let first = 0;
  for (let i = 1; i <= notes.length; i++) {
    if (i === notes.length || notes[i].start - notes[i - 1].end > gapFrames) {
      if (i > first) groups.push([first, i]);
      first = i;
    }
  }
  // frases muito longas: quebra no maior respiro (≥ 80 ms), recursivamente
  const maxFrames = (opts.maxPhraseSec ?? 8) / hopSec;
  const minGap = 0.08 / hopSec;
  for (let g = 0; g < groups.length; g++) {
    const [a, b] = groups[g];
    if (notes[b - 1].end - notes[a].start <= maxFrames) continue;
    let best = -1;
    let bestGap = minGap;
    for (let i = a + 1; i < b; i++) {
      const gap = notes[i].start - notes[i - 1].end;
      if (gap >= bestGap) {
        bestGap = gap;
        best = i;
      }
    }
    if (best > 0) {
      groups.splice(g, 1, [a, best], [best, b]);
      g--;
    }
  }

  const seqs = groups.map(([a, b]) => {
    const s: number[] = [];
    for (let i = a; i < b; i++) if (s[s.length - 1] !== notes[i].midi) s.push(notes[i].midi);
    return s;
  });
  const durs = groups.map(([a, b]) => (notes[b - 1].end - notes[a].start) * hopSec);

  const phrases: Phrase[] = groups.map(([a, b], g) => {
    let longDur = 0;
    let total = 0;
    for (let i = a; i < b; i++) {
      const d = (notes[i].end - notes[i].start) * hopSec;
      total += d;
      if (d >= 0.3) longDur += d;
    }
    const count = b - a;
    const meanDur = total / count;
    let repeats = 0;
    for (let h = 0; h < groups.length; h++) {
      if (h === g) continue;
      const ratio = durs[h] / durs[g];
      if (ratio > 0.6 && ratio < 1.6 && seqs[g].length >= 2 && editDistance(seqs[g], seqs[h]) <= 0.3) repeats++;
    }
    const longFrac = total > 0 ? longDur / total : 0;
    let score = 0.4 * longFrac + 0.25 * Math.min(1, meanDur / 0.6) + 0.35 * Math.min(1, repeats / 2);
    if (durs[g] < 1.2) score *= 0.5;
    if (count < 2) score *= 0.5;
    const reasons: string[] = [];
    if (longFrac >= 0.5) reasons.push('notas longas');
    if (repeats >= 1) reasons.push(repeats >= 2 ? 'se repete (refrão?)' : 'se repete');
    if (meanDur < 0.22) reasons.push('passagem rápida');
    return { first: a, last: b, start: notes[a].start, end: notes[b - 1].end, score, suggested: false, reasons, repeats };
  });

  for (const p of phrases) p.suggested = p.score >= 0.55;
  if (phrases.length && !phrases.some((p) => p.suggested)) {
    // nenhuma passou do limiar: sugere o terço mais bem pontuado
    const sorted = [...phrases].sort((x, y) => y.score - x.score);
    sorted.slice(0, Math.max(1, Math.ceil(phrases.length / 3))).forEach((p) => (p.suggested = true));
  }
  return phrases;
}
